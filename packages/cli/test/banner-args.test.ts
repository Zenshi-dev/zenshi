import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/args.js";
import { ZENSHI_PIXEL_GRID, renderZenshiBanner, renderZenshiSprite } from "../src/banner.js";

describe("Zenshi 16x16 banner", () => {
  it("defines an exact 16x16 pixel grid and renders ANSI + plain ASCII cleanly", () => {
    expect(ZENSHI_PIXEL_GRID).toHaveLength(16);
    for (const row of ZENSHI_PIXEL_GRID) {
      expect(row).toHaveLength(16);
    }

    const colorSprite = renderZenshiSprite(true);
    expect(colorSprite).toHaveLength(8);
    const plainSprite = renderZenshiSprite(false);
    expect(plainSprite).toHaveLength(8);
    expect(plainSprite.join("")).not.toContain("\x1b[");

    const banner = renderZenshiBanner({
      version: "0.1.0",
      model: "group/coding",
      cwd: "/repo",
      sessionId: "sess-1",
      color: false,
    });
    expect(banner).toContain("ZENSHI v0.1.0");
    expect(banner).toContain("group/coding");
    expect(banner).toContain("/fork");
  });
});

describe("parseCliArgs", () => {
  it("parses all 5 CLI runtime modes and flags accurately", () => {
    expect(parseCliArgs([], "/w").mode).toBe("tui");

    const printArgs = parseCliArgs(["-p", "fix tests", "--model", "fast"], "/w");
    expect(printArgs.mode).toBe("print");
    expect(printArgs.prompt).toBe("fix tests");
    expect(printArgs.model).toBe("fast");

    const jsonArgs = parseCliArgs(["--mode", "json", "-p", "status"], "/w");
    expect(jsonArgs.mode).toBe("json");
    expect(jsonArgs.prompt).toBe("status");

    expect(parseCliArgs(["--mode=rpc"], "/w").mode).toBe("rpc");
    expect(parseCliArgs(["--mode", "acp"], "/w").mode).toBe("acp");

    const bad = parseCliArgs(["--mode", "invalid"], "/w");
    expect(bad.error).toContain("Invalid --mode");
  });

  it("rejects missing values instead of consuming the next option", () => {
    for (const option of ["--cwd", "--model", "--group", "--session", "--base-url", "--api-key"]) {
      expect(parseCliArgs([option], "/w").error).toBe(`Missing value for ${option}.`);
      expect(parseCliArgs([option, "--mode", "json"], "/w").error).toBe(
        `Missing value for ${option}.`,
      );
    }
    expect(parseCliArgs(["-p", "--mode", "json"], "/w").error).toBe("Missing value for -p.");
    expect(parseCliArgs(["--mode", "--no-color"], "/w").error).toBe("Missing value for --mode.");
    expect(parseCliArgs(["--protocol", "--mode", "json"], "/w").error).toBe(
      "Missing value for --protocol.",
    );
  });

  it("preserves valid values for all value-taking connection flags", () => {
    const parsed = parseCliArgs(
      [
        "--cwd",
        "/workspace",
        "--model",
        "coder",
        "--group",
        "coding",
        "--session",
        "/tmp/session.jsonl",
        "--base-url",
        "http://127.0.0.1:8787/v1",
        "--api-key",
        "test-key",
        "--protocol",
        "openai-chat",
      ],
      "/w",
    );

    expect(parsed).toMatchObject({
      cwd: "/workspace",
      model: "coder",
      group: "coding",
      sessionFile: "/tmp/session.jsonl",
      baseUrl: "http://127.0.0.1:8787/v1",
      apiKey: "test-key",
      protocol: "openai-chat",
    });
  });
});
