/**
 * Interactive state machine for `/plan`:
 * strict read-only analysis phase -> DAG task validation & topological wave
 * computation -> structured `plan.md` generator -> explicit user approval gate.
 */

export type PlanPhase = "read-only-analysis" | "drafting" | "validated" | "approved";
export type PlanRiskLevel = "low" | "medium" | "high";

export const PLAN_READ_ONLY_TOOLS: readonly string[] = ["read", "glob", "grep"] as const;
const READ_ONLY_TOOL_SET = new Set<string>(PLAN_READ_ONLY_TOOLS);

export interface PlanAnalysisFinding {
  readonly filePath: string;
  readonly summary: string;
}

export interface PlanTaskNode {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly dependsOn: readonly string[];
  readonly targetFiles: readonly string[];
  readonly verificationCommands: readonly string[];
  readonly risk?: PlanRiskLevel;
  readonly rollbackHint?: string;
}

export interface PlanDagValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  /** Topologically sorted execution waves; tasks in the same wave can execute concurrently. */
  readonly waves: readonly (readonly string[])[];
  readonly topologicalOrder: readonly string[];
}

export interface PlanSessionOptions {
  readonly title: string;
  readonly goal: string;
  readonly stopConditions?: readonly string[];
}

export class PlanWorkflowError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "PlanWorkflowError";
    this.code = code;
  }
}

/**
 * Guard enforcing that mutating tools (`write`, `edit`, `bash`) cannot run
 * while `/plan` is in its read-only repository analysis phase.
 */
export function assertPlanReadOnlyTool(toolName: string, phase: PlanPhase): void {
  if (phase === "read-only-analysis" && !READ_ONLY_TOOL_SET.has(toolName)) {
    throw new PlanWorkflowError(
      "MUTATION_BLOCKED_IN_READ_ONLY_PHASE",
      `Tool '${toolName}' is blocked during /plan read-only analysis phase. Allowed read-only tools: ${PLAN_READ_ONLY_TOOLS.join(", ")}.`,
    );
  }
}

/**
 * Validate a task DAG (no duplicate IDs, no dangling dependencies, no cycles)
 * and compute deterministic parallel execution waves via Kahn's algorithm.
 */
export function validatePlanDag(tasks: readonly PlanTaskNode[]): PlanDagValidationResult {
  const errors: string[] = [];
  const taskMap = new Map<string, PlanTaskNode>();

  for (const task of tasks) {
    if (!task.id.trim()) {
      errors.push("Task id must be a non-empty string.");
      continue;
    }
    if (taskMap.has(task.id)) {
      errors.push(`Duplicate task id '${task.id}'.`);
      continue;
    }
    taskMap.set(task.id, task);
  }

  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (dep === task.id) {
        errors.push(`Task '${task.id}' cannot depend on itself.`);
      } else if (!taskMap.has(dep)) {
        errors.push(`Task '${task.id}' depends on missing task '${dep}'.`);
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, waves: [], topologicalOrder: [] };
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const task of tasks) {
    inDegree.set(task.id, task.dependsOn.length);
    dependents.set(task.id, []);
  }
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      dependents.get(dep)?.push(task.id);
    }
  }

  const waves: string[][] = [];
  const topologicalOrder: string[] = [];
  let ready = tasks
    .filter((t) => (inDegree.get(t.id) ?? 0) === 0)
    .map((t) => t.id)
    .sort((a, b) => a.localeCompare(b));

  while (ready.length > 0) {
    waves.push(ready);
    const nextReady: string[] = [];
    for (const id of ready) {
      topologicalOrder.push(id);
      for (const childId of dependents.get(id) ?? []) {
        const updated = (inDegree.get(childId) ?? 1) - 1;
        inDegree.set(childId, updated);
        if (updated === 0) {
          nextReady.push(childId);
        }
      }
    }
    nextReady.sort((a, b) => a.localeCompare(b));
    ready = nextReady;
  }

  if (topologicalOrder.length !== tasks.length) {
    const stuck = tasks
      .map((t) => t.id)
      .filter((id) => !topologicalOrder.includes(id))
      .sort((a, b) => a.localeCompare(b));
    return {
      valid: false,
      errors: [`Dependency cycle detected involving tasks: ${stuck.join(", ")}.`],
      waves: [],
      topologicalOrder: [],
    };
  }

  return {
    valid: true,
    errors: [],
    waves,
    topologicalOrder,
  };
}

/**
 * Stateful `/plan` workflow controller enforcing read-only analysis prior to
 * DAG drafting, cycle/dependency validation, and explicit approval.
 */
export class PlanSession {
  public readonly title: string;
  public readonly goal: string;

  private phase: PlanPhase = "read-only-analysis";
  private readonly findings: PlanAnalysisFinding[] = [];
  private readonly tasks: PlanTaskNode[] = [];
  private readonly stopConditions: string[] = [];
  private lastValidation?: PlanDagValidationResult;

