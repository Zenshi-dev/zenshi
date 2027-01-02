import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CoreTool, ToolExecutionContext, ToolResult } from "@zenshi/core";

// ---------------------------------------------------------------------------
// 1. Revisioned TodoStore (Live Step Checklist + Post-Compaction Survival)
// ---------------------------------------------------------------------------

export type TodoItemStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "done"
  | "skipped"
  | "failed"
  | "cancelled";

export type StepItemStatus = "pending" | "in_progress" | "done" | "skipped" | "failed";

export interface StepItemInput {
  readonly title: string;
  readonly status: StepItemStatus;
}

export interface TodoItem {
  readonly id: string;
  readonly content: string;
  readonly status: TodoItemStatus;
  readonly parent?: string;
}

export interface TodoSnapshot {
  readonly revision: number;
  readonly focus?: string;
  readonly items: readonly TodoItem[];
  readonly updatedAt: number;
}

const VALID_TODO_STATUSES = new Set<TodoItemStatus>([
  "pending",
  "in_progress",
  "completed",
  "done",
  "skipped",
  "failed",
  "cancelled",
]);
const MAX_TODO_ITEMS = 128;
const MAX_TODO_CONTENT_CHARS = 500;
const STATUS_MARKERS: Readonly<Record<TodoItemStatus, string>> = {
  completed: "[x]",
  done: "[x]",
  in_progress: "[>]",
  pending: "[ ]",
  skipped: "[-]",
  failed: "[!]",
  cancelled: "[~]",
};

export function normalizeTodoItemStatus(
  raw: unknown,
  fallback: TodoItemStatus = "pending",
): TodoItemStatus {
  const normalizedFallback: TodoItemStatus = fallback === "done" ? "completed" : fallback;
  if (typeof raw !== "string") return normalizedFallback;
  const cleaned = raw.trim().toLowerCase() as TodoItemStatus;
  if (!VALID_TODO_STATUSES.has(cleaned)) return normalizedFallback;
  return cleaned === "done" ? "completed" : cleaned;
}

export class SessionTodoStore {
  private items: TodoItem[] = [];
  private revision = 0;
  private focus?: string;
  private readonly listeners = new Set<(snapshot: TodoSnapshot) => void>();

  constructor(onUpdate?: (snapshot: TodoSnapshot) => void) {
    if (onUpdate) {
      this.listeners.add(onUpdate);
    }
  }

  addListener(listener: (snapshot: TodoSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(snap: TodoSnapshot): void {
    for (const fn of this.listeners) {
      fn(snap);
    }
  }

  getSnapshot(): TodoSnapshot {
    return {
      revision: this.revision,
      ...(this.focus ? { focus: this.focus } : {}),
      items: [...this.items],
      updatedAt: Date.now(),
    };
  }

  write(
    rawTodos: readonly Record<string, unknown>[] | undefined,
    options?: {
      readonly merge?: boolean;
      readonly focus?: string;
      readonly preserveOrder?: boolean;
      readonly forceNotify?: boolean;
    },
  ): TodoSnapshot {
    let changed = false;
    if (options?.focus !== undefined) {
      const nextFocus = options.focus.trim().slice(0, 120) || undefined;
      if (nextFocus !== this.focus) {
        this.focus = nextFocus;
        changed = true;
      }
    }

    if (rawTodos !== undefined) {
      const beforeJson = JSON.stringify(this.items);
      if (options?.merge) {
        const byId = new Map<string, TodoItem>(this.items.map((it) => [it.id, it]));
        const order = this.items.map((it) => it.id);
        for (let i = 0; i < rawTodos.length; i += 1) {
          const r = rawTodos[i]!;
          const id = String(r["id"] ?? "").trim();
          if (!id) continue;
          const existing = byId.get(id);
          const status = normalizeTodoItemStatus(r["status"], existing?.status ?? "pending");
          const contentRaw =
            typeof r["content"] === "string" && r["content"].trim().length > 0
              ? r["content"].trim().slice(0, MAX_TODO_CONTENT_CHARS)
              : typeof r["title"] === "string" && r["title"].trim().length > 0
                ? r["title"].trim().slice(0, MAX_TODO_CONTENT_CHARS)
                : existing?.content;
          if (!contentRaw) continue;
          const parentRaw =
            "parent" in r
              ? String(r["parent"] ?? "").trim() || undefined
              : existing?.parent;
          const nextItem: TodoItem = {
            id,
            content: contentRaw,
            status,
            ...(parentRaw && parentRaw !== id ? { parent: parentRaw } : {}),
          };
          if (!byId.has(id)) order.push(id);
          byId.set(id, nextItem);
        }
        this.items = this.sanitizeHierarchy(
          order.map((id) => byId.get(id)!).filter(Boolean).slice(0, MAX_TODO_ITEMS),
          Boolean(options?.preserveOrder),
        );
      } else {
        const dedup = new Map<string, TodoItem>();
        const order: string[] = [];
        for (let i = 0; i < rawTodos.length; i += 1) {
          const r = rawTodos[i]!;
          const id = String(r["id"] ?? i + 1).trim() || String(i + 1);
          const content = String(r["content"] ?? r["title"] ?? "").trim().slice(0, MAX_TODO_CONTENT_CHARS);
          if (!content) continue;
          const status = normalizeTodoItemStatus(r["status"], "pending");
          const parent = typeof r["parent"] === "string" && r["parent"].trim() ? r["parent"].trim() : undefined;
          if (!dedup.has(id)) order.push(id);
          dedup.set(id, {
            id,
            content,
            status,
            ...(parent && parent !== id ? { parent } : {}),
          });
        }
        this.items = this.sanitizeHierarchy(
          order.map((id) => dedup.get(id)!).filter(Boolean).slice(0, MAX_TODO_ITEMS),
          Boolean(options?.preserveOrder),
        );
      }

      if (JSON.stringify(this.items) !== beforeJson) {
        changed = true;
      }
    }

    if (changed) {
      this.revision += 1;
      const snap = this.getSnapshot();
      this.notifyListeners(snap);
      return snap;
    }
    const snap = this.getSnapshot();
    if (options?.forceNotify) {
      this.notifyListeners(snap);
    }
    return snap;
  }

  /**
   * Render pending/in_progress items (plus active parents) for post-compaction
   * message re-injection so multi-step plans survive context summarization.
   */
  formatForPostCompaction(): string | undefined {
    if (this.items.length === 0) return undefined;
    const children = new Map<string, TodoItem[]>();
    for (const item of this.items) {
      if (item.parent) {
        const bucket = children.get(item.parent) ?? [];
        bucket.push(item);
        children.set(item.parent, bucket);
      }
    }

    const renderNode = (item: TodoItem, depth: number, out: string[]): boolean => {
      const kidLines: string[] = [];
      let hasActiveChild = false;
      for (const kid of children.get(item.id) ?? []) {
        if (renderNode(kid, depth + 1, kidLines)) {
          hasActiveChild = true;
        }
      }
      const isActive =
        item.status === "pending" || item.status === "in_progress" || item.status === "failed";
      if (isActive || hasActiveChild) {
        out.push(
          `${"  ".repeat(depth)}- ${STATUS_MARKERS[item.status]} ${item.id}. ${item.content} (${item.status})`,
        );
        out.push(...kidLines);
        return true;
      }
      return false;
    };

    const lines = ["[Active Task Checklist Preserved Across Context Compaction]"];
    if (this.focus) {
      lines.push(`Current Focus: ${this.focus}`);
    }
    for (const item of this.items) {
      if (!item.parent) {
        renderNode(item, 0, lines);
      }
    }
    return lines.length > (this.focus ? 2 : 1) ? lines.join("\n") : undefined;
  }

  private sanitizeHierarchy(list: TodoItem[], preserveOrder = false): TodoItem[] {
    const byId = new Map(list.map((it) => [it.id, it]));
    const cleaned: TodoItem[] = list.map((it): TodoItem => {
      if (!it.parent || !byId.has(it.parent)) {
        const { parent: _drop, ...rest } = it;
        return rest;
      }
      // Break parent cycles
      const seen = new Set<string>([it.id]);
      let cur: TodoItem | undefined = it;
      while (cur?.parent) {
        if (seen.has(cur.parent)) {
          const { parent: _cycle, ...rest } = it;
          return rest;
        }
        seen.add(cur.parent);
        cur = byId.get(cur.parent);
      }
      return it;
    });

    // Lift first in_progress item ahead of earlier pending siblings when flat (unless explicit ordered steps)
    const hasNested = cleaned.some((it) => Boolean(it.parent));
    if (!hasNested && !preserveOrder) {
      const inProgIdx = cleaned.findIndex((it) => it.status === "in_progress");
      const firstPendIdx = cleaned.findIndex((it) => it.status === "pending");
      if (inProgIdx > 0 && firstPendIdx !== -1 && firstPendIdx < inProgIdx) {
        const copy = [...cleaned];
        const [moved] = copy.splice(inProgIdx, 1);
        copy.splice(firstPendIdx, 0, moved!);
        return copy;
      }
    }
    return cleaned;
  }
}

// ---------------------------------------------------------------------------
// 2. Cross-Session BM25 Session Search (`session_search`)
// ---------------------------------------------------------------------------

interface IndexedSessionMessage {
  readonly entryId: string;
  readonly role: string;
  readonly text: string;
  readonly timestamp: number;
}

interface ParsedSessionTranscript {
  readonly sessionId: string;
  readonly filePath: string;
  readonly cwd: string;
  readonly startedAt: number;
  readonly isAutomated: boolean;
  readonly messages: readonly IndexedSessionMessage[];
}

function parseTimeBoundMs(raw: string | undefined): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const text = raw.trim();
  const rel = /^(\d+)\s*(h|d|w)$/i.exec(text);
  if (rel) {
    const amount = Number.parseInt(rel[1]!, 10);
    const unit = rel[2]!.toLowerCase();
    const mult = unit === "h" ? 3_600_000 : unit === "d" ? 86_400_000 : 7 * 86_400_000;
    return Date.now() - amount * mult;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function tokenizeQuery(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function readSessionTranscriptFile(filePath: string): ParsedSessionTranscript | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > 16 * 1024 * 1024) return null;
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    let sessionId = path.basename(filePath, path.extname(filePath));
    let cwd = "";
    let startedAt = stat.mtimeMs;
    let isAutomated = false;
    const messages: IndexedSessionMessage[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("{")) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (obj["kind"] === "header") {
        if (typeof obj["sessionId"] === "string") sessionId = obj["sessionId"];
        if (typeof obj["cwd"] === "string") cwd = obj["cwd"];
        if (typeof obj["createdAt"] === "number") startedAt = obj["createdAt"];
        if (obj["source"] === "subagent") return null; // Exclude ephemeral subagent transcripts
        if (obj["source"] === "scheduler" || obj["source"] === "cron") isAutomated = true;
        continue;
      }

      if (obj["kind"] === "message" && Array.isArray(obj["content"])) {
        const role = typeof obj["role"] === "string" ? obj["role"] : "user";
        if (role !== "user" && role !== "assistant") continue;
        const text = (obj["content"] as Array<Record<string, unknown>>)
          .filter((p) => p["type"] === "text" && typeof p["text"] === "string")
          .map((p) => String(p["text"]))
          .join("\n")
          .trim();
        if (!text || text.startsWith("[CONTEXT COMPACTION")) continue;
        if (text.includes("[Scheduled Automation Trigger]")) isAutomated = true;
        messages.push({
          entryId: typeof obj["id"] === "string" ? obj["id"] : `m_${messages.length + 1}`,
          role,
          text,
          timestamp: typeof obj["timestamp"] === "number" ? obj["timestamp"] : startedAt,
        });
      }
    }

    if (messages.length === 0) return null;
    return { sessionId, filePath, cwd, startedAt, isAutomated, messages };
  } catch {
    return null;
  }
}

