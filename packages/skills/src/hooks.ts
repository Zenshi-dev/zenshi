import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type HookEventName =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PreInvocation"
  | "PostInvocation"
  | "PreCompact"
  | "PostCompact"
  | "SubagentStart"
  | "SubagentStop"
  | "Stop";

export const HOOK_EVENT_NAMES: readonly HookEventName[] = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PreInvocation",
  "PostInvocation",
  "PreCompact",
  "PostCompact",
  "SubagentStart",
  "SubagentStop",
  "Stop",
] as const;

export type HookTrustLevel = "user" | "workspace" | "policy" | "security";
export type HookFailurePolicy = "fail-open" | "fail-closed";
export type HookDecision = "allow" | "deny" | "block" | "continue" | "stop";

export interface CommandHookHandler {
  readonly type: "command";
  readonly command: string;
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
  readonly failMode?: HookFailurePolicy;
  readonly env?: Readonly<Record<string, string>>;
}

export interface MatchedHookGroup {
  /** Regex pattern matched against `toolName` for `PreToolUse` / `PostToolUse`. */
  readonly matcher?: string;
  readonly hooks: readonly CommandHookHandler[];
}

export interface HooksConfigDocument {
  readonly SessionStart?: readonly CommandHookHandler[];
  readonly UserPromptSubmit?: readonly CommandHookHandler[];
  readonly PreToolUse?: readonly (MatchedHookGroup | CommandHookHandler)[];
  readonly PostToolUse?: readonly (MatchedHookGroup | CommandHookHandler)[];
  readonly PreInvocation?: readonly CommandHookHandler[];
  readonly PostInvocation?: readonly CommandHookHandler[];
  readonly PreCompact?: readonly CommandHookHandler[];
  readonly PostCompact?: readonly CommandHookHandler[];
  readonly SubagentStart?: readonly CommandHookHandler[];
  readonly SubagentStop?: readonly CommandHookHandler[];
  readonly Stop?: readonly CommandHookHandler[];
}

export interface HookSourceRegistration {
  readonly id: string;
  readonly trustLevel: HookTrustLevel;
  readonly pluginRoot: string;
  readonly pluginData: string;
  readonly config: HooksConfigDocument;
}

export interface HookStdinPayload {
  readonly event: HookEventName;
  readonly sessionId: string;
  readonly cwd: string;
  readonly timestamp: string;
  readonly toolName?: string;
  readonly toolInput?: Readonly<Record<string, unknown>>;
  readonly toolOutput?: string;
  readonly toolError?: string;
  readonly skillName?: string;
  readonly stopReason?: string;
  readonly turnNumber?: number;
  readonly extra?: Readonly<Record<string, unknown>>;
}

export interface HookStdoutResponse {
  readonly decision?: HookDecision;
  readonly reason?: string;
  readonly additionalContext?: string;
  readonly updatedToolInput?: Readonly<Record<string, unknown>>;
  readonly continuePrompt?: string;
  readonly suppressOutput?: boolean;
}

export interface HookExecutionRecord {
  readonly sourceId: string;
  readonly trustLevel: HookTrustLevel;
  readonly effectiveFailMode: HookFailurePolicy;
  readonly event: HookEventName;
  readonly command: string;
  readonly matched: boolean;
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly response?: HookStdoutResponse;
  readonly stderr?: string;
  readonly error?: string;
}

export interface HookDispatchResult {
  readonly event: HookEventName;
  /** False when a PreToolUse hook denied/blocked or failed closed. */
  readonly allowed: boolean;
  /** True when a Stop hook returned `decision: "continue"`. */
  readonly shouldContinue: boolean;
  readonly decision: HookDecision;
  readonly reason?: string;
  readonly continuePrompt?: string;
  readonly updatedToolInput?: Readonly<Record<string, unknown>>;
  readonly additionalContext: readonly string[];
  readonly records: readonly HookExecutionRecord[];
  readonly errors: readonly string[];
}

export class HooksConfigError extends Error {
  public readonly sourcePath?: string;

  public constructor(message: string, sourcePath?: string) {
    super(sourcePath ? `[${sourcePath}] ${message}` : message);
    this.name = "HooksConfigError";
    this.sourcePath = sourcePath;
  }
}

