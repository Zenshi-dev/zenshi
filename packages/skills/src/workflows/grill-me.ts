/**
 * Interactive state machine for `/grill-me`:
 * read-first seed scan -> max 3 questions/round -> 5-dimension completeness
 * checklist -> escape hatch -> deterministic `spec-brief.md` generator.
 */

export const GRILL_DIMENSIONS = [
  "scope",
  "interface-data",
  "failure-edge-cases",
  "security-permissions",
  "acceptance-criteria",
] as const;

export type GrillDimension = (typeof GRILL_DIMENSIONS)[number];

export type GrillPhase = "seed-scan" | "questioning" | "ready" | "brief-emitted";

export type GrillDimensionStatus =
  | "pending"
  | "covered-by-scan"
  | "confirmed-by-user"
  | "assumed-default";

export type GrillNextRoute = "direct-execute" | "/plan" | "/swarm";

export const MAX_QUESTIONS_PER_ROUND = 3;
export const DEFAULT_MAX_GRILL_ROUNDS = 5;

export interface RepoSeedFact {
  readonly id: string;
  readonly sourcePath: string;
  readonly summary: string;
  readonly coversDimensions?: readonly GrillDimension[];
}

export interface GrillQuestionOption {
  readonly id: string;
  readonly label: string;
  readonly tradeoff: string;
  readonly recommended?: boolean;
}

export interface GrillQuestion {
  readonly id: string;
  readonly dimension: GrillDimension;
  readonly prompt: string;
  readonly options: readonly GrillQuestionOption[];
  readonly allowsFreeform?: boolean;
}

export interface GrillQuestionAnswer {
  readonly questionId: string;
  /** Option ID selected by the user, or `"default"` to accept the recommended option. */
  readonly selectedOptionId?: string;
  /** Optional custom user text overriding or refining options. */
  readonly freeformText?: string;
}

export interface GrillDecisionRecord {
  readonly dimension: GrillDimension;
  readonly questionId?: string;
  readonly decision: string;
  readonly rationale: string;
  readonly source: "user" | "default" | "repo-scan";
}

export interface GrillRoundSnapshot {
  readonly round: number;
  readonly questions: readonly GrillQuestion[];
  readonly answered: boolean;
}

export interface GrillChecklistEntry {
  readonly dimension: GrillDimension;
  readonly status: GrillDimensionStatus;
  readonly decisionCount: number;
}

export interface GrillSessionOptions {
  readonly title: string;
  readonly objective: string;
  readonly maxRounds?: number;
  readonly nonGoals?: readonly string[];
  readonly recommendedNextRoute?: GrillNextRoute;
}

export class GrillWorkflowError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "GrillWorkflowError";
    this.code = code;
  }
}

const DIMENSION_LABELS: Record<GrillDimension, string> = {
  scope: "Scope & Non-Goals",
  "interface-data": "Interface & Data Contracts",
  "failure-edge-cases": "Failure Modes & Edge Cases",
  "security-permissions": "Security & Permissions",
  "acceptance-criteria": "Acceptance Criteria",
};

/**
 * Stateful `/grill-me` requirements interrogation controller.
 */
export class GrillMeSession {
  public readonly title: string;
  public readonly objective: string;
  public readonly maxRounds: number;

  private phase: GrillPhase = "seed-scan";
  private readonly seedFacts: RepoSeedFact[] = [];
  private readonly dimensionStatus = new Map<GrillDimension, GrillDimensionStatus>();
  private readonly decisions: GrillDecisionRecord[] = [];
  private readonly nonGoals: string[] = [];
  private readonly assumptions: string[] = [];
  private readonly rounds: GrillRoundSnapshot[] = [];
  private activeRoundQuestions: readonly GrillQuestion[] = [];
  private nextRoute: GrillNextRoute;

