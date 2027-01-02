import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerMailbox, type PeerSession } from "../src/main/peer-mailbox.js";
import type { PeerAuthorization, PeerMessage } from "../src/shared/peer-messages.js";

const cleanup: (() => void)[] = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const session = (id: string, projectId: string): PeerSession => ({
  id, projectId, projectTrusted: true, title: id, project: projectId, cwd: `/work/${projectId}`,
  status: "idle", online: true, busy: false, permission: "request-review",
});
function setup(file?: string) {
  const sessions = [session("a", "p"), session("b", "p"), session("c", "q"), session("d", "q"), session("scratch", "")];
  const sent: PeerMessage[] = [];
  const prepare = vi.fn(async (_id: string) => true);
  const box = new PeerMailbox({ sessions: () => sessions, file, prepare, changed: vi.fn(), dispatch: async (m) => { sent.push(m); } });
  cleanup.push(() => box.dispose());
  const update = (id: string, change: Partial<PeerSession>) => Object.assign(sessions.find((s) => s.id === id)!, change);
  const list = (sessionId: string) => box.manage({ action: "list", sessionId });
  const send = (to: string, requestId: string, kind: "message" | "task" = "message", sessionId = "a") =>
    box.manage({ action: "send", sessionId, to, kind, requestId, message: `plain ${requestId}` }).messages.at(-1)!;
  const authorize = (id: string, scope: PeerAuthorization, sessionId = "a") => box.manage({ action: "authorize", id, scope, sessionId });
  const tasks = (sessionId: string, enabled: boolean) => box.manage({ action: "autoAcceptTasks", sessionId, enabled });
  return { box, sessions, sent, update, list, send, authorize, tasks, prepare };
}

