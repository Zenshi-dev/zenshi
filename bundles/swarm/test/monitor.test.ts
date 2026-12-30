import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SwarmBoard } from "../src/board.js";
import { MemberRosterStore } from "../src/members.js";
import { StallMonitor } from "../src/monitor.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "zenshi-swarm-monitor-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

describe("StallMonitor", () => {
  it("detects idle stall when all active workers wait without [done], deduplicates per head, and goes quiet after [done]", async () => {
    const dir = await makeTempDir();
    const board = new SwarmBoard(path.join(dir, "board.jsonl"));
    const roster = new MemberRosterStore(path.join(dir, "members.json"));
    await board.init();
    await roster.init("Stall Test");

    await roster.upsertMember({
      name: "coordinator",
      role: "coordinator",
      state: "waiting",
      workspaceMode: "inherit",
      workspacePath: dir,
    });
    await roster.upsertMember({
      name: "worker-1",
      role: "worker",
      state: "working",
      workspaceMode: "inherit",
      workspacePath: dir,
    });
    await roster.upsertMember({
      name: "worker-2",
      role: "worker",
      state: "waiting",
      workspaceMode: "inherit",
      workspacePath: dir,
    });

    const baseTime = Date.parse("2026-12-24T10:00:00.000Z");
    let fakeNow = baseTime;

    await board.append({
      agent: "coordinator",
      text: "@worker-1 @worker-2 start your slices",
      kind: "brief",
      timestamp: new Date(baseTime).toISOString(),
    });

    const detectedAlerts: string[] = [];
    const monitor = new StallMonitor({
      board,
      roster,
      intervalMs: 40,
      idleThresholdMs: 5_000,
      now: () => fakeNow,
      onStallDetected: (res) => {
        if (res.alertMessage) {
          detectedAlerts.push(res.alertMessage.text);
        }
      },
    });

    // While worker-1 is still working, monitor must NOT report a stall.
    fakeNow = baseTime + 10_000;
    const whileWorking = await monitor.checkNow();
    expect(whileWorking.stalled).toBe(false);
    expect(whileWorking.workingWorkers).toEqual(["worker-1"]);

    // Both workers park in waiting without posting [done] -> stall detected!
    await roster.updateState("worker-1", "waiting");
    const firstStall = await monitor.checkNow();
    expect(firstStall.stalled).toBe(true);
    expect(firstStall.alertMessage?.text).toContain("@coordinator [stall]");
    expect(firstStall.alertMessage?.kind).toBe("stall");
    expect(detectedAlerts).toHaveLength(1);

    // Repeating check at the same head must NOT spam duplicate stall alerts.
    const repeatCheck = await monitor.checkNow();
    expect(repeatCheck.stalled).toBe(true);
    expect(repeatCheck.alertMessage).toBeUndefined();
    expect(detectedAlerts).toHaveLength(1);

    // Once [done] is posted to @coordinator, monitor goes completely quiet.
    await board.append({
      agent: "worker-1",
      text: "@coordinator [done] both slices merged and verified",
      timestamp: new Date(fakeNow).toISOString(),
    });
    fakeNow += 20_000;

    const afterDone = await monitor.checkNow();
    expect(afterDone.stalled).toBe(false);
    expect(afterDone.quietBecauseDone).toBe(true);
    expect(detectedAlerts).toHaveLength(1);

    // Verify periodic timer starts and disposes cleanly.
    monitor.start();
    expect(monitor.isRunning()).toBe(true);
    monitor.dispose();
    expect(monitor.isRunning()).toBe(false);
    board.dispose();
  });

  it("posts @coordinator [stall] automatically via periodic polling and stays quiet when all workers post [done]", async () => {
    const dir = await makeTempDir();
    const board = new SwarmBoard(path.join(dir, "board.jsonl"));
    const roster = new MemberRosterStore(path.join(dir, "members.json"));
    await board.init();
    await roster.init("Periodic Monitor Test");

    await roster.upsertMember({
      name: "worker-a",
      role: "worker",
      state: "waiting",
      workspaceMode: "inherit",
      workspacePath: dir,
    });

    await board.append({
      agent: "coordinator",
      text: "@worker-a do slice A",
      kind: "brief",
      timestamp: new Date(Date.now() - 10_000).toISOString(),
    });

    const monitor = new StallMonitor({
      board,
      roster,
      intervalMs: 25,
      idleThresholdMs: 100,
    });
    monitor.start();

    // Wait for automatic stall message on board.jsonl
    const woke = await board.waitForMention("coordinator", 0, { timeoutMs: 2_000 });
    expect(woke.some((m) => m.kind === "stall" && m.text.includes("[stall]"))).toBe(true);

    // Worker posts [done]; subsequent check stays quiet.
    await board.append({ agent: "worker-a", text: "[done] slice A finished" });
    const quiet = await monitor.checkNow();
    expect(quiet.quietBecauseDone).toBe(true);
    expect(quiet.stalled).toBe(false);

    monitor.dispose();
    board.dispose();
  });

  it("diagnoses peer unanswered @mention (re-ping first, then coordinator escalation), mutual wait cycles, and unaddressed posts", async () => {
    const dir = await makeTempDir();
    const board = new SwarmBoard(path.join(dir, "board.jsonl"));
    const roster = new MemberRosterStore(path.join(dir, "members.json"));
    await board.init();
    await roster.init("Causal Stall Test");

    await roster.upsertMember({
      name: "coordinator",
      role: "coordinator",
      state: "waiting",
      workspaceMode: "inherit",
      workspacePath: dir,
      lastReadSeq: 1,
    });
    await roster.upsertMember({
      name: "worker-1",
      role: "worker",
      state: "waiting",
      workspaceMode: "inherit",
      workspacePath: dir,
    });
    await roster.upsertMember({
      name: "worker-2",
      role: "worker",
      state: "waiting",
      workspaceMode: "inherit",
      workspacePath: dir,
    });

    let fakeNow = Date.parse("2026-12-25T10:00:00.000Z");
    const monitor = new StallMonitor({
      board,
      roster,
      idleThresholdMs: 2_000,
      maxAlerts: 3,
      now: () => fakeNow,
    });

    // Case A: worker-1 asks @worker-2 -> first stall re-pings @worker-2 directly, second escalates to @coordinator
    const m1 = await board.append({
      agent: "worker-1",
      text: "@worker-2 please expose the schema type",
      timestamp: new Date(fakeNow).toISOString(),
    });
    await roster.markPosted("worker-1", m1.seq);
    fakeNow += 3_000;

    const firstPing = await monitor.checkNow();
    expect(firstPing.stalled).toBe(true);
    expect(firstPing.diagnosis).toBe("unanswered_mention");
    expect(firstPing.causalTarget).toBe("worker-2");
    expect(firstPing.alertMessage?.text).toContain("@worker-2 [stall]");

    fakeNow += 3_000;
    const escalated = await monitor.checkNow();
    expect(escalated.stalled).toBe(true);
    expect(escalated.causalTarget).toBe("coordinator");
    expect(escalated.alertMessage?.text).toContain("@coordinator [stall] @worker-2 has not answered");

    // Case B: Mutual wait cycle (worker-2 replies asking @worker-1 while worker-1's post still awaits)
    // Both post mentioning each other: create a clean pair where A's latest mentions B and B's latest mentions A
    const mA = await board.append({
      agent: "worker-1",
      text: "@worker-2 waiting on your contract first",
      timestamp: new Date(fakeNow).toISOString(),
    });
    await roster.markPosted("worker-1", mA.seq);
    const mB = await board.append({
      agent: "worker-2",
      text: "@worker-1 waiting on your mock first",
      timestamp: new Date(fakeNow).toISOString(),
    });
    // Simulate mutual deadlock where neither has answered the other's latest post
    await roster.markPosted("worker-2", mA.seq - 1);
    await roster.markPosted("worker-1", mA.seq - 1);
    fakeNow += 3_000;

    const mutual = await monitor.checkNow();
    expect(mutual.diagnosis).toBe("mutual_wait");
    expect(mutual.alertMessage?.text).toContain("Mutual wait cycle");

    // Advance their post watermarks and test unaddressed post
    await roster.markPosted("worker-1", mB.seq);
    await roster.markPosted("worker-2", mB.seq);
    const unaddressed = await board.append({
      agent: "worker-2",
      text: "Finished local draft without mentioning anyone",
      timestamp: new Date(fakeNow).toISOString(),
    });
    await roster.markPosted("worker-2", unaddressed.seq);
    fakeNow += 3_000;

    const unaddrRes = await monitor.checkNow();
    expect(unaddrRes.diagnosis).toBe("unaddressed_post");
    expect(unaddrRes.alertMessage?.text).toContain("addressed to nobody");

    monitor.dispose();
    board.dispose();
  });
});