const DEFAULT_HOOK_TIMEOUT_MS = 5_000;
const VALID_DECISIONS = new Set<HookDecision>(["allow", "deny", "block", "continue", "stop"]);

function isRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function validateCommandHandler(raw: unknown, context: string, sourcePath?: string): CommandHookHandler {
  if (!isRecord(raw)) {
    throw new HooksConfigError(`${context} must be an object.`, sourcePath);
  }
  const typeVal = raw["type"];
  if (typeVal !== "command") {
    throw new HooksConfigError(`${context}.type must be "command".`, sourcePath);
  }
  const command = raw["command"];
  if (typeof command !== "string" || command.trim().length === 0) {
    throw new HooksConfigError(`${context}.command must be a non-empty string.`, sourcePath);
  }

  let args: string[] | undefined;
  if (raw["args"] !== undefined) {
    if (!Array.isArray(raw["args"]) || !raw["args"].every((a) => typeof a === "string")) {
      throw new HooksConfigError(`${context}.args must be an array of strings.`, sourcePath);
    }
    args = raw["args"];
  }

  let timeoutMs: number | undefined;
  if (raw["timeoutMs"] !== undefined) {
    if (
      typeof raw["timeoutMs"] !== "number" ||
      !Number.isFinite(raw["timeoutMs"]) ||
      raw["timeoutMs"] <= 0
    ) {
      throw new HooksConfigError(`${context}.timeoutMs must be a positive number.`, sourcePath);
    }
    timeoutMs = raw["timeoutMs"];
  }

  let failMode: HookFailurePolicy | undefined;
  if (raw["failMode"] !== undefined) {
    if (raw["failMode"] !== "fail-open" && raw["failMode"] !== "fail-closed") {
      throw new HooksConfigError(
        `${context}.failMode must be "fail-open" or "fail-closed".`,
        sourcePath,
      );
    }
    failMode = raw["failMode"];
  }

  let env: Record<string, string> | undefined;
  if (raw["env"] !== undefined) {
    if (!isRecord(raw["env"])) {
      throw new HooksConfigError(`${context}.env must be a string record.`, sourcePath);
    }
    env = {};
    for (const [k, v] of Object.entries(raw["env"])) {
      if (typeof v !== "string") {
        throw new HooksConfigError(`${context}.env.${k} must be a string.`, sourcePath);
      }
      env[k] = v;
    }
  }

  return {
    type: "command",
    command,
    ...(args !== undefined ? { args } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(failMode !== undefined ? { failMode } : {}),
    ...(env !== undefined ? { env } : {}),
  };
}

function validateFlatHandlers(
  raw: unknown,
  eventName: HookEventName,
  sourcePath?: string,
): readonly CommandHookHandler[] {
  if (!Array.isArray(raw)) {
    throw new HooksConfigError(`Event '${eventName}' must be an array of hook handlers.`, sourcePath);
  }
  const flattened: CommandHookHandler[] = [];
  raw.forEach((item, idx) => {
    const ctx = `${eventName}[${idx}]`;
    if (isRecord(item) && "hooks" in item) {
      if (!Array.isArray(item["hooks"])) {
        throw new HooksConfigError(`${ctx}.hooks must be an array of handlers.`, sourcePath);
      }
      item["hooks"].forEach((h, hIdx) => {
        flattened.push(validateCommandHandler(h, `${ctx}.hooks[${hIdx}]`, sourcePath));
      });
    } else {
      flattened.push(validateCommandHandler(item, ctx, sourcePath));
    }
  });
  return flattened;
}

function validateMatchedEntries(
  raw: unknown,
  eventName: "PreToolUse" | "PostToolUse",
  sourcePath?: string,
): readonly (MatchedHookGroup | CommandHookHandler)[] {
  if (!Array.isArray(raw)) {
    throw new HooksConfigError(`Event '${eventName}' must be an array.`, sourcePath);
  }

  return raw.map((item, idx) => {
    const ctx = `${eventName}[${idx}]`;
    if (!isRecord(item)) {
      throw new HooksConfigError(`${ctx} must be an object.`, sourcePath);
    }

    if ("hooks" in item) {
      let matcher: string | undefined;
      if (item["matcher"] !== undefined) {
        if (typeof item["matcher"] !== "string" || item["matcher"].length === 0) {
          throw new HooksConfigError(`${ctx}.matcher must be a non-empty regex string.`, sourcePath);
        }
        try {
          new RegExp(item["matcher"]);
        } catch (err) {
          throw new HooksConfigError(
            `${ctx}.matcher has invalid RegExp '${item["matcher"]}': ${err instanceof Error ? err.message : String(err)}`,
            sourcePath,
          );
        }
        matcher = item["matcher"];
      }
      if (!Array.isArray(item["hooks"])) {
        throw new HooksConfigError(`${ctx}.hooks must be an array of handlers.`, sourcePath);
      }
      const hooks = item["hooks"].map((h, hIdx) =>
        validateCommandHandler(h, `${ctx}.hooks[${hIdx}]`, sourcePath),
      );
      return {
        ...(matcher !== undefined ? { matcher } : {}),
        hooks,
      };
    }

    return validateCommandHandler(item, ctx, sourcePath);
  });
}

/**
 * Parse and strictly validate a `hooks.json` document.
 */
export function parseHooksConfig(rawInput: string | unknown, sourcePath?: string): HooksConfigDocument {
  let parsed: unknown;
  if (typeof rawInput === "string") {
    try {
      parsed = JSON.parse(rawInput) as unknown;
    } catch (err) {
      throw new HooksConfigError(
        `Invalid hooks.json JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
        sourcePath,
      );
    }
  } else {
    parsed = rawInput;
  }

  if (!isRecord(parsed)) {
    throw new HooksConfigError("hooks.json root must be a JSON object.", sourcePath);
  }

  // Support optional wrapper `{ hooks: { ... } }` as well as direct top-level events
  const root =
    isRecord(parsed["hooks"]) && Object.keys(parsed).every((k) => k === "hooks" || k === "schemaVersion")
      ? parsed["hooks"]
      : parsed;

  const allowedEvents = new Set<string>(HOOK_EVENT_NAMES);
  for (const key of Object.keys(root)) {
    if (!allowedEvents.has(key)) {
      throw new HooksConfigError(
        `Unknown hook event '${key}'. Allowed events: ${HOOK_EVENT_NAMES.join(", ")}.`,
        sourcePath,
      );
    }
  }

  return {
    ...(root["SessionStart"] !== undefined
      ? { SessionStart: validateFlatHandlers(root["SessionStart"], "SessionStart", sourcePath) }
      : {}),
    ...(root["UserPromptSubmit"] !== undefined
      ? {
          UserPromptSubmit: validateFlatHandlers(
            root["UserPromptSubmit"],
            "UserPromptSubmit",
            sourcePath,
          ),
        }
      : {}),
    ...(root["PreToolUse"] !== undefined
      ? { PreToolUse: validateMatchedEntries(root["PreToolUse"], "PreToolUse", sourcePath) }
      : {}),
    ...(root["PostToolUse"] !== undefined
      ? { PostToolUse: validateMatchedEntries(root["PostToolUse"], "PostToolUse", sourcePath) }
      : {}),
    ...(root["PreInvocation"] !== undefined
      ? { PreInvocation: validateFlatHandlers(root["PreInvocation"], "PreInvocation", sourcePath) }
      : {}),
    ...(root["PostInvocation"] !== undefined
      ? { PostInvocation: validateFlatHandlers(root["PostInvocation"], "PostInvocation", sourcePath) }
      : {}),
    ...(root["PreCompact"] !== undefined
      ? { PreCompact: validateFlatHandlers(root["PreCompact"], "PreCompact", sourcePath) }
      : {}),
    ...(root["PostCompact"] !== undefined
      ? { PostCompact: validateFlatHandlers(root["PostCompact"], "PostCompact", sourcePath) }
      : {}),
    ...(root["SubagentStart"] !== undefined
      ? {
          SubagentStart: validateFlatHandlers(root["SubagentStart"], "SubagentStart", sourcePath),
        }
      : {}),
    ...(root["SubagentStop"] !== undefined
      ? { SubagentStop: validateFlatHandlers(root["SubagentStop"], "SubagentStop", sourcePath) }
      : {}),
    ...(root["Stop"] !== undefined
      ? { Stop: validateFlatHandlers(root["Stop"], "Stop", sourcePath) }
      : {}),
  };
}

/**
 * Read and parse a `hooks.json` file from disk.
 */
export function loadHooksConfigFile(filePath: string): HooksConfigDocument {
  const raw = fs.readFileSync(filePath, "utf8");
  return parseHooksConfig(raw, filePath);
}

/**
 * Resolve effective failure policy:
 * - Policy and security `PreToolUse` hooks ALWAYS default to `fail-closed`
 *   (and cannot be silently weakened unless explicitly configured for non-PreToolUse).
 * - User and workspace hooks default to `fail-open`.
 */
export function resolveHookFailMode(
  trustLevel: HookTrustLevel,
  event: HookEventName,
  explicitFailMode?: HookFailurePolicy,
): HookFailurePolicy {
  if (event === "PreToolUse" && (trustLevel === "policy" || trustLevel === "security")) {
    return "fail-closed";
  }
  if (explicitFailMode) {
    return explicitFailMode;
  }
  if (trustLevel === "policy" || trustLevel === "security") {
    return "fail-closed";
  }
  return "fail-open";
}

function parseHookStdoutJson(stdout: string): {
  ok: true;
  response: HookStdoutResponse;
} | {
  ok: false;
  error: string;
} {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    return { ok: true, response: {} };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch (err) {
    return {
      ok: false,
      error: `Hook stdout is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: "Hook stdout JSON must be an object." };
  }

  let decision: HookDecision | undefined;
  if (parsed["decision"] !== undefined) {
    if (
      typeof parsed["decision"] !== "string" ||
      !VALID_DECISIONS.has(parsed["decision"] as HookDecision)
    ) {
      return {
        ok: false,
        error: `Invalid hook decision ${JSON.stringify(parsed["decision"])}.`,
      };
    }
    decision = parsed["decision"] as HookDecision;
  }

  if (parsed["reason"] !== undefined && typeof parsed["reason"] !== "string") {
    return { ok: false, error: "Hook stdout 'reason' must be a string." };
  }
  if (
    parsed["additionalContext"] !== undefined &&
    typeof parsed["additionalContext"] !== "string"
  ) {
    return { ok: false, error: "Hook stdout 'additionalContext' must be a string." };
  }
  if (parsed["continuePrompt"] !== undefined && typeof parsed["continuePrompt"] !== "string") {
    return { ok: false, error: "Hook stdout 'continuePrompt' must be a string." };
  }
  if (parsed["suppressOutput"] !== undefined && typeof parsed["suppressOutput"] !== "boolean") {
    return { ok: false, error: "Hook stdout 'suppressOutput' must be a boolean." };
  }
  if (parsed["updatedToolInput"] !== undefined && !isRecord(parsed["updatedToolInput"])) {
    return { ok: false, error: "Hook stdout 'updatedToolInput' must be an object." };
  }

  return {
    ok: true,
    response: {
      ...(decision !== undefined ? { decision } : {}),
      ...(typeof parsed["reason"] === "string" ? { reason: parsed["reason"] } : {}),
      ...(typeof parsed["additionalContext"] === "string"
        ? { additionalContext: parsed["additionalContext"] }
        : {}),
      ...(isRecord(parsed["updatedToolInput"])
        ? { updatedToolInput: parsed["updatedToolInput"] }
        : {}),
      ...(typeof parsed["continuePrompt"] === "string"
        ? { continuePrompt: parsed["continuePrompt"] }
        : {}),
      ...(typeof parsed["suppressOutput"] === "boolean"
        ? { suppressOutput: parsed["suppressOutput"] }
        : {}),
    },
  };
}

interface RawCommandRunResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly spawnError?: string;
  readonly durationMs: number;
}

function executeCommandHook(
  handler: CommandHookHandler,
  payload: HookStdinPayload,
  pluginRoot: string,
  pluginData: string,
): Promise<RawCommandRunResult> {
  const timeoutMs = handler.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PLUGIN_ROOT: path.resolve(pluginRoot),
      PLUGIN_DATA: path.resolve(pluginData),
      ZENSHI_HOOK_EVENT: payload.event,
      ...(handler.env ?? {}),
    };

    const useArgs = handler.args !== undefined;
    const child = useArgs
      ? spawn(handler.command, [...handler.args], {
          cwd: payload.cwd,
          env: childEnv,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        })
      : spawn(handler.command, {
          cwd: payload.cwd,
          env: childEnv,
          shell: true,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const finish = (result: Omit<RawCommandRunResult, "durationMs">): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ...result,
        durationMs: Date.now() - startedAt,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // Process already exited.
      }
      // Guarantee settlement if the child ignores termination briefly.
      const forceTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore.
        }
        finish({
          exitCode: null,
          stdout,
          stderr,
          timedOut: true,
          spawnError: `Hook timed out after ${timeoutMs}ms.`,
        });
      }, 250);
      forceTimer.unref();
    }, timeoutMs);
    timer.unref();

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      finish({
        exitCode: null,
        stdout,
        stderr,
        timedOut,
        spawnError: err.message,
      });
    });

    child.on("close", (code) => {
      finish({
        exitCode: code,
        stdout,
        stderr,
        timedOut,
        ...(timedOut ? { spawnError: `Hook timed out after ${timeoutMs}ms.` } : {}),
      });
    });

    child.stdin.on("error", () => {
      // Ignore EPIPE when a hook exits before draining stdin.
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

function collectHandlersForEvent(
  config: HooksConfigDocument,
  event: HookEventName,
  toolName?: string,
): { matched: readonly CommandHookHandler[]; skippedCount: number } {
  if (event === "PreToolUse" || event === "PostToolUse") {
    const entries = config[event] ?? [];
    const matched: CommandHookHandler[] = [];
    let skippedCount = 0;

    for (const entry of entries) {
      if ("hooks" in entry) {
        if (entry.matcher) {
          const re = new RegExp(entry.matcher);
          if (!toolName || !re.test(toolName)) {
            skippedCount += entry.hooks.length;
            continue;
          }
        }
        matched.push(...entry.hooks);
      } else {
        matched.push(entry);
      }
    }
    return { matched, skippedCount };
  }

  const list = config[event] ?? [];
  return { matched: list, skippedCount: 0 };
}

/**
 * Runtime dispatcher for Zenshi lifecycle hooks (`hooks.json`).
 * Enforces regex tool-name matching, camelCase stdin/stdout JSON contract,
 * `PLUGIN_ROOT`/`PLUGIN_DATA` injection, timeouts, and strict fail-open vs
 * fail-closed security semantics.
 */
export class HookRunner {
  private readonly sources: HookSourceRegistration[] = [];

  public registerSource(source: HookSourceRegistration): void {
    this.sources.push(source);
  }

  public unregisterSource(sourceId: string): boolean {
    const idx = this.sources.findIndex((s) => s.id === sourceId);
    if (idx === -1) return false;
    this.sources.splice(idx, 1);
    return true;
  }

  public listSources(): readonly HookSourceRegistration[] {
    return this.sources;
  }

  /**
   * Dispatch a lifecycle event to all registered hook sources in registration order.
   */
  public async dispatch(payload: HookStdinPayload): Promise<HookDispatchResult> {
    const records: HookExecutionRecord[] = [];
    const additionalContext: string[] = [];
    const errors: string[] = [];

    let currentToolInput = payload.toolInput;
    let shouldContinue = false;
    let continuePrompt: string | undefined;
    let continueReason: string | undefined;

    for (const source of this.sources) {
      const { matched } = collectHandlersForEvent(source.config, payload.event, payload.toolName);
      for (const handler of matched) {
        const effectiveFailMode = resolveHookFailMode(
          source.trustLevel,
          payload.event,
          handler.failMode,
        );
        const effectivePayload: HookStdinPayload =
          currentToolInput !== undefined ? { ...payload, toolInput: currentToolInput } : payload;

        const run = await executeCommandHook(
          handler,
          effectivePayload,
          source.pluginRoot,
          source.pluginData,
        );

        let errorMessage: string | undefined;
        let parsedResponse: HookStdoutResponse | undefined;

        if (run.spawnError) {
          errorMessage = run.spawnError;
        } else if (run.timedOut) {
          errorMessage = `Hook timed out after ${handler.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS}ms.`;
        } else if (run.exitCode !== 0) {
          errorMessage = `Hook exited with non-zero code ${String(run.exitCode)}${run.stderr.trim() ? `: ${run.stderr.trim()}` : ""}`;
        } else {
          const parsed = parseHookStdoutJson(run.stdout);
          if (!parsed.ok) {
            errorMessage = parsed.error;
          } else {
            parsedResponse = parsed.response;
          }
        }

        const record: HookExecutionRecord = {
          sourceId: source.id,
          trustLevel: source.trustLevel,
          effectiveFailMode,
          event: payload.event,
          command: handler.command,
          matched: true,
          durationMs: run.durationMs,
          exitCode: run.exitCode,
          timedOut: run.timedOut,
          ...(parsedResponse !== undefined ? { response: parsedResponse } : {}),
          ...(run.stderr.length > 0 ? { stderr: run.stderr } : {}),
          ...(errorMessage !== undefined ? { error: errorMessage } : {}),
        };
        records.push(record);

        if (errorMessage !== undefined) {
          errors.push(`[${source.id}] ${errorMessage}`);
          if (effectiveFailMode === "fail-closed") {
            return {
              event: payload.event,
              allowed: false,
              shouldContinue: false,
              decision: "deny",
              reason: `Fail-closed hook '${source.id}' failed: ${errorMessage}`,
              ...(currentToolInput !== undefined ? { updatedToolInput: currentToolInput } : {}),
              additionalContext,
              records,
              errors,
            };
          }
          // fail-open: record error and continue to next hook
          continue;
        }

        if (parsedResponse) {
          if (parsedResponse.additionalContext) {
            additionalContext.push(parsedResponse.additionalContext);
          }

          if (payload.event === "PreToolUse") {
            if (parsedResponse.updatedToolInput) {
              currentToolInput = parsedResponse.updatedToolInput;
            }
            if (parsedResponse.decision === "deny" || parsedResponse.decision === "block") {
              return {
                event: payload.event,
                allowed: false,
                shouldContinue: false,
                decision: parsedResponse.decision,
                reason:
                  parsedResponse.reason ??
                  `Blocked by PreToolUse hook '${source.id}'.`,
                ...(currentToolInput !== undefined ? { updatedToolInput: currentToolInput } : {}),
                additionalContext,
                records,
                errors,
              };
            }
          }

          if (
            (payload.event === "PreCompact" ||
              payload.event === "UserPromptSubmit" ||
              payload.event === "PreInvocation") &&
            (parsedResponse.decision === "deny" || parsedResponse.decision === "block")
          ) {
            return {
              event: payload.event,
              allowed: false,
              shouldContinue: false,
              decision: parsedResponse.decision,
              reason:
                parsedResponse.reason ??
                `Blocked by ${payload.event} hook '${source.id}'.`,
              additionalContext,
              records,
              errors,
            };
          }

          if (payload.event === "Stop" && parsedResponse.decision === "continue") {
            shouldContinue = true;
            if (parsedResponse.continuePrompt) {
              continuePrompt = parsedResponse.continuePrompt;
            }
            if (parsedResponse.reason) {
              continueReason = parsedResponse.reason;
            }
          }
        }
      }
    }

    if (payload.event === "Stop") {
      return {
        event: payload.event,
        allowed: true,
        shouldContinue,
        decision: shouldContinue ? "continue" : "stop",
        ...(continueReason !== undefined ? { reason: continueReason } : {}),
        ...(continuePrompt !== undefined ? { continuePrompt } : {}),
        additionalContext,
        records,
        errors,
      };
    }

    return {
      event: payload.event,
      allowed: true,
      shouldContinue: false,
      decision: "allow",
      ...(currentToolInput !== undefined ? { updatedToolInput: currentToolInput } : {}),
      additionalContext,
      records,
      errors,
    };
  }
}