describe("#158 scoped collaboration", () => {
  it("inherits only real project trust for ordinary messages and rechecks it on delivery", async () => {
    const { send, update, box, list, sent, sessions } = setup();
    expect(send("b", "ordinary").status).toBe("queued");
    update("b", { projectTrusted: false });
    await tick();
    expect(list("b").messages[0]?.status).toBe("held");
    expect(send("b", "untrusted").status).toBe("held");
    update("b", { projectTrusted: true, permission: "always-proceed" });
    expect(send("b", "permissions").status).toBe("held");
    sessions.push(session("new", "p"), session("scratch2", ""));
    expect(send("new", "later").status).toBe("queued");
    expect(send("scratch2", "empty", "message", "scratch").status).toBe("held");
    expect(send("new", "work", "task").status).toBe("held");
    expect(box.request("b", { action: "autoAcceptTasks", enabled: true })).toMatchObject({ ok: false });
    await tick();
    expect(sent.map((m) => m.to)).toEqual(["new"]);
  });

  it("holds agent sends exclusively at the sender and binds one-time approval to the original request", async () => {
    const { box, list, authorize, sent, send } = setup();
    const input = { action: "send", requestId: "one", to: "c", message: "first", scope: "project", grantId: "once", approved: true };
    const draft = box.request("a", input).receipt as PeerMessage;
    expect(draft).toMatchObject({ awaitingSender: true, status: "held" });
    expect(list("c").messages).toEqual([]);
    expect(list("a").pendingBySession).toEqual({ a: 1 });
    expect(box.request("c", { action: "events" })).toEqual({ ok: true, events: [] });
    expect(() => box.manage({ action: "accept", sessionId: "c", id: draft.id })).toThrow();
    expect(() => authorize(draft.id, "project", "b")).toThrow();
    expect(box.request("a", { action: "authorize", id: draft.id, scope: "once" }).ok).toBe(false);
    expect(authorize(draft.id, "once").grants).toEqual([]);
    expect(() => authorize(draft.id, "project")).toThrow();
    expect(box.request("a", input)).toMatchObject({ receipt: { id: draft.id } });
    const denied = send("c", "again");
    expect(denied.awaitingSender).toBe(true);
    box.manage({ action: "cancel", sessionId: "a", id: denied.id });
    expect(list("c").messages.map((m) => m.id)).toEqual([draft.id]);
    expect(() => authorize(send("scratch", "empty").id, "project")).toThrow();
    await tick();
    expect(sent.map((m) => m.id)).toEqual([draft.id]);
  });

  it.each(["session", "project"] as const)("persists and revokes sender-specific %s grants, including during warmup", async (scope) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "peer-grants-"));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "inbox.json");
    const first = setup(file);
    const grant = first.authorize(first.send("c", "first").id, scope).grants![0]!;
    first.box.dispose();
    const { box, sessions, list, send, prepare, sent } = setup(file);
    expect(list("a").grants).toEqual([grant]);
    expect(list("c").messages[0]?.status).toBe("held");
    let ready!: () => void;
    prepare.mockImplementationOnce(() => new Promise<boolean>((resolve) => { ready = () => resolve(true); }));
    expect(send("c", "same").status).toBe("queued");
    expect(send("c", "different sender", "message", "b").awaitingSender).toBe(true);
    expect(send("a", "reverse", "message", "c").awaitingSender).toBe(true);
    sessions.push(session("new", "q"));
    expect(send("new", "later").status).toBe(scope === "project" ? "queued" : "held");
    expect(() => box.manage({ sessionId: "b", action: "revoke", grantId: grant.id })).toThrow();
    expect(box.manage({ sessionId: "a", action: "revoke", grantId: grant.id }).grants).toEqual([]);
    ready(); await tick();
    expect(sent).toEqual([]);
    expect(send("c", "after").awaitingSender).toBe(true);
    expect(list("c").messages.filter((m) => m.from === "a").map((m) => m.status)).toEqual(["cancelled", "cancelled"]);
    expect(list("c").messages.find((m) => m.from === "c")).toMatchObject({ awaitingSender: true, status: "held" });
  });

  it("keeps refusal, blocking, pause and task opt-out ahead of allowed routes", async () => {
    const { box, tasks, authorize, send, list, sent } = setup();
    const task = send("c", "work", "task");
    authorize(task.id, "project");
    expect(list("c").messages[0]?.status).toBe("held");
    tasks("c", true);
    box.manage({ sessionId: "c", action: "pause" });
    expect(send("c", "queued", "task").status).toBe("queued");
    tasks("c", false);
    box.manage({ sessionId: "c", action: "resume" });
    await tick();
    expect(list("c").messages.map((m) => m.status)).toEqual(["held", "held"]);
    tasks("c", true);
    send("c", "race", "task");
    box.manage({ sessionId: "c", action: "block", peerId: "a" });
    expect(() => send("c", "blocked")).toThrow(/declined/);
    expect(list("c").messages.every((m) => m.status === "declined")).toBe(true);
    box.manage({ sessionId: "d", action: "policy", policy: "refuse" });
    expect(() => send("d", "refused")).toThrow(/declined/);
    await tick(); expect(sent).toEqual([]);
  });

  it("serializes accepted work and returns one result to its exact sender without a reverse grant", async () => {
    const { box, list, tasks, update, send, authorize, sent } = setup();
    update("c", { busy: true });
    tasks("c", true);
    const first = send("c", "first", "task");
    authorize(first.id, "session");
    const second = send("c", "second", "task");
    await tick(); expect(sent).toEqual([]);
    update("c", { busy: false }); box.wake("c"); await tick();
    expect(sent.map((m) => m.id)).toEqual([first.id]);
    box.started("c", first.id);
    box.manage({ action: "pause", sessionId: "a" });
    box.settle("c", first.id, "success", "Reviewed");
    box.settle("c", first.id, "success", "duplicate");
    await tick();
    expect(sent.map((m) => m.id)).toEqual([first.id, second.id]);
    const result = list("a").messages.at(-1)!;
    expect(result).toMatchObject({ from: "c", to: "a", replyTo: first.id, text: "Reviewed", status: "queued" });
    expect(list("c").grants).toEqual([]);
    box.manage({ action: "resume", sessionId: "a" }); await tick();
    box.started("a", result.id);
    const bounce = { action: "send", kind: "reply", to: "c", requestId: "bounce", replyTo: result.id, message: "loop" } as const;
    expect(box.request("a", bounce).ok).toBe(false);
    box.settle("a", result.id, "success", "ignored");
    expect(() => box.manage({ ...bounce, sessionId: "a" })).toThrow();
    expect(list("a").messages[0]?.status).toBe("completed");
    box.settle("c", second.id, "failed", "never send");
    expect(list("a").messages).toHaveLength(3);
  });

  it("does not publish an interrupted result or replay it on resume", async () => {
    const { box, send, tasks, sent, list } = setup();
    tasks("b", true);
    const task = send("b", "work", "task"); await tick();
    box.started("b", task.id);
    expect(box.request("b", { action: "send", kind: "reply", to: "a", requestId: "report", replyTo: task.id, message: "early" }).ok).toBe(true);
    box.disconnect(); box.wake("a"); await tick();
    expect(sent).toHaveLength(1);
    expect(list("a").messages).toMatchObject([{ id: task.id, status: "unconfirmed" }]);
    expect(list("b").messages.at(-1)?.status).toBe("unconfirmed");
  });

  it.each(["success", "failed", "cancelled"] as const)("holds early agent results until the task settles with %s", async (outcome) => {
    const { box, send, tasks, sent, list } = setup();
    tasks("b", true);
    const task = send("b", "work", "task"); await tick();
    box.started("b", task.id);
    const reply = { action: "send", kind: "reply", to: "a", requestId: "reply", replyTo: task.id, message: "result" };
    expect(box.request("b", reply).ok).toBe(true);
    expect(box.request("b", { ...reply, requestId: "another", message: "duplicate" }).ok).toBe(false);
    await tick(); expect(sent).toHaveLength(1);
    expect(list("a").messages).toHaveLength(1);
    expect(list("a").pendingBySession.a).toBeUndefined();
    box.settle("b", task.id, outcome, "fallback"); await tick();
    expect(list("a").messages).toHaveLength(outcome === "success" ? 2 : 1);
    expect(sent.map((m) => m.text)).toEqual(outcome === "success" ? ["plain work", "result"] : ["plain work"]);
  });
});
