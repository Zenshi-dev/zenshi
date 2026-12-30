import crypto from "node:crypto";
import { CORE_TOOL_SCHEMAS, type ToolSchema } from "./tools/index.js";

/**
 * Hard ceiling (in estimated tokens) for the base system prompt plus all 4
 * core primitive tool schemas combined.
 */
export const BASE_PROMPT_TOKEN_LIMIT = 1000;

/**
 * Cache control breakpoint hint attached to the byte-identical prompt prefix
 * so provider KV Prompt Caching hits deterministically on every turn.
 */
export interface PrefixCacheControl {
  readonly type: "ephemeral";
}

/**
 * Ultra-lean, byte-stable base system prompt for Zenshi.
 *
 * Invariant: MUST NEVER embed timestamps, random UUIDs, turn counters, or any
 * dynamic per-turn state so the prefix remains byte-identical across turns.
 */
export const BASE_SYSTEM_PROMPT = [
  "You are Zenshi, a fast, precise coding agent operating in the user's repository.",
  "Tools: read, write, edit, bash.",
  "Rules:",
  "- Inspect files with read before modifying them.",
  "- Prefer minimal targeted edit calls over rewriting whole files with write.",
  "- Run build, typecheck, and tests via bash to verify changes before reporting completion.",
  "- Report exact file paths, line numbers, and concrete command results without guessing.",
  "- Keep responses direct and concise.",
].join("\n");

/**
 * Deterministic local token estimator (calibrated conservatively for code,
 * ASCII prose, and CJK text with zero startup dependencies).
 */
export function estimatePromptTokens(text: string): number {
  if (text.length === 0) return 0;
  let cjkChars = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkChars += 1;
    }
  }
  const nonCjk = text.length - cjkChars;
  return Math.ceil(nonCjk / 3.6 + cjkChars * 1.5);
}

/**
 * Detailed budget breakdown returned by {@link measureBasePromptBudget}.
 */
export interface BasePromptBudgetReport {
  readonly systemPromptTokens: number;
  readonly toolSchemasTokens: number;
  readonly totalTokens: number;
  readonly limitTokens: number;
  readonly toolCount: number;
  readonly toolNames: readonly string[];
  readonly withinBudget: boolean;
  readonly systemPromptBytes: number;
  readonly toolSchemasBytes: number;
}

/**
 * Measure the exact token & byte footprint of {@link BASE_SYSTEM_PROMPT}
 * combined with all 4 {@link CORE_TOOL_SCHEMAS}.
 */
export function measureBasePromptBudget(): BasePromptBudgetReport {
  const serializedTools = JSON.stringify(CORE_TOOL_SCHEMAS);
  const systemPromptTokens = estimatePromptTokens(BASE_SYSTEM_PROMPT);
  const toolSchemasTokens = estimatePromptTokens(serializedTools);
  const totalTokens = systemPromptTokens + toolSchemasTokens;

  return {
    systemPromptTokens,
    toolSchemasTokens,
    totalTokens,
    limitTokens: BASE_PROMPT_TOKEN_LIMIT,
    toolCount: CORE_TOOL_SCHEMAS.length,
    toolNames: CORE_TOOL_SCHEMAS.map((t) => t.name),
    withinBudget: totalTokens < BASE_PROMPT_TOKEN_LIMIT,
    systemPromptBytes: Buffer.byteLength(BASE_SYSTEM_PROMPT, "utf8"),
    toolSchemasBytes: Buffer.byteLength(serializedTools, "utf8"),
  };
}

/**
 * Options for constructing a deterministic, prefix-stable system prompt.
 * Only static session-invariant fields belong here; dynamic per-turn context
 * must be appended to the conversation tail, never mutated inside the prefix.
 */
export interface StablePrefixOptions {
  /** Override base prompt text (defaults to {@link BASE_SYSTEM_PROMPT}). */
  readonly basePrompt?: string;
  /** Static repository working directory (constant for the session). */
  readonly cwd?: string;
  /** Static host OS platform string (constant for the session). */
  readonly platform?: string;
  /** Optional static project instructions loaded once at session start. */
  readonly staticInstructions?: string;
  /** Active tool schemas (defaults to the 4 {@link CORE_TOOL_SCHEMAS}). */
  readonly tools?: readonly ToolSchema[];
}

/**
 * Frozen, byte-identical prompt prefix object with SHA-256 fingerprint and
 * explicit KV cache breakpoint marker.
 */
export interface StablePromptPrefix {
  /** Byte-stable system prompt text. */
  readonly systemPrompt: string;
  /** Explicit cache breakpoint marker for provider prompt caching. */
  readonly cacheControl: PrefixCacheControl;
  /** Canonical serialized representation of systemPrompt + tools for byte equality checks. */
  readonly canonicalBytes: Buffer;
  /** SHA-256 hex digest of {@link canonicalBytes}. */
  readonly prefixHash: string;
  /** Estimated token count of the combined prefix + active tools. */
  readonly estimatedTokens: number;
}

/**
 * Build a deterministic, byte-identical prompt prefix for KV Prompt Caching.
 * Calling this repeatedly with the same session-invariant inputs yields exact
 * byte-for-byte identity across every turn.
 */
export function buildStablePromptPrefix(options: StablePrefixOptions = {}): StablePromptPrefix {
  const base = options.basePrompt ?? BASE_SYSTEM_PROMPT;
  const sections: string[] = [base];

  if (options.cwd || options.platform) {
    const envParts: string[] = [];
    if (options.cwd) envParts.push(`cwd=${options.cwd}`);
    if (options.platform) envParts.push(`platform=${options.platform}`);
    sections.push(`Environment: ${envParts.join(", ")}`);
  }

  if (options.staticInstructions && options.staticInstructions.trim().length > 0) {
    sections.push(options.staticInstructions.trim());
  }

  const systemPrompt = sections.join("\n\n");
  const tools = options.tools ?? CORE_TOOL_SCHEMAS;
  const serializedTools = JSON.stringify(tools);
  const canonicalText = `${systemPrompt}\n---\n${serializedTools}`;
  const canonicalBytes = Buffer.from(canonicalText, "utf8");
  const prefixHash = crypto.createHash("sha256").update(canonicalBytes).digest("hex");
  const estimatedTokens =
    estimatePromptTokens(systemPrompt) + estimatePromptTokens(serializedTools);

  return {
    systemPrompt,
    cacheControl: { type: "ephemeral" },
    canonicalBytes,
    prefixHash,
    estimatedTokens,
  };
}
