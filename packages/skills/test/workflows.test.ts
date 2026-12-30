import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  filterActiveMemories,
  GRILL_DIMENSIONS,
  GrillMeSession,
  GrillWorkflowError,
  MemoryConfirmationError,
  MemoryCurationGate,
  PlanSession,
  PlanWorkflowError,
  validatePlanDag,
  type GrillQuestion,
  type MemoryEntryRecord,
} from "../src/index.js";

function sampleQuestion(id: string, dimension: (typeof GRILL_DIMENSIONS)[number]): GrillQuestion {
  return {
    id,
    dimension,
    prompt: `Decide ${dimension} strategy?`,
    options: [
      { id: "a", label: "Strict minimal default", tradeoff: "Low complexity, fast delivery", recommended: true },
      { id: "b", label: "Full configurable mode", tradeoff: "Flexible but higher surface area" },
    ],
  };
}

describe("/grill-me state machine and spec-brief.md generator", () => {
  it("enforces read-first scan, max 3 questions per round, 5-dimension checklist, and generates spec-brief.md", () => {
    const session = new GrillMeSession({
      title: "Plugin Registry Caching",
      objective: "Add deterministic offline caching for signed plugin downloads.",
      nonGoals: ["Remote multi-region replication"],
      recommendedNextRoute: "/plan",
    });

    expect(session.getPhase()).toBe("seed-scan");
    expect(session.getPendingDimensions()).toEqual([...GRILL_DIMENSIONS]);

    // Must NOT ask questions before read-first scan
    expect(() => session.askQuestionBatch([sampleQuestion("q1", "scope")])).toThrow(
      GrillWorkflowError,
    );

    // Record read-first repo facts (covers 2 dimensions automatically)
    session.recordSeedScan([
      {
        id: "f1",
        sourcePath: "packages/plugin-host/src/lockfile.ts",
        summary: "Lockfile already pins SHA-256 checksums per version.",
        coversDimensions: ["security-permissions", "interface-data"],
      },
    ]);
    expect(session.getPhase()).toBe("questioning");
    expect(session.getPendingDimensions()).toEqual([
      "scope",
      "failure-edge-cases",
      "acceptance-criteria",
    ]);

    // Reject >3 questions in a single round
    expect(() =>
      session.askQuestionBatch([
        sampleQuestion("q1", "scope"),
        sampleQuestion("q2", "failure-edge-cases"),
        sampleQuestion("q3", "acceptance-criteria"),
        sampleQuestion("q4", "interface-data"),
      ]),
    ).toThrow(/1 to 3 questions/);

    // Ask 2 questions in Round 1 and answer them (one chosen, one default)
    const round1 = session.askQuestionBatch([
      sampleQuestion("q1", "scope"),
      sampleQuestion("q2", "failure-edge-cases"),
    ]);
    expect(round1.round).toBe(1);

    session.submitAnswers([
      { questionId: "q1", selectedOptionId: "b" },
      { questionId: "q2", selectedOptionId: "default" },
    ]);
    expect(session.getPendingDimensions()).toEqual(["acceptance-criteria"]);

    // Ask Round 2 for the remaining dimension and confirm via freeform text
    session.askQuestionBatch([sampleQuestion("q3", "acceptance-criteria")]);
    session.submitAnswers([
      {
        questionId: "q3",
        freeformText: "All vitest offline cache tests pass with zero network calls.",
      },
    ]);

    expect(session.getPhase()).toBe("ready");
    expect(session.getPendingDimensions()).toEqual([]);

    const brief = session.generateSpecBrief();
    expect(session.getPhase()).toBe("brief-emitted");
    expect(brief).toContain("# Spec Brief: Plugin Registry Caching");
    expect(brief).toContain("packages/plugin-host/src/lockfile.ts");
    expect(brief).toContain("Full configurable mode");
    expect(brief).toContain("All vitest offline cache tests pass with zero network calls.");
    expect(brief).toContain("Remote multi-region replication");
    expect(brief).toContain("Proceed via `/plan`");
  });

  it("supports escape hatch skipToBrief() filling unresolved dimensions with recorded defaults", () => {
    const session = new GrillMeSession({
      title: "Quick Refactor",
      objective: "Extract helper utilities cleanly.",
    });
    session.recordSeedScan([]);
    session.skipToBrief("User typed skip");

    expect(session.getPhase()).toBe("ready");
    expect(session.getPendingDimensions()).toEqual([]);

    const brief = session.generateSpecBrief();
    expect(brief).toContain("`assumed-default`");
    expect(brief).toContain("User typed skip");
  });

  it("enforces maxRounds convergence, supports 'defaults' shortcut, and validates single recommended option", () => {
    const session = new GrillMeSession({
      title: "Bounded Rounds",
      objective: "Ensure questioning converges at maxRounds.",
      maxRounds: 1,
    });
    session.recordSeedScan([]);

    // Reject question with 0 recommended defaults
    expect(() =>
      session.askQuestionBatch([
        {
          id: "bad-q",
          dimension: "scope",
          prompt: "Missing recommendation?",
          options: [
            { id: "a", label: "A", tradeoff: "t1" },
            { id: "b", label: "B", tradeoff: "t2" },
          ],
        },
      ]),
    ).toThrow(/exactly 1 recommended default/);

    session.askQuestionBatch([sampleQuestion("q1", "scope")]);
    session.submitAnswers("defaults");

    // Converged immediately upon hitting maxRounds = 1
    expect(session.getPhase()).toBe("ready");
    expect(session.getPendingDimensions()).toEqual([]);
    expect(() => session.askQuestionBatch([sampleQuestion("q2", "interface-data")])).toThrow(
      GrillWorkflowError,
    );
  });
});

