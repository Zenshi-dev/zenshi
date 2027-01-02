import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { GenerationRequest, SmartRouter } from "@zenshi/ai";
import { readTool, type CoreTool, type StreamGeneratorFn } from "@zenshi/core";
import { buildSessionContext, type SessionStore } from "@zenshi/session";

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// PII & Secret Redaction for Multi-Model Advisory Traces (`/moa` / `/boost`)
// ---------------------------------------------------------------------------

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const DELIMITED_PHONE_RE =
  /(?<![\w.+-])(?:\+?1[ .-])?(?:\(\d{3}\)[ .-]?|\d{3}[.-])\d{3}[.-]\d{4}(?![\w-])/g;
const API_KEY_RE = /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{24,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g;

export function redactAdvisoryText(input: string): string {
  return input
    .replace(API_KEY_RE, "[redacted-key]")
    .replace(EMAIL_RE, "[redacted-email]")
    .replace(DELIMITED_PHONE_RE, "[redacted-phone]");
}

const MOA_ADVISOR_SYSTEM_PROMPT = [
  "You are a reference advisor in a Mixture-of-Agents (MoA) consultation panel.",
  "You are NOT the acting agent and you have NO tools. Never emit tool calls or pretend you executed commands.",
  "Analyze the user's objective and current session context from first principles:",
  "1. Propose the cleanest architectural approach and concrete execution sequence.",
  "2. Surface subtle edge cases, race conditions, security pitfalls, and verification checks.",
  "Respond concisely in direct technical prose with zero preamble or disclaimers.",
].join("\n");

export interface MoaAdvisorResult {
  readonly label: string;
  readonly advice: string;
  readonly durationMs: number;
}

/**
 * Fan out a prompt across multiple reference models/perspectives in parallel
 * (`enablePromptCache: false` so advisor calls never evict the main KV cache),
 * redact PII/keys, and synthesize an advisory brief for the acting aggregator model.
 */
export async function runMoaAdvisoryFanout(options: {
  readonly prompt: string;
  readonly session: SessionStore;
  readonly router?: SmartRouter;
  readonly fallbackModel: string;
  readonly streamFn: StreamGeneratorFn;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly advisors: readonly MoaAdvisorResult[];
  readonly augmentedPrompt: string;
}> {
  const ctx = buildSessionContext(options.session);
  const recentSummary = ctx.messages
    .slice(-6)
    .map((m) => {
      const txt = m.content
        .filter((p) => p.type === "text")
        .map((p) => (p as { type: "text"; text: string }).text)
        .join("\n")
        .slice(0, 1200);
      return txt ? `[${m.role}]: ${redactAdvisoryText(txt)}` : "";
    })
    .filter(Boolean)
    .join("\n\n");

  const router = options.router;
  const enabledEndpoints = router
    ? router.listEndpoints().filter((ep) => router.pool.isRoutable(ep.id))
    : [];

  const slots: Array<{ readonly label: string; readonly model: string; readonly lens: string }> =
    enabledEndpoints.length >= 2
      ? enabledEndpoints.slice(0, 3).map((ep) => ({
          label: `${ep.dialect}:${ep.model}`,
          model: ep.id,
          lens: "Independent full-stack architectural & verification analysis",
        }))
      : [
          {
            label: `${options.fallbackModel}#architect`,
            model: options.fallbackModel,
            lens: "First-principles architecture, invariants, and minimal-complexity design",
          },
          {
            label: `${options.fallbackModel}#critic`,
            model: options.fallbackModel,
            lens: "Adversarial bug hunter: race conditions, boundary failures, security, and test proofs",
          },
        ];

  const advisors = await Promise.all(
    slots.map(async (slot): Promise<MoaAdvisorResult> => {
      const started = Date.now();
      const userBlock = [
        `Analytical Lens: ${slot.lens}`,
        recentSummary ? `\nRecent Session Context:\n${recentSummary}` : "",
        `\nTarget Task:\n${redactAdvisoryText(options.prompt)}`,
      ]
        .filter(Boolean)
        .join("\n");

      const req: GenerationRequest = {
        model: slot.model,
        system: MOA_ADVISOR_SYSTEM_PROMPT,
        messages: [{ role: "user", content: [{ type: "text", text: userBlock }] }],
        maxOutputTokens: 4096,
        reasoningEffort: "low",
        enablePromptCache: false,
      };

      try {
        let out = "";
        for await (const ev of options.streamFn(
          req,
          options.signal ? { signal: options.signal } : undefined,
        )) {
          if (ev.type === "text_delta") out += ev.text;
        }
        return {
          label: slot.label,
          advice: redactAdvisoryText(out.trim()) || "(no advisory text returned)",
          durationMs: Date.now() - started,
        };
      } catch (err) {
        return {
          label: slot.label,
          advice: `(advisor unavailable: ${err instanceof Error ? err.message : String(err)})`,
          durationMs: Date.now() - started,
        };
      }
    }),
  );

  const validAdvisors = advisors.filter((a) => !a.advice.startsWith("(advisor unavailable"));
  if (validAdvisors.length === 0) {
    return { advisors, augmentedPrompt: options.prompt };
  }

  const panelText = validAdvisors
    .map((a, idx) => `### Advisor ${idx + 1} (${a.label}, ${a.durationMs}ms)\n${a.advice}`)
    .join("\n\n");

  const augmentedPrompt = [
    options.prompt,
    "",
    "---",
    "[Mixture-of-Agents Reference Panel Guidance — evaluate critically and verify against real files/tools before acting]",
    panelText,
  ].join("\n");

  return { advisors, augmentedPrompt };
}

// ---------------------------------------------------------------------------
// `/btw <question>` — Ephemeral Side-Question (Zero Session Mutation, Safe Mid-Turn)
// ---------------------------------------------------------------------------

export async function runEphemeralSideQuestion(options: {
  readonly question: string;
  readonly session: SessionStore;
  readonly cwd: string;
  readonly model: string;
  readonly streamFn: StreamGeneratorFn;
  readonly signal?: AbortSignal;
}): Promise<string> {
  const ctx = buildSessionContext(options.session);
  const historyDigest = ctx.messages
    .slice(-10)
    .map((m) => {
      const txt = m.content
        .filter((p) => p.type === "text")
        .map((p) => (p as { type: "text"; text: string }).text)
        .join("\n")
        .slice(0, 1500);
      return txt ? `[${m.role}]: ${txt}` : "";
    })
    .filter(Boolean)
    .join("\n\n");

  const req: GenerationRequest = {
    model: options.model,
    system: `You are answering a quick ephemeral side-question (/btw) about an active coding session in ${options.cwd}. Answer concisely and accurately based on the conversation snapshot without mutating state.`,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: historyDigest
              ? `Conversation Snapshot:\n${historyDigest}\n\nSide Question:\n${options.question}`
              : options.question,
          },
        ],
      },
    ],
    maxOutputTokens: 4096,
    reasoningEffort: "low",
    enablePromptCache: false,
  };

  let answer = "";
  for await (const ev of options.streamFn(
    req,
    options.signal ? { signal: options.signal } : undefined,
  )) {
    if (ev.type === "text_delta") answer += ev.text;
    else if (ev.type === "error") {
      throw new Error(ev.error.message);
    }
  }
  return answer.trim() || "(empty response)";
}

