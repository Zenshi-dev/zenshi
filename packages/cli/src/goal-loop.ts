import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { GenerationRequest } from "@zenshi/ai";
import {
  terminateProcessTree,
  type StopGateContext,
  type StopGateDecision,
  type StreamGeneratorFn,
} from "@zenshi/core";

export interface GoalCompletionContract {
  readonly outcome: string;
  readonly verification: string;
  readonly constraints: string;
  readonly boundaries: string;
  readonly stopWhen: string;
}

export interface GoalQualityGate {
  readonly command: string;
  retriesUsed: number;
  readonly maxRetries: number;
  lastExitCode?: number;
  lastOutputTail?: string;
}

export type GoalJudgeVerdictKind = "done" | "blocked" | "wait" | "continue";

export interface GoalJudgeVerdict {
  readonly verdict: GoalJudgeVerdictKind;
  readonly reason: string;
  readonly waitForSeconds?: number;
}

export type StandingGoalStatus = "idle" | "active" | "paused" | "done" | "blocked";

export interface StandingGoalSnapshot {
  readonly sessionId: string;
  readonly status: StandingGoalStatus;
  readonly goalText: string;
  readonly subgoals: readonly string[];
  readonly qualityGates: readonly {
    readonly command: string;
    readonly retriesUsed: number;
    readonly maxRetries: number;
    readonly lastExitCode?: number;
  }[];
  readonly contract?: GoalCompletionContract;
  readonly iterationsUsed: number;
  readonly maxIterations: number;
  readonly lastVerdict?: GoalJudgeVerdict;
  readonly updatedAt: number;
}

export interface SessionGoalManagerOptions {
  readonly sessionId: string;
  readonly cwd: string;
  readonly getModel: () => string;
  readonly streamFn: StreamGeneratorFn;
  readonly defaultMaxIterations?: number;
  readonly verifyOnStop?: boolean;
  readonly persistToDisk?: boolean;
  readonly getRunningBackgroundSummary?: () => readonly string[];
  readonly onGoalUpdate?: (snapshot: StandingGoalSnapshot) => void;
}

const NON_CODE_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".mdx",
  ".rst",
  ".txt",
  ".adoc",
  ".log",
  ".csv",
  ".tsv",
]);

const NON_CODE_FILENAMES = new Set([
  "license",
  "licence",
  "notice",
  "authors",
  "contributors",
  "changelog",
  "codeowners",
]);

const DEFAULT_MAX_GOAL_ITERATIONS = 12;
const DEFAULT_GATE_TIMEOUT_MS = 120_000;
const DEFAULT_GATE_MAX_RETRIES = 3;
const GATE_TAIL_CHARS = 2_800;
const JUDGE_SNIPPET_CHARS = 4_000;
const MAX_VERIFY_ON_STOP_NUDGES = 2;

const JUDGE_SYSTEM_PROMPT = [
  "You are a strict verification judge evaluating whether an autonomous coding agent has genuinely achieved a user's standing goal.",
  "Evaluate the goal, optional subgoals, optional completion contract, running background tasks, and the agent's latest response.",
  "Choose exactly one verdict:",
  '- "done": Every goal requirement and subgoal is satisfied AND the response includes concrete evidence (passing test/build/command output or verified file state). Never accept vague claims without evidence.',
  '- "blocked": Progress genuinely requires missing external credentials, human clarification, or hit an unachievable constraint.',
  '- "wait": Progress is strictly waiting on a listed still-running background process or delegated subagent.',
  '- "continue": Work remains or verification evidence is missing, and the agent can take the next concrete step right now.',
  'Reply ONLY with a single JSON object on one line: {"verdict":"done"|"blocked"|"wait"|"continue","reason":"<concise one-sentence reason>"}',
].join("\n");

const DRAFT_CONTRACT_SYSTEM_PROMPT = [
  "Turn the user's plain-language coding objective into a concise 5-field completion contract.",
  "Reply ONLY with a single JSON object on one line:",
  '{"outcome":"...","verification":"...","constraints":"...","boundaries":"...","stopWhen":"..."}',
].join("\n");

function isNonCodeFilePath(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(base).toLowerCase();
  if (NON_CODE_EXTENSIONS.has(ext)) return true;
  if (!ext && NON_CODE_FILENAMES.has(base)) return true;
  return false;
}

