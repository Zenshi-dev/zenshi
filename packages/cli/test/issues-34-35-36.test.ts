import { describe, expect, it } from "vitest";
import { SessionGoalManager } from "../src/goal-loop.js";

describe("Issues #34 & #35 Goal loop controls", () => {
  it("supports /goal edit, /goal max <N|unlimited>, and /goal resume", async () => {
    const manager = new SessionGoalManager({
      sessionId: "sess-goal-test",
      cwd: process.cwd(),
      getModel: () => "group/default",
      streamFn: async function* () {
        // Not invoked during slash command management tests
      },
      defaultMaxIterations: 2,
      persistToDisk: false,
    });

    const started = await manager.handleSlashCommand("/goal Ship release");
    expect(started.kind).toBe("prompt");
    expect(manager.getSnapshot().goalText).toBe("Ship release");
    expect(manager.getSnapshot().maxIterations).toBe(2);

    // #35: edit goal objective in-place
    const edited = await manager.handleSlashCommand("/goal edit Ship release with full test coverage");
    expect(edited.kind).toBe("local");
    expect(manager.getSnapshot().goalText).toBe("Ship release with full test coverage");

    // #34: set custom max rounds & unlimited (0)
    const setMax = await manager.handleSlashCommand("/goal max 30");
    expect(setMax.kind).toBe("local");
    expect(manager.getSnapshot().maxIterations).toBe(30);

    const setUnlimited = await manager.handleSlashCommand("/goal max unlimited");
    expect(setUnlimited.kind).toBe("local");
    expect(manager.getSnapshot().maxIterations).toBe(0);

    // Pause and resume cleanly
    await manager.handleSlashCommand("/goal max 1");
    await manager.handleSlashCommand("/goal pause");
    expect(manager.getSnapshot().status).toBe("paused");
    const resumed = await manager.handleSlashCommand("/goal resume");
    expect(resumed.kind).toBe("prompt");
    expect(manager.getSnapshot().status).toBe("active");
  });
});