  public constructor(options: GrillSessionOptions) {
    if (!options.title.trim()) {
      throw new GrillWorkflowError("INVALID_TITLE", "Grill session title must be non-empty.");
    }
    this.title = options.title.trim();
    this.objective = options.objective.trim();
    this.maxRounds = options.maxRounds ?? DEFAULT_MAX_GRILL_ROUNDS;
    this.nextRoute = options.recommendedNextRoute ?? "/plan";

    for (const dim of GRILL_DIMENSIONS) {
      this.dimensionStatus.set(dim, "pending");
    }
    if (options.nonGoals) {
      for (const item of options.nonGoals) {
        if (item.trim()) this.nonGoals.push(item.trim());
      }
    }
  }

  public getPhase(): GrillPhase {
    return this.phase;
  }

  public getRoundCount(): number {
    return this.rounds.length;
  }

  public getSeedFacts(): readonly RepoSeedFact[] {
    return this.seedFacts;
  }

  public getDecisions(): readonly GrillDecisionRecord[] {
    return this.decisions;
  }

  public getChecklist(): readonly GrillChecklistEntry[] {
    return GRILL_DIMENSIONS.map((dimension) => ({
      dimension,
      status: this.dimensionStatus.get(dimension) ?? "pending",
      decisionCount: this.decisions.filter((d) => d.dimension === dimension).length,
    }));
  }

  public getPendingDimensions(): readonly GrillDimension[] {
    return GRILL_DIMENSIONS.filter((dim) => this.dimensionStatus.get(dim) === "pending");
  }

  public addNonGoal(nonGoal: string): void {
    const trimmed = nonGoal.trim();
    if (trimmed.length > 0 && !this.nonGoals.includes(trimmed)) {
      this.nonGoals.push(trimmed);
    }
  }

  public addAssumption(assumption: string): void {
    const trimmed = assumption.trim();
    if (trimmed.length > 0 && !this.assumptions.includes(trimmed)) {
      this.assumptions.push(trimmed);
    }
  }

  public setNextRoute(route: GrillNextRoute): void {
    this.nextRoute = route;
  }

  /**
   * Step 1 (Read-First invariant): record facts discovered from inspecting the
   * repository before asking the user any questions.
   */
  public recordSeedScan(facts: readonly RepoSeedFact[]): void {
    if (this.phase !== "seed-scan") {
      throw new GrillWorkflowError(
        "INVALID_PHASE",
        `Cannot record seed scan in phase '${this.phase}'.`,
      );
    }
    for (const fact of facts) {
      this.seedFacts.push(fact);
      if (fact.coversDimensions) {
        for (const dim of fact.coversDimensions) {
          if (this.dimensionStatus.get(dim) === "pending") {
            this.dimensionStatus.set(dim, "covered-by-scan");
          }
          this.decisions.push({
            dimension: dim,
            decision: fact.summary,
            rationale: `Observed in ${fact.sourcePath}`,
            source: "repo-scan",
          });
        }
      }
    }
    this.phase = this.getPendingDimensions().length === 0 ? "ready" : "questioning";
  }

