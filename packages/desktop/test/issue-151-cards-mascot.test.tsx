import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ArtifactCardStack } from "../src/renderer/components/chat/ChatCanvas.js";
import { FloatingRouteHud } from "../src/renderer/components/route-graph/FloatingRouteHud.js";
import { RouteGraphCanvas } from "../src/renderer/components/route-graph/RouteGraphCanvas.js";
import { createRouteFlier, resolveRouteMascot } from "../src/renderer/components/route-graph/RouteMascot.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { ArtifactSummary, MascotCompanionStyle, PluginMascotContract, ToolCallBlock } from "../src/shared/contracts.js";

const source: ArtifactSummary = {
  id: "one", path: "D:\\Private\\src\\main.cpp", title: "main.cpp", language: "cpp",
  kind: "code", content: "+ordinary\n-source", updatedAt: 1,
};
const patch = "--- a/main.cpp\n+++ b/main.cpp\n@@ -1 +1,2 @@\n-old\n+new\n+extra";
const edit: ToolCallBlock = {
  id: "edit", name: "edit", argsJson: JSON.stringify({ path: "./src/main.cpp" }),
  argsSummary: "", status: "done", diff: patch, startedAt: 0,
};
function cards(artifacts: ArtifactSummary[], calls: ToolCallBlock[] = [], streamerMode = false, zh = false) {
  return renderToStaticMarkup(<I18nProvider mode={zh ? "zh-CN" : "en-US"}>
    <ArtifactCardStack artifacts={artifacts} toolCalls={calls} sessionCwd="D:/Private"
      streamerMode={streamerMode} onOpen={() => {}} />
  </I18nProvider>);
}

