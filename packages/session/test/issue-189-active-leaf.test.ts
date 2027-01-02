import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSessionContext, SessionEntryNotFoundError, SessionStore, SessionTree } from "../src/index.js";

let dir: string;
let filePath: string;
let store: SessionStore;
const messages = (source: SessionStore | SessionTree, leaf?: string | null) =>
  buildSessionContext(source, leaf).messages.map((message) => message.content[0]);
const text = (value: string) => ({ type: "text" as const, text: value });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "zenshi-active-leaf-"));
  filePath = path.join(dir, "session.jsonl");
  store = await SessionStore.create({ cwd: dir, filePath });
  for (const id of ["Q1", "A1", "Q2", "A2"]) {
    await store.appendMessage({ id, role: id.startsWith("Q") ? "user" : "assistant", content: [text(id)] });
  }
});

afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

describe("#189 durable active branch", () => {
  it.each(["A1", "Q2", "Q1", null, "A2"])('recovers %s before any new prompt, with the original branch intact', async (leaf) => {
    const original = await readFile(filePath);
    const entries = store.getEntries();
    const expected = messages(store, leaf);
    expect(store.forkAt(leaf)).toBe(leaf);
    // Even a separate reader opening before close sees the acknowledged fork.
    const reader = await SessionStore.open(filePath, { readOnly: true });
    expect(reader.getLeafId()).toBe(leaf);
    expect(messages(reader)).toEqual(expected);
    await reader.close();
    await store.close();
    const raw = await readFile(filePath);
    expect(raw.subarray(0, original.length)).toEqual(original);
    const [header, ...records] = raw.toString().trimEnd().split("\n").map((line) => JSON.parse(line));
    expect(new SessionTree({ header, entries: records }).getLeafId()).toBe(leaf);
    store = await SessionStore.open(filePath);
    expect(store.getRecoveryWarnings()).toEqual([]);
    expect(store.getEntries()).toEqual(entries);
    expect(store.listBranches().map((branch) => branch.leafId)).toEqual(["A2"]);
    expect(messages(store)).toEqual(expected);
    const follow = await store.appendMessage({ role: "user", content: [text("follow")] });
    expect(follow.parentId).toBe(leaf);
    await store.close();
    store = await SessionStore.open(filePath);
    expect(store.getLeafId()).toBe(follow.id);
    expect(messages(store)).toEqual([...expected, text("follow")]);
    expect(messages(store, "A2")).toEqual(["Q1", "A1", "Q2", "A2"].map(text));
  });

  it("retains the latest selection through tail recovery, including a journal missing a final LF", async () => {
    await store.close();
    await writeFile(filePath, (await readFile(filePath, "utf8")).trimEnd());
    store = await SessionStore.open(filePath);
    store.forkAt(null);
    store.forkAt("A1");
    await store.close();
    await appendFile(filePath, '{"kind":"message"');
    store = await SessionStore.open(filePath);
    expect(store.getRecoveryWarnings()).toMatchObject([{ code: "TRUNCATED_TRAILING_LINE" }]);
    expect(store.getLeafId()).toBe("A1");
    expect(messages(store)).toEqual([text("Q1"), text("A1")]);
    expect((await SessionStore.open(filePath, { readOnly: true })).getLeafId()).toBe("A1");
  });

  it("does not publish an invalid selection or race a pending append", async () => {
    const original = await readFile(filePath);
    expect(() => store.forkAt("missing")).toThrow(SessionEntryNotFoundError);
    expect(await readFile(filePath)).toEqual(original);
    const pending = store.appendMessage({ role: "user", content: [text("next")] });
    expect(() => store.forkAt("Q1")).toThrow(/pending session writes/);
    expect((await pending).parentId).toBe("A2");
    await store.close();
    await rm(filePath);
    const tip = store.getLeafId();
    expect(() => store.forkAt("Q1")).toThrow();
    expect(store.getLeafId()).toBe(tip);
  });
});