describe("/plan state machine and DAG validator", () => {
  it("blocks mutating tools during read-only analysis, validates DAG waves, and emits plan.md", () => {
    const plan = new PlanSession({
      title: "Skills Loader Rollout",
      goal: "Introduce progressive-disclosure skills and hooks cleanly.",
    });

    // Read-only phase guard
    expect(() => plan.checkToolAllowed("read")).not.toThrow();
    expect(() => plan.checkToolAllowed("write")).toThrow(PlanWorkflowError);
    expect(() => plan.checkToolAllowed("edit")).toThrow(PlanWorkflowError);
    expect(() => plan.checkToolAllowed("bash")).toThrow(PlanWorkflowError);

    plan.recordFinding({
      filePath: "packages/core/src/prompt.ts",
      summary: "Base prompt + 4 tools measure 615 tokens; prefix must stay immutable.",
    });
    plan.finishReadOnlyAnalysis();

    // Detect cycles and missing dependencies
    const cyclic = validatePlanDag([
      {
        id: "T1",
        title: "A",
        description: "A",
        dependsOn: ["T2"],
        targetFiles: [],
        verificationCommands: [],
      },
      {
        id: "T2",
        title: "B",
        description: "B",
        dependsOn: ["T1"],
        targetFiles: [],
        verificationCommands: [],
      },
    ]);
    expect(cyclic.valid).toBe(false);
    expect(cyclic.errors[0]).toMatch(/cycle/i);

    const validation = plan.setTasks([
      {
        id: "T1",
        title: "Implement frontmatter parser",
        description: "Strict zero-dep YAML frontmatter parser.",
        dependsOn: [],
        targetFiles: ["packages/skills/src/frontmatter.ts"],
        verificationCommands: ["pnpm.cmd --filter @zenshi/skills test"],
      },
      {
        id: "T2",
        title: "Implement token budgeter",
        description: "Conservative estimator and 24KB rule truncation.",
        dependsOn: [],
        targetFiles: ["packages/skills/src/budget.ts"],
        verificationCommands: ["pnpm.cmd --filter @zenshi/skills test"],
      },
      {
        id: "T3",
        title: "Wire 4-layer SkillLoader",
        description: "Combine discovery, budget, and lazy turn injection.",
        dependsOn: ["T1", "T2"],
        targetFiles: ["packages/skills/src/loader.ts"],
        verificationCommands: ["pnpm.cmd --filter @zenshi/skills typecheck"],
        risk: "medium",
        rollbackHint: "Revert loader.ts and restore stub export.",
      },
    ]);

    expect(validation.valid).toBe(true);
    expect(validation.waves).toEqual([["T1", "T2"], ["T3"]]);

    plan.approvePlan();
    expect(plan.getPhase()).toBe("approved");

    const md = plan.generatePlanMarkdown();
    expect(md).toContain("```mermaid");
    expect(md).toContain("T1 --> T3");
    expect(md).toContain("T2 --> T3");
    expect(md).toContain("### Wave 1");
    expect(md).toContain("### Wave 2");
    expect(md).toContain("Status: `approved`");

    // Validate missing dependency, self-dependency, and duplicate task ID rejection
    const badDag = validatePlanDag([
      {
        id: "X1",
        title: "Dup 1",
        description: "desc",
        dependsOn: ["X1", "MISSING"],
        targetFiles: [],
        verificationCommands: [],
      },
      {
        id: "X1",
        title: "Dup 2",
        description: "desc",
        dependsOn: [],
        targetFiles: [],
        verificationCommands: [],
      },
    ]);
    expect(badDag.valid).toBe(false);
    expect(badDag.errors.some((e) => e.includes("Duplicate"))).toBe(true);
    expect(badDag.errors.some((e) => e.includes("cannot depend on itself"))).toBe(true);
    expect(badDag.errors.some((e) => e.includes("missing task"))).toBe(true);
  });
});

