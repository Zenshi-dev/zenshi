import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const RETRYABLE_IO_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY", "EMFILE"]);

const pathQueues = new Map<string, Promise<void>>();

function normalizeQueueKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Serialize asynchronous file mutations targeting the same canonical path while
 * leaving operations on distinct files completely concurrent.
 */
export async function withPathQueue<T>(
  filePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = normalizeQueueKey(filePath);
  const previous = pathQueues.get(key) ?? Promise.resolve();

  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });

  const chained = previous.then(() => current);
  pathQueues.set(key, chained);

  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (pathQueues.get(key) === chained) {
      pathQueues.delete(key);
    }
  }
}

export function createAbortError(message = "Operation aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/**
 * Abort-aware sleep that guarantees timer and listener cleanup on completion or cancellation.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  const delay = Math.max(0, ms);
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export interface RetryIoOptions {
  readonly maxAttempts?: number;
  readonly initialDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly signal?: AbortSignal;
}

/**
 * Execute a filesystem or subprocess cleanup operation with bounded exponential
 * backoff when transient Windows file-lock errors occur.
 */
export async function retryWindowsIo<T>(
  operation: () => Promise<T>,
  options: RetryIoOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 6);
  const initialDelayMs = Math.max(10, options.initialDelayMs ?? 50);
  const maxDelayMs = Math.max(initialDelayMs, options.maxDelayMs ?? 800);

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException | null)?.code;
      const message = err instanceof Error ? err.message : String(err);
      const isRetryable =
        (typeof code === "string" && RETRYABLE_IO_CODES.has(code)) ||
        /EBUSY|EPERM|EACCES|Permission denied|Device or resource busy|cannot unlink/i.test(
          message,
        );

      if (!isRetryable || attempt >= maxAttempts) {
        throw err;
      }
      const backoff = Math.min(maxDelayMs, initialDelayMs * 2 ** (attempt - 1));
      await sleep(backoff, options.signal);
    }
  }
  throw lastError;
}

/**
 * Atomically write UTF-8 text via sibling temporary file + rename with
 * Windows-safe retry and clean temporary file removal on failure.
 */
export async function atomicWriteUtf8(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  const suffix = crypto.randomBytes(6).toString("hex");
  const tempPath = path.join(dir, `.zenshi-swarm-${process.pid}-${suffix}.tmp`);
  try {
    await fs.writeFile(tempPath, content, "utf8");
    try {
      await retryWindowsIo(() => fs.rename(tempPath, filePath), {
        maxAttempts: 4,
        initialDelayMs: 25,
        maxDelayMs: 200,
      });
    } catch {
      await fs.writeFile(filePath, content, "utf8");
      await fs.unlink(tempPath).catch(() => undefined);
    }
  } catch (err) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

/**
 * Remove a file or directory tree safely with Windows file-lock retries.
 */
export async function removePathWithRetry(
  targetPath: string,
  options: RetryIoOptions = {},
): Promise<void> {
  await retryWindowsIo(async () => {
    await fs.rm(targetPath, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 40,
    });
  }, options);
}
