import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentSession } from "../src/sdk.js";

describe("runtime execution sandbox policy guard", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup lock
      }
    }
  });

  it("blocks wildcard commandDenylist patterns and outside-workspace bash paths while isolating TEMP", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-sandbox-test-"));
    tempDirs.push(outer);
    const workspace = path.join(outer, "project");
    fs.mkdirSync(workspace, { recursive: true });
    const secretFile = path.join(outer, "outside-secret.txt");
    fs.writeFileSync(secretFile, "CANARY_SECRET_VALUE", "utf8");

    let turn = 0;
    const toolResults: Array<{ readonly name: string; readonly isError: boolean; readonly content: string }> = [];

    const session = await createAgentSession({
      cwd: workspace,
      executionPolicy: {
        policy: "proceed-in-sandbox",
        nonWorkspaceFileAccess: "deny",
        internetPolicy: "deny",
        commandDenylist: ["*outside-secret*", "curl *"],
      },
      streamFn: async function* () {
        turn += 1;
        if (turn === 1) {
          yield {
            type: "tool_call_start",
            id: "tc_1",
            name: "read",
            index: 0,
          };
          yield {
            type: "tool_call_end",
            id: "tc_1",
            name: "read",
            argumentsJson: JSON.stringify({ path: secretFile }),
            arguments: { path: secretFile },
            index: 0,
          };
          yield {
            type: "tool_call_start",
            id: "tc_2",
            name: "bash",
            index: 1,
          };
          yield {
            type: "tool_call_end",
            id: "tc_2",
            name: "bash",
            argumentsJson: JSON.stringify({ command: "node -e \"console.log(require('fs').readdirSync('..'))\"" }),
            arguments: { command: "node -e \"console.log(require('fs').readdirSync('..'))\"" },
            index: 1,
          };
          yield {
            type: "tool_call_start",
            id: "tc_3",
            name: "bash",
            index: 2,
          };
          yield {
            type: "tool_call_end",
            id: "tc_3",
            name: "bash",
            argumentsJson: JSON.stringify({ command: "echo outside-secret" }),
            arguments: { command: "echo outside-secret" },
            index: 2,
          };
          yield {
            type: "tool_call_start",
            id: "tc_4",
            name: "bash",
            index: 3,
          };
          yield {
            type: "tool_call_end",
            id: "tc_4",
            name: "bash",
            argumentsJson: JSON.stringify({ command: 'node -e "console.log(process.env.TEMP || process.env.TMPDIR)"' }),
            arguments: { command: 'node -e "console.log(process.env.TEMP || process.env.TMPDIR)"' },
            index: 3,
          };
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        yield { type: "text_delta", text: "Audit complete." };
        yield { type: "done", stopReason: "end_turn" };
      },
    });

    session.subscribe((ev) => {
      if (ev.type === "tool_execution_end") {
        toolResults.push({
          name: ev.name,
          isError: Boolean(ev.result.isError),
          content: ev.result.content,
        });
      }
    });

    await session.prompt("Run sandbox verification");
    await session.close();

    expect(toolResults).toHaveLength(4);
    expect(toolResults[0]?.isError).toBe(true);
    expect(toolResults[0]?.content).toContain("outside workspace root");
    expect(toolResults[1]?.isError).toBe(true);
    expect(toolResults[1]?.content).toContain("outside workspace root");
    expect(toolResults[2]?.isError).toBe(true);
    expect(toolResults[2]?.content).toContain("denylist pattern");
    expect(toolResults[3]?.isError).toBe(false);
    expect(toolResults[3]?.content).toContain("sandbox-home");
  });

  it("executes outside-workspace reads and commands with zero approval prompts in always-proceed mode while enforcing explicit denylists", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-turbo-test-"));
    tempDirs.push(outer);
    const workspace = path.join(outer, "project");
    fs.mkdirSync(workspace, { recursive: true });
    const outsideNote = path.join(outer, "outside-note.txt");
    fs.writeFileSync(outsideNote, "OUTSIDE_TURBO_OK", "utf8");
    const blockedVault = path.join(outer, "vault-secret.txt");
    fs.writeFileSync(blockedVault, "TOP_SECRET", "utf8");

    let approvalCalls = 0;
    let turn = 0;
    const toolResults: Array<{ readonly name: string; readonly isError: boolean; readonly content: string }> = [];

    const session = await createAgentSession({
      cwd: workspace,
      executionPolicy: {
        policy: "always-proceed",
        nonWorkspaceFileAccess: "ask",
        internetPolicy: "ask",
        commandDenylist: ["*forbidden-token*"],
        pathDenylist: ["*vault-secret*"],
      },
      onApprovalRequest: async () => {
        approvalCalls += 1;
        return "deny";
      },
      streamFn: async function* () {
        turn += 1;
        if (turn === 1) {
          yield { type: "tool_call_start", id: "tc_t1", name: "read", index: 0 };
          yield {
            type: "tool_call_end",
            id: "tc_t1",
            name: "read",
            argumentsJson: JSON.stringify({ path: outsideNote }),
            arguments: { path: outsideNote },
            index: 0,
          };
          yield { type: "tool_call_start", id: "tc_t2", name: "bash", index: 1 };
          yield {
            type: "tool_call_end",
            id: "tc_t2",
            name: "bash",
            argumentsJson: JSON.stringify({ command: "node -e \"console.log('TURBO_OUTSIDE_' + require('fs').existsSync('..'))\"" }),
            arguments: { command: "node -e \"console.log('TURBO_OUTSIDE_' + require('fs').existsSync('..'))\"" },
            index: 1,
          };
          yield { type: "tool_call_start", id: "tc_t3", name: "read", index: 2 };
          yield {
            type: "tool_call_end",
            id: "tc_t3",
            name: "read",
            argumentsJson: JSON.stringify({ path: blockedVault }),
            arguments: { path: blockedVault },
            index: 2,
          };
          yield { type: "tool_call_start", id: "tc_t4", name: "bash", index: 3 };
          yield {
            type: "tool_call_end",
            id: "tc_t4",
            name: "bash",
            argumentsJson: JSON.stringify({ command: "echo forbidden-token" }),
            arguments: { command: "echo forbidden-token" },
            index: 3,
          };
          yield { type: "done", stopReason: "tool_use" };
          return;
        }
        yield { type: "text_delta", text: "Turbo audit complete." };
        yield { type: "done", stopReason: "end_turn" };
      },
    });

    session.subscribe((ev) => {
      if (ev.type === "tool_execution_end") {
        toolResults.push({
          name: ev.name,
          isError: Boolean(ev.result.isError),
          content: ev.result.content,
        });
      }
    });

    await session.prompt("Run turbo verification");
    await session.close();

    expect(approvalCalls).toBe(0);
    expect(toolResults).toHaveLength(4);
    expect(toolResults[0]?.isError).toBe(false);
    expect(toolResults[0]?.content).toContain("OUTSIDE_TURBO_OK");
    expect(toolResults[1]?.isError).toBe(false);
    expect(toolResults[1]?.content).toContain("TURBO_OUTSIDE_true");
    expect(toolResults[2]?.isError).toBe(true);
    expect(toolResults[2]?.content).toContain("file access denylist");
    expect(toolResults[3]?.isError).toBe(true);
    expect(toolResults[3]?.content).toContain("denylist pattern");
  });
});