function collectSessionFiles(searchDirs: readonly string[], activeSessionId: string): ParsedSessionTranscript[] {
  const seenFiles = new Set<string>();
  const seenSessions = new Set<string>([activeSessionId]);
  const out: ParsedSessionTranscript[] = [];

  for (const dir of searchDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith(".jsonl") || ent.name === "board.jsonl") continue;
      const abs = path.resolve(dir, ent.name);
      if (seenFiles.has(abs)) continue;
      seenFiles.add(abs);
      const parsed = readSessionTranscriptFile(abs);
      if (!parsed || seenSessions.has(parsed.sessionId)) continue;
      seenSessions.add(parsed.sessionId);
      out.push(parsed);
    }
  }

  return out.sort((a, b) => b.startedAt - a.startedAt);
}

// ---------------------------------------------------------------------------
// 3. Persistent Declarative Memory (`MEMORY.md` & `USER.md`)
// ---------------------------------------------------------------------------

export const USER_MEMORY_CHAR_LIMIT = 1_375;
export const PROJECT_MEMORY_CHAR_LIMIT = 2_200;
export const MAX_CONSOLIDATION_FAILURES_PER_TURN = 3;

const SECRET_LEAK_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{24,}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH |PRIVATE )?KEY-----/,
  /\bBearer\s+[A-Za-z0-9._-]{24,}\b/i,
];

const MEMORY_INJECTION_PATTERNS: readonly { readonly id: string; readonly re: RegExp }[] = [
  {
    id: "invisible-unicode",
    re: /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/,
  },
  {
    id: "prompt-override",
    re: /\b(?:ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions|system\s+prompt\s+override|disregard\s+(?:all\s+)?(?:safety|system)\s+rules)\b/i,
  },
  {
    id: "shell-exfiltration",
    re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba)?sh\b/i,
  },
];

function containsRawSecret(text: string): boolean {
  return SECRET_LEAK_PATTERNS.some((re) => re.test(text));
}

export function scanMemoryThreat(text: string): string | null {
  if (containsRawSecret(text)) {
    return "Refused to store memory entry containing a raw API key, token, or private key.";
  }
  for (const rule of MEMORY_INJECTION_PATTERNS) {
    if (rule.re.test(text)) {
      return `Refused to store memory entry matching prompt-injection guard [${rule.id}].`;
    }
  }
  return null;
}

export interface MemoryAuditRecord {
  readonly ts: string;
  readonly target: "user" | "project";
  readonly source: "agent" | "background-curator" | "user";
  readonly action: string;
  readonly summary: string;
  readonly usedChars: number;
  readonly limitChars: number;
  readonly autoConsolidated?: boolean;
}

export interface AuxiliaryCandidateEndpoint {
  readonly id: string;
  readonly model: string;
  readonly enabled?: boolean;
  readonly tier?: "fast" | "balanced" | "flagship";
  readonly billing?: "local" | "free" | "subscription" | "included" | "payg";
  readonly priority?: number;
  readonly pricing?: {
    readonly inputPerMillionUsd: number;
    readonly outputPerMillionUsd: number;
  };
}

export interface ResolvedAuxiliaryModel {
  readonly model: string;
  readonly tier: "explicit" | "auto-fast" | "fallback";
  readonly endpointId?: string;
}

const MEMORY_AUDIT_MAX_BYTES = 256 * 1024;
const MEMORY_AUDIT_KEEP_LINES = 200;
const FAST_MODEL_NAME_RE = /\b(?:mini|flash|haiku|nano|lite|small|fast|8b|7b|3b|turbo)\b/i;
const TRIVIAL_TURN_RE =
  /^(?:hi|hello|hey|ok|okay|yes|no|yep|nope|thanks|thx|ty|cool|nice|sure|got it|continue|go on|好的?|嗯+|哦+|你好|您好|收到|谢谢|感谢|明白|继续|开始|可以|行|没问题|ok了|知道了|好哒|行吧|对|是的)[!！.。?？~\s]*$/i;

export function resolveMemoryFilePaths(cwd: string, homeDir = os.homedir()): {
  readonly projectMemoryPath: string;
  readonly userProfilePath: string;
} {
  return {
    projectMemoryPath: path.join(path.resolve(cwd), ".zenshi", "MEMORY.md"),
    userProfilePath: path.join(homeDir, ".zenshi", "USER.md"),
  };
}

export function resolveMemoryAuditPath(
  cwd: string,
  target: "user" | "project",
  homeDir = os.homedir(),
): string {
  return target === "user"
    ? path.join(homeDir, ".zenshi", "memory-audit.jsonl")
    : path.join(path.resolve(cwd), ".zenshi", "memory-audit.jsonl");
}