// ---------------------------------------------------------------------------
// `/review`, `/init`, `/refine` Prompt Builders
// ---------------------------------------------------------------------------

export async function buildCodeReviewPrompt(cwd: string, focusArgs: string): Promise<string> {
  let statusOut = "";
  let diffOut = "";
  try {
    const st = await execFileAsync("git", ["status", "--short"], { cwd, timeout: 6_000 });
    statusOut = st.stdout.trim();
    const df = await execFileAsync("git", ["diff", "HEAD"], {
      cwd,
      timeout: 8_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    diffOut = df.stdout.trim().slice(0, 24_000);
  } catch {
    // Non-git workspace or git unavailable
  }

  return [
    "[Independent Code Review Mode (/review)]",
    focusArgs ? `Review Focus: ${focusArgs}` : "Perform a rigorous first-principles review of recent workspace changes.",
    statusOut ? `\nGit Status:\n\`\`\`\n${statusOut}\n\`\`\`` : "",
    diffOut ? `\nGit Diff (HEAD, bounded):\n\`\`\`diff\n${diffOut}\n\`\`\`` : "",
    "",
    "Spawn an isolated read-only `verifier` or `explore` subagent (or inspect files directly in read-only fashion) to identify:",
    "1. Concrete bugs, edge-case regressions, race conditions, or resource leaks",
    "2. Type-safety, security, or boundary violations",
    "3. Missing or weak verification tests",
    "Cite exact file paths and line numbers. Do NOT modify files unless asked.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildRepoInitPrompt(cwd: string, notes: string): string {
  const entries = fs.existsSync(cwd)
    ? fs
        .readdirSync(cwd)
        .filter((n) => n !== "node_modules" && n !== ".git")
        .slice(0, 40)
    : [];
  const hasAgentsMd = fs.existsSync(path.join(cwd, "AGENTS.md"));

  return [
    `[Repository Onboarding & AGENTS.md Synthesis (/init)]`,
    `Workspace: ${cwd}`,
    `Top-level entries: ${entries.join(", ") || "(empty)"}`,
    `Existing AGENTS.md present: ${hasAgentsMd ? "yes (update/refine preserving accurate rules)" : "no (create new AGENTS.md)"}`,
    notes ? `User notes: ${notes}` : "",
    "",
    "Inspect key manifests (package.json, tsconfig.json, Cargo.toml, pyproject.toml, Makefile, CI workflows) and directory architecture, then write a concise, high-signal `AGENTS.md` covering:",
    "1. Exact build, typecheck, lint, and test commands",
    "2. Module/package boundaries and architectural invariants",
    "3. Coding conventions and non-obvious gotchas",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildRefineSessionPrompt(focus: string): string {
  return [
    "[Session Reflection & Self-Improvement (/refine)]",
    focus ? `Focus: ${focus}` : "Review the technical work, root-cause fixes, and workflow discoveries in this session.",
    "1. Persist durable workspace conventions or non-obvious pitfalls into project memory via the `memory` tool (`action: 'add'`, `target: 'project'`).",
    "2. If a reusable multi-step procedure was solved, encapsulate or patch a reusable skill via `skill_manage` (`description <= 140 chars`).",
    "3. Report concisely what lessons or skills were saved.",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// `/loop` — Recurring Session-Bound Proactive Loop Manager
// ---------------------------------------------------------------------------

export interface LoopStatusSnapshot {
  readonly active: boolean;
  readonly intervalMs: number;
  readonly prompt: string;
  readonly ticksFired: number;
  readonly maxTicks?: number;
}

export function parseIntervalToMs(token: string): number | null {
  const m = /^(\d+)\s*(s|sec|m|min|h|hr)$/i.exec(token.trim());
  if (!m) return null;
  const val = Number.parseInt(m[1]!, 10);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = m[2]!.toLowerCase();
  if (unit.startsWith("s")) return Math.max(2_000, val * 1_000);
  if (unit.startsWith("m")) return val * 60_000;
  return val * 3_600_000;
}

export class SessionProactiveLoopManager {
  private timer: ReturnType<typeof setInterval> | null = null;
  private intervalMs = 0;
  private promptText = "";
  private ticksFired = 0;
  private maxTicks?: number;
  private paused = false;
  private readonly isBusy: () => boolean;
  private readonly onFirePrompt: (prompt: string) => void;

  constructor(opts: {
    readonly isBusy: () => boolean;
    readonly onFirePrompt: (prompt: string) => void;
  }) {
    this.isBusy = opts.isBusy;
    this.onFirePrompt = opts.onFirePrompt;
  }

  getSnapshot(): LoopStatusSnapshot {
    return {
      active: this.timer !== null && !this.paused,
      intervalMs: this.intervalMs,
      prompt: this.promptText,
      ticksFired: this.ticksFired,
      ...(this.maxTicks !== undefined ? { maxTicks: this.maxTicks } : {}),
    };
  }

  handleCommand(rawArgs: string): string {
    const trimmed = rawArgs.trim();
    if (!trimmed || trimmed === "status") {
      if (!this.timer) return "Proactive loop: inactive. Usage: `/loop <interval> <prompt>` (e.g. `/loop 5m Run tests`).";
      return `Proactive loop [${this.paused ? "PAUSED" : "ACTIVE"}]: every ${Math.round(this.intervalMs / 1000)}s -> "${this.promptText}" (ticks=${this.ticksFired}${this.maxTicks ? `/${this.maxTicks}` : ""})`;
    }
    if (trimmed === "stop" || trimmed === "clear") {
      this.stop();
      return "Stopped proactive session loop.";
    }
    if (trimmed === "pause") {
      this.paused = true;
      return "Paused proactive session loop.";
    }
    if (trimmed === "resume") {
      if (!this.timer) return "No configured loop to resume.";
      this.paused = false;
      return "Resumed proactive session loop.";
    }

    let working = trimmed;
    let maxTicks: number | undefined;
    const timesMatch = /\s+--times\s+(\d+)/i.exec(working);
    if (timesMatch) {
      maxTicks = Math.max(1, Number.parseInt(timesMatch[1]!, 10));
      working = working.replace(timesMatch[0], " ").trim();
    }

    const firstSpace = working.search(/\s/);
    if (firstSpace === -1) {
      return "Usage: `/loop <interval> <prompt> [--times N]` (example: `/loop 2m Check CI status --times 5`).";
    }
    const intervalToken = working.slice(0, firstSpace);
    const promptBody = working.slice(firstSpace).trim();
    const ms = parseIntervalToMs(intervalToken);
    if (!ms || !promptBody) {
      return "Invalid interval. Use `<N>s`, `<N>m`, or `<N>h` followed by a prompt (example: `/loop 5m Verify build`).";
    }

    this.stop();
    this.intervalMs = ms;
    this.promptText = promptBody;
    this.ticksFired = 0;
    this.paused = false;
    if (maxTicks !== undefined) this.maxTicks = maxTicks;
    else delete this.maxTicks;

    this.timer = setInterval(() => {
      if (this.paused || this.isBusy()) return;
      this.ticksFired += 1;
      const tickNo = this.ticksFired;
      if (this.maxTicks !== undefined && tickNo >= this.maxTicks) {
        const finalPrompt = `[Proactive Loop Tick ${tickNo}/${this.maxTicks}]\n${this.promptText}`;
        this.stop();
        this.onFirePrompt(finalPrompt);
        return;
      }
      this.onFirePrompt(`[Proactive Loop Tick #${tickNo}]\n${this.promptText}`);
    }, ms);
    this.timer.unref();

    return `Started proactive loop: every ${intervalToken} -> "${promptBody}"${maxTicks ? ` (max ${maxTicks} ticks)` : ""}.`;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.paused = false;
  }
}

export function buildCallableWorkflowToolMap(tools: readonly CoreTool[]): ReadonlyMap<string, CoreTool> {
  const safeReadOnlyOrWeb = new Set([
    "read",
    "glob",
    "grep",
    "web_search",
    "code_search",
    "web_fetch",
    "session_search",
    "todo_list",
    "update_steps",
    "update_focus",
    "memory",
    "list_mcp_resources",
    "read_mcp_resource",
  ]);
  const map = new Map<string, CoreTool>();
  map.set("read", readTool as unknown as CoreTool);
  for (const t of tools) {
    if (safeReadOnlyOrWeb.has(t.schema.name)) {
      map.set(t.schema.name, t);
    }
  }
  return map;
}
