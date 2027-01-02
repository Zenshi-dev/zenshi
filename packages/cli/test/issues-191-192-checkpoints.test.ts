import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileCheckpointManager } from "../src/checkpoints.js";

const dirs: string[] = [];
afterEach(() => {
  for (const cwd of dirs.splice(0)) fs.rmSync(cwd, { recursive: true, force: true });
});

function workspace() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "turn-checkpoints-"));
  dirs.push(cwd);
  const branch = new Set<string>();
  const manager = new FileCheckpointManager(cwd, () => branch);
  const file = path.join(cwd, "note.txt");
  const write = (id: string, parent: string | null, content?: string) => {
    branch.add(id);
    manager.beginTurn("same", parent, id);
    if (content !== undefined) {
      manager.captureBeforeMutation(file);
      fs.writeFileSync(file, content);
      manager.recordAfterMutation(file);
    }
    return manager.commitTurn();
  };
  return { branch, manager, file, write };
}

describe("exact rollback boundaries", () => {
  it("skips a retained sibling even when the selected edit-free ancestor precedes both attempts", () => {
    const { branch, manager, file, write } = workspace();
    write("question", null);
    const old = write("first", "parent", "FIRST")!;
    branch.delete("first");
    fs.writeFileSync(file, "FIRST + MANUAL");
    const replacement = write("replacement", "parent", "LATER")!;
    expect(manager.previewRollback({ userEntryId: "question" })).toMatchObject({
      checkpointId: replacement.id, files: [{ actionType: "modify" }],
    });
    expect(manager.rollback({ userEntryId: "first", checkpointId: old.id, forceAll: true }).ok).toBe(false);
    expect(manager.rollback({ userEntryId: "missing", sinceTimestamp: 0, leafIdBefore: "parent" }).ok).toBe(false);
    expect(manager.rollback({ userEntryId: "question", forceAll: true })).toMatchObject({
      targetLeafId: null, checkpointsRewound: 1, deletedNewFiles: [],
    });
    expect(fs.readFileSync(file, "utf8")).toBe("FIRST + MANUAL");
    branch.delete("replacement");
    branch.add("first");
    expect(manager.listCheckpoints()).toEqual([old]);
    expect(manager.rollback({ count: 1 }).skippedHandEditedFiles).toEqual(["note.txt"]);
    expect(fs.readFileSync(file, "utf8")).toBe("FIRST + MANUAL");
  });

  it("retains a failed forced restore and allows retry after the conflict is resolved", () => {
    const { manager, file, write } = workspace();
    const cp = write("create", null, "created")!;
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    const options = { userEntryId: "create", checkpointId: cp.id, forceAll: true };
    expect(manager.rollback(options)).toMatchObject({ ok: false, checkpointsRewound: 0 });
    expect(manager.listCheckpoints()).toEqual([cp]);
    fs.rmdirSync(file);
    fs.writeFileSync(file, "created");
    expect(manager.rollback(options)).toMatchObject({ ok: true, deletedNewFiles: ["note.txt"] });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("refuses an expired range without reducing file retention for empty turns", () => {
    const { manager, file, write } = workspace();
    write("start", null, "old");
    for (let i = 0; i < 45; i++) write(`empty-${i}`, "prev");
    expect(manager.previewRollback({ userEntryId: "start" }).files).toHaveLength(1);
    for (let i = 0; i < 40; i++) write(`write-${i}`, "prev", String(i));
    expect(manager.previewRollback({ userEntryId: "start" }).unavailable).toBe(true);
    expect(manager.rollback({ userEntryId: "start", forceAll: true }).ok).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe("39");
    expect(manager.listCheckpoints()).toHaveLength(40);
  });
});
