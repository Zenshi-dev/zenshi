import type { WorkspaceFileDocument } from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";

export interface OpenEditorBuffer extends Omit<WorkspaceFileDocument, "content"> {
  /** Stable for the lifetime of the tab, including renames and Save As. */
  readonly id: number;
  readonly version: number;
  readonly savedContent: string;
  readonly draftContent: string;
  readonly selectedLine: number;
  readonly saving: boolean;
  /** Undefined when in sync, null when the original is no longer readable. */
  readonly disk?: WorkspaceFileDocument | null;
}

interface EditorState {
  readonly buffers: readonly OpenEditorBuffer[];
  readonly activeId: number | null;
  readonly pendingCloseId: number | null;
  readonly moving: boolean;
  readonly error: string | null;
}

export function canEdit(b: OpenEditorBuffer): boolean {
  return Boolean(b.revision && b.format && !b.isBinary && !b.truncated && !b.readOnlyReason);
}

export function needsSave(b: OpenEditorBuffer): boolean {
  return b.saving || b.savedContent !== b.draftContent;
}

function windowsPath(path: string): boolean {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
}

function pathKey(path: string): string {
  return windowsPath(path) ? path.replace(/\\/g, "/").toLowerCase() : path;
}

function under(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}/`);
}

function matchesEntry(b: OpenEditorBuffer, parent: string): boolean {
  return windowsPath(b.absPath)
    ? under(b.relPath.toLowerCase(), parent.toLowerCase())
    : under(b.relPath, parent);
}

export function movedPath(path: string, from: string, to: string): string {
  return under(path, from) ? to + path.slice(from.length) : path;
}

function fromDisk(doc: WorkspaceFileDocument, id: number, selectedLine: number): OpenEditorBuffer {
  const { content, ...meta } = doc;
  const text = content.replace(/\r\n?/g, "\n");
  return { ...meta, id, version: 0, selectedLine, saving: false, savedContent: text, draftContent: text };
}

/** One session per workspace. Outstanding IPC replies always return to their originating session. */
export class WorkspaceEditor {
  private state: EditorState = { buffers: [], activeId: null, pendingCloseId: null, moving: false, error: null };
  private readonly listeners = new Set<() => void>();
  private nextId = 0;
  private openRequest = 0;

  constructor(readonly cwd: string, private readonly client: Pick<ZenshiDesktopClient, "invoke">) {}

  readonly snapshot = (): EditorState => this.state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<EditorState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private buffer(id: number): OpenEditorBuffer | undefined {
    return this.state.buffers.find((b) => b.id === id);
  }

  private patch(id: number, patch: Partial<OpenEditorBuffer>): void {
    this.update({ buffers: this.state.buffers.map((b) => b.id === id ? { ...b, ...patch } : b) });
  }

  setError(error: string | null): void {
    this.update({ error });
  }

  edit(id: number, text: string): void {
    const b = this.buffer(id);
    if (b && canEdit(b) && b.draftContent !== text) {
      this.patch(id, { draftContent: text, version: b.version + 1 });
    }
  }

  selectLine(id: number, selectedLine: number): void {
    this.patch(id, { selectedLine });
  }

  activate(id: number): void {
    this.openRequest++;
    this.update({ activeId: id, pendingCloseId: null });
    void this.refresh(id);
  }

  async open(filePath: string, line = 1): Promise<void> {
    if (!filePath || this.state.moving) return;
    const request = ++this.openRequest;
    this.setError(null);
    try {
      const doc = await this.client.invoke("workspace.readFile", { cwd: this.cwd, filePath, allowExternal: true });
      if (request !== this.openRequest) return;
      const existing = this.state.buffers.find((b) => pathKey(b.absPath) === pathKey(doc.absPath));
      const id = existing?.id ?? ++this.nextId;
      const next = existing && needsSave(existing)
        ? { ...existing, selectedLine: line, ...(!existing.saving && existing.revision !== doc.revision ? { disk: doc } : {}) }
        : fromDisk(doc, id, Math.max(1, line));
      this.update({
        activeId: id, pendingCloseId: null,
        buffers: existing ? this.state.buffers.map((b) => b.id === id ? next : b) : [...this.state.buffers, next],
      });
    } catch (err) {
      if (request === this.openRequest) this.setError(err instanceof Error ? err.message : String(err));
    }
  }

  async refresh(id: number, discardDraft = false): Promise<void> {
    const start = this.buffer(id);
    if (!start || start.saving || this.state.moving) return;
    let doc: WorkspaceFileDocument | null;
    try {
      doc = await this.client.invoke("workspace.readFile", {
        cwd: this.cwd, filePath: start.absPath, allowExternal: true,
      });
    } catch {
      doc = null;
    }
    const live = this.buffer(id);
    if (!live || live.saving || this.state.moving || live.absPath !== start.absPath || live.revision !== start.revision) return;
    if (doc && pathKey(doc.absPath) !== pathKey(start.absPath)) return;
    const discard = discardDraft && live.version === start.version;
    if (doc && !discard && doc.revision && doc.revision === live.revision) {
      if (live.disk !== undefined) this.patch(id, { disk: undefined });
    } else if (doc && (discard || !needsSave(live))) {
      const next = fromDisk(doc, id, live.selectedLine);
      this.update({
        buffers: this.state.buffers.map((b) => b.id === id ? next : b),
        pendingCloseId: this.state.pendingCloseId === id ? null : this.state.pendingCloseId,
      });
    } else {
      this.patch(id, { disk: doc });
    }
  }

  close(id: number, discard = false): void {
    const b = this.buffer(id);
    if (!b) return;
    this.openRequest++;
    if (b.saving || (!discard && needsSave(b))) {
      this.update({ activeId: id, pendingCloseId: id });
      return;
    }
    const buffers = this.state.buffers.filter((tab) => tab.id !== id);
    this.update({
      buffers,
      activeId: this.state.activeId === id ? buffers.at(-1)?.id ?? null : this.state.activeId,
      pendingCloseId: this.state.pendingCloseId === id ? null : this.state.pendingCloseId,
    });
  }

  cancelClose(): void {
    this.update({ pendingCloseId: null });
  }

  async save(id: number, closeAfter = false, saveAs?: string): Promise<boolean> {
    const start = this.buffer(id);
    if (!start || start.saving || this.state.moving || !canEdit(start) || !start.revision) return false;
    if (!saveAs && start.disk !== undefined) return false;
    if (!saveAs && !needsSave(start)) {
      if (closeAfter && this.state.pendingCloseId === id) this.close(id);
      return true;
    }
    if (saveAs && (/(^[/\\]|^[a-z]:|(?:^|[/\\])\.\.(?:[/\\]|$))/i.test(saveAs) ||
      this.state.buffers.some((b) => b.relPath === saveAs))) {
      this.setError("invalidPath");
      return false;
    }
    this.openRequest++;
    this.setError(null);
    this.patch(id, { saving: true });
    try {
      const res = await this.client.invoke("workspace.writeFile", {
        cwd: this.cwd, filePath: saveAs ?? start.absPath, content: start.draftContent,
        ...(saveAs ? { createOnly: true, format: start.format } as const : { expectedRevision: start.revision }),
      });
      if (!res.ok) {
        this.patch(id, { saving: false });
        if (res.reason === "conflict" && !saveAs) {
          this.patch(id, { disk: null });
          await this.refresh(id);
        } else {
          this.setError(res.reason);
        }
        return false;
      }
      this.openRequest++;
      const live = this.buffer(id);
      if (!live) return false;
      const unchanged = live.version === start.version && live.draftContent === start.draftContent;
      this.patch(id, {
        savedContent: start.draftContent, saving: false, disk: undefined,
        relPath: res.relPath, absPath: res.absPath, revision: res.revision,
        format: res.format, sizeBytes: res.bytesWritten, mtimeMs: res.mtimeMs,
      });
      if (this.state.pendingCloseId === id && live.draftContent === start.draftContent) {
        if (closeAfter && unchanged) this.close(id);
        else this.cancelClose();
      }
      return unchanged;
    } catch (err) {
      this.patch(id, { saving: false });
      this.setError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  async rename(from: string, to: string): Promise<string | undefined> {
    if (this.state.moving || this.state.buffers.some((b) => b.saving)) {
      this.setError("busy");
      return;
    }
    if (this.state.buffers.some((b) => matchesEntry(b, to) && !matchesEntry(b, from))) {
      this.setError("exists");
      return;
    }
    this.openRequest++;
    this.update({ moving: true });
    try {
      const res = await this.client.invoke("workspace.renameEntry", { cwd: this.cwd, oldRelPath: from, newRelPath: to });
      if (!res.ok) return;
      this.update({ buffers: this.state.buffers.map((b) => {
        if (!matchesEntry(b, from)) return b;
        const relPath = res.relPath + b.relPath.slice(from.length);
        const prefix = b.absPath.slice(0, -b.relPath.length);
        const absPath = prefix + (prefix.endsWith("\\") ? relPath.replaceAll("/", "\\") : relPath);
        return { ...b, relPath, absPath, ...(b.mediaUrl ? {
          mediaUrl: `zenshi-media://local/file?path=${encodeURIComponent(absPath)}`,
        } : {}) };
      }) });
      return res.relPath;
    } finally {
      this.update({ moving: false });
    }
  }

  async remove(relPath: string): Promise<void> {
    if (this.state.moving || this.state.buffers.some((b) => matchesEntry(b, relPath) && needsSave(b))) {
      this.setError("unsaved");
      return;
    }
    this.openRequest++;
    this.update({ moving: true });
    try {
      const res = await this.client.invoke("workspace.deleteEntry", { cwd: this.cwd, relPath });
      if (!res.ok) return;
      for (const b of this.state.buffers) {
        if (!matchesEntry(b, relPath)) continue;
        if (needsSave(b)) this.patch(b.id, { disk: null });
        else this.close(b.id);
      }
    } finally {
      this.update({ moving: false });
    }
  }
}
