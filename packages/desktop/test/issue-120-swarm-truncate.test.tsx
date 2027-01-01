import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SwarmTab } from "../src/renderer/components/aux-pane/SwarmTab.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { SwarmOverviewSnapshot } from "../src/shared/contracts.js";

const DESIGN_TOKENS_PATH = resolve(
  __dirname,
  "../src/renderer/styles/design-tokens.css",
);
const SWARM_TAB_PATH = resolve(
  __dirname,
  "../src/renderer/components/aux-pane/SwarmTab.tsx",
);

function makeLongGoalSwarm(): SwarmOverviewSnapshot {
  return {
    active: true,
    sessionId: "sess-120",
    cwd: "D:/repo/zenshi",
    goal: "Refactor the entire desktop workspace layout pipeline across split panes, aux drawers, sidebar buckets, composer chrome, and responsive breakpoint transitions without breaking keyboard focus rings or scroll restoration.",
    updatedAt: 10_000,
    threads: [],
    members: [
      {
        name: "worker-1",
        role: "engineer",
        model: "default",
        state: "working",
        workspaceMode: "inherit",
        lastSeenAt: 10_000,
      },
    ],
    messages: [],
    screenshots: [],
  };
}

describe("Issue #120 — Swarm pane small-screen goal truncation & CSS cascade", () => {
  it("wraps heading text-wrap and letter-spacing defaults inside @layer base", () => {
    const css = readFileSync(DESIGN_TOKENS_PATH, "utf8");
    const layerBaseMatch = css.match(/@layer\s+base\s*\{([\s\S]*?)\n\}/);
    expect(layerBaseMatch).not.toBeNull();
    const baseBlock = layerBaseMatch![1]!;
    expect(baseBlock).toContain("text-wrap: balance;");
    expect(baseBlock).toMatch(/h1,\s*h2,\s*h3\s*\{[\s\S]*?text-wrap:\s*balance;/);
    expect(baseBlock).toMatch(/h1,\s*h2\s*\{[\s\S]*?letter-spacing:\s*-0\.015em;/);
    expect(baseBlock).toMatch(/h3\s*\{[\s\S]*?letter-spacing:\s*-0\.008em;/);
  });

  it("renders Swarm goal single-line truncated by default with accessible expand toggle", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { mode: "zh-CN" },
        React.createElement(SwarmTab, { swarm: makeLongGoalSwarm() }),
      ),
    );
    expect(html).toContain('data-testid="swarm-goal-heading"');
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain('data-testid="swarm-goal-toggle"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/data-testid="swarm-goal-heading"[^>]*class="[^"]*\btruncate\b/);
    expect(html).toContain("focus-visible:outline-none");
    expect(html).toContain("focus-visible:ring-1");
  });

  it("expands the goal heading inside a capped max-h-36 overflow-y-auto break-words box on click", () => {
    const src = readFileSync(SWARM_TAB_PATH, "utf8");
    expect(src).toContain("const [goalExpanded, setGoalExpanded] = useState(false);");
    expect(src).toContain("setGoalExpanded((prev) => !prev)");
    expect(src).toContain("max-h-36 overflow-y-auto break-words");
    expect(src).toContain('aria-expanded={goalExpanded}');
    expect(src).toContain('data-expanded={goalExpanded ? "true" : "false"}');
  });
});