export function detectWorkspaceVerificationCommands(cwd: string): readonly string[] {
  const commands: string[] = [];
  const pkgPath = path.join(cwd, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, unknown>;
      };
      const scripts = pkg.scripts ?? {};
      for (const key of ["typecheck", "test", "build", "lint"]) {
        if (typeof scripts[key] === "string" && String(scripts[key]).trim().length > 0) {
          commands.push(`npm run ${key}`);
        }
      }
    } catch {
      // Ignore malformed package.json
    }
  }
  if (commands.length === 0) {
    if (fs.existsSync(path.join(cwd, "Cargo.toml"))) commands.push("cargo test");
    else if (fs.existsSync(path.join(cwd, "go.mod"))) commands.push("go test ./...");
    else if (
      fs.existsSync(path.join(cwd, "pyproject.toml")) ||
      fs.existsSync(path.join(cwd, "pytest.ini"))
    ) {
      commands.push("pytest");
    } else if (fs.existsSync(path.join(cwd, "tsconfig.json"))) {
      commands.push("npx tsc --noEmit");
    }
  }
  return commands;
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function runDeterministicQualityGate(
  command: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<{ readonly exitCode: number; readonly outputTail: string }> {
  return await new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let combined = "";
    const append = (chunk: Buffer | string): void => {
      combined += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (combined.length > GATE_TAIL_CHARS * 2) {
        combined = combined.slice(-GATE_TAIL_CHARS);
      }
    };

    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    let settled = false;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({
        exitCode: code,
        outputTail: combined.trim().slice(-GATE_TAIL_CHARS),
      });
    };

    const onAbort = (): void => {
      if (child.pid !== undefined) {
        void terminateProcessTree(child.pid).finally(() => finish(130));
      } else {
        finish(130);
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      combined += "\n[Quality gate timed out]";
      if (child.pid !== undefined) {
        void terminateProcessTree(child.pid).finally(() => finish(124));
      } else {
        finish(124);
      }
    }, DEFAULT_GATE_TIMEOUT_MS);
    timer.unref();

    child.on("error", (err) => {
      combined += `\n${err.message}`;
      finish(1);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}

/**
 * Persistent standing-goal supervisor implementing:
 * - Deterministic shell quality gates (`/goal gate add <cmd>`) that short-circuit LLM judging on failure
 * - Auxiliary LLM completion-contract judge (`done` | `blocked` | `wait` | `continue`, `enablePromptCache: false`)
 * - Dynamic mid-loop subgoals (`/subgoal`)
 * - Automatic turn-end `verify-on-stop` checks after unverified code edits
 */
export class SessionGoalManager {
  private readonly sessionId: string;
  private readonly cwd: string;
  private readonly getModel: () => string;
  private readonly streamFn: StreamGeneratorFn;
  private readonly maxIterationsDefault: number;
  private verifyOnStop: boolean;
  private readonly persistToDisk: boolean;
  private readonly getRunningBackgroundSummary?: () => readonly string[];
  private readonly onGoalUpdate?: (snapshot: StandingGoalSnapshot) => void;

  private status: StandingGoalStatus = "idle";
  private goalText = "";
  private subgoals: string[] = [];
  private qualityGates: GoalQualityGate[] = [];
  private contract?: GoalCompletionContract;
  private iterationsUsed = 0;
  private maxIterations: number;
  private lastVerdict?: GoalJudgeVerdict;
  private updatedAt = Date.now();
  private consecutiveJudgeFailures = 0;
  private verifyNudgesUsedThisPrompt = 0;

  constructor(options: SessionGoalManagerOptions) {
    this.sessionId = options.sessionId;
    this.cwd = path.resolve(options.cwd);
    this.getModel = options.getModel;
    this.streamFn = options.streamFn;
    this.maxIterationsDefault = options.defaultMaxIterations ?? DEFAULT_MAX_GOAL_ITERATIONS;
    this.maxIterations = this.maxIterationsDefault;
    this.verifyOnStop = options.verifyOnStop ?? false;
    this.persistToDisk = options.persistToDisk ?? false;
    if (options.getRunningBackgroundSummary) {
      this.getRunningBackgroundSummary = options.getRunningBackgroundSummary;
    }
    if (options.onGoalUpdate) {
      this.onGoalUpdate = options.onGoalUpdate;
    }
    this.restoreFromDiskIfPresent();
  }

  resetPerPromptCounters(): void {
    this.verifyNudgesUsedThisPrompt = 0;
  }

  setVerifyOnStop(enabled: boolean): void {
    this.verifyOnStop = enabled;
  }

  isVerifyOnStopEnabled(): boolean {
    return this.verifyOnStop;
  }

  getSnapshot(): StandingGoalSnapshot {
    return {
      sessionId: this.sessionId,
      status: this.status,
      goalText: this.goalText,
      subgoals: [...this.subgoals],
      qualityGates: this.qualityGates.map((g) => ({
        command: g.command,
        retriesUsed: g.retriesUsed,
        maxRetries: g.maxRetries,
        ...(g.lastExitCode !== undefined ? { lastExitCode: g.lastExitCode } : {}),
      })),
      ...(this.contract !== undefined ? { contract: this.contract } : {}),
      iterationsUsed: this.iterationsUsed,
      maxIterations: this.maxIterations,
      ...(this.lastVerdict !== undefined ? { lastVerdict: this.lastVerdict } : {}),
      updatedAt: this.updatedAt,
    };
  }

  /**
   * Handle `/goal ...` and `/subgoal ...` commands.
   * Returns `{ kind: "local", output }` for management subcommands (`status`, `pause`, `gate add`, etc.)
   * or `{ kind: "prompt", expandedPrompt }` when launching/resuming autonomous goal execution.
   */
  async handleSlashCommand(
    rawInput: string,
  ): Promise<
    | { readonly kind: "not-goal" }
    | { readonly kind: "local"; readonly output: string; readonly snapshot: StandingGoalSnapshot }
    | {
        readonly kind: "prompt";
        readonly expandedPrompt: string;
        readonly snapshot: StandingGoalSnapshot;
      }
  > {
    const trimmed = rawInput.trim();
    const spaceIdx = trimmed.search(/\s/);
    const head = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
    const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx).trim();

    if (head === "/subgoal") {
      return this.handleSubgoalCommand(rest);
    }
    if (head !== "/goal") {
      return { kind: "not-goal" };
    }

    if (!rest || rest === "status" || rest === "show") {
      return {
        kind: "local",
        output: this.formatStatusText(),
        snapshot: this.getSnapshot(),
      };
    }

    if (rest === "pause") {
      if (this.status === "active") {
        this.status = "paused";
        this.commitUpdate();
      }
      return {
        kind: "local",
        output: this.goalText
          ? `Paused standing goal: "${this.goalText}". Use /goal resume to continue.`
          : "No active standing goal to pause.",
        snapshot: this.getSnapshot(),
      };
    }

    if (rest === "clear" || rest === "stop") {
      this.status = "idle";
      this.goalText = "";
      this.subgoals = [];
      this.qualityGates = [];
      delete this.contract;
      delete this.lastVerdict;
      this.iterationsUsed = 0;
      this.commitUpdate();
      return {
        kind: "local",
        output: "Cleared active standing goal, subgoals, and quality gates.",
        snapshot: this.getSnapshot(),
      };
    }

    if (rest === "resume") {
      if (!this.goalText) {
        return {
          kind: "local",
          output: "No paused goal to resume. Start one with /goal <objective>.",
          snapshot: this.getSnapshot(),
        };
      }
      // If the goal auto-paused upon reaching maxIterations, extend the cap automatically on resume
      if (this.maxIterations > 0 && this.iterationsUsed >= this.maxIterations) {
        this.maxIterations = this.iterationsUsed + this.maxIterationsDefault;
      }
      this.status = "active";
      this.consecutiveJudgeFailures = 0;
      this.commitUpdate();
      return {
        kind: "prompt",
        expandedPrompt: this.buildContinuationPrompt(),
        snapshot: this.getSnapshot(),
      };
    }

    if (rest.startsWith("edit ")) {
      const nextText = rest.slice(5).trim();
      if (!nextText) {
        return {
          kind: "local",
          output: "Usage: /goal edit <updated objective>",
          snapshot: this.getSnapshot(),
        };
      }
      this.goalText = nextText;
      if (this.status === "idle") {
        this.status = "active";
      }
      this.commitUpdate();
      return {
        kind: "local",
        output: `Updated standing goal objective: "${this.goalText}".`,
        snapshot: this.getSnapshot(),
      };
    }

    if (rest.startsWith("max ")) {
      const rawVal = rest.slice(4).trim().toLowerCase();
      if (rawVal === "unlimited" || rawVal === "inf" || rawVal === "infinite" || rawVal === "0" || rawVal === "∞") {
        this.maxIterations = 0;
        this.commitUpdate();
        return {
          kind: "local",
          output: "Updated standing goal max iterations: unlimited.",
          snapshot: this.getSnapshot(),
        };
      }
      const parsed = Number.parseInt(rawVal, 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        return {
          kind: "local",
          output: "Usage: /goal max <number | unlimited>",
          snapshot: this.getSnapshot(),
        };
      }
      this.maxIterations = Math.min(999, Math.max(1, parsed));
      this.commitUpdate();
      return {
        kind: "local",
        output: `Updated standing goal max iterations: ${this.maxIterations}.`,
        snapshot: this.getSnapshot(),
      };
    }

    if (rest.startsWith("gate ")) {
      const gateRest = rest.slice(5).trim();
      if (gateRest.startsWith("add ")) {
        const cmd = gateRest.slice(4).trim();
        if (!cmd) {
          return {
            kind: "local",
            output: "Usage: /goal gate add <shell command>",
            snapshot: this.getSnapshot(),
          };
        }
        this.addQualityGate(cmd);
        return {
          kind: "local",
          output: `Added deterministic quality gate: \`${cmd}\` (${this.qualityGates.length} gate(s) registered).`,
          snapshot: this.getSnapshot(),
        };
      }
      if (gateRest === "clear") {
        this.qualityGates = [];
        this.commitUpdate();
        return {
          kind: "local",
          output: "Cleared all goal quality gates.",
          snapshot: this.getSnapshot(),
        };
      }
      if (gateRest === "list") {
        const lines =
          this.qualityGates.length === 0
            ? "No quality gates configured."
            : this.qualityGates.map((g, i) => `${i + 1}. \`${g.command}\``).join("\n");
        return {
          kind: "local",
          output: lines,
          snapshot: this.getSnapshot(),
        };
      }
    }

    if (rest.startsWith("draft ")) {
      const objective = rest.slice(6).trim();
      if (!objective) {
        return {
          kind: "local",
          output: "Usage: /goal draft <objective>",
          snapshot: this.getSnapshot(),
        };
      }
      const drafted = await this.draftCompletionContract(objective);
      this.goalText = objective;
      this.contract = drafted;
      this.status = "paused";
      this.iterationsUsed = 0;
      this.commitUpdate();
      return {
        kind: "local",
        output: [
          `Drafted Goal Contract (paused — run \`/goal resume\` or \`/goal gate add <cmd>\` when ready):`,
          `- Goal: ${objective}`,
          `- Outcome: ${drafted.outcome}`,
          `- Verification: ${drafted.verification}`,
          `- Constraints: ${drafted.constraints}`,
          `- Boundaries: ${drafted.boundaries}`,
          `- Stop When: ${drafted.stopWhen}`,
        ].join("\n"),
        snapshot: this.getSnapshot(),
      };
    }

    // Activate new standing goal (`/goal <objective>` or `/goal -- <objective>`)
    const cleanGoal = rest.startsWith("-- ") ? rest.slice(3).trim() : rest;
    const detectedGates = detectWorkspaceVerificationCommands(this.cwd);
    this.goalText = cleanGoal;
    this.status = "active";
    this.iterationsUsed = 0;
    this.consecutiveJudgeFailures = 0;
    delete this.lastVerdict;
    this.contract = {
      outcome: cleanGoal,
      verification:
        this.qualityGates.length > 0
          ? this.qualityGates.map((g) => g.command).join(" && ")
          : detectedGates.length > 0
            ? detectedGates.slice(0, 2).join(" && ")
            : "Run concrete build, typecheck, or unit test commands proving the change.",
      constraints: "Preserve existing passing tests, clean types, and workspace invariants.",
      boundaries: this.cwd,
      stopWhen: "Missing external credentials, destructive actions needing approval, or genuinely ambiguous spec.",
    };
    this.commitUpdate();

    return {
      kind: "prompt",
      expandedPrompt: this.buildInitialKickoffPrompt(),
      snapshot: this.getSnapshot(),
    };
  }

  addQualityGate(command: string, maxRetries = DEFAULT_GATE_MAX_RETRIES): void {
    const clean = command.trim();
    if (!clean) return;
    if (!this.qualityGates.some((g) => g.command === clean)) {
      this.qualityGates.push({
        command: clean,
        retriesUsed: 0,
        maxRetries,
      });
      this.commitUpdate();
    }
  }

  private handleSubgoalCommand(
    rest: string,
  ): { readonly kind: "local"; readonly output: string; readonly snapshot: StandingGoalSnapshot } {
    if (!rest || rest === "list") {
      const out =
        this.subgoals.length === 0
          ? "No subgoals set. Add one with /subgoal <criterion>."
          : this.subgoals.map((s, idx) => `${idx + 1}. ${s}`).join("\n");
      return { kind: "local", output: out, snapshot: this.getSnapshot() };
    }
    if (rest === "clear") {
      this.subgoals = [];
      this.commitUpdate();
      return { kind: "local", output: "Cleared all subgoals.", snapshot: this.getSnapshot() };
    }
    if (rest.startsWith("remove ")) {
      const idx = Number.parseInt(rest.slice(7).trim(), 10);
      if (!Number.isFinite(idx) || idx < 1 || idx > this.subgoals.length) {
        return {
          kind: "local",
          output: `Invalid subgoal index. Active subgoals: ${this.subgoals.length}.`,
          snapshot: this.getSnapshot(),
        };
      }
      const [removed] = this.subgoals.splice(idx - 1, 1);
      this.commitUpdate();
      return {
        kind: "local",
        output: `Removed subgoal #${idx}: ${removed}`,
        snapshot: this.getSnapshot(),
      };
    }

    this.subgoals.push(rest);
    this.commitUpdate();
    return {
      kind: "local",
      output: `Added subgoal #${this.subgoals.length}: ${rest}`,
      snapshot: this.getSnapshot(),
    };
  }

  /**
   * Evaluate turn-end stop gates:
   * 1. Standing `/goal` deterministic quality gates + auxiliary LLM judge loop
   * 2. Optional `verify-on-stop` check when code files were edited without subsequent verification
   */
  async evaluateStopGate(ctx: StopGateContext): Promise<StopGateDecision> {
    // 1. Standing /goal active loop
    if (this.status === "active" && this.goalText.length > 0) {
      if (this.maxIterations > 0 && this.iterationsUsed >= this.maxIterations) {
        this.status = "paused";
        this.lastVerdict = {
          verdict: "continue",
          reason: `Reached max goal iterations (${this.maxIterations}); auto-paused.`,
        };
        this.commitUpdate();
        return { continueTurn: false, reason: this.lastVerdict.reason };
      }

      // 1a. Deterministic shell quality gates first (short-circuits LLM judge on failure!)
      for (const gate of this.qualityGates) {
        if (ctx.signal?.aborted) return { continueTurn: false };
        const run = await runDeterministicQualityGate(gate.command, this.cwd, ctx.signal);
        gate.lastExitCode = run.exitCode;
        gate.lastOutputTail = run.outputTail;

        if (run.exitCode !== 0) {
          gate.retriesUsed += 1;
          if (gate.retriesUsed > gate.maxRetries) {
            this.status = "blocked";
            this.lastVerdict = {
              verdict: "blocked",
              reason: `Quality gate \`${gate.command}\` failed ${gate.retriesUsed} times (exit ${run.exitCode}).`,
            };
            this.commitUpdate();
            return { continueTurn: false, reason: this.lastVerdict.reason };
          }
          this.iterationsUsed += 1;
          this.lastVerdict = {
            verdict: "continue",
            reason: `Quality gate \`${gate.command}\` failed with exit code ${run.exitCode}.`,
          };
          this.commitUpdate();
          return {
            continueTurn: true,
            reason: this.lastVerdict.reason,
            continuePrompt: [
              `[Continuing toward your standing goal — quality gate failed (attempt ${gate.retriesUsed}/${gate.maxRetries})]`,
              `Goal: ${this.goalText}`,
              `Failed gate command: $ ${gate.command}`,
              `Exit code: ${run.exitCode}`,
              `Output (tail):`,
              "```",
              run.outputTail || "(no stdout/stderr output)",
              "```",
              "Diagnose the root cause from first principles, fix it, and re-run the gate command to confirm exit code 0 before finishing.",
            ].join("\n"),
          };
        }
        // Reset retry counter once the gate passes cleanly
        gate.retriesUsed = 0;
      }

      // 1b. If code was mutated in this turn without running any verification bash command yet,
      // nudge immediately without even needing an extra judge round-trip!
      const unverifiedCodePaths = ctx.unverifiedMutatedPaths.filter((p) => !isNonCodeFilePath(p));
      if (unverifiedCodePaths.length > 0) {
        this.iterationsUsed += 1;
        this.lastVerdict = {
          verdict: "continue",
          reason: `Edited ${unverifiedCodePaths.length} code file(s) without running verification yet.`,
        };
        this.commitUpdate();
        return {
          continueTurn: true,
          reason: this.lastVerdict.reason,
          continuePrompt: this.buildVerifyNudgePrompt(unverifiedCodePaths),
        };
      }

      // 1c. Auxiliary LLM Judge (`enablePromptCache: false` to keep session KV prefix cache untouched)
      const verdict = await this.queryAuxiliaryJudge(ctx.assistantText, ctx.signal);
      if (!verdict) {
        this.consecutiveJudgeFailures += 1;
        if (this.consecutiveJudgeFailures >= 3) {
          this.status = "paused";
          this.lastVerdict = {
            verdict: "blocked",
            reason: "Auto-paused after 3 consecutive unparseable judge responses.",
          };
          this.commitUpdate();
          return { continueTurn: false };
        }
        this.iterationsUsed += 1;
        this.commitUpdate();
        return {
          continueTurn: true,
          reason: "judge-fallback-continue",
          continuePrompt: this.buildContinuationPrompt(),
        };
      }

      this.consecutiveJudgeFailures = 0;
      this.lastVerdict = verdict;

      if (verdict.verdict === "done") {
        this.status = "done";
        this.commitUpdate();
        return { continueTurn: false, reason: verdict.reason };
      }

      if (verdict.verdict === "blocked") {
        this.status = "blocked";
        this.commitUpdate();
        return { continueTurn: false, reason: verdict.reason };
      }

      if (verdict.verdict === "wait") {
        this.commitUpdate();
        return { continueTurn: false, reason: verdict.reason };
      }

      this.iterationsUsed += 1;
      this.commitUpdate();
      return {
        continueTurn: true,
        reason: verdict.reason,
        continuePrompt: `${this.buildContinuationPrompt()}\n\nJudge feedback: ${verdict.reason}`,
      };
    }

    // 2. Normal-turn `verify-on-stop` policy when enabled
    if (this.verifyOnStop && this.verifyNudgesUsedThisPrompt < MAX_VERIFY_ON_STOP_NUDGES) {
      const codePaths = ctx.unverifiedMutatedPaths.filter((p) => !isNonCodeFilePath(p));
      if (codePaths.length > 0) {
        this.verifyNudgesUsedThisPrompt += 1;
        return {
          continueTurn: true,
          reason: "verify-on-stop",
          continuePrompt: this.buildVerifyNudgePrompt(codePaths),
        };
      }
    }

    return { continueTurn: false };
  }

  formatForPostCompaction(): string | undefined {
    if (this.status !== "active" || !this.goalText) return undefined;
    const lines = [
      "[Active Standing Goal Preserved Across Context Compaction]",
      `Goal: ${this.goalText}`,
      `Progress: iteration ${this.iterationsUsed}/${this.maxIterations}`,
    ];
    if (this.subgoals.length > 0) {
      lines.push("Subgoals:");
      this.subgoals.forEach((sg, idx) => lines.push(`  ${idx + 1}. ${sg}`));
    }
    if (this.qualityGates.length > 0) {
      lines.push(
        `Required Quality Gates: ${this.qualityGates.map((g) => `\`${g.command}\``).join(", ")}`,
      );
    }
    return lines.join("\n");
  }

  formatStatusText(): string {
    if (!this.goalText) {
      return "Standing Goal: (none active). Start one with `/goal <objective>` or add gates via `/goal gate add <cmd>`.";
    }
    const lines = [
      `Standing Goal [${this.status.toUpperCase()}] (${this.iterationsUsed}/${this.maxIterations} continuations):`,
      `  Objective: ${this.goalText}`,
    ];
    if (this.contract) {
      lines.push(`  Verification Contract: ${this.contract.verification}`);
    }
    if (this.subgoals.length > 0) {
      lines.push("  Subgoals:");
      this.subgoals.forEach((s, i) => lines.push(`    ${i + 1}. ${s}`));
    }
    if (this.qualityGates.length > 0) {
      lines.push("  Quality Gates:");
      this.qualityGates.forEach((g, i) =>
        lines.push(
          `    ${i + 1}. \`${g.command}\`${g.lastExitCode !== undefined ? ` (last exit: ${g.lastExitCode})` : ""}`,
        ),
      );
    }
    if (this.lastVerdict) {
      lines.push(`  Last Judge Verdict: ${this.lastVerdict.verdict} — ${this.lastVerdict.reason}`);
    }
    return lines.join("\n");
  }

  private buildVerifyNudgePrompt(codePaths: readonly string[]): string {
    const detected = detectWorkspaceVerificationCommands(this.cwd);
    const listed = codePaths.slice(0, 8).map((p) => `- \`${p}\``).join("\n");
    const cmdHint =
      detected.length > 0
        ? `Run the workspace verification suite now (${detected.slice(0, 3).map((c) => `\`${c}\``).join(", ")}), repair any failure, and show concrete pass output.`
        : "Run a targeted verification command via `bash` proving the edited code compiles and passes behavior checks, repair any failure, and show the pass output.";
    return [
      "[System Verification Gate: Unverified Code Modifications]",
      "You modified code files in this turn without running a passing verification command afterwards:",
      listed,
      cmdHint,
    ].join("\n");
  }

  private buildInitialKickoffPrompt(): string {
    const lines = [
      "[Standing Autonomous Goal Activated]",
      `Goal: ${this.goalText}`,
    ];
    if (this.contract) {
      lines.push(
        "",
        "Completion Contract:",
        `- Outcome: ${this.contract.outcome}`,
        `- Verification: ${this.contract.verification}`,
        `- Constraints: ${this.contract.constraints}`,
        `- Boundaries: ${this.contract.boundaries}`,
        `- Stop Condition: ${this.contract.stopWhen}`,
      );
    }
    if (this.subgoals.length > 0) {
      lines.push("", "Subgoals (all must be proven satisfied):");
      this.subgoals.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    }
    if (this.qualityGates.length > 0) {
      lines.push(
        "",
        "Deterministic Shell Quality Gates (executed automatically before completion):",
        ...this.qualityGates.map((g) => `- \`$ ${g.command}\``),
      );
    }
    lines.push(
      "",
      "Execute end-to-end: inspect ground-truth files, implement cleanly, run all verification checks, self-heal any failures, and conclude ONLY with concrete command/test output proving every criterion.",
    );
    return lines.join("\n");
  }

  private buildContinuationPrompt(): string {
    const stepLabel =
      this.maxIterations > 0
        ? `${this.iterationsUsed}/${this.maxIterations}`
        : `${this.iterationsUsed}/∞`;
    const lines = [
      `[Continuing toward your standing goal (continuation ${stepLabel})]`,
      `Goal: ${this.goalText}`,
    ];
    if (this.contract) {
      lines.push(`Verification required: ${this.contract.verification}`);
    }
    if (this.subgoals.length > 0) {
      lines.push("Additional active subgoals:");
      this.subgoals.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    }
    lines.push(
      "",
      "Take the next concrete step toward full completion and verification. Before stopping, run the verification checks and show concrete passing output. If genuinely blocked on user input or missing credentials, state the exact blocker clearly.",
    );
    return lines.join("\n");
  }

  private async draftCompletionContract(objective: string): Promise<GoalCompletionContract> {
    const detected = detectWorkspaceVerificationCommands(this.cwd);
    const fallback: GoalCompletionContract = {
      outcome: objective,
      verification:
        detected.length > 0
          ? detected.slice(0, 2).join(" && ")
          : "Run build, typecheck, and unit tests confirming exit code 0.",
      constraints: "Zero regressions to existing tests or public interfaces.",
      boundaries: this.cwd,
      stopWhen: "Missing credentials or ambiguous product requirements.",
    };

    try {
      const req: GenerationRequest = {
        model: this.getModel(),
        system: DRAFT_CONTRACT_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `Workspace: ${this.cwd}\nDetected checks: ${detected.join(", ") || "none"}\nObjective: ${objective}`,
              },
            ],
          },
        ],
        maxOutputTokens: 2048,
        reasoningEffort: "low",
        enablePromptCache: false,
      };
      let raw = "";
      for await (const ev of this.streamFn(req)) {
        if (ev.type === "text_delta") raw += ev.text;
      }
      const parsed = extractFirstJsonObject(raw);
      if (!parsed) return fallback;
      return {
        outcome: typeof parsed["outcome"] === "string" && parsed["outcome"].trim() ? parsed["outcome"].trim() : fallback.outcome,
        verification: typeof parsed["verification"] === "string" && parsed["verification"].trim() ? parsed["verification"].trim() : fallback.verification,
        constraints: typeof parsed["constraints"] === "string" && parsed["constraints"].trim() ? parsed["constraints"].trim() : fallback.constraints,
        boundaries: typeof parsed["boundaries"] === "string" && parsed["boundaries"].trim() ? parsed["boundaries"].trim() : fallback.boundaries,
        stopWhen: typeof parsed["stopWhen"] === "string" && parsed["stopWhen"].trim() ? parsed["stopWhen"].trim() : fallback.stopWhen,
      };
    } catch {
      return fallback;
    }
  }

  private async queryAuxiliaryJudge(
    assistantText: string,
    signal?: AbortSignal,
  ): Promise<GoalJudgeVerdict | null> {
    const bgLines = this.getRunningBackgroundSummary?.() ?? [];
    const userLines = [
      `Goal:\n${this.goalText}`,
    ];
    if (this.contract) {
      userLines.push(
        `\nCompletion Contract:\n- Outcome: ${this.contract.outcome}\n- Verification: ${this.contract.verification}\n- Constraints: ${this.contract.constraints}\n- Stop When: ${this.contract.stopWhen}`,
      );
    }
    if (this.subgoals.length > 0) {
      userLines.push(
        `\nRequired Subgoals (every one needs concrete evidence):\n${this.subgoals.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
      );
    }
    if (bgLines.length > 0) {
      userLines.push(`\nActive background tasks / subagents:\n${bgLines.join("\n")}`);
    }
    userLines.push(
      `\nAgent's latest response:\n${assistantText.slice(-JUDGE_SNIPPET_CHARS) || "(empty response)"}`,
    );

    const req: GenerationRequest = {
      model: this.getModel(),
      system: JUDGE_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: userLines.join("\n") }],
        },
      ],
      maxOutputTokens: 2048,
      reasoningEffort: "low",
      enablePromptCache: false,
    };

    try {
      let raw = "";
      for await (const ev of this.streamFn(req, signal ? { signal } : undefined)) {
        if (ev.type === "text_delta") raw += ev.text;
        else if (ev.type === "error") return null;
      }
      const parsed = extractFirstJsonObject(raw);
      if (!parsed) return null;

      let verdictRaw = typeof parsed["verdict"] === "string" ? parsed["verdict"].toLowerCase().trim() : "";
      if (!verdictRaw && typeof parsed["done"] === "boolean") {
        verdictRaw = parsed["done"] ? "done" : "continue";
      }
      if (
        verdictRaw !== "done" &&
        verdictRaw !== "blocked" &&
        verdictRaw !== "wait" &&
        verdictRaw !== "continue"
      ) {
        return null;
      }

      const reason =
        typeof parsed["reason"] === "string" && parsed["reason"].trim().length > 0
          ? parsed["reason"].trim()
          : `Judge returned ${verdictRaw}.`;
      const waitSec =
        typeof parsed["wait_for_seconds"] === "number"
          ? parsed["wait_for_seconds"]
          : typeof parsed["waitForSeconds"] === "number"
            ? parsed["waitForSeconds"]
            : undefined;

      return {
        verdict: verdictRaw,
        reason,
        ...(waitSec !== undefined ? { waitForSeconds: waitSec } : {}),
      };
    } catch {
      return null;
    }
  }

  private getStateFilePath(): string {
    const safeSid = this.sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.cwd, ".zenshi", "goals", `${safeSid}.json`);
  }

  private commitUpdate(): void {
    this.updatedAt = Date.now();
    const snap = this.getSnapshot();
    if (this.persistToDisk) {
      try {
        const filePath = this.getStateFilePath();
        if (this.status === "idle" && !this.goalText) {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } else {
          fs.mkdirSync(path.dirname(filePath), { recursive: true });
          const tmp = `${filePath}.tmp`;
          fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), "utf8");
          fs.renameSync(tmp, filePath);
        }
      } catch {
        // Ignore persistence errors in restricted directories
      }
    }
    this.onGoalUpdate?.(snap);
  }

  private restoreFromDiskIfPresent(): void {
    if (!this.persistToDisk) return;
    try {
      const filePath = this.getStateFilePath();
      if (!fs.existsSync(filePath)) return;
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StandingGoalSnapshot>;
      if (typeof raw.goalText === "string" && raw.goalText.trim()) {
        this.goalText = raw.goalText;
        this.status = raw.status ?? "paused";
        this.subgoals = Array.isArray(raw.subgoals) ? [...raw.subgoals] : [];
        this.iterationsUsed = typeof raw.iterationsUsed === "number" ? raw.iterationsUsed : 0;
        this.maxIterations =
          typeof raw.maxIterations === "number" ? raw.maxIterations : this.maxIterationsDefault;
        if (raw.contract) this.contract = raw.contract;
        if (Array.isArray(raw.qualityGates)) {
          this.qualityGates = raw.qualityGates.map((g) => ({
            command: g.command,
            retriesUsed: g.retriesUsed ?? 0,
            maxRetries: g.maxRetries ?? DEFAULT_GATE_MAX_RETRIES,
            ...(g.lastExitCode !== undefined ? { lastExitCode: g.lastExitCode } : {}),
          }));
        }
      }
    } catch {
      // Ignore corrupt goal state files cleanly
    }
  }
}
