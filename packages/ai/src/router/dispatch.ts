import type { ApiKeyActivity, ApiKeyEntry, ModelEndpoint } from "./types.js";

type Limits = Pick<ModelEndpoint, "maxConcurrency" | "requestsPerMinute" | "minIntervalMs">;
const MINUTE = 60_000;

function positive(value?: number): number {
  return value && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

class Bucket {
  inflight = 0;
  readonly byEndpoint = new Map<string, number>();
  lastStart = -Infinity;
  recent: number[] = [];
  expiresAt = 0;
  cooldownUntil = 0;
  lastErrorCode?: number | string;
  readonly waiters = new Set<() => void>();

  delay(limits: Limits, now: number): number {
    const concurrency = positive(limits.maxConcurrency);
    if (concurrency && this.inflight >= concurrency) return Infinity;
    const rpm = positive(limits.requestsPerMinute);
    const spacing = positive(limits.minIntervalMs) || (rpm ? Math.ceil(MINUTE / rpm) : 0);
    let wait = Math.max(0, this.lastStart + spacing - now);
    if (rpm) {
      while (this.recent.length && this.recent[0]! <= now - MINUTE) this.recent.shift();
      if (this.recent.length >= rpm) {
        wait = Math.max(wait, this.recent[this.recent.length - rpm]! + MINUTE - now);
      }
    }
    return wait;
  }

  take(limits: Limits, now: number): void {
    this.inflight++;
    this.lastStart = now;
    if (positive(limits.requestsPerMinute)) this.recent.push(now);
    this.expiresAt = now + Math.max(MINUTE, positive(limits.minIntervalMs));
  }

  release(): void {
    this.inflight--;
    // A waiter may need several buckets. Re-evaluate all eligible siblings on wake.
    for (const wake of this.waiters) wake();
  }
}

function waitForCapacity(buckets: Set<Bucket>, delay: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", wake);
      for (const bucket of buckets) bucket.waiters.delete(wake);
      resolve();
    };
    if (Number.isFinite(delay)) timer = setTimeout(wake, Math.min(delay, 2_147_483_647));
    for (const bucket of buckets) bucket.waiters.add(wake);
    signal?.addEventListener("abort", wake, { once: true });
  });
}

/** Share one instance across sessions in an engine. Only opaque ids and counters are retained. */
export class DispatchScheduler {
  private readonly buckets = new Map<string, Bucket>();
  private nextSweep = 0;

  private bucket(id: string, now: number): Bucket {
    if (now >= this.nextSweep) {
      this.nextSweep = now + MINUTE;
      for (const [name, bucket] of this.buckets) {
        if (!bucket.inflight && !bucket.waiters.size && Math.max(bucket.expiresAt, bucket.cooldownUntil) <= now) {
          this.buckets.delete(name);
        }
      }
    }
    let bucket = this.buckets.get(id);
    if (!bucket) {
      bucket = new Bucket();
      this.buckets.set(id, bucket);
    }
    return bucket;
  }

  keyCooldown(id: string): number {
    return this.buckets.get(`key:${id}`)?.cooldownUntil ?? 0;
  }

  setKeyHealth(id: string, now: number, cooldownUntil: number, errorCode?: number | string): void {
    const bucket = this.bucket(`key:${id}`, now);
    bucket.cooldownUntil = cooldownUntil;
    bucket.lastErrorCode = errorCode;
    for (const wake of bucket.waiters) wake();
  }

  activity(endpointId: string, keyId: string, timestamp: number): ApiKeyActivity {
    const bucket = this.bucket(`key:${keyId}`, timestamp);
    const { inflight, cooldownUntil, lastErrorCode } = bucket;
    return {
      endpointId, keyId, timestamp, inflight, cooldownUntil,
      endpointInflight: bucket.byEndpoint.get(endpointId) ?? 0,
      status: cooldownUntil > timestamp ? "cooldown" : inflight ? "active" : lastErrorCode ? "error" : "idle",
      ...(lastErrorCode !== undefined ? { lastErrorCode } : {}),
    };
  }

  /** A catalog update can change eligibility even when no quota has been released. */
  wakeEndpoint(id: string): void {
    const bucket = this.buckets.get(`model:${id}`);
    if (bucket) for (const wake of bucket.waiters) wake();
  }

  /** Check and reserve both quotas synchronously. Never hold one while queued for another. */
  async acquire<T extends { entry?: ApiKeyEntry; availableAt?: number }>(
    target: ModelEndpoint | (() => ModelEndpoint | undefined),
    candidates: (now: number, endpoint: ModelEndpoint) => readonly T[],
    clock: () => number,
    signal?: AbortSignal,
    onTake?: (choice: T, endpoint: ModelEndpoint, now: number) => void,
  ): Promise<{ choice: T; endpoint: ModelEndpoint; release: () => void } | null> {
    while (!signal?.aborted) {
      const endpoint = typeof target === "function" ? target() : target;
      if (!endpoint) return null;
      const now = clock();
      const choices = candidates(now, endpoint);
      if (!choices.length) return null;
      const model = this.bucket(`model:${endpoint.id}`, now);
      const modelDelay = model.delay(endpoint, now);
      const blocked = new Set<Bucket>([model]);
      let delay = modelDelay;
      if (!modelDelay) {
        delay = Infinity;
        for (const choice of choices) {
          const account = choice.entry && this.bucket(`key:${choice.entry.id}`, now);
          if (account && choice.entry) {
            const keyDelay = Math.max(account.delay(choice.entry, now), (choice.availableAt ?? 0) - now);
            if (keyDelay > 0) {
              delay = Math.min(delay, keyDelay);
              blocked.add(account);
              continue;
            }
            account.take(choice.entry, now);
            account.byEndpoint.set(endpoint.id, (account.byEndpoint.get(endpoint.id) ?? 0) + 1);
          }
          model.take(endpoint, now);
          onTake?.(choice, endpoint, now);
          let released = false;
          return {
            choice, endpoint,
            release() {
              if (released) return;
              released = true;
              model.release();
              if (account) {
                const remaining = (account.byEndpoint.get(endpoint.id) ?? 1) - 1;
                if (remaining) account.byEndpoint.set(endpoint.id, remaining);
                else account.byEndpoint.delete(endpoint.id);
                account.release();
              }
            },
          };
        }
        // A busy account may still be held when a paused sibling becomes available.
        for (const { pausedUntil } of endpoint.apiKeyEntries ?? []) {
          if (pausedUntil !== undefined && pausedUntil > now) delay = Math.min(delay, pausedUntil - now);
        }
      }
      await waitForCapacity(blocked, delay, signal);
    }
    return null;
  }
}
