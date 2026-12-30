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
});