  /**
   * Step 2: propose a batch of 1..3 high-impact questions, each with 2..4
   * concrete options and exactly one recommended default.
   */
  public askQuestionBatch(questions: readonly GrillQuestion[]): GrillRoundSnapshot {
    if (this.phase === "seed-scan") {
      throw new GrillWorkflowError(
        "READ_FIRST_REQUIRED",
        "Must complete read-first repository seed scan before asking user questions.",
      );
    }
    if (this.phase !== "questioning") {
      throw new GrillWorkflowError(
        "INVALID_PHASE",
        `Cannot ask questions in phase '${this.phase}'.`,
      );
    }
    if (this.activeRoundQuestions.length > 0) {
      throw new GrillWorkflowError(
        "ROUND_AWAITING_ANSWERS",
        "Current question batch must be answered before starting another round.",
      );
    }
    if (this.rounds.length >= this.maxRounds) {
      throw new GrillWorkflowError(
        "MAX_ROUNDS_REACHED",
        `Reached soft round limit (${this.maxRounds}); call skipToBrief() or generateSpecBrief().`,
      );
    }
    if (questions.length === 0 || questions.length > MAX_QUESTIONS_PER_ROUND) {
      throw new GrillWorkflowError(
        "INVALID_BATCH_SIZE",
        `Question batch must contain 1 to ${MAX_QUESTIONS_PER_ROUND} questions, got ${questions.length}.`,
      );
    }

    const seenIds = new Set<string>();
    for (const q of questions) {
      if (!q.id.trim() || !q.prompt.trim()) {
        throw new GrillWorkflowError("INVALID_QUESTION", "Question id and prompt are required.");
      }
      if (seenIds.has(q.id)) {
        throw new GrillWorkflowError("DUPLICATE_QUESTION_ID", `Duplicate question id '${q.id}'.`);
      }
      seenIds.add(q.id);

      if (q.options.length < 2 || q.options.length > 4) {
        throw new GrillWorkflowError(
          "INVALID_OPTIONS_COUNT",
          `Question '${q.id}' must define 2 to 4 concrete options, got ${q.options.length}.`,
        );
      }
      const recommendedCount = q.options.filter((o) => o.recommended === true).length;
      if (recommendedCount !== 1) {
        throw new GrillWorkflowError(
          "RECOMMENDED_DEFAULT_REQUIRED",
          `Question '${q.id}' must mark exactly 1 recommended default option, found ${recommendedCount}.`,
        );
      }
    }

    const snapshot: GrillRoundSnapshot = {
      round: this.rounds.length + 1,
      questions,
      answered: false,
    };
    this.rounds.push(snapshot);
    this.activeRoundQuestions = questions;
    return snapshot;
  }

  /**
   * Step 3: merge answers for the active question batch. Passing `"defaults"`
   * accepts the recommended default option for every question in the batch.
   */
  public submitAnswers(answers: readonly GrillQuestionAnswer[] | "defaults"): void {
    if (this.phase !== "questioning" || this.activeRoundQuestions.length === 0) {
      throw new GrillWorkflowError("NO_ACTIVE_BATCH", "No active question batch to answer.");
    }

    const answerMap = new Map<string, GrillQuestionAnswer>();
    if (answers !== "defaults") {
      for (const ans of answers) {
        answerMap.set(ans.questionId, ans);
      }
    }

    for (const question of this.activeRoundQuestions) {
      const recommended = question.options.find((o) => o.recommended === true)!;

      if (answers === "defaults") {
        this.decisions.push({
          dimension: question.dimension,
          questionId: question.id,
          decision: recommended.label,
          rationale: recommended.tradeoff,
          source: "default",
        });
        this.dimensionStatus.set(question.dimension, "assumed-default");
        continue;
      }

      const provided = answerMap.get(question.id);
      if (!provided) {
        throw new GrillWorkflowError(
          "MISSING_ANSWER",
          `Missing answer for question '${question.id}'.`,
        );
      }

      if (provided.freeformText && provided.freeformText.trim().length > 0) {
        this.decisions.push({
          dimension: question.dimension,
          questionId: question.id,
          decision: provided.freeformText.trim(),
          rationale: "Specified directly by user",
          source: "user",
        });
        this.dimensionStatus.set(question.dimension, "confirmed-by-user");
        continue;
      }

      if (!provided.selectedOptionId || provided.selectedOptionId === "default") {
        this.decisions.push({
          dimension: question.dimension,
          questionId: question.id,
          decision: recommended.label,
          rationale: recommended.tradeoff,
          source: "default",
        });
        this.dimensionStatus.set(question.dimension, "assumed-default");
        continue;
      }

      const chosen = question.options.find((o) => o.id === provided.selectedOptionId);
      if (!chosen) {
        throw new GrillWorkflowError(
          "UNKNOWN_OPTION",
          `Option '${provided.selectedOptionId}' does not exist on question '${question.id}'.`,
        );
      }
      this.decisions.push({
        dimension: question.dimension,
        questionId: question.id,
        decision: chosen.label,
        rationale: chosen.tradeoff,
        source: "user",
      });
      this.dimensionStatus.set(question.dimension, "confirmed-by-user");
    }

    const lastIdx = this.rounds.length - 1;
    const lastRound = this.rounds[lastIdx];
    if (lastRound) {
      this.rounds[lastIdx] = { ...lastRound, answered: true };
    }
    this.activeRoundQuestions = [];

    if (this.getPendingDimensions().length === 0 || this.rounds.length >= this.maxRounds) {
      this.finalizePendingWithDefaults("Reached convergence limit");
      this.phase = "ready";
    }
  }

