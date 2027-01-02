import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PeerMailbox, type PeerSession } from "../src/main/peer-mailbox.js";
import type { PeerCommand, PeerMessage, PeerSnapshot } from "../src/shared/peer-messages.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
function inbox(file?: string) {
  const sessions: PeerSession[] = ["a", "b", "c"].map((id) => ({
    id, title: "Team", status: "idle", permission: "request-review", project: "App",
    projectId: id === "c" ? "other" : "app", cwd: `/project/${id}`, busy: false, online: true,
  }));
  let time = 100;
  const sent: PeerMessage[] = [];
  const prepare = vi.fn(async (_sid: string) => true);
  const changed = vi.fn();
  const box = new PeerMailbox({
    file, now: () => time, sessions: () => sessions, prepare, changed,
    dispatch: async (message) => { sent.push(message); },
  });
  cleanup.push(() => box.dispose());
  const list = (sessionId: string) => box.manage({ action: "list", sessionId });
  const send = (requestId: string, message = "Check the response format", to = "b", kind: "message" | "task" = "message") =>
    box.manage({ sessionId: "a", action: "send", requestId, to, message, kind }).messages.at(-1)!;
  const act = (id: string, action: "accept" | "decline" | "read" | "cancel", sessionId = "b") =>
    box.manage({ sessionId, id, action });
  const patch = (id: string, change: Partial<PeerSession>) => {
    const i = sessions.findIndex((s) => s.id === id);
    sessions[i] = { ...sessions[i]!, ...change };
  };
  return { box, send, list, sessions, sent, act, patch, prepare, changed, advance: (dt: number) => { time += dt; } };
}
const receipt = (snapshot: PeerSnapshot, id: string) => snapshot.messages.find((e) => e.id === id)!;

describe("Task intent and one-time reviews (#211)", () => {
  it("does not turn automatic delivery or model-supplied flags into user review", async () => {
    const { box, sent } = inbox();
    box.manage({ action: "trust", sessionId: "b", peerId: "a" });
    box.manage({ action: "autoAcceptTasks", sessionId: "b", enabled: true });
    const receipt = box.request("a", { action: "send", to: "b", kind: "task", message: "Review the test.", requestId: "one",
      confirmTask: true, taskReviewed: true, taskConfirmed: true });
    expect(receipt.ok).toBe(true);
    await flush();
    expect(box.taskContext("b", sent[0]!.id)?.confirmed).toBe(false);
    expect(box.taskContext("c", sent[0]!.id)).toBeUndefined();
    box.settle("b", sent[0]!.id, "success");
    expect(box.taskContext("b", sent[0]!.id)).toBeUndefined();
  });

  it("binds a reviewed task to this message, recipient, workspace and lifetime", async () => {
    const { box, act, patch, advance } = inbox();
    const m = box.manage({ sessionId: "a", action: "send", requestId: "direct", to: "b", kind: "task", confirmTask: true, message: "Edit the guide" }).messages[0]!;
    expect(box.taskContext("b", m.id)).toBeUndefined();
    act(m.id, "accept"); await flush();
    expect(box.taskContext("b", m.id)).toMatchObject({ senderId: "a", confirmed: true });
    patch("b", { cwd: "/changed" });
    expect(box.taskContext("b", m.id)).toBeUndefined();
    patch("b", { cwd: "/project/b" });
    advance(86_400_000);
    expect(box.taskContext("b", m.id)).toBeUndefined();
  });

  it("keeps future send permission separate from review of a single cross-project draft", async () => {
    const { box, sent } = inbox();
    box.manage({ action: "autoAcceptTasks", sessionId: "c", enabled: true });
    const propose = (requestId: string) => box.request("a", { action: "send", to: "c", kind: "task", message: requestId, requestId }).receipt as PeerMessage;
    const draft = propose("first");
    const approval = box.manage({ action: "authorize", sessionId: "a", id: draft.id, scope: "session", confirmTask: true });
    await flush();
    expect(box.taskContext("c", draft.id)?.confirmed).toBe(true);
    box.settle("c", draft.id, "success");
    const second = propose("second"); await flush();
    expect(sent).toHaveLength(2);
    expect(box.taskContext("c", second.id)?.confirmed).toBe(false);
    box.manage({ action: "revoke", sessionId: "a", grantId: approval.grants![0]!.id });
    expect(box.taskContext("c", second.id)).toBeUndefined();
  });
});