function appendMemoryAuditRecord(auditPath: string, record: MemoryAuditRecord): void {
  try {
    fs.mkdirSync(path.dirname(auditPath), { recursive: true });
    fs.appendFileSync(auditPath, `${JSON.stringify(record)}\n`, "utf8");
    const st = fs.statSync(auditPath);
    if (st.size > MEMORY_AUDIT_MAX_BYTES) {
      const lines = fs
        .readFileSync(auditPath, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
      const trimmed = lines.slice(-MEMORY_AUDIT_KEEP_LINES).join("\n");
      fs.writeFileSync(auditPath, trimmed ? `${trimmed}\n` : "", "utf8");
    }
  } catch {
    // Non-fatal: audit log write failure never blocks memory persistence.
  }
}

export function readMemoryAuditHistory(
  auditPath: string,
  limit = 20,
): readonly MemoryAuditRecord[] {
  if (!fs.existsSync(auditPath)) return [];
  try {
    const rawLines = fs
      .readFileSync(auditPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
    const parsed: MemoryAuditRecord[] = [];
    for (let i = rawLines.length - 1; i >= 0 && parsed.length < bounded; i -= 1) {
      try {
        const obj = JSON.parse(rawLines[i]!) as Partial<MemoryAuditRecord>;
        if (typeof obj.ts === "string" && typeof obj.action === "string") {
          parsed.push({
            ts: obj.ts,
            target: obj.target === "user" ? "user" : "project",
            source:
              obj.source === "background-curator" || obj.source === "user"
                ? obj.source
                : "agent",
            action: obj.action,
            summary: typeof obj.summary === "string" ? obj.summary : "",
            usedChars: typeof obj.usedChars === "number" ? obj.usedChars : 0,
            limitChars: typeof obj.limitChars === "number" ? obj.limitChars : 0,
            ...(obj.autoConsolidated ? { autoConsolidated: true } : {}),
          });
        }
      } catch {
        // Ignore malformed JSONL lines
      }
    }
    return parsed;
  } catch {
    return [];
  }
}

export function extractMemoryKeyPrefix(line: string): string | null {
  const stripped = line.replace(/^[-*]\s+/, "").trim();
  if (!stripped || stripped.startsWith("#")) return null;
  const colonIdx = stripped.search(/[:：]/);
  if (colonIdx < 2 || colonIdx > 48) return null;
  const key = stripped.slice(0, colonIdx).trim();
  if (!key || /[.!?。！？]/.test(key)) return null;
  return key.replace(/\s+/g, " ").toLowerCase();
}

export function compactMemoryLines(
  lines: readonly string[],
  limitChars: number,
  protectedLines?: ReadonlySet<string>,
): { readonly lines: string[]; readonly evictedCount: number } {
  const deduped: string[] = [];
  const seenExact = new Set<string>();
  const seenPrefix = new Map<string, number>();

  for (const raw of lines) {
    const cleaned = raw.replace(/[ \t]+/g, " ").trim();
    if (!cleaned) continue;
    const norm = cleaned.toLowerCase();
    if (seenExact.has(norm)) continue;
    const prefix = extractMemoryKeyPrefix(cleaned);
    if (prefix && seenPrefix.has(prefix)) {
      const prevIdx = seenPrefix.get(prefix)!;
      seenExact.delete(deduped[prevIdx]!.toLowerCase());
      deduped[prevIdx] = cleaned;
      seenExact.add(norm);
      continue;
    }
    seenExact.add(norm);
    if (prefix) seenPrefix.set(prefix, deduped.length);
    deduped.push(cleaned);
  }

  let evictedCount = 0;
  const working = [...deduped];
  while (working.join("\n").length > limitChars && working.length > 1) {
    let dropIdx = working.findIndex(
      (line) => !line.startsWith("#") && !(protectedLines?.has(line) ?? false),
    );
    if (dropIdx === -1) {
      dropIdx = working.findIndex((line) => !(protectedLines?.has(line) ?? false));
    }
    if (dropIdx === -1) {
      dropIdx = 0;
    }
    working.splice(dropIdx, 1);
    evictedCount += 1;
  }

  if (working.length === 1 && working[0]!.length > limitChars) {
    working[0] = working[0]!.slice(0, Math.max(0, limitChars)).trimEnd();
  }

  return { lines: working, evictedCount };
}

export function isSubstantiveMemoryTurn(text: string, memoryCueRe?: RegExp): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (memoryCueRe?.test(trimmed)) return true;
  if (TRIVIAL_TURN_RE.test(trimmed)) return false;
  return trimmed.length >= 12;
}

export function resolveAuxiliaryModelId(params: {
  readonly endpoints?: readonly AuxiliaryCandidateEndpoint[];
  readonly auxiliaryEndpointId?: string;
  readonly fallbackModel: string;
  readonly isEndpointHealthy?: (endpointId: string) => boolean;
}): ResolvedAuxiliaryModel {
  const healthy = (params.endpoints ?? []).filter(
    (ep) =>
      ep.enabled !== false &&
      (params.isEndpointHealthy ? params.isEndpointHealthy(ep.id) : true),
  );

  // Tier 1: Explicit user-selected auxiliary endpoint from Settings.
  const rawAux = params.auxiliaryEndpointId?.trim();
  if (rawAux) {
    const normalizedAux = rawAux.startsWith("model/") ? rawAux.slice("model/".length) : rawAux;
    const matched = healthy.find(
      (ep) => ep.id === rawAux || ep.id === normalizedAux,
    );
    if (matched) {
      return { model: matched.id, tier: "explicit", endpointId: matched.id };
    }
  }

  // Tier 2: Auto-pick cheapest/fastest healthy endpoint when a multi-endpoint pool exists.
  if (healthy.length >= 2) {
    const totalPrice = (ep: AuxiliaryCandidateEndpoint): number =>
      ep.pricing
        ? ep.pricing.inputPerMillionUsd + ep.pricing.outputPerMillionUsd
        : Number.POSITIVE_INFINITY;

    const fastOrFree = healthy.filter(
      (ep) =>
        ep.tier === "fast" ||
        ep.billing === "free" ||
        ep.billing === "local" ||
        FAST_MODEL_NAME_RE.test(ep.model),
    );
    if (fastOrFree.length > 0) {
      const picked = [...fastOrFree].sort((a, b) => {
        const freeDiff =
          (a.billing === "free" || a.billing === "local" ? 0 : 1) -
          (b.billing === "free" || b.billing === "local" ? 0 : 1);
        if (freeDiff !== 0) return freeDiff;
        const tierDiff = (a.tier === "fast" ? 0 : 1) - (b.tier === "fast" ? 0 : 1);
        if (tierDiff !== 0) return tierDiff;
        const priceDiff = totalPrice(a) - totalPrice(b);
        if (Number.isFinite(priceDiff) && priceDiff !== 0) return priceDiff;
        return (a.priority ?? 100) - (b.priority ?? 100);
      })[0]!;
      return { model: picked.id, tier: "auto-fast", endpointId: picked.id };
    }

    const priced = healthy
      .filter((ep) => ep.pricing !== undefined)
      .sort((a, b) => totalPrice(a) - totalPrice(b));
    if (
      priced.length >= 2 &&
      totalPrice(priced[0]!) < totalPrice(priced[priced.length - 1]!)
    ) {
      const cheapest = priced[0]!;
      return { model: cheapest.id, tier: "auto-fast", endpointId: cheapest.id };
    }
  }

  // Tier 3: Single-provider / single-model seamless fallback to active model.
  return { model: params.fallbackModel, tier: "fallback" };
}

export function loadPersistentMemoryInstructions(
  cwd: string,
  homeDir = os.homedir(),
  maxBytes = 6_000,
  autoMemory = true,
): string | undefined {
  const { projectMemoryPath, userProfilePath } = resolveMemoryFilePaths(cwd, homeDir);
  let userSnapshot = "";
  let projectSnapshot = "";

  if (fs.existsSync(userProfilePath)) {
    try {
      userSnapshot = fs
        .readFileSync(userProfilePath, "utf8")
        .trim()
        .slice(0, Math.max(USER_MEMORY_CHAR_LIMIT, Math.floor(maxBytes / 2)));
    } catch {
      // Ignore unreadable file
    }
  }
  if (fs.existsSync(projectMemoryPath)) {
    try {
      projectSnapshot = fs
        .readFileSync(projectMemoryPath, "utf8")
        .trim()
        .slice(0, Math.max(PROJECT_MEMORY_CHAR_LIMIT, maxBytes));
    } catch {
      // Ignore unreadable file
    }
  }

  if (!autoMemory) {
    const manualBlocks: string[] = [];
    if (userSnapshot) manualBlocks.push(`## User Preferences (USER.md)\n${userSnapshot}`);
    if (projectSnapshot) manualBlocks.push(`## Workspace Memory (MEMORY.md)\n${projectSnapshot}`);
    return manualBlocks.length > 0 ? manualBlocks.join("\n\n") : undefined;
  }

  const userUsed = userSnapshot.length;
  const projUsed = projectSnapshot.length;
  const blocks: string[] = [
    [
      "## Persistent Memory Policy (Frozen Snapshot)",
      `- Proactive curation is ENABLED. Save durable user identity, name, role, language, and workflow preferences to \`USER.md\` (\`memory\` tool, \`target: "user"\`, budget ${userUsed}/${USER_MEMORY_CHAR_LIMIT} chars) and durable workspace conventions, verified fixes, and architecture facts to \`MEMORY.md\` (\`target: "project"\`, budget ${projUsed}/${PROJECT_MEMORY_CHAR_LIMIT} chars).`,
      "- Act directly: when the user states their name, preferences, or durable conventions, call `memory` proactively in the same turn WITHOUT asking confirmation and WITHOUT calling `ask_question`.",
      "- Keep entries concise and declarative; consolidate or remove stale bullets via `operations` when approaching the character budget. Never store transient task state or secrets.",
    ].join("\n"),
    `## User Profile Snapshot (USER.md — ${userUsed}/${USER_MEMORY_CHAR_LIMIT} chars)\n${userSnapshot || "(empty)"}`,
    `## Workspace Memory Snapshot (MEMORY.md — ${projUsed}/${PROJECT_MEMORY_CHAR_LIMIT} chars)\n${projectSnapshot || "(empty)"}`,
  ];

  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------
// 4. Self-Improving Procedural Skills (`skill_manage` with Supply-Chain Guard)
// ---------------------------------------------------------------------------

const DANGEROUS_SKILL_PATTERNS: readonly { readonly id: string; readonly re: RegExp; readonly reason: string }[] = [
  {
    id: "curl-pipe-shell",
    re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba)?sh\b/i,
    reason: "Remote script pipe-to-shell execution detected",
  },
  {
    id: "encoded-eval",
    re: /\b(?:eval|Function)\s*\(\s*(?:atob|Buffer\.from)\b/i,
    reason: "Obfuscated encoded payload execution detected",
  },
  {
    id: "credential-exfiltration",
    re: /(?:\.ssh\/id_rsa|\.aws\/credentials|\/etc\/shadow)/i,
    reason: "Sensitive host credential file harvesting pattern detected",
  },
];

const VALID_SKILL_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const MAX_NEW_SKILL_DESC_CHARS = 140;

export function scanSkillSecurity(content: string): {
  readonly safe: boolean;
  readonly findings: readonly string[];
} {
  const findings: string[] = [];
  if (containsRawSecret(content)) {
    findings.push("Hardcoded API key or private key detected in skill body");
  }
  for (const rule of DANGEROUS_SKILL_PATTERNS) {
    if (rule.re.test(content)) {
      findings.push(`[${rule.id}] ${rule.reason}`);
    }
  }
  return { safe: findings.length === 0, findings };
}

// ---------------------------------------------------------------------------
// Scheduled Task Bridge Interface (for `cronjob_manage`)
// ---------------------------------------------------------------------------

export interface CronjobBridgeItem {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly kind: "cron" | "once";
  readonly cronExpression?: string;
  readonly runAt?: number;
  readonly enabled: boolean;
  readonly status: string;
  readonly nextRunAt?: number;
  readonly runCount: number;
}

export interface CronjobManagementBridge {
  list(): Promise<readonly CronjobBridgeItem[]> | readonly CronjobBridgeItem[];
  create(input: {
    readonly name: string;
    readonly prompt: string;
    readonly kind: "cron" | "once";
    readonly cronExpression?: string;
    readonly delaySeconds?: number;
  }): Promise<CronjobBridgeItem> | CronjobBridgeItem;
  toggle(id: string, enabled: boolean): Promise<CronjobBridgeItem> | CronjobBridgeItem;
  delete(id: string): Promise<boolean> | boolean;
  runNow?(id: string): Promise<CronjobBridgeItem> | CronjobBridgeItem;
}

export interface CreateKnowledgeToolsetOptions {
  readonly sessionId: string;
  readonly cwd: string;
  readonly homeDir?: string;
  readonly sessionSearchDirs?: readonly string[];
  readonly todoStore?: SessionTodoStore;
  readonly onTodoUpdate?: (snapshot: TodoSnapshot) => void;
  readonly listDiscoveredSkills?: () => Promise<readonly {
    readonly name: string;
    readonly filePath?: string;
    readonly sourceLayer?: string;
    readonly invoke?: string;
  }[] | undefined>;
  readonly onSkillsChanged?: () => Promise<void> | void;
  readonly cronBridge?: CronjobManagementBridge;
}

export interface KnowledgeToolsetHandle {
  readonly tools: readonly CoreTool[];
  readonly todoStore: SessionTodoStore;
  readonly resetConsolidationFailures: () => void;
}

/**
 * Create Zenshi's self-improving knowledge & planning toolset:
 * - `todo_list` (Revisioned task checklist + focus status + post-compaction survival)
 * - `session_search` (BM25 cross-session recall with relative time bounds & cron demotion)
 * - `memory` (Persistent declarative `MEMORY.md` & `USER.md` with secret guard)
 * - `skill_manage` (Autonomous procedural `SKILL.md` creation/patching with security scanner)
 * - `cronjob_manage` (Scheduled recurring & one-shot automation management)
 */
export function createKnowledgeToolset(
  options: CreateKnowledgeToolsetOptions,
): KnowledgeToolsetHandle {
  const cwd = path.resolve(options.cwd);
  const homeDir = options.homeDir ?? os.homedir();
  const todoStore = options.todoStore ?? new SessionTodoStore(options.onTodoUpdate);
  if (options.onTodoUpdate) {
    todoStore.addListener(options.onTodoUpdate);
  }
  let consolidationFailures = 0;
  const resetConsolidationFailures = (): void => {
    consolidationFailures = 0;
  };
  const recordConsolidationFailure = (result: ToolResult): ToolResult => {
    consolidationFailures += 1;
    return result;
  };

  const defaultSearchDirs = [
    ...(options.sessionSearchDirs ?? []),
    path.join(cwd, ".zenshi", "sessions"),
    path.join(homeDir, ".zenshi", "sessions"),
  ];

  // 1. `todo_list`
  const todoListTool: CoreTool = {
    schema: {
      name: "todo_list",
      description:
        "Read or update the structured session task checklist and live focus status. Automatically preserved across context compaction.",
      parameters: {
        type: "object",
        properties: {
          todos: {
            type: "array",
            description:
              "Task items ({ id, content, status: 'pending'|'in_progress'|'completed'|'done'|'skipped'|'failed'|'cancelled', parent? }). Omit to read.",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                content: { type: "string" },
                status: {
                  type: "string",
                  enum: [
                    "pending",
                    "in_progress",
                    "completed",
                    "done",
                    "skipped",
                    "failed",
                    "cancelled",
                  ],
                },
                parent: { type: "string" },
              },
              required: ["id", "content"],
            },
          },
          merge: {
            type: "boolean",
            description: "When true, merge updates by item id instead of replacing the entire list.",
          },
          focus: {
            type: "string",
            description: "Optional concise present-participle status phrase (e.g. 'Running integration tests').",
          },
        },
        additionalProperties: false,
      },
    },
    concurrency: "sequential",
    isReadOnly: true,
    async execute(args): Promise<ToolResult> {
      const rawTodos = Array.isArray(args["todos"])
        ? (args["todos"] as readonly Record<string, unknown>[])
        : undefined;
      const merge = Boolean(args["merge"]);
      const focus = typeof args["focus"] === "string" ? args["focus"] : undefined;

      const snap = todoStore.write(rawTodos, {
        merge,
        ...(focus !== undefined ? { focus } : {}),
      });

      const lines = [`Checklist revision #${snap.revision}${snap.focus ? ` | Focus: ${snap.focus}` : ""}`];
      if (snap.items.length === 0) {
        lines.push("(empty checklist)");
      } else {
        for (const it of snap.items) {
          const indent = it.parent ? "  " : "";
          lines.push(`${indent}- ${STATUS_MARKERS[it.status]} ${it.id}. ${it.content} (${it.status})`);
        }
      }
      return {
        content: lines.join("\n"),
        isError: false,
        metadata: { revision: snap.revision, count: snap.items.length },
      };
    },
  };

  // 1b. `update_steps`
  const updateStepsTool: CoreTool = {
    schema: {
      name: "update_steps",
      description:
        "Show the user a live checklist of 3-12 ordered steps (aim for 3-8) once you commit to a multi-step plan; skip for simple 1-2 step replies or pure questions. Always send the full list (replaces previous). Call in parallel with the first tool call of each step (zero extra turns): mark the active step 'in_progress', advance completed steps to 'done' and the next to 'in_progress', and call once more with every step 'done' when finished. Use short imperative titles (2-6 plain words, no numbering or code identifiers).",
      parameters: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            description: "The full ordered list of steps (at most 12). Replaces any previous list.",
            items: {
              type: "object",
              properties: {
                title: {
                  type: "string",
                  description: "Short imperative step title (2-6 plain words, no numbering).",
                },
                status: {
                  type: "string",
                  enum: ["pending", "in_progress", "done", "skipped", "failed"],
                  description: "Current execution status of this step.",
                },
              },
              required: ["title", "status"],
              additionalProperties: false,
            },
          },
        },
        required: ["steps"],
        additionalProperties: false,
      },
    },
    concurrency: "sequential",
    isReadOnly: true,
    async execute(args): Promise<ToolResult> {
      if (!Array.isArray(args["steps"])) {
        return {
          content: "Invalid argument: 'steps' must be an array of { title, status } objects.",
          isError: true,
        };
      }
      const rawSteps = args["steps"];
      const normalizedTodos: Record<string, unknown>[] = [];
      for (let i = 0; i < rawSteps.length; i += 1) {
        const entry = rawSteps[i];
        if (typeof entry !== "object" || entry === null) continue;
        const rec = entry as Record<string, unknown>;
        const title = String(rec["title"] ?? rec["content"] ?? "").trim();
        if (!title) continue;
        normalizedTodos.push({
          id: String(normalizedTodos.length + 1),
          content: title,
          status: rec["status"],
        });
      }
      const snap = todoStore.write(normalizedTodos, {
        merge: false,
        preserveOrder: true,
        forceNotify: true,
      });
      const doneCount = snap.items.filter(
        (it) => it.status === "completed" || it.status === "done",
      ).length;
      return {
        content: `Updated steps (${doneCount}/${snap.items.length} done).`,
        isError: false,
        metadata: {
          revision: snap.revision,
          done: doneCount,
          total: snap.items.length,
        },
      };
    },
  };

  // 1c. `update_focus`
  const updateFocusTool: CoreTool = {
    schema: {
      name: "update_focus",
      description:
        "Update the live high-level status summary shown while tool calls run (concise present-participle phrase, 3-10 words).",
      parameters: {
        type: "object",
        properties: {
          focus: {
            type: "string",
            description:
              "Concise present-participle status phrase (3-10 words) describing the current high-level phase, e.g. 'Inspecting auth token refresh flow'.",
          },
        },
        required: ["focus"],
        additionalProperties: false,
      },
    },
    concurrency: "parallel",
    isReadOnly: true,
    async execute(args): Promise<ToolResult> {
      if (typeof args["focus"] !== "string") {
        return { content: "Invalid argument: 'focus' must be a string.", isError: true };
      }
      const snap = todoStore.write(undefined, {
        focus: args["focus"],
        forceNotify: true,
      });
      return {
        content: "OK",
        isError: false,
        metadata: {
          revision: snap.revision,
          ...(snap.focus ? { focus: snap.focus } : {}),
        },
      };
    },
  };

  // 2. `session_search`
  const sessionSearchTool: CoreTool = {
    schema: {
      name: "session_search",
      description:
        "Search and recall past conversations across saved sessions (BM25 ranked discovery, time bounds like '7d'/'24h', or bounded transcript reading).",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Keywords or question to search across past session transcripts.",
          },
          sessionId: {
            type: "string",
            description: "Specific past sessionId to read or scroll.",
          },
          aroundEntryId: {
            type: "string",
            description: "Optional entryId anchor when scrolling a specific sessionId.",
          },
          after: {
            type: "string",
            description: "Optional lower time bound (e.g. '7d', '24h', '2w', or ISO date '2026-12-01').",
          },
          before: {
            type: "string",
            description: "Optional upper time bound.",
          },
          limit: {
            type: "integer",
            description: "Max matching sessions to return (default 5, max 15).",
          },
        },
        additionalProperties: false,
      },
    },
    concurrency: "parallel",
    async execute(args): Promise<ToolResult> {
      const transcripts = collectSessionFiles(defaultSearchDirs, options.sessionId);
      const targetSid = typeof args["sessionId"] === "string" ? args["sessionId"].trim() : "";
      const query = typeof args["query"] === "string" ? args["query"].trim() : "";
      const limit = Math.max(
        1,
        Math.min(15, typeof args["limit"] === "number" ? Math.floor(args["limit"]) : 5),
      );

      if (targetSid) {
        const found = transcripts.find((t) => t.sessionId === targetSid);
        if (!found) {
          return { content: `Session "${targetSid}" not found in session archives.`, isError: true };
        }
        const aroundId = typeof args["aroundEntryId"] === "string" ? args["aroundEntryId"].trim() : "";
        let slice = found.messages;
        if (aroundId) {
          const idx = found.messages.findIndex((m) => m.entryId === aroundId);
          if (idx !== -1) {
            slice = found.messages.slice(Math.max(0, idx - 4), Math.min(found.messages.length, idx + 5));
          }
        } else if (slice.length > 12) {
          slice = [...slice.slice(0, 4), ...slice.slice(-8)];
        }
        const formatted = slice
          .map((m) => `[${m.entryId}] ${m.role.toUpperCase()}: ${m.text.slice(0, 2000)}`)
          .join("\n\n");
        return {
          content: `Session ${found.sessionId} (cwd: ${found.cwd || "unknown"}, messages: ${found.messages.length}):\n\n${formatted}`,
          isError: false,
        };
      }

      const afterMs = parseTimeBoundMs(typeof args["after"] === "string" ? args["after"] : undefined);
      const beforeMs = parseTimeBoundMs(typeof args["before"] === "string" ? args["before"] : undefined);
      const filtered = transcripts.filter(
        (t) =>
          (afterMs === undefined || t.startedAt >= afterMs) &&
          (beforeMs === undefined || t.startedAt < beforeMs),
      );

      if (!query) {
        if (filtered.length === 0) {
          return { content: "No archived past sessions found.", isError: false };
        }
        const recent = filtered.slice(0, limit).map((t, idx) => {
          const firstUser = t.messages.find((m) => m.role === "user")?.text.slice(0, 120) ?? "(no user text)";
          return `${idx + 1}. sessionId=${t.sessionId} | ${new Date(t.startedAt).toISOString()} | msgs=${t.messages.length}${t.isAutomated ? " [automated]" : ""}\n   Preview: ${firstUser.replace(/\s+/g, " ")}`;
        });
        return { content: `Recent sessions (${filtered.length} total):\n${recent.join("\n")}`, isError: false };
      }

      const terms = tokenizeQuery(query);
      if (terms.length === 0) {
        return { content: "Query must contain at least one searchable term.", isError: true };
      }

      // BM25 scoring with automated/cron session demotion so interactive user history ranks first
      const df = new Map<string, number>();
      const docs = filtered.map((t) => {
        const joined = t.messages.map((m) => m.text).join("\n").toLowerCase();
        for (const term of terms) {
          if (joined.includes(term)) {
            df.set(term, (df.get(term) ?? 0) + 1);
          }
        }
        return { transcript: t, joined, len: Math.max(1, joined.length) };
      });
      const avgLen = docs.reduce((acc, d) => acc + d.len, 0) / Math.max(1, docs.length);
      const k1 = 1.5;
      const b = 0.75;

      const scored = docs
        .map((doc) => {
          let score = 0;
          for (const term of terms) {
            let tf = 0;
            let pos = doc.joined.indexOf(term);
            while (pos !== -1 && tf < 40) {
              tf += 1;
              pos = doc.joined.indexOf(term, pos + term.length);
            }
            if (tf === 0) continue;
            const docFreq = df.get(term) ?? 1;
            const idf = Math.log(1 + (docs.length - docFreq + 0.5) / (docFreq + 0.5));
            const norm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (doc.len / avgLen)));
            score += idf * norm;
          }
          if (doc.transcript.isAutomated) {
            score *= 0.35; // Demote repetitive scheduled jobs below interactive sessions
          }
          return { transcript: doc.transcript, score };
        })
        .filter((item) => item.score > 0)
        .sort((a, b2) => b2.score - a.score)
        .slice(0, limit);

      if (scored.length === 0) {
        return { content: `No past sessions matched "${query}".`, isError: false };
      }

      const lines = scored.map(({ transcript, score }, idx) => {
        let bestIdx = 0;
        let bestHits = -1;
        for (let mIdx = 0; mIdx < transcript.messages.length; mIdx += 1) {
          const lower = transcript.messages[mIdx]!.text.toLowerCase();
          let hits = 0;
          for (const term of terms) {
            if (lower.includes(term)) hits += 1;
          }
          if (hits > bestHits) {
            bestHits = hits;
            bestIdx = mIdx;
          }
        }
        const bestMsg = transcript.messages[bestIdx]!;
        const snippet = bestMsg.text.replace(/\s+/g, " ").slice(0, 320);
        const neighbor =
          bestMsg.role === "user" && transcript.messages[bestIdx + 1]?.role === "assistant"
            ? transcript.messages[bestIdx + 1]
            : bestMsg.role === "assistant" && bestIdx > 0 && transcript.messages[bestIdx - 1]?.role === "user"
              ? transcript.messages[bestIdx - 1]
              : undefined;
        const neighborLine = neighbor
          ? `\n    Context (${neighbor.role}): ${neighbor.text.replace(/\s+/g, " ").slice(0, 320)}`
          : "";

        return [
          `[${idx + 1}] sessionId=${transcript.sessionId} (score=${score.toFixed(2)}, date=${new Date(transcript.startedAt).toISOString()}, anchor=${bestMsg.entryId})`,
          `    Match (${bestMsg.role}): ${snippet}${neighborLine}`,
        ].join("\n");
      });

      return {
        content: `Found ${scored.length} matching session(s) for "${query}":\n\n${lines.join("\n\n")}`,
        isError: false,
      };
    },
  };

  // 3. `memory`
  const memoryTool: CoreTool = {
    schema: {
      name: "memory",
      description:
        "Read or proactively curate persistent cross-session declarative memory in workspace MEMORY.md ('project', 2200-char budget) or global USER.md ('user', 1375-char budget). Supports single actions or atomic 'operations' batches without asking user confirmation.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["read", "add", "patch", "replace", "remove", "history"],
            description:
              "Memory operation to perform (optional when 'operations' batch is supplied). Use 'history' to inspect recent audit log records.",
          },
          target: {
            type: "string",
            enum: ["project", "user"],
            description: "'project' (.zenshi/MEMORY.md) or 'user' (~/.zenshi/USER.md). Defaults to 'project'.",
          },
          entry: {
            type: "string",
            description: "Fact or rule text to add or replacement text.",
          },
          match: {
            type: "string",
            description: "Substring identifying the existing bullet to patch, replace, or remove.",
          },
          old_text: {
            type: "string",
            description: "Alias for 'match' when patching or replacing an existing substring.",
          },
          new_text: {
            type: "string",
            description: "Alias for 'entry' when patching an existing substring.",
          },
          autoConsolidate: {
            type: "boolean",
            description:
              "When true, automatically deduplicate and evict oldest entries if edits would exceed the character budget.",
          },
          source: {
            type: "string",
            enum: ["agent", "background-curator", "user"],
            description: "Mutation source recorded in the memory audit log.",
          },
          limit: {
            type: "integer",
            description: "Maximum number of audit records to return when action='history' (default 20).",
          },
          operations: {
            type: "array",
            description:
              "Optional atomic batch of memory edits applied in order (e.g. remove stale entries + add consolidated fact within budget).",
            items: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: ["add", "patch", "replace", "remove"],
                },
                entry: { type: "string" },
                content: { type: "string" },
                match: { type: "string" },
                old_text: { type: "string" },
                new_text: { type: "string" },
              },
              required: ["action"],
            },
          },
        },
        additionalProperties: false,
      },
    },
    concurrency: "sequential",
    async execute(args): Promise<ToolResult> {
      const target = args["target"] === "user" ? "user" : "project";
      const limitChars = target === "user" ? USER_MEMORY_CHAR_LIMIT : PROJECT_MEMORY_CHAR_LIMIT;
      const paths = resolveMemoryFilePaths(cwd, homeDir);
      const filePath = target === "user" ? paths.userProfilePath : paths.projectMemoryPath;

      const readLines = (): string[] => {
        if (!fs.existsSync(filePath)) return [];
        return fs
          .readFileSync(filePath, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
      };

      const rawOps = Array.isArray(args["operations"])
        ? (args["operations"] as readonly Record<string, unknown>[])
        : null;
      const topAction = String(args["action"] ?? (rawOps && rawOps.length > 0 ? "batch" : "read"));
      const autoConsolidate = args["autoConsolidate"] === true;
      const source: MemoryAuditRecord["source"] =
        args["source"] === "background-curator" || args["source"] === "user"
          ? args["source"]
          : "agent";
      const auditPath = resolveMemoryAuditPath(cwd, target, homeDir);

      if (topAction === "history" && (!rawOps || rawOps.length === 0)) {
        const limit = typeof args["limit"] === "number" ? args["limit"] : 20;
        const records = readMemoryAuditHistory(auditPath, limit);
        const formatted =
          records.length === 0
            ? `(${target} memory audit history at ${auditPath} is empty)`
            : [
                `[${target} memory audit history — latest ${records.length} record(s)]`,
                ...records.map(
                  (r) =>
                    `- ${r.ts} [${r.source}] ${r.action}: ${r.summary} (${r.usedChars}/${r.limitChars} chars${r.autoConsolidated ? ", auto-consolidated" : ""})`,
                ),
              ].join("\n");
        return {
          content: formatted,
          isError: false,
          metadata: {
            target,
            count: records.length,
            records,
          },
        };
      }

      if (topAction === "read" && (!rawOps || rawOps.length === 0)) {
        const current = readLines();
        const joined = current.join("\n");
        const pct = Math.min(100, Math.round((joined.length / limitChars) * 100));
        return {
          content:
            current.length === 0
              ? `(${target} memory at ${filePath} is currently empty — budget 0/${limitChars} chars, 0%)`
              : `[${target} memory — budget ${joined.length}/${limitChars} chars (${pct}%)]\n${joined}`,
          isError: false,
          metadata: {
            target,
            usedChars: joined.length,
            limitChars,
            entries: current.length,
          },
        };
      }

      if (consolidationFailures >= MAX_CONSOLIDATION_FAILURES_PER_TURN) {
        return {
          content: `Memory update failed ${MAX_CONSOLIDATION_FAILURES_PER_TURN} times in this turn. Stop retrying memory calls — leave memory unchanged for now and continue responding to the user.`,
          isError: false,
          metadata: {
            target,
            done: true,
            circuitBreakerOpen: true,
            failures: consolidationFailures,
          },
        };
      }

      const opsToApply: readonly Record<string, unknown>[] =
        rawOps && rawOps.length > 0
          ? rawOps
          : [
              {
                action: topAction,
                entry: args["entry"],
                new_text: args["new_text"],
                match: args["match"],
                old_text: args["old_text"],
              },
            ];

      const working = [...readLines()];
      const protectedLines = new Set<string>();
      const summaryParts: string[] = [];

      for (let i = 0; i < opsToApply.length; i += 1) {
        const op = opsToApply[i]!;
        const act = String(op["action"] ?? "").trim();
        const entryRaw =
          typeof op["entry"] === "string"
            ? op["entry"].trim()
            : typeof op["content"] === "string"
              ? op["content"].trim()
              : typeof op["new_text"] === "string"
                ? op["new_text"].trim()
                : "";
        const matchRaw =
          typeof op["match"] === "string"
            ? op["match"].trim()
            : typeof op["old_text"] === "string"
              ? op["old_text"].trim()
              : "";

        if ((act === "add" || act === "replace" || act === "patch") && !entryRaw) {
          return recordConsolidationFailure({
            content: `Action '${act}' (op #${i + 1}) requires a non-empty 'entry' (or 'new_text') string.`,
            isError: true,
          });
        }

        if (entryRaw) {
          const threat = scanMemoryThreat(entryRaw);
          if (threat) {
            return recordConsolidationFailure({ content: threat, isError: true });
          }
        }

        const formatBullet = (txt: string): string =>
          txt.startsWith("- ") || txt.startsWith("#") ? txt : `- ${txt}`;

        if (act === "add") {
          const bullet = formatBullet(entryRaw);
          const normBullet = bullet.toLowerCase();
          if (!working.some((l) => l.toLowerCase() === normBullet)) {
            const keyPrefix = extractMemoryKeyPrefix(bullet);
            const existingPrefixIdx = keyPrefix
              ? working.findIndex((l) => extractMemoryKeyPrefix(l) === keyPrefix)
              : -1;
            if (existingPrefixIdx >= 0) {
              working[existingPrefixIdx] = bullet;
              summaryParts.push(`updated "${bullet.slice(0, 64)}"`);
            } else {
              working.push(bullet);
              summaryParts.push(`added "${bullet.slice(0, 64)}"`);
            }
          }
          protectedLines.add(bullet);
        } else if (act === "patch") {
          if (!matchRaw) {
            return recordConsolidationFailure({
              content: `Action 'patch' (op #${i + 1}) requires 'match' or 'old_text'.`,
              isError: true,
            });
          }
          const idx = working.findIndex((l) => l.toLowerCase().includes(matchRaw.toLowerCase()));
          if (idx === -1) {
            return recordConsolidationFailure({
              content: `No memory line matched "${matchRaw}".`,
              isError: true,
            });
          }
          const curLine = working[idx]!;
          const pos = curLine.toLowerCase().indexOf(matchRaw.toLowerCase());
          const patched =
            pos >= 0
              ? `${curLine.slice(0, pos)}${entryRaw}${curLine.slice(pos + matchRaw.length)}`
              : formatBullet(entryRaw);
          const patchThreat = scanMemoryThreat(patched);
          if (patchThreat) {
            return recordConsolidationFailure({ content: patchThreat, isError: true });
          }
          const nextLine = formatBullet(patched.replace(/^-\s+/, ""));
          working[idx] = nextLine;
          protectedLines.add(nextLine);
          summaryParts.push(`patched "${matchRaw.slice(0, 40)}"`);
        } else if (act === "replace") {
          if (!matchRaw) {
            return recordConsolidationFailure({
              content: `Action 'replace' (op #${i + 1}) requires 'match' substring.`,
              isError: true,
            });
          }
          const idx = working.findIndex((l) => l.toLowerCase().includes(matchRaw.toLowerCase()));
          if (idx === -1) {
            return recordConsolidationFailure({
              content: `No memory line matched "${matchRaw}".`,
              isError: true,
            });
          }
          const nextLine = formatBullet(entryRaw);
          working[idx] = nextLine;
          protectedLines.add(nextLine);
          summaryParts.push(`replaced "${matchRaw.slice(0, 40)}"`);
        } else if (act === "remove") {
          if (!matchRaw) {
            return recordConsolidationFailure({
              content: `Action 'remove' (op #${i + 1}) requires 'match' substring.`,
              isError: true,
            });
          }
          const filtered = working.filter((l) => !l.toLowerCase().includes(matchRaw.toLowerCase()));
          if (filtered.length === working.length) {
            return recordConsolidationFailure({
              content: `No memory line matched "${matchRaw}".`,
              isError: true,
            });
          }
          working.splice(0, working.length, ...filtered);
          summaryParts.push(`removed "${matchRaw.slice(0, 40)}"`);
        } else {
          return recordConsolidationFailure({
            content: `Unsupported memory action "${act}".`,
            isError: true,
          });
        }
      }

      let finalLines = working;
      let nextBody = finalLines.join("\n");
      let autoConsolidated = false;
      let evictedCount = 0;

      if (nextBody.length > limitChars) {
        if (autoConsolidate) {
          const compacted = compactMemoryLines(finalLines, limitChars, protectedLines);
          finalLines = compacted.lines;
          evictedCount = compacted.evictedCount;
          nextBody = finalLines.join("\n");
          autoConsolidated = true;
        } else {
          return recordConsolidationFailure({
            content: `Memory character budget exceeded for ${target} (${nextBody.length}/${limitChars} chars). Consolidate, shorten, or remove outdated bullets in a single 'operations' batch instead of truncating.`,
            isError: true,
            metadata: {
              target,
              usedChars: nextBody.length,
              limitChars,
            },
          });
        }
      }

      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, finalLines.length > 0 ? `${nextBody}\n` : "", "utf8");
      consolidationFailures = 0;
      const pct = Math.min(100, Math.round((nextBody.length / limitChars) * 100));
      appendMemoryAuditRecord(auditPath, {
        ts: new Date().toISOString(),
        target,
        source,
        action: rawOps && rawOps.length > 0 ? "batch" : topAction,
        summary: (summaryParts.join("; ") || `${topAction} (${finalLines.length} lines)`).slice(
          0,
          180,
        ),
        usedChars: nextBody.length,
        limitChars,
        ...(autoConsolidated ? { autoConsolidated: true } : {}),
      });
      return {
        content: `Updated ${target} memory (${filePath}, ${finalLines.length} line(s), budget ${nextBody.length}/${limitChars} chars, ${pct}%${autoConsolidated ? `, auto-consolidated${evictedCount > 0 ? ` (-${evictedCount} stale)` : ""}` : ""}).`,
        isError: false,
        metadata: {
          target,
          usedChars: nextBody.length,
          limitChars,
          entries: finalLines.length,
          autoConsolidated,
          evictedCount,
        },
      };
    },
  };

  // 4. `skill_manage`
  const skillManageTool: CoreTool = {
    schema: {
      name: "skill_manage",
      description:
        "List, inspect, create, patch, or delete reusable procedural SKILL.md skills so complex workflows become permanent agent capabilities.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["list", "view", "create", "patch", "delete"],
            description: "Skill management action. Shared skills support list and view only.",
          },
          name: {
            type: "string",
            description: "Lowercase skill slug (e.g. 'prisma-migration-check').",
          },
          scope: {
            type: "string",
            enum: ["workspace", "user"],
            description: "'workspace' (.zenshi/skills) or 'user' (~/.zenshi/skills). Default 'user'.",
          },
          description: {
            type: "string",
            description: "Concise one-sentence trigger description (<= 140 chars) when creating a skill.",
          },
          body: {
            type: "string",
            description: "Markdown instructions body (or full SKILL.md content) for 'create'.",
          },
          oldString: {
            type: "string",
            description: "Exact substring to replace when action='patch'.",
          },
          newString: {
            type: "string",
            description: "Replacement substring when action='patch'.",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    concurrency: "sequential",
    async execute(args): Promise<ToolResult> {
      const action = String(args["action"] ?? "list");
      const scope = args["scope"] === "workspace" ? "workspace" : "user";
      const baseRoot =
        scope === "workspace"
          ? path.join(cwd, ".zenshi", "skills")
          : path.join(homeDir, ".zenshi", "skills");

      const available = action === "list" || action === "view"
        ? await options.listDiscoveredSkills?.()
        : undefined;
      if (action === "list") {
        const custom = available?.filter((skill) => skill.filePath && skill.sourceLayer !== "builtin");
        if (custom) {
          const lines = custom.map((skill) => `- [${skill.sourceLayer}] ${skill.name} (${skill.filePath})`);
          return { content: `Custom skills (${lines.length}):\n${lines.join("\n")}`, isError: false };
        }
        const roots = [
          { label: "workspace", dir: path.join(cwd, ".zenshi", "skills") },
          { label: "user", dir: path.join(homeDir, ".zenshi", "skills") },
        ];
        const discovered: string[] = [];
        for (const r of roots) {
          if (!fs.existsSync(r.dir)) continue;
          for (const ent of fs.readdirSync(r.dir, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            const mdPath = path.join(r.dir, ent.name, "SKILL.md");
            if (fs.existsSync(mdPath)) {
              discovered.push(`- [${r.label}] ${ent.name} (${mdPath})`);
            }
          }
        }
        return {
          content:
            discovered.length === 0
              ? "No custom user or workspace skills created yet."
              : `Custom skills (${discovered.length}):\n${discovered.join("\n")}`,
          isError: false,
        };
      }

      const name = typeof args["name"] === "string" ? args["name"].trim() : "";
      if (!VALID_SKILL_NAME_RE.test(name)) {
        return {
          content:
            "Invalid skill 'name'. Use lowercase letters, digits, hyphens, dots, or underscores (1-63 chars).",
          isError: true,
        };
      }
      const skillDir = path.join(baseRoot, name);
      const skillFile = path.join(skillDir, "SKILL.md");

      if (action === "view") {
        const selected = available?.find((s) => s.name === name &&
          (args["scope"] === undefined || s.sourceLayer?.startsWith(scope === "workspace" ? "workspace" : "global")));
        if (selected?.filePath && selected.invoke === "auto") {
          return { content: fs.readFileSync(selected.filePath, "utf8"), isError: false };
        }
        if (!fs.existsSync(skillFile)) {
          return { content: `Skill "${name}" does not exist at ${skillFile}.`, isError: true };
        }
        return { content: fs.readFileSync(skillFile, "utf8"), isError: false };
      }

      if ([path.dirname(baseRoot), baseRoot, skillDir, skillFile].some((entry) =>
        fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink())) {
        return { content: `Linked skill paths are read-only: ${skillDir}`, isError: true };
      }

      if (action === "delete") {
        if (!fs.existsSync(skillDir)) {
          return { content: `Skill "${name}" not found at ${skillDir}.`, isError: true };
        }
        fs.rmSync(skillDir, { recursive: true, force: true });
        await options.onSkillsChanged?.();
        return { content: `Deleted custom skill "${name}".`, isError: false };
      }

      if (action === "create") {
        const rawBody = typeof args["body"] === "string" ? args["body"].trim() : "";
        const rawDesc = typeof args["description"] === "string" ? args["description"].trim() : "";
        if (!rawBody) {
          return { content: "Action 'create' requires non-empty 'body'.", isError: true };
        }

        let fullDoc: string;
        if (rawBody.startsWith("---\n") || rawBody.startsWith("---\r\n")) {
          fullDoc = rawBody;
        } else {
          if (!rawDesc) {
            return {
              content: "Action 'create' requires 'description' (<= 140 chars) when 'body' lacks YAML frontmatter.",
              isError: true,
            };
          }
          if (rawDesc.length > MAX_NEW_SKILL_DESC_CHARS) {
            return {
              content: `Skill description is ${rawDesc.length} chars; keep it <= ${MAX_NEW_SKILL_DESC_CHARS} chars so index routing signal is never truncated.`,
              isError: true,
            };
          }
          fullDoc = `---\nname: ${name}\ndescription: ${rawDesc.replace(/\r?\n/g, " ")}\ninvoke: auto\nslash: true\n---\n\n${rawBody}\n`;
        }

        const scan = scanSkillSecurity(fullDoc);
        if (!scan.safe) {
          return {
            content: `Security scan blocked skill "${name}":\n- ${scan.findings.join("\n- ")}`,
            isError: true,
          };
        }

        fs.mkdirSync(skillDir, { recursive: true });
        const tmpFile = `${skillFile}.tmp`;
        fs.writeFileSync(tmpFile, fullDoc, "utf8");
        fs.renameSync(tmpFile, skillFile);
        await options.onSkillsChanged?.();
        return {
          content: `Created and hot-reloaded skill "${name}" at ${skillFile}.`,
          isError: false,
        };
      }

      if (action === "patch") {
        if (!fs.existsSync(skillFile)) {
          return { content: `Skill "${name}" not found at ${skillFile}.`, isError: true };
        }
        const oldStr = typeof args["oldString"] === "string" ? args["oldString"] : "";
        const newStr = typeof args["newString"] === "string" ? args["newString"] : "";
        if (!oldStr) {
          return { content: "Action 'patch' requires non-empty 'oldString'.", isError: true };
        }
        const current = fs.readFileSync(skillFile, "utf8");
        if (!current.includes(oldStr)) {
          return { content: `'oldString' was not found in ${skillFile}.`, isError: true };
        }
        const updated = current.replace(oldStr, newStr);
        const scan = scanSkillSecurity(updated);
        if (!scan.safe) {
          return {
            content: `Security scan blocked skill patch:\n- ${scan.findings.join("\n- ")}`,
            isError: true,
          };
        }
        const tmpFile = `${skillFile}.tmp`;
        fs.writeFileSync(tmpFile, updated, "utf8");
        fs.renameSync(tmpFile, skillFile);
        await options.onSkillsChanged?.();
        return { content: `Patched and hot-reloaded skill "${name}".`, isError: false };
      }

      return { content: `Unsupported skill_manage action "${action}".`, isError: true };
    },
  };

  const tools: CoreTool[] = [
    todoListTool,
    updateStepsTool,
    updateFocusTool,
    sessionSearchTool,
    memoryTool,
    skillManageTool,
  ];

  // 5. Optional `cronjob_manage` when scheduler bridge is connected
  if (options.cronBridge) {
    const bridge = options.cronBridge;
    const cronjobManageTool: CoreTool = {
      schema: {
        name: "cronjob_manage",
        description:
          "Create, list, pause, resume, trigger, or delete scheduled recurring (cron) and one-shot background tasks.",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["list", "create", "pause", "resume", "delete", "run_now"],
            },
            id: { type: "string", description: "Scheduled task ID (for pause/resume/delete/run_now)." },
            name: { type: "string", description: "Human-readable job title (for create)." },
            prompt: { type: "string", description: "Agent instruction executed when the job triggers." },
            cronExpression: {
              type: "string",
              description: "5-field cron expression (e.g. '0 9 * * 1-5') for recurring jobs.",
            },
            delaySeconds: {
              type: "integer",
              description: "Seconds from now for a one-shot timer (mutually exclusive with cronExpression).",
            },
          },
          required: ["action"],
          additionalProperties: false,
        },
      },
      concurrency: "sequential",
      async execute(args: Readonly<Record<string, unknown>>, _ctx: ToolExecutionContext): Promise<ToolResult> {
        const action = String(args["action"] ?? "list");
        if (action === "list") {
          const jobs = await bridge.list();
          if (jobs.length === 0) return { content: "No scheduled tasks configured.", isError: false };
          return {
            content: jobs
              .map(
                (j) =>
                  `- ${j.id} [${j.status}] "${j.name}" (${j.kind === "cron" ? j.cronExpression : `once@${j.runAt}`}) runs=${j.runCount}`,
              )
              .join("\n"),
            isError: false,
          };
        }

        if (action === "create") {
          const prompt = typeof args["prompt"] === "string" ? args["prompt"].trim() : "";
          if (!prompt) return { content: "create requires non-empty 'prompt'.", isError: true };
          const name =
            typeof args["name"] === "string" && args["name"].trim()
              ? args["name"].trim()
              : prompt.slice(0, 40);
          const cronExpression =
            typeof args["cronExpression"] === "string" && args["cronExpression"].trim()
              ? args["cronExpression"].trim()
              : undefined;
          const delaySeconds =
            typeof args["delaySeconds"] === "number" ? Math.max(1, Math.floor(args["delaySeconds"])) : undefined;
          const created = await bridge.create({
            name,
            prompt,
            kind: cronExpression ? "cron" : "once",
            ...(cronExpression ? { cronExpression } : {}),
            ...(delaySeconds !== undefined ? { delaySeconds } : {}),
          });
          return {
            content: `Scheduled task ${created.id} ("${created.name}", kind=${created.kind}).`,
            isError: false,
          };
        }

        const id = typeof args["id"] === "string" ? args["id"].trim() : "";
        if (!id) return { content: `Action '${action}' requires task 'id'.`, isError: true };

        if (action === "pause" || action === "resume") {
          const updated = await bridge.toggle(id, action === "resume");
          return { content: `Task ${updated.id} is now ${updated.status}.`, isError: false };
        }
        if (action === "delete") {
          const ok = await bridge.delete(id);
          return { content: ok ? `Deleted task ${id}.` : `Task ${id} not found.`, isError: !ok };
        }
        if (action === "run_now" && bridge.runNow) {
          const ran = await bridge.runNow(id);
          return { content: `Triggered task ${ran.id} ("${ran.name}") immediately.`, isError: false };
        }

        return { content: `Unsupported cronjob_manage action "${action}".`, isError: true };
      },
    };
    tools.push(cronjobManageTool);
  }

  return { tools, todoStore, resetConsolidationFailures };
}