  /**
   * Escape hatch (`skip` / `go`): immediately close questioning, record explicit
   * default assumptions for any unresolved dimensions, and prepare `spec-brief.md`.
   */
  public skipToBrief(reason = "User requested immediate convergence"): void {
    if (this.phase === "seed-scan") {
      throw new GrillWorkflowError(
        "READ_FIRST_REQUIRED",
        "Complete read-first seed scan before skipping to spec brief.",
      );
    }
    if (this.activeRoundQuestions.length > 0) {
      this.submitAnswers("defaults");
    }
    this.finalizePendingWithDefaults(reason);
    this.phase = "ready";
  }

  private finalizePendingWithDefaults(reason: string): void {
    for (const dim of this.getPendingDimensions()) {
      this.dimensionStatus.set(dim, "assumed-default");
      const assumption = `${DIMENSION_LABELS[dim]}: follow existing repository conventions (${reason}).`;
      this.addAssumption(assumption);
      this.decisions.push({
        dimension: dim,
        decision: "Follow existing repository conventions",
        rationale: reason,
        source: "default",
      });
    }
  }

  /**
   * Emit deterministic `spec-brief.md` summarizing confirmed decisions,
   * 5-dimension checklist coverage, non-goals, assumptions, and next route.
   */
  public generateSpecBrief(): string {
    if (this.phase !== "ready" && this.phase !== "brief-emitted") {
      throw new GrillWorkflowError(
        "NOT_CONVERGED",
        `Cannot generate spec-brief.md in phase '${this.phase}'; complete all 5 dimensions or call skipToBrief().`,
      );
    }

    this.phase = "brief-emitted";

    const lines: string[] = [
      `# Spec Brief: ${this.title}`,
      "",
      "## Objective",
      this.objective,
      "",
      "## 5-Dimension Readiness Checklist",
      "| Dimension | Status |",
      "| :--- | :--- |",
    ];

    for (const entry of this.getChecklist()) {
      lines.push(`| ${DIMENSION_LABELS[entry.dimension]} | \`${entry.status}\` |`);
    }

    lines.push("", "## Repository Facts (Read-First Scan)");
    if (this.seedFacts.length === 0) {
      lines.push("- No pre-existing repository constraints recorded.");
    } else {
      for (const fact of this.seedFacts) {
        lines.push(`- **${fact.sourcePath}**: ${fact.summary}`);
      }
    }

    lines.push(
      "",
      "## Confirmed Decisions",
      "| Dimension | Decision | Rationale | Source |",
      "| :--- | :--- | :--- | :--- |",
    );
    for (const dec of this.decisions) {
      const esc = (s: string): string => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
      lines.push(
        `| ${DIMENSION_LABELS[dec.dimension]} | ${esc(dec.decision)} | ${esc(dec.rationale)} | \`${dec.source}\` |`,
      );
    }

    lines.push("", "## Non-Goals");
    if (this.nonGoals.length === 0) {
      lines.push("- None explicitly excluded.");
    } else {
      for (const ng of this.nonGoals) {
        lines.push(`- ${ng}`);
      }
    }

    lines.push("", "## Assumptions & Defaults");
    if (this.assumptions.length === 0) {
      lines.push("- All critical decisions were explicitly confirmed.");
    } else {
      for (const item of this.assumptions) {
        lines.push(`- ${item}`);
      }
    }

    lines.push("", "## Recommended Next Step", `- Proceed via \`${this.nextRoute}\`.`, "");

    return lines.join("\n");
  }
}
