import { describe, expect, it } from "vitest";
import { parseCliPluginSource } from "../src/plugin-cmd.js";

describe("parseCliPluginSource", () => {
  it("classifies GitHub shorthand, prefixed, and URL specs", () => {
    expect(parseCliPluginSource("github:acme/zenshi-hello")).toEqual({
      kind: "github",
      normalized: "acme/zenshi-hello",
    });
    expect(parseCliPluginSource("acme/zenshi-hello")).toEqual({
      kind: "github",
      normalized: "acme/zenshi-hello",
    });
    expect(parseCliPluginSource("https://github.com/acme/zenshi-hello")).toEqual({
      kind: "github",
      normalized: "https://github.com/acme/zenshi-hello",
    });
  });

  it("classifies npm prefixed and scoped packages", () => {
    expect(parseCliPluginSource("npm:zenshi-ext-demo@1.2.0")).toEqual({
      kind: "npm",
      normalized: "zenshi-ext-demo@1.2.0",
    });
    expect(parseCliPluginSource("@acme/zenshi-ext")).toEqual({
      kind: "npm",
      normalized: "@acme/zenshi-ext",
    });
  });

  it("classifies local paths", () => {
    expect(parseCliPluginSource("./my-plugin").kind).toBe("local");
    expect(parseCliPluginSource("D:/dev/my-plugin").kind).toBe("local");
    expect(parseCliPluginSource("~/my-plugin").kind).toBe("local");
  });
});