describe("/memory and /learn explicit user-confirmation diff gate", () => {
  it("forbids silent persistence, verifies diff previews, handles rejection, and commits only with valid user token", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-mem-"));
    try {
      const gate = new MemoryCurationGate();
      const ruleFile = path.join(tmpDir, ".zenshi", "rules", "windows-shell.md");
      const memoryFile = path.join(tmpDir, ".zenshi", "memory.json");

      // 1. Stage rule proposal — MUST NOT write to disk yet
      const proposal = gate.propose({
        targetKind: "project-rule",
        targetPath: ruleFile,
        action: "add",
        key: "powershell-semicolon",
        summary: "Use semicolon instead of && in Windows PowerShell 5.1",
        provenance: "Session build failure fix",
        proposedContent: "Always separate PowerShell 5.1 commands with `;` and invoke `pnpm.cmd`.",
      });

      expect(fs.existsSync(ruleFile)).toBe(false);
      expect(proposal.status).toBe("pending");
      expect(proposal.diffPreview).toContain("--- a/windows-shell.md");
      expect(proposal.diffPreview).toContain("+++ b/windows-shell.md");
      expect(proposal.diffPreview).toContain("+Always separate PowerShell 5.1 commands");

      // 2. Attempting to commit without confirmation MUST throw and write nothing
      expect(() => gate.commit(proposal.id, undefined)).toThrow(MemoryConfirmationError);
      expect(fs.existsSync(ruleFile)).toBe(false);

      // 3. Confirm with user edit -> commit succeeds atomically
      const token = gate.confirm(proposal.id, {
        confirmedBy: "user",
        editedAfterContent: `${proposal.afterContent}<!-- reviewed-by-user -->\n`,
      });

      // Forged token with wrong hash MUST fail
      expect(() =>
        gate.commit(proposal.id, { ...token, contentHash: "0".repeat(64) }),
      ).toThrow(MemoryConfirmationError);
      expect(fs.existsSync(ruleFile)).toBe(false);

      // Genuine token commits atomically
      const commitRes = gate.commit(proposal.id, token);
      expect(commitRes.bytesWritten).toBeGreaterThan(0);
      expect(fs.existsSync(ruleFile)).toBe(true);
      const writtenRule = fs.readFileSync(ruleFile, "utf8");
      expect(writtenRule).toContain("<!-- reviewed-by-user -->");
      expect(writtenRule).toContain("zenshi:rule:powershell-semicolon:start");

      // Double-commit MUST fail
      expect(() => gate.commit(proposal.id, token)).toThrow(MemoryConfirmationError);

      // 4. Rejection permanently blocks commit and leaves file untouched
      const rejectedProp = gate.propose({
        targetKind: "session-memory",
        targetPath: memoryFile,
        action: "add",
        key: "bad-guess",
        summary: "Unverified assumption",
        provenance: "Speculation",
        proposedContent: "Should never persist.",
      });
      gate.reject(rejectedProp.id, "Not durable");
      expect(() => gate.commit(rejectedProp.id, token)).toThrow(MemoryConfirmationError);
      expect(fs.existsSync(memoryFile)).toBe(false);

      // 5. Confirmed session-memory JSON persistence + expiration filtering
      const memProp = gate.propose({
        targetKind: "session-memory",
        targetPath: memoryFile,
        action: "add",
        key: "preferred-formatter",
        summary: "Repository uses strict NodeNext ESM imports with .js extensions",
        provenance: "tsconfig.base.json",
        proposedContent: "Always use explicit .js extensions in TypeScript relative imports.",
        expiresAt: "2027-01-01T00:00:00.000Z",
      });
      const memToken = gate.confirm(memProp.id, { confirmedBy: "user" });
      gate.commit(memProp.id, memToken);

      const stored = JSON.parse(fs.readFileSync(memoryFile, "utf8")) as MemoryEntryRecord[];
      expect(stored).toHaveLength(1);
      expect(stored[0]?.key).toBe("preferred-formatter");
      expect(filterActiveMemories(stored, new Date("2026-12-25T00:00:00.000Z"))).toHaveLength(1);
      expect(filterActiveMemories(stored, new Date("2028-01-01T00:00:00.000Z"))).toHaveLength(0);

      // 6. Idempotent update & removal of an existing project rule via explicit confirmation
      const updateProp = gate.propose({
        targetKind: "project-rule",
        targetPath: ruleFile,
        action: "update",
        key: "powershell-semicolon",
        summary: "PowerShell 5.1 command chaining rule",
        provenance: "Updated guidance",
        proposedContent: "Use `;` and check `$LASTEXITCODE` in PowerShell 5.1.",
      });
      const updateToken = gate.confirm(updateProp.id, { confirmedBy: "user" });
      gate.commit(updateProp.id, updateToken);
      const updatedRuleText = fs.readFileSync(ruleFile, "utf8");
      expect(updatedRuleText).toContain("check `$LASTEXITCODE`");
      expect(updatedRuleText.match(/zenshi:rule:powershell-semicolon:start/g)).toHaveLength(1);

      const removeMemProp = gate.propose({
        targetKind: "session-memory",
        targetPath: memoryFile,
        action: "remove",
        key: "preferred-formatter",
        summary: "Remove obsolete preference",
        provenance: "User cleanup",
        proposedContent: "",
      });
      const removeMemToken = gate.confirm(removeMemProp.id, { confirmedBy: "user" });
      gate.commit(removeMemProp.id, removeMemToken);
      expect(JSON.parse(fs.readFileSync(memoryFile, "utf8"))).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
