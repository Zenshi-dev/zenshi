import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { MemoryWorkspaceSwitcher } from "../src/renderer/components/settings/SettingsView.js";
import { memoryBuffer, MemoryRuleEditor } from "../src/renderer/components/settings/memory-rule-editor.js";
import type { DesktopRpcMap, MemoryRuleFileEntry, MemoryRuleTargetId } from "../src/shared/contracts.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

// Exercise the real disk targets in a disposable home and two projects, without starting the app.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-memory-drafts-"));
  roots.push(root);
  const home = path.join(root, "home");
  const a = path.join(root, "alpha");
  const b = path.join(root, "beta");
  for (const dir of [home, a, b]) fs.mkdirSync(dir);
  vi.spyOn(os, "homedir").mockReturnValue(home);
  const service = new WorkspaceService({ dataDir: path.join(root, "state"), defaultWorkspacePath: a });
  const disk = (cwd: string) => service.getMemoryFiles(cwd);
  expect(disk(a).find((f) => f.id === "user-memory")?.path).toBe(path.join(home, ".zenshi", "USER.md"));
  const persist = (cwd: string, id: MemoryRuleTargetId, content: string) => service.saveMemoryFile({ cwd, id, content });
  persist(a, "user-memory", "profile");
  persist(a, "global-agents", "global");
  for (const cwd of [a, b]) {
    persist(cwd, "workspace-memory", `${path.basename(cwd)} memory`);
    persist(cwd, "workspace-agents", `${path.basename(cwd)} rules`);
  }
  const invoke = vi.fn(async (method: string, input: DesktopRpcMap["memory.saveFile"]["params"]) => {
    if (method === "memory.getFiles") return disk(input.cwd ?? a);
    if (method === "memory.saveFile") return persist(input.cwd ?? a, input.id, input.content);
    throw new Error(method);
  });
  const editor = new MemoryRuleEditor({ invoke });
  const read = (cwd: string, id: MemoryRuleTargetId) => memoryBuffer(editor.snapshot(), cwd, id);
  return { a, b, editor, read, invoke, disk, persist };
}

