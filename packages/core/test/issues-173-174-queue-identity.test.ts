import { describe, expect, it } from "vitest";
import { ZenshiAgent, type AgentEvent, type StreamGeneratorFn } from "../src/index.js";

const png = { mimeType: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
const wireImage = { type: "image", source: { type: "base64", mediaType: png.mimeType, data: png.base64 } };

describe("queued turn identity at model boundaries", () => {
  it("preserves duplicate-text images after reorder, rejects stale cancellation, and deduplicates replay after reopening", async () => {
    const calls: Parameters<StreamGeneratorFn>[0][] = [];
    const streamFn: StreamGeneratorFn = async function* (req) {
      calls.push(req);
      yield { type: "text_delta", text: "ok" };
      yield { type: "done", stopReason: "end_turn" };
    };
    const options = { model: "mock", cwd: process.cwd(), streamFn };
    const agent = new ZenshiAgent(options);
    agent.followUp("same", { turnId: "plain" });
    agent.followUp("same", { turnId: "photo", images: [png] });
    agent.followUp("", { turnId: "only", images: [png] });
    agent.followUp("duplicate", { turnId: "photo" });
    expect(agent.reorderQueuedTurns(["photo", "only", "plain"])).toBe(true);
    expect(agent.reorderQueuedTurns(["plain", "gone"])).toBe(false);
    expect(agent.reorderQueuedTurns(["only", "only"])).toBe(false);
    const seen: string[] = [];
    agent.subscribe((event) => {
      if (event.type !== "followup_started") return;
      seen.push(event.turnId!);
      expect(agent.cancelQueuedTurn({ turnId: event.turnId, text: "same", index: 0 })).toBe(false);
      if (event.turnId === "photo") expect(agent.cancelQueuedTurn({ turnId: "plain" })).toBe(true);
    });
    await agent.prompt("start");
    expect(seen).toEqual(["photo", "only"]);
    expect(calls).toHaveLength(3);
    expect(calls[1]!.messages.at(-1)?.content).toEqual([{ type: "text", text: "same" }, wireImage]);
    expect(calls[2]!.messages.at(-1)?.content).toEqual([wireImage]);
    const reopened = new ZenshiAgent({ ...options, session: agent.session });
    reopened.followUp("same", { turnId: "photo", images: [png] });
    reopened.steer("", { turnId: "only", images: [png] });
    expect(reopened.pendingSteeringCount + reopened.pendingFollowUpCount).toBe(0);
  });

  it("retains images through a legacy text reorder and batched steering during a stop gate", async () => {
    const calls: Parameters<StreamGeneratorFn>[0][] = [];
    const events: AgentEvent[] = [];
    const agent = new ZenshiAgent({
      cwd: process.cwd(), model: "mock",
      streamFn: async function* (req) {
        calls.push(req);
        yield { type: "text_delta", text: "ok" };
        yield { type: "done", stopReason: "end_turn" };
      },
      onStopGate: async () => {
        if (calls.length !== 1) return;
        agent.steer("", { turnId: "picture", images: [png] });
        agent.steer("check", { turnId: "ask" });
        agent.replaceQueuedTurns({ steering: ["check", ""] });
      },
    });
    agent.subscribe((event) => { events.push(event); });
    await agent.prompt("start");
    expect(events.find((event) => event.type === "steering_injected")).toMatchObject({
      turnIds: ["ask", "picture"], texts: ["check", ""],
    });
    expect(calls[1]!.messages.at(-1)?.content).toEqual([{ type: "text", text: "check" }, wireImage]);
  });

  it("restores the original row if an idle promotion fails before starting", async () => {
    const agent = new ZenshiAgent({ cwd: process.cwd(), model: "mock", streamFn: async function* () {} });
    agent.followUp("", { turnId: "picture", images: [png] });
    await expect(agent.promoteQueuedTurn({ turnId: "picture" }, true, async (turn) => {
      expect(turn.images).toEqual([png]);
      expect(agent.cancelQueuedTurn({ turnId: "picture" })).toBe(false);
      throw new Error("rejected");
    })).rejects.toThrow("rejected");
    expect(agent.queuedTurnState("picture")).toBe("queue");
    expect(agent.cancelQueuedTurn({ turnId: "picture" })).toBe(true);
  });

  it("does not wake an aborted run or consume a cancelled steering message", async () => {
    const agent = new ZenshiAgent({
      cwd: process.cwd(), model: "mock",
      streamFn: async function* () {
        agent.steer("", { turnId: "pending", images: [png], wakeIfIdle: true });
        agent.followUp("keep out", { turnId: "waiting" });
        agent.abort();
        yield { type: "done", stopReason: "cancelled" };
      },
    });
    expect((await agent.prompt("start")).stopReason).toBe("cancelled");
    expect(agent.pendingSteeringCount + agent.pendingFollowUpCount).toBe(0);
    expect(agent.session.getEntries().filter((entry) => entry.kind === "message" && entry.role === "user")).toHaveLength(1);
  });
});