  public constructor(options: PlanSessionOptions) {
    if (!options.title.trim()) {
      throw new PlanWorkflowError("INVALID_TITLE", "Plan title must be non-empty.");
    }
    this.title = options.title.trim();
    this.goal = options.goal.trim();
    if (options.stopConditions) {
      for (const cond of options.stopConditions) {
        if (cond.trim()) this.stopConditions.push(cond.trim());
      }
    }
  }

  public getPhase(): PlanPhase {
    return this.phase;
  }

  public getFindings(): readonly PlanAnalysisFinding[] {
    return this.findings;
  }

  public getTasks(): readonly PlanTaskNode[] {
    return this.tasks;
  }

  public checkToolAllowed(toolName: string): void {
    assertPlanReadOnlyTool(toolName, this.phase);
  }

  public recordFinding(finding: PlanAnalysisFinding): void {
    if (this.phase !== "read-only-analysis") {
      throw new PlanWorkflowError(
        "INVALID_PHASE",
        `Cannot record analysis findings in phase '${this.phase}'.`,
      );
    }
    this.findings.push(finding);
  }

  public finishReadOnlyAnalysis(): void {
    if (this.phase !== "read-only-analysis") {
      throw new PlanWorkflowError(
        "INVALID_PHASE",
        `Already past read-only analysis (phase: '${this.phase}').`,
      );
    }
    this.phase = "drafting";
  }

  public addStopCondition(condition: string): void {
    const trimmed = condition.trim();
    if (trimmed.length > 0 && !this.stopConditions.includes(trimmed)) {
      this.stopConditions.push(trimmed);
    }
  }

  public setTasks(tasks: readonly PlanTaskNode[]): PlanDagValidationResult {
    if (this.phase === "read-only-analysis") {
      throw new PlanWorkflowError(
        "ANALYSIS_NOT_COMPLETE",
        "Complete read-only analysis via finishReadOnlyAnalysis() before setting plan tasks.",
      );
    }
    const validation = validatePlanDag(tasks);
    if (!validation.valid) {
      throw new PlanWorkflowError("INVALID_PLAN_DAG", validation.errors.join(" "));
    }
    this.tasks.length = 0;
    this.tasks.push(...tasks);
    this.lastValidation = validation;
    this.phase = "validated";
    return validation;
  }

  public approvePlan(): void {
    if (this.phase !== "validated") {
      throw new PlanWorkflowError(
        "PLAN_NOT_VALIDATED",
        `Cannot approve plan in phase '${this.phase}'; validate DAG tasks first.`,
      );
    }
    this.phase = "approved";
  }

  /**
   * Generate structured `plan.md` containing analyzed files, Mermaid DAG,
   * execution waves, verification commands, risks, and rollback guidance.
   */
  public generatePlanMarkdown(): string {
    if (!this.lastValidation || !this.lastValidation.valid) {
      throw new PlanWorkflowError(
        "PLAN_NOT_VALIDATED",
        "Validate plan tasks via setTasks() before generating plan.md.",
      );
    }

    const taskById = new Map(this.tasks.map((t) => [t.id, t]));
    const lines: string[] = [
      `# Implementation Plan: ${this.title}`,
      "",
      "## Goal",
      this.goal,
      "",
      "## Read-Only Analysis Findings",
    ];

    if (this.findings.length === 0) {
      lines.push("- No analysis notes recorded.");
    } else {
      for (const f of this.findings) {
        lines.push(`- \`${f.filePath}\`: ${f.summary}`);
      }
    }

    lines.push("", "## Task Dependency Graph (DAG)", "```mermaid", "flowchart TD");
    for (const task of this.tasks) {
      const safeLabel = task.title.replace(/"/g, "'");
      lines.push(`  ${task.id}["${task.id}: ${safeLabel}"]`);
    }
    for (const task of this.tasks) {
      for (const dep of task.dependsOn) {
        lines.push(`  ${dep} --> ${task.id}`);
      }
    }
    lines.push("```", "", "## Execution Waves");

    this.lastValidation.waves.forEach((wave, idx) => {
      lines.push(`### Wave ${idx + 1}`);
      for (const taskId of wave) {
        const task = taskById.get(taskId);
        if (!task) continue;
        const risk = task.risk ?? "low";
        lines.push(`- **${task.id} — ${task.title}** (risk: \`${risk}\`)`);
        lines.push(`  - Scope: ${task.description}`);
        if (task.targetFiles.length > 0) {
          lines.push(`  - Files: ${task.targetFiles.map((f) => `\`${f}\``).join(", ")}`);
        }
        if (task.verificationCommands.length > 0) {
          lines.push(
            `  - Verify: ${task.verificationCommands.map((c) => `\`${c}\``).join("; ")}`,
          );
        }
        if (task.rollbackHint) {
          lines.push(`  - Rollback: ${task.rollbackHint}`);
        }
      }
    });

    lines.push("", "## Stop Conditions");
    if (this.stopConditions.length === 0) {
      lines.push("- Halt immediately if typecheck, tests, or safety checks fail unexpectedly.");
    } else {
      for (const cond of this.stopConditions) {
        lines.push(`- ${cond}`);
      }
    }

    lines.push("", `Status: \`${this.phase}\``, "");
    return lines.join("\n");
  }
}