describe("#218 Memory & Rules drafts", () => {
  it("reselecting the current option by mouse, Enter or Space leaves both drafts and the load untouched", async () => {
    const { a, b, editor, read, invoke } = fixture();
    await editor.load(a);
    editor.edit(a, "user-memory", "profile draft");
    editor.edit(a, "workspace-agents", "rules draft");
    const projects = [a, b].map((cwd) => ({
      id: path.basename(cwd), name: path.basename(cwd), path: cwd, worktrees: [], lastOpenedAt: 1,
    }));
    const onChange = vi.fn((id: string) => editor.load(projects.find((project) => project.id === id)!.path));
    let clickCurrent!: () => void;
    let clickOther!: () => void;
    let press!: (event: { key: string; preventDefault: () => void }) => void;
    // Capture the real open popover's handlers with a render-phase state update in Node.
    function Picker() {
      const view = MemoryWorkspaceSwitcher({ projects, value: "alpha", ariaLabel: "Project", onChange })!;
      const [trigger, list] = view.props.children;
      if (!trigger.props["aria-expanded"]) trigger.props.onClick();
      press = trigger.props.onKeyDown;
      [clickCurrent, clickOther] = list.props.children.map((option: React.ReactElement<{ onClick: () => void }>) => option.props.onClick);
      return view;
    }
    expect(renderToStaticMarkup(<Picker />)).toContain('aria-expanded="true"');
    clickCurrent();
    for (const key of ["Enter", " "]) press({ key, preventDefault: vi.fn() });
    expect(onChange).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledOnce();
    expect(read(a, "user-memory").text).toBe("profile draft");
    expect(read(a, "workspace-agents").text).toBe("rules draft");
    clickOther();
    expect(onChange).toHaveBeenCalledExactlyOnceWith("beta");
    await onChange.mock.results[0]!.value;
    expect(read(b, "user-memory").text).toBe("profile draft");
    expect(read(b, "workspace-agents").text).toBe("beta rules");
  });

  it("shares both global drafts, isolates empty and nonempty project drafts, and pins the home fallback", async () => {
    const { a, b, editor, read, persist, disk } = fixture();
    await editor.load(a);
    editor.edit(a, "user-memory", "profile draft");
    editor.edit(a, "global-agents", "global draft");
    editor.edit(a, "workspace-agents", "alpha draft");
    editor.edit(a, "workspace-memory", "");
    expect(read(b, "workspace-agents").file).toBeUndefined();
    await editor.load(b);
    expect(read(b, "user-memory").text).toBe("profile draft");
    expect(read(b, "global-agents").text).toBe("global draft");
    expect(read(b, "workspace-agents").text).toBe("beta rules");
    expect(read(b, "workspace-memory").text).toBe("beta memory");
    editor.edit(b, "workspace-agents", "beta draft");
    await editor.load("");
    expect(read("", "workspace-agents").file).toBeUndefined();
    editor.edit("", "workspace-memory", "home");
    await editor.save("", "workspace-memory");
    expect(disk("").find((f) => f.id === "workspace-memory")?.content).toBe("home");
    await editor.load(a);
    expect(read(a, "workspace-memory")).toMatchObject({ text: "", canSave: true });
    expect(read(a, "workspace-agents").text).toBe("alpha draft");
    persist(b, "workspace-memory", "external edit");
    await editor.load(b);
    expect(read(b, "workspace-memory").text).toBe("external edit");
    expect(read(b, "workspace-agents").text).toBe("beta draft");
    await editor.save(b, "workspace-agents");
    expect(fs.readFileSync(path.join(b, "AGENTS.md"), "utf8")).toBe("beta draft");
    expect(fs.readFileSync(path.join(a, "AGENTS.md"), "utf8")).toBe("alpha rules");
  });

  it("ignores obsolete reads, blocks stale keyboard saves and stays safe on a failed switch", async () => {
    const { a, b, editor, read, invoke, disk } = fixture();
    await editor.load(a);
    editor.edit(a, "workspace-agents", "only alpha");
    const first = deferred<readonly MemoryRuleFileEntry[]>();
    const second = deferred<readonly MemoryRuleFileEntry[]>();
    invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const old = editor.load(a);
    const latest = editor.load(b);
    first.resolve(disk(a));
    await old;
    expect(editor.snapshot().loading).toBe(true);
    expect(read(b, "workspace-agents").file).toBeUndefined();
    await editor.save(a, "workspace-agents");
    await editor.save(b, "workspace-agents");
    second.resolve(disk(b));
    await latest;
    expect(read(b, "workspace-agents").text).toBe("beta rules");
    invoke.mockRejectedValueOnce(new Error("offline"));
    await editor.load(a);
    expect(read(a, "workspace-agents")).toMatchObject({ text: "only alpha", canSave: false });
    await editor.save(a, "workspace-agents");
    expect(invoke.mock.calls.every(([method]) => method === "memory.getFiles")).toBe(true);
  });

  it("accepts only the newest read even when the first project is selected again", async () => {
    const { a, b, editor, read, invoke, disk, persist } = fixture();
    const oldest = deferred<readonly MemoryRuleFileEntry[]>();
    const oldFiles = disk(a);
    invoke.mockReturnValueOnce(oldest.promise);
    const oldLoad = editor.load(a);
    await editor.load(b);
    editor.edit(b, "workspace-memory", "beta draft");
    persist(a, "workspace-memory", "current alpha");
    await editor.load(a);
    oldest.resolve(oldFiles);
    await oldLoad;
    expect(read(a, "workspace-memory")).toMatchObject({ text: "current alpha", canSave: false });
    await editor.load(b);
    expect(read(b, "workspace-memory").text).toBe("beta draft");
  });

  it("keeps a late save bound to its project and preserves typing during the write", async () => {
    const { a, b, editor, read, invoke, persist } = fixture();
    await editor.load(a);
    const write = deferred<MemoryRuleFileEntry>();
    invoke.mockReturnValueOnce(write.promise);
    editor.edit(a, "workspace-agents", "submitted");
    const save = editor.save(a, "workspace-agents");
    expect(invoke).toHaveBeenLastCalledWith("memory.saveFile", { cwd: a, id: "workspace-agents", content: "submitted" });
    editor.edit(a, "workspace-agents", "alpha rules");
    await editor.save(a, "workspace-agents");
    expect(invoke).toHaveBeenCalledTimes(2);
    await editor.load(b);
    editor.edit(b, "workspace-agents", "beta pending");
    write.resolve(persist(a, "workspace-agents", "submitted"));
    await save;
    expect(read(b, "workspace-agents")).toMatchObject({ text: "beta pending", file: { content: "beta rules" }, canSave: true });
    await editor.load(a);
    expect(read(a, "workspace-agents")).toMatchObject({ text: "alpha rules", file: { content: "submitted" }, canSave: true });
  });

  it("does not let an overlapping load roll back a global save or discard another file's edits", async () => {
    const { a, b, editor, read, invoke, persist, disk } = fixture();
    await editor.load(a);
    editor.edit(a, "global-agents", "edited");
    editor.edit(a, "user-memory", "unsaved");
    const write = deferred<MemoryRuleFileEntry>();
    const load = deferred<readonly MemoryRuleFileEntry[]>();
    const stale = disk(b);
    invoke.mockReturnValueOnce(write.promise).mockReturnValueOnce(load.promise);
    const saving = editor.save(a, "global-agents");
    const switching = editor.load(b);
    write.resolve(persist(a, "global-agents", "edited"));
    await saving;
    load.resolve(stale);
    await switching;
    expect(read(b, "global-agents")).toMatchObject({ text: "edited", canSave: false });
    expect(read(b, "user-memory").text).toBe("unsaved");
    persist(b, "global-agents", "new on disk");
    await editor.load(b);
    expect(read(b, "global-agents").text).toBe("new on disk");
  });

  it("rejects a mismatched reply without marking a different project file as saved", async () => {
    const { a, b, editor, read, invoke, disk } = fixture();
    await editor.load(a);
    editor.edit(a, "workspace-agents", "alpha edit");
    invoke.mockResolvedValueOnce(disk(b).find((f) => f.id === "workspace-agents")!);
    expect(await editor.save(a, "workspace-agents")).toBe(false);
    expect(read(a, "workspace-agents")).toMatchObject({
      file: { path: path.join(a, "AGENTS.md"), content: "alpha rules" }, text: "alpha edit", canSave: true,
    });
  });

  it("discards only the explicitly reloaded draft on success, and keeps edits on failures or while reloading", async () => {
    const { a, editor, read, invoke, disk } = fixture();
    await editor.load(a);
    editor.edit(a, "user-memory", "one");
    editor.edit(a, "workspace-memory", "two");
    invoke.mockRejectedValueOnce(new Error("denied"));
    expect(await editor.save(a, "user-memory")).toBe(false);
    invoke.mockRejectedValueOnce(new Error("offline"));
    await editor.load(a, "user-memory");
    expect(read(a, "user-memory")).toMatchObject({ text: "one", canSave: true });
    const load = deferred<readonly MemoryRuleFileEntry[]>();
    invoke.mockReturnValueOnce(load.promise);
    const reload = editor.load(a, "user-memory");
    editor.edit(a, "user-memory", "three");
    load.resolve(disk(a));
    await reload;
    expect(read(a, "user-memory").text).toBe("three");
    await editor.load(a, "user-memory");
    expect(read(a, "user-memory")).toMatchObject({ text: "profile", canSave: false });
    expect(read(a, "workspace-memory").text).toBe("two");
  });
});
