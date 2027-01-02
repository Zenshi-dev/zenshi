import type { MemoryRuleFileEntry, MemoryRuleTargetId } from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";

interface MemoryState {
  readonly cwd: string;
  readonly files: readonly MemoryRuleFileEntry[];
  readonly loading: boolean;
  readonly drafts: ReadonlyMap<string, string>;
  readonly saving: ReadonlySet<string>;
}

function targetKey(cwd: string, id: MemoryRuleTargetId): string {
  return id === "user-memory" || id === "global-agents" ? id : `${id}:${cwd}`;
}

export function memoryBuffer(state: MemoryState, cwd: string, id: MemoryRuleTargetId) {
  const key = targetKey(cwd, id);
  // Selection changes render before the new project's load effect starts.
  const file = state.files.find((f) => f.id === id && targetKey(state.cwd, f.id) === key);
  const text = state.drafts.get(key) ?? file?.content ?? "";
  const saving = state.saving.has(key);
  const canSave = !!file && state.cwd === cwd && !state.loading && !saving && text !== file.content;
  return { file, text, saving, canSave };
}

/** One in-memory editor per Settings view. Only dirty text outlives a project switch. */
export class MemoryRuleEditor {
  private state: MemoryState = { cwd: "", files: [], loading: false, drafts: new Map(), saving: new Set() };
  private readonly listeners = new Set<() => void>();
  private currentRead?: Map<string, MemoryRuleFileEntry>;

  constructor(private readonly client?: Pick<ZenshiDesktopClient, "invoke">) {}

  readonly snapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<MemoryState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  edit(cwd: string, id: MemoryRuleTargetId, text: string) {
    const { file, saving } = memoryBuffer(this.state, cwd, id);
    if (!file) return;
    const drafts = new Map(this.state.drafts);
    const key = targetKey(cwd, id);
    // Reverting to the old disk text during a save is itself an edit.
    if (!saving && text === file.content) drafts.delete(key);
    else drafts.set(key, text);
    this.update({ drafts });
  }

  async load(cwd: string, discard?: MemoryRuleTargetId) {
    if (!this.client) return;
    const discardKey = discard && targetKey(cwd, discard);
    if (discardKey && (this.state.cwd !== cwd || this.state.loading || this.state.saving.has(discardKey))) return;
    const original = discardKey && this.state.drafts.get(discardKey);
    // This map both identifies the latest read and records saves that beat its reply.
    const written = new Map<string, MemoryRuleFileEntry>();
    this.currentRead = written;
    const files = this.state.files.filter((f) => targetKey(this.state.cwd, f.id) === targetKey(cwd, f.id));
    this.update({ cwd, files, loading: true });
    try {
      // An explicit empty cwd pins home memory instead of following the active session.
      const loaded = await this.client.invoke("memory.getFiles", { cwd });
      if (this.currentRead !== written) return;
      const drafts = new Map(this.state.drafts);
      const nextFiles = loaded.map((file) => written.get(targetKey(cwd, file.id)) ?? file);
      for (const file of nextFiles) {
        const key = targetKey(cwd, file.id);
        const draft = drafts.get(key);
        if (this.state.saving.has(key)) continue;
        if (draft === file.content || (key === discardKey && draft === original)) drafts.delete(key);
      }
      this.update({ files: nextFiles, drafts });
    } catch {
      // A failed reload keeps the draft and any previously loaded files for this scope.
    } finally {
      if (this.currentRead === written) {
        this.currentRead = undefined;
        this.update({ loading: false });
      }
    }
  }

  async save(cwd: string, id: MemoryRuleTargetId) {
    const { file, text, canSave } = memoryBuffer(this.state, cwd, id);
    if (!this.client || !file || !canSave) return;
    const key = targetKey(cwd, id);
    this.update({ saving: new Set(this.state.saving).add(key) });
    try {
      const saved = await this.client.invoke("memory.saveFile", { cwd, id, content: text });
      if (saved.id !== id || saved.path !== file.path) return this.state.cwd === cwd ? false : undefined;
      this.currentRead?.set(key, saved);
      const drafts = new Map(this.state.drafts);
      if (drafts.get(key) === text) drafts.delete(key);
      const files = this.state.files.map((f) =>
        targetKey(this.state.cwd, f.id) === key && f.path === saved.path ? saved : f,
      );
      this.update({ files, drafts });
      if (this.state.cwd === cwd && !drafts.has(key)) return true;
    } catch {
      if (this.state.cwd === cwd) return false;
    } finally {
      const saving = new Set(this.state.saving);
      saving.delete(key);
      this.update({ saving });
    }
  }
}
