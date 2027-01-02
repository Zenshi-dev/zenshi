import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import type { DesktopRpcMap } from "../src/shared/contracts.js";
import { createDesktopClient, type ZenshiDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { EditorConflict } from "../src/renderer/components/aux-pane/EditorConflict.js";
import { WorkspaceEditor, canEdit, needsSave } from "../src/renderer/components/aux-pane/workspace-editor.js";

let temp: string;
let a: string;
let b: string;
let service: WorkspaceService;
const file = "note.txt";
const disk = (cwd: string, rel = file) => fs.readFileSync(path.join(cwd, rel), "utf8");
const active = (editor: WorkspaceEditor) => editor.snapshot().buffers.find((tab) => tab.id === editor.snapshot().activeId)!;
const writes: DesktopRpcMap["workspace.writeFile"]["params"][] = [];

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { release, promise };
}

function fakeClient(afterWrite?: () => Promise<void>, afterRead?: () => Promise<void>) {
  return {
    async invoke(method: string, params: DesktopRpcMap["workspace.readFile"]["params"]) {
      const { cwd, filePath } = params;
      switch (method) {
        case "workspace.readFile": {
          const doc = await service.readWorkspaceFile(cwd, filePath, { allowExternal: true });
          await afterRead?.();
          return doc;
        }
        case "workspace.writeFile": {
          const p = params as DesktopRpcMap["workspace.writeFile"]["params"];
          writes.push(p);
          const res = await service.writeWorkspaceFile(cwd, filePath, p.content, p);
          await afterWrite?.();
          return res;
        }
        case "workspace.renameEntry": {
          const p = params as unknown as DesktopRpcMap["workspace.renameEntry"]["params"];
          return service.renameWorkspaceEntry(cwd, p.oldRelPath, p.newRelPath);
        }
        default: throw new Error(`Unexpected call ${method}`);
      }
    },
  } as Pick<ZenshiDesktopClient, "invoke">;
}

beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-tabs-"));
  a = path.join(temp, "a");
  b = path.join(temp, "b");
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(a, file), "A0");
  fs.writeFileSync(path.join(b, file), "B0");
  service = new WorkspaceService({ dataDir: path.join(temp, "state"), defaultWorkspacePath: a });
  writes.length = 0;
});
afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

