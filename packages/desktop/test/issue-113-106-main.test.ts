import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const mainIndexPath = path.resolve(__dirname, "../src/main/index.ts");
const mainSource = fs.readFileSync(mainIndexPath, "utf8");

describe("Issues #113 and #106 — desktop main process wiring", () => {
  it("Issue #113: plugins.listComposerActions forwards actions, slots, and mascots", () => {
    const start = mainSource.indexOf('"plugins.listComposerActions": async');
    expect(start).toBeGreaterThan(-1);
    const end = mainSource.indexOf('"plugins.invokeComposerAction": async', start);
    expect(end).toBeGreaterThan(start);
    const block = mainSource.slice(start, end);
    expect(block).toContain("actions: [], slots: [], mascots: []");
    expect(block).toContain("actions: res.actions ?? []");
    expect(block).toContain("slots: res.slots ?? []");
    expect(block).toContain("mascots: res.mascots ?? []");
  });

  it("Issue #106: syncRouterToEngine and ensureRemoteSessionInternal propagate delegationEndpointId", () => {
    const syncStart = mainSource.indexOf("private async syncRouterToEngine()");
    expect(syncStart).toBeGreaterThan(-1);
    const syncEnd = mainSource.indexOf("\n  private ", syncStart + 1);
    expect(syncEnd).toBeGreaterThan(syncStart);
    const syncBlock = mainSource.slice(syncStart, syncEnd);
    expect(syncBlock).toContain('delegationEndpointId: routingCfg.delegationEndpointId ?? ""');

    const ensureStart = mainSource.indexOf("private async ensureRemoteSessionInternal(");
    expect(ensureStart).toBeGreaterThan(-1);
    const ensureEnd = mainSource.indexOf("\n  private ", ensureStart + 1);
    expect(ensureEnd).toBeGreaterThan(ensureStart);
    const ensureBlock = mainSource.slice(ensureStart, ensureEnd);
    expect(ensureBlock).toContain(
      "delegationEndpointId: fullSettings.routing.delegationEndpointId",
    );
    expect(ensureBlock).toContain(
      "rec.summary.subagentModel ? { subagentModel: rec.summary.subagentModel } : {}",
    );
    expect(ensureBlock).toContain(
      "rec.summary.swarmModel ? { swarmModel: rec.summary.swarmModel } : {}",
    );
  });
});
