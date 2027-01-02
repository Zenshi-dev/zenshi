import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { validateSessionHeader, type SessionEntry } from "../../../session/src/schema.js";
import { SessionTree } from "../../../session/src/tree.js";
import { resolveSessionRouting, type ChatMessageItem, type DesktopSettings, type SessionDetail, type SessionSummary } from "../shared/contracts.js";

interface Body {
  messages: ChatMessageItem[];
  remoteLeafMap?: Record<string, string | null>;
}
interface RecordState extends SessionDetail {
  messages: ChatMessageItem[];
  remoteLeafByMsgId?: Map<string, string | null>;
  hasPeerHistory?: boolean;
}
export interface IndexRow extends Omit<SessionDetail, "messages">, Partial<Body> {
  hasPeerHistory?: boolean;
  snapshot?: string;
  interrupted?: boolean;
}
interface StoredIndex {
  schemaVersion?: number;
  activeSessionId?: string | null;
  sessions: IndexRow[];
  deletedSessionIds?: string[];
}
interface CachedBody {
  snapshot: string;
  cold: boolean;
  interrupted?: boolean;
  saved?: readonly ChatMessageItem[];
  mapSize?: number;
  modified?: boolean;
}

function atomicJson(file: string, data: unknown): void {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* A failed cleanup must not invalidate a published index. */ }
  }
}

export function settleMessages(messages: ChatMessageItem[], updatedAt: number): ChatMessageItem[] {
  return messages.map((msg) => !msg.toolCalls?.some((tool) => tool.status === "running") ? msg : {
    ...msg,
    toolCalls: msg.toolCalls.map((tool) => tool.status !== "running" ? tool : {
      ...tool, status: "error" as const, output: tool.output || "Interrupted before completion.",
      durationMs: tool.durationMs ?? Math.max(0, (updatedAt || Date.now()) - tool.startedAt),
    }),
  });
}

/** Reconstruct a missing desktop entry from its own active journal branch, read-only. */
function fromJournal(file: string, id: string, settings: DesktopSettings, projects: ReadonlyMap<string, string>): IndexRow | undefined {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return;
  const header = validateSessionHeader(JSON.parse(lines[0]!.trim()));
  if (header.parentSessionId || !path.isAbsolute(header.cwd) || !Number.isFinite(Date.parse(header.createdAt))) return;
  const entries: SessionEntry[] = [];
  for (let i = 1; i < lines.length; i++) {
    try { entries.push(JSON.parse(lines[i]!)); }
    catch (error) { if (i !== lines.length - 1) throw error; }
  }
  const tree = new SessionTree({ header, entries });
  const messages: ChatMessageItem[] = [];
  const remoteLeafMap: Record<string, string> = {};
  let title = header.title?.trim();
  let lastPromptAt: number | undefined;
  let selection: string | undefined;
  for (const node of tree.getBranch()) {
    if (node.kind === "model_change") {
      selection = node.routingGroup || node.model;
      continue;
    }
    if (node.kind !== "message" || node.role === "tool_result") continue;
    const text = node.content.flatMap((p) => p.type === "text" ? [p.text] : []).join("\n");
    const peer = text.startsWith("[PEER SESSION MESSAGE");
    if (node.role === "user" && !peer) {
      title ||= text.trim().slice(0, 48);
      lastPromptAt = node.timestamp;
    }
    const msgId = `restored-${node.id}`;
    const attachments = node.content.flatMap((part, i) => part.type === "image" && /^image\/(?:png|jpeg|webp|gif)$/i.test(part.mimeType)
      ? [{ id: `${msgId}-${i}`, name: `image-${i + 1}`, kind: "image" as const, mimeType: part.mimeType,
        previewDataUrl: `data:${part.mimeType};base64,${part.data}` }] : []);
    const thinking = node.content.flatMap((p) => p.type === "thinking" ? [p.thinking] : []).join("\n");
    messages.push({ id: msgId, parentId: messages.at(-1)?.id ?? null, role: peer ? "system" : node.role,
      content: text, createdAt: node.timestamp, ...(node.model ? { model: node.model } : {}),
      ...(attachments.length ? { attachments } : {}), ...(thinking ? { thinking } : {}) });
    remoteLeafMap[msgId] = node.id;
  }
  if (!messages.length || !messages.some((m) => m.role === "user")) return;
  const projectId = projects.get(path.resolve(header.cwd)) ?? "";
  const updatedAt = messages.at(-1)!.createdAt;
  const branches = tree.listBranches();
  const summary: SessionSummary = {
    id, projectId, title: title || `Recovered ${id}`, cwd: header.cwd,
    ...resolveSessionRouting(settings, projectId, selection),
    reasoningEffort: settings.appearance.defaultReasoningEffort ?? "medium", status: "idle", unreadCount: 0,
    messageCount: messages.length, leafId: messages.at(-1)!.id, branchCount: branches.length,
    updatedAt, lastPromptAt, hasSessionActivity: true, contextUsedTokens: 0, cacheHitRatePct: 0, estimatedCostUsd: 0,
  };
  return { summary, messages, remoteLeafMap, queuedTurns: [], branches: branches.map((b) => ({
    branchId: b.isActive ? "main" : b.leafId, leafId: b.isActive ? summary.leafId! : b.leafId,
    messageCount: b.messageCount, updatedAt: b.updatedAt, ...(b.label ? { label: b.label } : {}),
  })) };
}