describe("workspace editor identities and save snapshots", () => {
  it("keeps identical filenames separate while another project is active during save and close", async () => {
    const held = deferred();
    const client = fakeClient(() => held.promise);
    const first = new WorkspaceEditor(a, client);
    const second = new WorkspaceEditor(b, client);
    await first.open(file);
    const id = active(first).id;
    first.edit(id, "A1");
    first.close(id);
    const saving = first.save(id, true);
    await second.open(file);
    expect(active(second).draftContent).toBe("B0");
    second.edit(active(second).id, "B1");
    held.release();
    expect(await saving).toBe(true);
    expect(first.snapshot().buffers).toHaveLength(0);
    expect(active(second).draftContent).toBe("B1");
    expect(writes).toEqual([expect.objectContaining({ cwd: a, filePath: path.join(a, file), content: "A1" })]);
    expect([disk(a), disk(b)]).toEqual(["A1", "B0"]);
    await second.save(active(second).id);
    expect([disk(a), disk(b)]).toEqual(["A1", "B1"]);
  });

  it.each([true, false])("saves only the submitted version when the reply is delayed (save on close %s)", async (closeAfter) => {
    const wrote = deferred();
    const held = deferred();
    const editor = new WorkspaceEditor(a, fakeClient(async () => { wrote.release(); await held.promise; }));
    await editor.open(file);
    const id = active(editor).id;
    editor.edit(id, "BASE");
    if (closeAfter) editor.close(id);
    const save = editor.save(id, closeAfter);
    await wrote.promise;
    expect(disk(a)).toBe("BASE");
    editor.edit(id, "A0");
    expect(needsSave(active(editor))).toBe(true);
    editor.close(id);
    expect(editor.snapshot().pendingCloseId).toBe(id);
    editor.edit(id, "BASE+NEW");
    expect(await editor.save(id)).toBe(false);
    held.release();
    expect(await save).toBe(false);
    expect(active(editor)).toMatchObject({ savedContent: "BASE", draftContent: "BASE+NEW", saving: false });
    expect(needsSave(active(editor))).toBe(true);
    expect(editor.snapshot().pendingCloseId).toBe(id);
    expect(await editor.save(id, true)).toBe(true);
    expect(editor.snapshot().buffers).toHaveLength(0);
    expect(writes.map((w) => w.content)).toEqual(["BASE", "BASE+NEW"]);
    expect(disk(a)).toBe("BASE+NEW");
  });

  it("closes a pending tab if the draft was undone back to the saved text", async () => {
    const editor = new WorkspaceEditor(a, fakeClient());
    await editor.open(file);
    const id = active(editor).id;
    editor.edit(id, "changed");
    editor.close(id);
    editor.edit(id, "A0");
    expect(await editor.save(id, true)).toBe(true);
    expect(editor.snapshot().buffers).toHaveLength(0);
    expect(writes).toEqual([]);
  });

  it("keeps the draft when an external move removes the original directory", async () => {
    fs.mkdirSync(path.join(a, "old"));
    fs.writeFileSync(path.join(a, "old", file), "original");
    const editor = new WorkspaceEditor(a, fakeClient());
    await editor.open("old/note.txt");
    const id = active(editor).id;
    editor.edit(id, "mine");
    fs.renameSync(path.join(a, "old"), path.join(a, "moved"));
    expect(await editor.save(id)).toBe(false);
    expect(active(editor)).toMatchObject({ draftContent: "mine", disk: null });
    expect(fs.existsSync(path.join(a, "old"))).toBe(false);
    expect(await editor.save(id, false, "rescued.txt")).toBe(true);
    expect(disk(a, "rescued.txt")).toBe("mine");
    expect(disk(a, "moved/note.txt")).toBe("original");
  });

  it("retargets descendants, active and pending tabs across folder and file rename without touching siblings", async () => {
    for (const dir of ["old", "old/sub", "older"]) {
      fs.mkdirSync(path.join(a, dir));
      fs.writeFileSync(path.join(a, dir, file), "before");
    }
    const editor = new WorkspaceEditor(a, fakeClient());
    for (const dir of ["old", "older", process.platform === "win32" ? "OLD/sub" : "old/sub"]) {
      await editor.open(`${dir}/${file}`, 3);
    }
    const id = active(editor).id;
    editor.edit(id, "after");
    editor.close(id);
    await editor.rename("old", "next");
    expect(editor.snapshot().buffers.map((tab) => tab.relPath)).toEqual(["next/note.txt", "older/note.txt", "next/sub/note.txt"]);
    expect(active(editor)).toMatchObject({ id, draftContent: "after", absPath: path.join(a, "next/sub/note.txt"), selectedLine: 3 });
    expect(editor.snapshot().pendingCloseId).toBe(id);
    await editor.rename("next/sub/note.txt", "next/sub/changed.txt");
    expect(await editor.save(id, true)).toBe(true);
    expect(disk(a, "next/sub/changed.txt")).toBe("after");
    expect(fs.existsSync(path.join(a, "old"))).toBe(false);
    expect(disk(a, "older/note.txt")).toBe("before");
  });

  it("refreshes clean content, then keeps both versions of a conflicting save and refuses a copy collision", async () => {
    const editor = new WorkspaceEditor(a, fakeClient());
    await editor.open(file);
    const id = active(editor).id;
    fs.writeFileSync(path.join(a, file), "external");
    await editor.refresh(id);
    expect(active(editor).draftContent).toBe("external");
    editor.edit(id, "local");
    fs.writeFileSync(path.join(a, file), "external again");
    editor.close(id);
    expect(await editor.save(id, true)).toBe(false);
    expect(active(editor)).toMatchObject({ draftContent: "local", disk: { content: "external again" } });
    expect(editor.snapshot().pendingCloseId).toBe(id);
    for (const mode of ["zh-CN", "en-US"] as const) {
      const markup = renderToStaticMarkup(<I18nProvider mode={mode}>
        <EditorConflict buffer={active(editor)} onRefresh={() => {}} onSaveAs={() => {}} />
      </I18nProvider>);
      for (const label of mode === "en-US" ? ["Compare", "Reload", "Save as"] : ["比较", "重新加载", "另存为"]) expect(markup).toContain(label);
    }
    fs.writeFileSync(path.join(a, "taken.txt"), "taken");
    expect(await editor.save(id, false, "taken.txt")).toBe(false);
    expect(disk(a, "taken.txt")).toBe("taken");
    expect(await editor.save(id, false, "copy.txt")).toBe(true);
    expect(active(editor)).toMatchObject({ id, relPath: "copy.txt", savedContent: "local" });
    expect(disk(a)).toBe("external again");
    expect(disk(a, "copy.txt")).toBe("local");
  });

  it("retains edits typed while an explicitly confirmed reload is in flight", async () => {
    const held = deferred();
    let hold = false;
    const editor = new WorkspaceEditor(a, fakeClient(undefined, async () => { if (hold) await held.promise; }));
    await editor.open(file);
    const id = active(editor).id;
    editor.edit(id, "local");
    fs.writeFileSync(path.join(a, file), "disk");
    await editor.refresh(id);
    hold = true;
    const reload = editor.refresh(id, true);
    editor.edit(id, "new draft");
    held.release();
    await reload;
    expect(active(editor).draftContent).toBe("new draft");
    await editor.refresh(id, true);
    expect(active(editor).draftContent).toBe("disk");
    expect(needsSave(active(editor))).toBe(false);
  });

  it("never enables edit or writes for truncated, binary and uncertain encodings", async () => {
    const editor = new WorkspaceEditor(a, fakeClient());
    for (const data of [Buffer.alloc(1600000, 65), Buffer.from([0, 1]), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])]) {
      fs.writeFileSync(path.join(a, file), data);
      await editor.open(file);
      const tab = active(editor);
      expect(canEdit(tab)).toBe(false);
      editor.edit(tab.id, "unsafe");
      expect(await editor.save(tab.id)).toBe(false);
      expect(needsSave(active(editor))).toBe(false);
    }
    expect(writes).toEqual([]);
  });

  it("round trips draft revisions in the in-memory preview client", async () => {
    const client = createDesktopClient();
    try {
      const editor = new WorkspaceEditor("preview", client);
      await editor.open("old/note.txt");
      const id = active(editor).id;
      editor.edit(id, "preview change");
      await editor.rename("old", "new");
      expect(await editor.save(id)).toBe(true);
      await editor.open("new/note.txt");
      expect(active(editor).draftContent).toBe("preview change");
    } finally {
      client.dispose();
    }
  });
});
