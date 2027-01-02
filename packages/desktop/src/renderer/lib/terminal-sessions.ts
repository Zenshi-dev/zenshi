import type { DesktopEventMap, TerminalChunkEvent, TerminalSessionInfo } from "../../shared/contracts.js";
import type { ZenshiDesktopClient } from "./client.js";

type Sessions = readonly TerminalSessionInfo[];
type Change = (sessions: Sessions) => Sessions;
type Chunk = Pick<TerminalChunkEvent, "data" | "stream" | "offset"> & { readonly id: number };
interface Output {
  chunks: readonly Chunk[];
  loaded: boolean;
  offset: number;
}
const MAX_CHUNKS = 1500;
const EMPTY: readonly Chunk[] = [];

/** One per workbench. Panel navigation must not own a shell's lifetime or selection. */
export class TerminalSessions {
  private state: { sessions: Sessions; activeId: string | null; chunks: readonly Chunk[] } = {
    sessions: [], activeId: null, chunks: EMPTY,
  };
  private readonly listeners = new Set<() => void>();
  private readonly buffers = new Map<string, Output>();
  private readonly creating = new Set<Change[]>();
  private restoring?: Change[];
  private selection = 0;
  private chunkId = 0;

  constructor(private readonly client: Pick<ZenshiDesktopClient, "invoke" | "on">, initial: Sessions = []) {
    this.replace(initial);
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly list = () => this.state.sessions;
  readonly snapshot = () => this.state;

  connect(): () => void {
    const offExit = this.client.on("terminal:exit", (event) => this.exited(event));
    const offData = this.client.on("terminal:data", (chunk) => {
      const buffer = this.buffers.get(chunk.terminalId);
      if (!buffer || (chunk.offset !== undefined && chunk.offset <= buffer.offset)) return;
      buffer.offset = chunk.offset ?? buffer.offset;
      const item = { id: ++this.chunkId, data: chunk.data, stream: chunk.stream, offset: chunk.offset };
      const retained = buffer.chunks.length < MAX_CHUNKS ? buffer.chunks : buffer.chunks.slice(1);
      buffer.chunks = [...retained, item];
      if (chunk.terminalId === this.state.activeId) this.publish();
    });
    return () => { offExit(); offData(); this.restoring = undefined; };
  }

  private publish(sessions = this.state.sessions, activeId = this.state.activeId): void {
    const chunks = activeId ? this.buffers.get(activeId)?.chunks ?? EMPTY : EMPTY;
    this.state = { sessions, activeId, chunks };
    for (const listener of this.listeners) listener();
  }

  private replace(sessions: Sessions, preferred?: string): void {
    const previous = this.state.sessions.find((s) => s.id === this.state.activeId);
    const current = sessions.find((s) => s.id === this.state.activeId);
    const selected = sessions.find((s) => s.id === preferred && s.status === "running");
    // Retain an explicitly selected history tab, but leave a shell that just exited.
    const keep = current?.status === "running" || previous?.status === "exited";
    const active = selected ?? (keep ? current : undefined)
      ?? sessions.find((s) => s.status === "running") ?? current ?? sessions[0];
    for (const id of this.buffers.keys()) {
      if (!sessions.some((s) => s.id === id)) this.buffers.delete(id);
    }
    this.publish(sessions, active?.id ?? null);
  }

  select(id: string): void {
    if (!this.state.sessions.some((s) => s.id === id)) return;
    this.selection++;
    this.publish(this.state.sessions, id);
  }

  // Replay only mutations that crossed this IPC request. A later list supersedes
  // an older list, even if the older response arrives last.
  beginRestore(): (sessions?: Sessions) => void {
    const changes: Change[] = [];
    this.restoring = changes;
    return (sessions) => {
      if (this.restoring !== changes) return;
      this.restoring = undefined;
      if (sessions) this.replace(changes.reduce((items, change) => change(items), sessions));
    };
  }

  async refresh(): Promise<void> {
    const restore = this.beginRestore();
    try {
      restore(await this.client.invoke("terminal.list", {}));
    } catch {
      restore(); // Preserve known sessions when the bridge is unavailable.
    }
  }

  private change(update: Change, preferred?: string): void {
    this.restoring?.push(update);
    for (const pending of this.creating) pending.push(update);
    this.replace(update(this.state.sessions), preferred);
  }

  private exited({ terminalId, exitCode, signal }: DesktopEventMap["terminal:exit"]): void {
    this.change((items) => items.map((item) => item.id !== terminalId || item.status === "exited" ? item : {
      ...item, status: "exited", ...(exitCode !== null ? { exitCode } : {}), ...(signal ? { signal } : {}),
    }));
  }

  async create(cwd?: string): Promise<void> {
    const selection = ++this.selection;
    const changes: Change[] = [];
    this.creating.add(changes);
    try {
      const created = await this.client.invoke("terminal.create", cwd ? { cwd } : {});
      // A short-lived process can exit before its create reply reaches the renderer.
      const session = changes.reduce<Sessions>((items, change) => change(items), [created])
        .find((s) => s.id === created.id);
      if (!session) return;
      this.change(
        (items) => items.some((s) => s.id === created.id) ? items : [...items, session],
        selection === this.selection ? created.id : undefined,
      );
    } finally {
      this.creating.delete(changes);
    }
  }

  async remove(terminalId: string): Promise<void> {
    const { ok } = await this.client.invoke("terminal.kill", { terminalId });
    if (!ok) return this.refresh();
    this.change((items) => items.filter((s) => s.id !== terminalId));
  }

  async hydrate(id: string): Promise<void> {
    if (this.buffers.get(id)?.loaded || !this.state.sessions.some((s) => s.id === id)) return;
    const buffer = this.buffers.get(id) ?? { chunks: EMPTY, loaded: false, offset: 0 };
    this.buffers.set(id, buffer);
    buffer.loaded = true;
    try {
      const { scrollback, offset } = await this.client.invoke("terminal.getScrollback", { terminalId: id, maxChars: 64_000 });
      if (this.buffers.get(id) !== buffer || !scrollback) return;
      // Keep live chunks (including stream styling) and prepend only the earlier
      // history. Positions distinguish repeated identical text from duplicate delivery.
      const first = buffer.chunks[0];
      const overlap = offset !== undefined && first?.offset !== undefined
        ? Math.max(0, offset - (first.offset - first.data.length)) : 0;
      const data = scrollback.slice(0, Math.max(0, scrollback.length - overlap));
      buffer.offset = Math.max(buffer.offset, offset ?? 0);
      if (!data || buffer.chunks.length >= MAX_CHUNKS) return;
      buffer.chunks = [{ id: ++this.chunkId, stream: "stdout", data }, ...buffer.chunks];
      if (id === this.state.activeId) this.publish();
    } catch {
      buffer.loaded = false;
    }
  }

  clear(id: string): void {
    this.buffers.set(id, { chunks: EMPTY, loaded: true, offset: this.buffers.get(id)?.offset ?? 0 });
    if (id === this.state.activeId) this.publish();
  }
}