describe("#151 file rows", () => {
  it("keeps a single compact path, keyboard actions and no inferred source statistics", () => {
    const html = cards([source]);
    expect(html).toContain('title="src/main.cpp"');
    expect(html).toMatch(/text-zenshi-muted">src\/<\/span><span[^>]*>main.cpp</);
    expect(html).toContain("whitespace-nowrap");
    expect(html).toContain('aria-label="More actions for src/main.cpp"');
    expect(html).toContain('aria-label="Open src/main.cpp"');
    expect(html).toContain("w-full min-w-0");
    expect(html).not.toMatch(/520px|Private|Code ·|>[+-]\d+</);
    const hidden = cards([source], [], true, true);
    expect(hidden).not.toMatch(/main.cpp|Private|src\//);
    expect(hidden).toContain('aria-label="打开 文件"');
  });

  it("counts only matched completed edits and real patch contents across the entire stack", () => {
    const files = [source, { ...source, id: "other", path: "/work/lib/main.cpp" },
      { ...source, id: "patch", title: "change.diff", path: "change.diff", kind: "diff" as const, content: patch }];
    const html = cards(files, [edit, { ...edit, id: "failed", status: "error" },
      { ...edit, id: "unrelated", argsJson: JSON.stringify({ path: "other/main.cpp" }) }]);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain(">3 files<");
    expect(html).toContain(">+4<");
    expect(html).toContain(">-2<");
    expect(html.match(/>\+2</g)).toHaveLength(2);
    expect(html.match(/>-1</g)).toHaveLength(2);
    expect(html).toContain('title="lib/main.cpp"');
    expect(html).not.toContain("520px");
    expect(cards(files, [], false, true)).toContain(">3 个文件<");
  });
});

const plugin: PluginMascotContract = {
  id: "pack:owl", pluginId: "pack", name: "Owl", staticFrame: "still.png",
  spriteSheet: "sheet.png", frameWidth: 16, frameHeight: 12, poses: { idle: { frames: ["2,1", "3,1"] } },
};
function graph(mascotStyle: MascotCompanionStyle, floating: boolean, reducedMotion = false) {
  const activeGroup = { id: "g", label: "Group", strategy: "smart" as const, endpointIds: [] };
  const routing = { endpoints: [], groups: [activeGroup], activeGroupId: "g", secretMaskingEnabled: true };
  const props = { activeGroup, routing, endpoints: [], mascotStyle, pluginMascots: [plugin], reducedMotion };
  return renderToStaticMarkup(<I18nProvider mode="en-US">
    {floating ? <FloatingRouteHud {...props} open onClose={() => {}} /> : <RouteGraphCanvas {...props} />}
  </I18nProvider>);
}

describe("#151 route companions", () => {
  it.each([true, false])("renders the selected hub art and a quiet mark when disabled (floating %s)", (floating) => {
    expect(graph("obsidian", floating)).toContain("var(--zenshi-spirit-body)");
    expect(graph("cobalt", floating)).toContain("var(--zenshi-spirit-cobalt-body)");
    expect(graph("plugin:missing", floating)).toContain("var(--zenshi-spirit-body)");
    expect(graph("plugin:pack:owl", floating)).toContain('src="sheet.png"');
    const reduced = graph("plugin:pack:owl", floating, true);
    expect(reduced).toContain('src="still.png"');
    expect(reduced).not.toContain("sheet.png");
    const off = graph("off", floating);
    expect(off).toContain('data-route-mascot="off"');
    expect(off).toContain("<polygon");
    expect(off).not.toMatch(/zenshi-spirit-|zenshi-sprite-|sheet.png/);
  });

  it("reuses the displayed plugin crop in flight, skips undecoded images and suppresses disabled flights", () => {
    const direct = { id: "pack:bird", pluginId: "pack", name: "Bird", poses: { idle: { frames: ["bird.png"] } } };
    expect(resolveRouteMascot("plugin:pack:bird", [direct], false)).toMatchObject({ kind: "plugin", src: "bird.png", crop: null });
    const image = { current: { complete: false, naturalWidth: 64, naturalHeight: 48 } as HTMLImageElement };
    const ctx = { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
    const css = {} as CSSStyleDeclaration;
    const fly = createRouteFlier(resolveRouteMascot("plugin:pack:owl", [plugin], false), css, image);
    fly!(ctx, 1);
    expect(ctx.drawImage).not.toHaveBeenCalled();
    image.current = { ...image.current, complete: true };
    fly!(ctx, 1);
    expect(ctx.drawImage).toHaveBeenCalledWith(image.current, 32, 12, 16, 12, -11, -8.25, 22, 16.5);
    fly!(ctx, 1, 180);
    expect(ctx.drawImage).toHaveBeenLastCalledWith(image.current, 48, 12, 16, 12, -11, -8.25, 22, 16.5);
    expect(createRouteFlier(resolveRouteMascot("off", [plugin], false), css, image)).toBeNull();
  });

  it.each(["obsidian", "cobalt"] as const)("caches both %s flight poses without reading styles on each frame", (style) => {
    const ctx = { setTransform: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn() };
    const createElement = vi.fn(() => ({ getContext: () => ctx }));
    const getPropertyValue = vi.fn(() => "currentColor");
    vi.stubGlobal("document", { createElement });
    try {
      const fly = createRouteFlier(resolveRouteMascot(style, [], false), { getPropertyValue } as unknown as CSSStyleDeclaration, { current: null });
      expect(getPropertyValue).toHaveBeenCalledWith(style === "obsidian" ? "--zenshi-spirit-body" : "--zenshi-spirit-cobalt-body");
      getPropertyValue.mockClear();
      for (const beat of [12, -10, 7]) fly!(ctx as unknown as CanvasRenderingContext2D, beat);
      expect(createElement).toHaveBeenCalledTimes(2);
      expect(ctx.drawImage.mock.calls[0]![0]).toBe(ctx.drawImage.mock.calls[2]![0]);
      expect(ctx.drawImage.mock.calls[0]![0]).not.toBe(ctx.drawImage.mock.calls[1]![0]);
      expect(getPropertyValue).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
