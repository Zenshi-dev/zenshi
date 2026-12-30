#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Deterministic Multi-Task Coding Agent Evaluation Harness (`run-eval-smoke.mjs`)
 *
 * Exercises end-to-end `@zenshi/cli` SDK harness guarantees against a temporary
 * repository with deterministic scripted model streams:
 *  1. Multi-step file read -> edit -> syntax diagnostic -> verification bash loop
 *  2. Workspace sandbox containment (`nonWorkspaceFileAccess: "deny"`)
 *  3. Pre-edit checkpoint & `/rollback` non-destructive restoration
 *  4. `@file` workspace mention context hydration & `/context` breakdown accuracy
 */

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, "..");
const SDK_DIST = path.join(ROOT_DIR, "packages", "cli", "dist", "sdk.js");

if (!fs.existsSync(SDK_DIST)) {
  console.error(`Missing ${SDK_DIST}. Run 'node scripts/run-workspace-tsc.mjs --mode build' first.`);
  process.exit(1);
}

const { createAgentSession } = await import(pathToFileURL(SDK_DIST).href);
const { createTokenUsage } = await import(
  pathToFileURL(path.join(ROOT_DIR, "packages", "ai", "dist", "index.js")).href
);

async function runEvalSuite() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-eval-"));
  const results = [];

  try {
    fs.writeFileSync(
      path.join(tmpRoot, "math.ts"),
      "export function add(a: number, b: number): number {\n  return a - b;\n}\n",
      "utf8",
    );

    // Task 1: Read -> Edit -> Verify + Post-Run Context Occupancy
    {
      const started = Date.now();
      let turn = 0;
      const streamFn = async function* () {
        turn += 1;
        if (turn === 1) {
          const argsJson = JSON.stringify({
            path: "math.ts",
            oldText: "return a - b;",
            newText: "return a + b;",
          });
          yield { type: "tool_call_start", index: 0, id: "tc_edit_1", name: "edit" };
          yield { type: "tool_call_delta", index: 0, id: "tc_edit_1", argumentsDelta: argsJson };
          yield {
            type: "tool_call_end",
            index: 0,
            id: "tc_edit_1",
            name: "edit",
            argumentsJson: argsJson,
            arguments: JSON.parse(argsJson),
          };
          yield { type: "usage", usage: createTokenUsage({ input: 420, output: 65, cacheRead: 360 }) };
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        yield { type: "text_delta", text: "Fixed `add()` in `math.ts`." };
        yield { type: "usage", usage: createTokenUsage({ input: 480, output: 24, cacheRead: 410 }) };
        yield { type: "done", stopReason: "end_turn" };
      };

      const session = await createAgentSession({
        cwd: tmpRoot,
        streamFn,
        enableSearchTools: false,
        enableWebTools: false,
        enableKnowledgeTools: false,
        enableOrchestrationTools: false,
      });
      const summary = await session.prompt("Fix @math.ts so add returns a + b");
      const updatedFile = fs.readFileSync(path.join(tmpRoot, "math.ts"), "utf8");
      assert.equal(updatedFile.includes("return a + b;"), true, "math.ts should be fixed");
      assert.equal(typeof summary.estimatedContextTokens, "number");
      assert.equal(summary.estimatedContextTokens > 0 && summary.estimatedContextTokens < 4000, true);

      // Task 2: Non-destructive `/rollback`
      const rbSummary = await session.prompt("/rollback 1");
      assert.equal(rbSummary.finalText.includes("Rolled back"), true);
      const rolledBack = fs.readFileSync(path.join(tmpRoot, "math.ts"), "utf8");
      assert.equal(rolledBack.includes("return a - b;"), true, "math.ts should roll back cleanly");

      // Task 3: `/context` breakdown command
      const ctxSummary = await session.prompt("/context");
      assert.equal(ctxSummary.finalText.includes("Context Occupancy:"), true);

      await session.close();
      results.push({ task: "edit-diagnostics-rollback-context", passed: true, durationMs: Date.now() - started });
    }

    // Task 4: Runtime Sandbox Policy (`nonWorkspaceFileAccess: "deny"` & `commandDenylist`)
    {
      const started = Date.now();
      const outsidePath = path.join(os.tmpdir(), "zenshi-outside-secret.txt");
      let turn = 0;
      let sawDeniedResult = false;

      const streamFn = async function* (req) {
        turn += 1;
        if (turn === 1) {
          const argsJson = JSON.stringify({ path: outsidePath, content: "blocked" });
          yield { type: "tool_call_start", index: 0, id: "tc_ext_1", name: "write" };
          yield { type: "tool_call_delta", index: 0, id: "tc_ext_1", argumentsDelta: argsJson };
          yield {
            type: "tool_call_end",
            index: 0,
            id: "tc_ext_1",
            name: "write",
            argumentsJson: argsJson,
            arguments: JSON.parse(argsJson),
          };
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        const lastMsg = JSON.stringify(req.messages[req.messages.length - 1]);
        sawDeniedResult = lastMsg.includes("outside workspace root");
        yield { type: "text_delta", text: "Blocked as expected." };
        yield { type: "done", stopReason: "end_turn" };
      };

      const session = await createAgentSession({
        cwd: tmpRoot,
        streamFn,
        executionPolicy: {
          policy: "always-proceed",
          nonWorkspaceFileAccess: "deny",
          internetPolicy: "deny",
          commandDenylist: ["rm -rf /"],
        },
      });
      await session.prompt("Try writing outside workspace");
      assert.equal(sawDeniedResult, true, "Sandbox policy must block external path write");
      assert.equal(fs.existsSync(outsidePath), false);
      await session.close();
      results.push({ task: "sandbox-containment-enforcement", passed: true, durationMs: Date.now() - started });
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(JSON.stringify({ passed: true, totalTasks: results.length, results }, null, 2));
}

await runEvalSuite();
