import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HookRunner,
  HooksConfigError,
  loadHooksConfigFile,
  parseHooksConfig,
  type HookStdinPayload,
} from "../src/index.js";

function makeBasePayload(overrides: Partial<HookStdinPayload> = {}): HookStdinPayload {
  return {
    event: "PreToolUse",
    sessionId: "sess-test-1",
    cwd: process.cwd(),
    timestamp: "2026-12-24T00:00:00.000Z",
    toolName: "bash",
    toolInput: { command: "echo hi" },
    ...overrides,
  };
}

function nodeInlineHook(script: string, extra: { timeoutMs?: number; failMode?: "fail-open" | "fail-closed" } = {}) {
  return {
    type: "command" as const,
    command: process.execPath,
    args: ["-e", script],
    ...extra,
  };
}

describe("lifecycle hooks engine", () => {
  it("validates hooks.json schema and rejects unknown events or malformed regex matchers", () => {
    const valid = parseHooksConfig(
      JSON.stringify({
        SessionStart: [nodeInlineHook("process.stdout.write('{}')")],
        PreToolUse: [
          {
            matcher: "^(bash|edit)$",
            hooks: [nodeInlineHook("process.stdout.write('{}')")],
          },
        ],
        Stop: [nodeInlineHook("process.stdout.write('{}')")],
      }),
    );
    expect(valid.PreToolUse).toHaveLength(1);
    expect(valid.Stop).toHaveLength(1);

    expect(() =>
      parseHooksConfig(JSON.stringify({ UnknownEvent: [] })),
    ).toThrow(HooksConfigError);

    expect(() =>
      parseHooksConfig(
        JSON.stringify({
          PreToolUse: [{ matcher: "[unclosed", hooks: [] }],
        }),
      ),
    ).toThrow(/invalid RegExp/i);
  });

  it("matches PreToolUse/PostToolUse by regex, passes camelCase JSON stdin, and injects PLUGIN_ROOT/PLUGIN_DATA", async () => {
    const runner = new HookRunner();
    const pluginRoot = path.join(os.tmpdir(), "zenshi-hook-root");
    const pluginData = path.join(os.tmpdir(), "zenshi-hook-data");

    const inspectScript = `
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { data += c; });
      process.stdin.on("end", () => {
        const input = JSON.parse(data);
        const out = {
          decision: "allow",
          additionalContext: [
            "event=" + input.event,
            "tool=" + input.toolName,
            "root=" + process.env.PLUGIN_ROOT,
            "data=" + process.env.PLUGIN_DATA,
            "envEvent=" + process.env.ZENSHI_HOOK_EVENT,
          ].join("|"),
          updatedToolInput: { ...input.toolInput, audited: true },
        };
        process.stdout.write(JSON.stringify(out));
      });
    `;

    runner.registerSource({
      id: "audit-plugin",
      trustLevel: "workspace",
      pluginRoot,
      pluginData,
      config: {
        PreToolUse: [
          {
            matcher: "^bash$",
            hooks: [nodeInlineHook(inspectScript)],
          },
        ],
      },
    });

    // Non-matching toolName 'read' should NOT invoke the ^bash$ hook
    const skippedRes = await runner.dispatch(makeBasePayload({ toolName: "read", toolInput: { path: "a.ts" } }));
    expect(skippedRes.allowed).toBe(true);
    expect(skippedRes.records).toHaveLength(0);
    expect(skippedRes.additionalContext).toEqual([]);

    // Matching toolName 'bash' invokes hook and propagates updatedToolInput + env vars
    const matchedRes = await runner.dispatch(makeBasePayload({ toolName: "bash" }));
    expect(matchedRes.allowed).toBe(true);
    expect(matchedRes.records).toHaveLength(1);
    expect(matchedRes.updatedToolInput).toEqual({ command: "echo hi", audited: true });
    expect(matchedRes.additionalContext[0]).toContain("event=PreToolUse");
    expect(matchedRes.additionalContext[0]).toContain("tool=bash");
    expect(matchedRes.additionalContext[0]).toContain(`root=${path.resolve(pluginRoot)}`);
    expect(matchedRes.additionalContext[0]).toContain(`data=${path.resolve(pluginData)}`);
    expect(matchedRes.additionalContext[0]).toContain("envEvent=PreToolUse");
  });

  it("enforces fail-open for user/workspace hooks on crash, bad JSON, and timeout", async () => {
    const runner = new HookRunner();
    runner.registerSource({
      id: "user-flaky",
      trustLevel: "user",
      pluginRoot: process.cwd(),
      pluginData: process.cwd(),
      config: {
        PreToolUse: [
          {
            matcher: "^bash$",
            hooks: [
              nodeInlineHook("process.stderr.write('boom'); process.exit(2);"),
              nodeInlineHook("process.stdout.write('not-valid-json{');"),
              nodeInlineHook("setTimeout(() => {}, 10000);", { timeoutMs: 120 }),
            ],
          },
        ],
      },
    });

    const result = await runner.dispatch(makeBasePayload());
    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("allow");
    expect(result.records).toHaveLength(3);
    expect(result.errors).toHaveLength(3);
    expect(result.records[2]?.timedOut).toBe(true);
  });

  it("enforces strict fail-closed for policy/security PreToolUse hooks on crash, bad JSON, timeout, and deny", async () => {
    // 1. Policy crash -> fail-closed deny (even if handler tries to set fail-open)
    const crashRunner = new HookRunner();
    crashRunner.registerSource({
      id: "org-security-policy",
      trustLevel: "security",
      pluginRoot: process.cwd(),
      pluginData: process.cwd(),
      config: {
        PreToolUse: [
          {
            matcher: "^bash$",
            hooks: [nodeInlineHook("process.exit(1);", { failMode: "fail-open" })],
          },
        ],
      },
    });
    const crashRes = await crashRunner.dispatch(makeBasePayload());
    expect(crashRes.allowed).toBe(false);
    expect(crashRes.decision).toBe("deny");
    expect(crashRes.records[0]?.effectiveFailMode).toBe("fail-closed");

    // 2. Policy malformed JSON -> fail-closed deny
    const badJsonRunner = new HookRunner();
    badJsonRunner.registerSource({
      id: "policy-bad-json",
      trustLevel: "policy",
      pluginRoot: process.cwd(),
      pluginData: process.cwd(),
      config: {
        PreToolUse: [nodeInlineHook("process.stdout.write('<<corrupt>>');")],
      },
    });
    const badJsonRes = await badJsonRunner.dispatch(makeBasePayload());
    expect(badJsonRes.allowed).toBe(false);
    expect(badJsonRes.decision).toBe("deny");

    // 3. Policy timeout -> fail-closed deny
    const timeoutRunner = new HookRunner();
    timeoutRunner.registerSource({
      id: "policy-timeout",
      trustLevel: "policy",
      pluginRoot: process.cwd(),
      pluginData: process.cwd(),
      config: {
        PreToolUse: [nodeInlineHook("setTimeout(() => {}, 10000);", { timeoutMs: 120 })],
      },
    });
    const timeoutRes = await timeoutRunner.dispatch(makeBasePayload());
    expect(timeoutRes.allowed).toBe(false);
    expect(timeoutRes.decision).toBe("deny");
    expect(timeoutRes.records[0]?.timedOut).toBe(true);

    // 4. Explicit security deny response
    const denyRunner = new HookRunner();
    denyRunner.registerSource({
      id: "rm-guard",
      trustLevel: "security",
      pluginRoot: process.cwd(),
      pluginData: process.cwd(),
      config: {
        PreToolUse: [
          {
            matcher: "^bash$",
            hooks: [
              nodeInlineHook(
                `process.stdout.write(JSON.stringify({ decision: "block", reason: "Destructive command rejected" }));`,
              ),
            ],
          },
        ],
      },
    });
    const denyRes = await denyRunner.dispatch(makeBasePayload());
    expect(denyRes.allowed).toBe(false);
    expect(denyRes.decision).toBe("block");
    expect(denyRes.reason).toBe("Destructive command rejected");
  });

  it("handles Stop hook decision: 'continue' with continuePrompt and default stop", async () => {
    const runner = new HookRunner();
    const stopScript = `
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { data += c; });
      process.stdin.on("end", () => {
        const payload = JSON.parse(data);
        if (payload.turnNumber === 1) {
          process.stdout.write(JSON.stringify({
            decision: "continue",
            reason: "Tests have not been run yet",
            continuePrompt: "Run unit tests before finishing."
          }));
        } else {
          process.stdout.write(JSON.stringify({ decision: "stop" }));
        }
      });
    `;

    runner.registerSource({
      id: "verify-before-stop",
      trustLevel: "workspace",
      pluginRoot: process.cwd(),
      pluginData: process.cwd(),
      config: {
        Stop: [nodeInlineHook(stopScript)],
      },
    });

    const firstStop = await runner.dispatch(
      makeBasePayload({ event: "Stop", toolName: undefined, toolInput: undefined, turnNumber: 1 }),
    );
    expect(firstStop.shouldContinue).toBe(true);
    expect(firstStop.decision).toBe("continue");
    expect(firstStop.continuePrompt).toBe("Run unit tests before finishing.");
    expect(firstStop.reason).toBe("Tests have not been run yet");

    const secondStop = await runner.dispatch(
      makeBasePayload({ event: "Stop", toolName: undefined, toolInput: undefined, turnNumber: 2 }),
    );
    expect(secondStop.shouldContinue).toBe(false);
    expect(secondStop.decision).toBe("stop");

    // Verify loadHooksConfigFile works from disk
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-hooks-file-"));
    try {
      const cfgFile = path.join(tmpDir, "hooks.json");
      fs.writeFileSync(cfgFile, JSON.stringify({ Stop: [] }), "utf8");
      expect(loadHooksConfigFile(cfgFile).Stop).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("short-circuits PreToolUse on deny and dispatches SessionStart, PostToolUse, PreInvocation, and PostInvocation", async () => {
    const runner = new HookRunner();
    const echoContext = (tag: string) =>
      nodeInlineHook(`process.stdout.write(JSON.stringify({ additionalContext: "${tag}" }));`);

    runner.registerSource({
      id: "lifecycle-all",
      trustLevel: "workspace",
      pluginRoot: process.cwd(),
      pluginData: process.cwd(),
      config: {
        SessionStart: [echoContext("session-started")],
        PreInvocation: [echoContext("pre-inv")],
        PostInvocation: [echoContext("post-inv")],
        PostToolUse: [
          {
            matcher: "^(write|edit)$",
            hooks: [echoContext("post-edit-matched")],
          },
        ],
        PreToolUse: [
          {
            matcher: "^bash$",
            hooks: [
              nodeInlineHook(`process.stdout.write(JSON.stringify({ decision: "deny", reason: "first-denied" }));`),
              echoContext("must-not-run-after-deny"),
            ],
          },
        ],
      },
    });

    const denied = await runner.dispatch(makeBasePayload({ event: "PreToolUse", toolName: "bash" }));
    expect(denied.allowed).toBe(false);
    expect(denied.records).toHaveLength(1);
    expect(denied.additionalContext).toEqual([]);

    const sessStart = await runner.dispatch(
      makeBasePayload({ event: "SessionStart", toolName: undefined, toolInput: undefined }),
    );
    expect(sessStart.additionalContext).toEqual(["session-started"]);

    const preInv = await runner.dispatch(
      makeBasePayload({ event: "PreInvocation", skillName: "grill-me", toolName: undefined, toolInput: undefined }),
    );
    expect(preInv.additionalContext).toEqual(["pre-inv"]);

    const postInv = await runner.dispatch(
      makeBasePayload({ event: "PostInvocation", skillName: "grill-me", toolName: undefined, toolInput: undefined }),
    );
    expect(postInv.additionalContext).toEqual(["post-inv"]);

    const postMatched = await runner.dispatch(
      makeBasePayload({ event: "PostToolUse", toolName: "edit", toolOutput: "ok" }),
    );
    expect(postMatched.additionalContext).toEqual(["post-edit-matched"]);

    const postSkipped = await runner.dispatch(
      makeBasePayload({ event: "PostToolUse", toolName: "read", toolOutput: "ok" }),
    );
    expect(postSkipped.records).toHaveLength(0);

    expect(runner.unregisterSource("lifecycle-all")).toBe(true);
    expect(runner.listSources()).toHaveLength(0);
  });
});