const safeId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id);
const validSnapshot = (id: string, value: unknown): value is string => typeof value === "string" &&
  value.startsWith(`${id}.`) && /^[\da-f-]{36}\.json$/i.test(value.slice(id.length + 1));

function validMessages(messages: unknown): messages is ChatMessageItem[] {
  return Array.isArray(messages) && messages.every((m) => m && typeof m.id === "string" &&
    typeof m.content === "string" && Number.isFinite(m.createdAt) &&
    (m.toolCalls == null || (Array.isArray(m.toolCalls) && m.toolCalls.every(Boolean))) &&
    (m.artifacts == null || (Array.isArray(m.artifacts) && m.artifacts.every(Boolean))) &&
    (m.attachments == null || (Array.isArray(m.attachments) && m.attachments.every(Boolean))));
}

function validRow(row: IndexRow): boolean {
  const s = row?.summary;
  return safeId(s?.id) && typeof s.title === "string" && typeof s.cwd === "string" &&
    (s.groupId == null || typeof s.groupId === "string") &&
    (row.snapshot == null || validSnapshot(s.id, row.snapshot)) &&
    (row.messages == null || validMessages(row.messages));
}

/** Full catalog, immutable message snapshots and an atomic index commit. */
export class DesktopSessionIndex {
  private readonly bodies = new WeakMap<RecordState, CachedBody>();
  private readonly retired = new Set<string>();
  private readonly deleted = new Set<string>();
  private readonly directory: string;
  private readonly journals: string;
  private readFailed = false;

  constructor(private readonly file: string) {
    this.directory = path.join(path.dirname(file), "conversation-data");
    this.journals = path.join(path.dirname(file), "sessions");
  }

  read(settings: DesktopSettings, projects: readonly { id: string; path: string }[]): StoredIndex {
    // Until a successful read, a transient file error must never turn a fresh window into a replacement index.
    this.readFailed = true;
    let raw: StoredIndex = { sessions: [] };
    let damaged = false;
    if (fs.existsSync(this.file)) {
      const content = fs.readFileSync(this.file, "utf8");
      try {
        const data = JSON.parse(content) as StoredIndex;
        if (!Array.isArray(data?.sessions)) throw new Error("Invalid session index");
        raw = data;
      } catch {
        damaged = true;
      }
    }
    if ((raw.schemaVersion ?? 1) > 2) throw new Error("This conversation index needs a newer desktop version.");
    if (Array.isArray(raw.deletedSessionIds)) {
      for (const id of raw.deletedSessionIds) if (safeId(id)) this.deleted.add(id);
    } else if (raw.deletedSessionIds != null) damaged = true;
    const seen = new Set<string>();
    const rows: IndexRow[] = [];
    for (const row of raw.sessions) {
      if (!validRow(row) || seen.has(row.summary.id)) { damaged = true; continue; }
      if (this.deleted.has(row.summary.id)) continue;
      seen.add(row.summary.id);
      rows.push(row);
    }
    if (damaged) fs.copyFileSync(this.file, `${this.file}.damaged-${randomUUID()}`, fs.constants.COPYFILE_EXCL);
    const byPath = new Map(projects.map((p) => [path.resolve(p.path), p.id]));
    if (fs.existsSync(this.journals)) {
      for (const entry of fs.readdirSync(this.journals, { withFileTypes: true })) {
        if (!entry.isFile() || !/^sess-[\w-]+\.jsonl$/.test(entry.name)) continue;
        const id = entry.name.slice(0, -6);
        if (seen.has(id) || this.deleted.has(id)) continue;
        try {
          const recovered = fromJournal(path.join(this.journals, entry.name), id, settings, byPath);
          if (recovered) rows.push(recovered);
        } catch { /* A single broken, foreign or incomplete journal cannot hide other chats. */ }
      }
    }
    this.readFailed = false;
    return { ...raw, sessions: rows };
  }