describe("Peer collaboration: delivery, scope and receipts", () => {
  it("holds input by default, lets only the recipient decide and never presents held text to its agent", async () => {
    const { box, list, act, sent, send } = inbox();
    const m = send("first", "not yet accepted");
    expect(m.status).toBe("held");
    expect(list("a").pendingBySession.b).toBe(1);
    expect(list("c").messages).toEqual([]);
    expect(JSON.stringify(box.request("b", { action: "events" }))).not.toContain(m.text);
    expect(box.request("b", { action: "accept", id: m.id })).toMatchObject({ ok: false });
    expect(() => act(m.id, "accept", "a")).toThrow();
    act(m.id, "read");
    expect(receipt(list("a"), m.id)).toMatchObject({ status: "held", readAt: 100 });
    expect(act(m.id, "accept").messages[0]?.status).toBe("queued");
    await flush();
    expect(sent).toHaveLength(1);
    expect(receipt(list("a"), m.id).status).toBe("sending");
    box.started("b", "wrong-id");
    expect(box.active("b")?.status).toBe("sending");
    box.started("b", m.id);
    expect(receipt(list("a"), m.id).status).toBe("processing");
    box.settle("b", m.id, "success");
    expect(receipt(list("a"), m.id).status).toBe("completed");
  });

  it("uses stable IDs, scopes trust to a project and always asks before a task", async () => {
    const { box, list, send, sent, patch } = inbox();
    expect(() => send("x", "hi", "Team")).toThrow();
    expect(() => send("x", "hi", "a")).toThrow();
    expect(() => send("x", "/compact")).toThrow();
    expect(() => box.manage({ action: "trust", sessionId: "c", peerId: "a" })).toThrow();
    box.manage({ action: "policy", sessionId: "c", policy: "accept" });
    expect(send("cross", "different project", "c").status).toBe("held");
    box.manage({ action: "trust", sessionId: "b", peerId: "a" });
    expect(send("task", "Update the parser", "b", "task").status).toBe("held");
    const normal = send("normal");
    patch("a", { title: "Renamed" });
    await flush();
    expect(sent.map((m) => m.id)).toEqual([normal.id]);
    expect(sent[0]?.from).toBe("a");
    expect(list("b").contacts.find((s) => s.id === "a")?.title).toBe("Renamed");
    box.manage({ action: "block", sessionId: "b", peerId: "a" });
    expect(() => send("blocked", "hello")).toThrow();
    expect(list("b").messages[0]?.status).toBe("declined");
    box.manage({ action: "reset", sessionId: "b", peerId: "a" });
    box.manage({ action: "policy", sessionId: "b", policy: "refuse" });
    expect(() => send("refused", "hello")).toThrow();
  });

  it("#149: validates historical reply IDs and recipient consent even outside a peer turn", async () => {
    const { box, send, act, list } = inbox();
    const original = send("original");
    const response = { action: "send", to: "a", message: "Hello", kind: "reply", requestId: "response", replyTo: original.id };
    expect(box.request("b", response).ok).toBe(false);
    act(original.id, "accept"); await flush();
    box.started("b", original.id);
    box.settle("b", original.id, "success");
    expect(box.request("b", { ...response, replyTo: "forged" }).ok).toBe(false);
    expect(box.request("b", { ...response, to: "c" }).ok).toBe(false);
    expect(box.request("c", response).ok).toBe(false);
    expect(box.request("b", response)).toMatchObject({ ok: true, receipt: { status: "held", replyTo: original.id } });
    expect(list("a").messages).toHaveLength(2);
  });

  it("serializes busy turns and rejects repeats, wrong senders and spurious replies", async () => {
    const { box, sent, list, send, patch, act } = inbox();
    patch("b", { busy: true });
    box.manage({ sessionId: "b", action: "policy", policy: "accept" });
    const m1 = send("first");
    const m2 = send("second", "Check the response type");
    expect(() => send("duplicate", " CHECK the  response format ")).toThrow();
    expect(() => send("first", "ID collision")).toThrow();
    expect(send("second", "Check the response type").id).toBe(m2.id);
    const m3 = send("third", "Never delivered");
    act(m3.id, "cancel", "a");
    await flush();
    expect(sent).toHaveLength(0);
    patch("b", { busy: false });
    box.wake("b"); box.wake("b");
    await flush();
    expect(sent.map((m) => m.id)).toEqual([m1.id]);
    box.started("b", m1.id);
    const reply = { action: "send", requestId: "reply", kind: "reply", replyTo: m1.id, message: "Number", to: "a" };
    expect(box.request("c", reply).ok).toBe(false);
    expect(box.request("b", { ...reply, to: "c" }).ok).toBe(false);
    expect(box.request("b", reply).ok).toBe(true);
    box.settle("b", m1.id, "success");
    await flush();
    expect(sent.map((m) => m.id)).toEqual([m1.id, m2.id]);
    box.settle("b", m2.id, "unconfirmed");
    expect(receipt(list("a"), m3.id).status).toBe("cancelled");
    expect(box.request("c", { action: "events", to: "a" })).toMatchObject({ ok: true, events: [] });
  });

  it("rechecks changes to project, permission, blocking, cancellation and stops after asynchronous preparation", async () => {
    for (const race of ["policy", "project", "stop", "block", "cancel", "unavailable"] as const) {
      const { box, prepare, list, sent, send, patch, act } = inbox();
      let ready!: (v: boolean) => void;
      prepare.mockImplementationOnce(() => new Promise<boolean>((resolve) => { ready = resolve; }));
      const m = send("x"); act(m.id, "accept");
      switch (race) {
        case "policy": patch("b", { permission: "always-proceed" }); break;
        case "project": patch("b", { projectId: "away" }); break;
        case "stop": box.stop("b"); break;
        case "block": box.manage({ sessionId: "b", action: "block", peerId: "a" }); break;
        case "cancel": act(m.id, "cancel", "a"); break;
      }
      ready(race !== "unavailable");
      await flush();
      expect(sent).toHaveLength(0);
      const expected = { policy: "held", project: "held", stop: "queued", block: "declined", cancel: "cancelled", unavailable: "failed" };
      expect(receipt(list("b"), m.id).status).toBe(expected[race]);
      if (race === "stop") {
        expect(list("b").paused).toBe(true);
        box.manage({ sessionId: "b", action: "resume" });
        await flush();
        expect(sent).toHaveLength(1);
      }
    }
  });

  it("requires an explicit result to complete tasks and does not let replies propagate", async () => {
    const { send, act, box, list } = inbox();
    const m = send("task", "Check the parser", "b", "task");
    act(m.id, "accept"); await flush();
    box.started("b", m.id); box.settle("b", m.id, "success");
    expect(receipt(list("a"), m.id).status).toBe("delivered");
    const result = box.manage({ sessionId: "b", action: "send", kind: "reply", replyTo: m.id, requestId: "answer", to: "a", message: "Checked" }).messages.at(-1)!;
    act(result.id, "accept", "a"); await flush();
    box.started("a", result.id);
    expect(box.request("a", { action: "send", kind: "reply", to: "b", message: "Loop", replyTo: result.id, requestId: "loop" }).ok).toBe(false);
    box.settle("a", result.id, "success");
    expect(receipt(list("a"), m.id).status).toBe("completed");
  });

  it.each(["success", "failed", "cancelled"] as const)("keeps the original task active if an early reply finishes before %s", async (result) => {
    const { box, list, act, send } = inbox();
    box.manage({ sessionId: "a", action: "trust", peerId: "b" });
    const task = send("early", "Review this change", "b", "task");
    act(task.id, "accept"); await flush();
    box.started("b", task.id);
    const reply = box.manage({ sessionId: "b", action: "send", requestId: "fast", message: "Result", kind: "reply", replyTo: task.id, to: "a" }).messages.at(-1)!;
    await flush();
    box.started("a", reply.id); box.settle("a", reply.id, "success");
    expect(box.active("b")?.id).toBe(task.id);
    expect(receipt(list("a"), task.id).status).toBe("processing");
    box.settle("b", task.id, result);
    expect(receipt(list("a"), task.id).status).toBe(result === "success" ? "completed" : result);
  });

  it("does not wake a stopped sender or replay an interrupted recipient after reconnect", async () => {
    const { box, list, sent, send, act } = inbox();
    box.manage({ sessionId: "a", action: "trust", peerId: "b" });
    const task = send("stop-test"); act(task.id, "accept"); await flush();
    box.started("b", task.id);
    box.stop("a");
    const reply = box.manage({ sessionId: "b", action: "send", requestId: "late", message: "Result", kind: "reply", replyTo: task.id, to: "a" }).messages.at(-1)!;
    await flush();
    expect(list("a").paused).toBe(true);
    expect(sent.map((m) => m.to)).toEqual(["b"]);
    box.disconnect();
    expect(receipt(list("b"), task.id).status).toBe("unconfirmed");
    expect(receipt(list("a"), reply.id).status).toBe("held");
    box.manage({ sessionId: "a", action: "resume" }); await flush();
    expect(sent).toHaveLength(1);
  });

  it("holds the correlated reply when the sender is offline without allowing arbitrary new agent sends", async () => {
    const { box, patch, sent, send, act, list } = inbox();
    const m = send("ask-offline");
    act(m.id, "accept"); await flush();
    box.started("b", m.id);
    patch("a", { online: false });
    const response = box.request("b", { action: "send", kind: "reply", to: "a", replyTo: m.id, requestId: "late", message: "Stored for review" });
    expect(response).toMatchObject({ ok: true, receipt: { status: "held" } });
    expect(list("a").messages.at(-1)?.text).toBe("Stored for review");
    expect(box.request("b", { action: "send", to: "a", requestId: "unsolicited", message: "hello" }).ok).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("cannot interrupt the user's stop path if the receipt directory becomes unavailable", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-stop-mail-"));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { box, list, send, act } = inbox(path.join(dir, "inbox.json"));
    const m = send("abort-test"); act(m.id, "accept"); await flush();
    box.started("b", m.id);
    fs.rmSync(dir, { recursive: true, force: true });
    expect(() => box.stop("b")).not.toThrow();
    expect(box.active("b")).toBeUndefined();
    expect(() => list("b")).toThrow(/storage/i);
  });

  it("restores only for review on restart, expires abandoned mail, and removes deleted sessions", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-inbox-"));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "inbox.json");
    const first = inbox(file);
    first.box.manage({ action: "policy", sessionId: "b", policy: "accept" });
    const m = first.send("original"); await flush();
    const queued = first.send("queued", "Next task");
    first.box.dispose();
    const { box, list, sent, advance } = inbox(file);
    box.wake("b"); await flush();
    expect(sent.length).toBe(0);
    expect(receipt(list("b"), m.id).status).toBe("unconfirmed");
    expect(receipt(list("b"), queued.id).status).toBe("held");
    advance(86_400_001);
    expect(receipt(list("b"), queued.id).status).toBe("expired");
    box.detach("a", true);
    expect(list("b").messages).toEqual([]);
    fs.writeFileSync(file, "invalid json");
    const damaged = inbox(file);
    expect(() => damaged.list("b")).toThrow(/storage/i);
    expect(fs.readFileSync(file, "utf8")).toBe("invalid json");
  });

  it("refuses unknown RPC actions, hidden control paths and recipients without an engine", () => {
    const { box, patch, list } = inbox();
    patch("b", { online: false });
    expect(box.request("a", { action: "send", to: "b", requestId: "x", message: "hi" }).ok).toBe(false);
    expect(box.request("unknown", { action: "list" }).ok).toBe(false);
    expect(box.request("a", { action: "policy", sessionId: "b", policy: "accept" }).ok).toBe(false);
    expect(() => box.manage({ action: "not-real", sessionId: "a" } as unknown as PeerCommand)).toThrow();
    expect(list("b").policy).toBe("ask");
    expect(box.request("a", { action: "list" })).toMatchObject({ ok: true, sessions: [{ id: "c" }] });
  });
});