  bind(record: RecordState, row: IndexRow, interrupted: boolean): void {
    if (validSnapshot(record.summary.id, row.snapshot)) {
      this.bodies.set(record, { snapshot: row.snapshot, cold: true, interrupted: interrupted || row.interrupted === true });
    }
  }

  private parseBody(record: RecordState, text: string): Body {
    const body = JSON.parse(text) as Body & { id: string };
    if (body?.id !== record.summary.id || !validMessages(body.messages)) throw new Error("Invalid conversation data.");
    return body;
  }

  open(record: RecordState): void {
    const cached = this.bodies.get(record);
    if (!cached?.cold) return;
    let body: Body;
    try {
      body = this.parseBody(record, fs.readFileSync(path.join(this.directory, cached.snapshot), "utf8"));
    } catch {
      // Keep the original reference cold. A metadata save must not replace it with an empty chat.
      throw new Error("Could not read this conversation. Its saved data has been kept.");
    }
    record.messages = cached.interrupted ? settleMessages(body.messages, record.summary.updatedAt) : body.messages;
    if (body.remoteLeafMap) record.remoteLeafByMsgId = new Map(Object.entries(body.remoteLeafMap));
    cached.cold = false;
    cached.saved = record.messages.slice();
    cached.mapSize = record.remoteLeafByMsgId?.size;
    cached.modified = cached.interrupted;
  }

  async forSearch(record: RecordState): Promise<readonly ChatMessageItem[]> {
    const cached = this.bodies.get(record);
    if (!cached?.cold) return record.messages;
    const raw = await fs.promises.readFile(path.join(this.directory, cached.snapshot), "utf8");
    return this.parseBody(record, raw).messages;
  }

  changed(record: RecordState): void {
    const cached = this.bodies.get(record);
    if (cached && !cached.cold) cached.modified = true;
  }

  forget(record: RecordState): void {
    this.deleted.add(record.summary.id);
    const cached = this.bodies.get(record);
    if (cached) this.retired.add(cached.snapshot);
    this.bodies.delete(record);
  }

  save(records: Iterable<RecordState>, activeSessionId: string | null): void {
    if (this.readFailed) throw new Error("Cannot replace an unreadable conversation index.");
    const rows: IndexRow[] = [];
    const next = new Map<RecordState, CachedBody | undefined>();
    const created: string[] = [];
    try {
      for (const rec of records) {
        const { summary, queuedTurns, branches } = rec;
        if (!safeId(summary.id)) throw new Error("Invalid conversation identifier");
        const prior = this.bodies.get(rec);
        let snapshot = prior?.snapshot;
        if (!prior?.cold && (!prior || prior.modified || prior.mapSize !== rec.remoteLeafByMsgId?.size ||
            prior.saved?.length !== rec.messages.length || prior.saved.some((m, i) => m !== rec.messages[i]))) {
          if (rec.messages.length || rec.remoteLeafByMsgId?.size) {
            const file = `${summary.id}.${randomUUID()}.json`;
            if (!created.length) fs.mkdirSync(this.directory, { recursive: true });
            atomicJson(path.join(this.directory, file), { id: summary.id, messages: rec.messages,
              ...(rec.remoteLeafByMsgId?.size ? { remoteLeafMap: Object.fromEntries(rec.remoteLeafByMsgId) } : {}) });
            snapshot = file;
            created.push(file);
            next.set(rec, { snapshot, cold: false, saved: rec.messages.slice(), mapSize: rec.remoteLeafByMsgId?.size });
          } else {
            snapshot = undefined;
            if (prior) next.set(rec, undefined);
          }
        }
        rows.push({ summary: prior?.cold ? summary : { ...summary, messageCount: rec.messages.length },
          queuedTurns, branches, ...(rec.hasPeerHistory ? { hasPeerHistory: true } : {}),
          ...(prior?.cold && prior.interrupted ? { interrupted: true } : {}), ...(snapshot ? { snapshot } : {}) });
      }
      atomicJson(this.file, { schemaVersion: 2, activeSessionId, sessions: rows, deletedSessionIds: [...this.deleted] });
    } catch (err) {
      for (const file of created) { try { fs.rmSync(path.join(this.directory, file), { force: true }); } catch { /* best effort */ } }
      throw err;
    }
    for (const [record, saved] of next) {
      const prior = this.bodies.get(record);
      if (prior) this.retired.add(prior.snapshot);
      if (saved) this.bodies.set(record, saved);
      else this.bodies.delete(record);
    }
    for (const file of this.retired) {
      try { fs.rmSync(path.join(this.directory, file), { force: true }); this.retired.delete(file); } catch { /* retry next flush */ }
    }
  }
}
