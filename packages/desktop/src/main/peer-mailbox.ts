import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { PeerCommand, PeerContact, PeerGrant, PeerMessage, PeerPolicy, PeerSnapshot, PeerStatus } from "../shared/peer-messages.js";

export interface PeerSession extends PeerContact {
  readonly projectId: string;
  readonly projectTrusted?: boolean;
  readonly busy: boolean;
}

interface StoredGrant extends PeerGrant {
  readonly sourceScope: string;
  readonly targetScope: string;
}

interface Preferences {
  policy: PeerPolicy;
  trusted: string[];
  blocked: string[];
  paused: boolean;
  autoAcceptTasks: boolean;
  grants: StoredGrant[];
}

interface Entry extends PeerMessage {
  readonly requestId: string;
  readonly sourceScope: string;
  readonly targetScope: string;
  readonly approved?: boolean;
  /** Only the host can attach a grant or reserve the single reverse route. */
  readonly grantId?: string;
  readonly waitForTask?: boolean;
}

type Send = Extract<PeerCommand, { action: "send" }>;
interface MailboxHost {
  readonly sessions: () => PeerSession[];
  /** Warm the recipient without starting a turn. The mailbox rechecks consent after the await. */
  readonly prepare: (sessionId: string) => Promise<boolean>;
  readonly dispatch: (message: PeerMessage) => Promise<void>;
  readonly changed: (sessionIds: string[]) => void;
  readonly now?: () => number;
  readonly file?: string;
}

const PENDING = new Set<PeerStatus>(["queued", "held"]);
const ACTIVE = new Set<PeerStatus>(["sending", "processing"]);
const TTL = 24 * 60 * 60 * 1000;
const MAX_HISTORY = 400;
const defaultPrefs = (): Preferences => ({ policy: "ask", trusted: [], blocked: [], paused: false, autoAcceptTasks: false, grants: [] });
const scope = (s: PeerSession) => JSON.stringify([s.projectId, s.cwd, s.permission]);
const sameProject = (a: PeerSession, b: PeerSession) => !!a.projectId.trim() && a.projectId === b.projectId;
const grantScope = (s: PeerSession, kind: PeerGrant["scope"]) => kind === "session" ? scope(s) : JSON.stringify([s.projectId, s.permission]);
const visible = (m: Entry, sid: string) => m.from === sid || (m.to === sid && !m.awaitingSender && !m.waitForTask);
const view = ({ requestId, sourceScope, targetScope, approved, grantId, waitForTask, ...message }: Entry): PeerMessage => message;
const contact = ({ projectId, projectTrusted, busy, ...publicFields }: PeerSession): PeerContact => publicFields;
const pair = (m: PeerMessage, a: string, b: string) =>
  (m.from === a && m.to === b) || (m.from === b && m.to === a);
const normalized = (text: string) => text.trim().replace(/\s+/gu, " ").toLowerCase();

/** One broker per desktop process. Agents can send and inspect their own receipts only.
 * Consent, routing and pause state belong to the host, never to a model-generated message. */
export class PeerMailbox {
  private readonly prefs = new Map<string, Preferences>();
  private entries: Entry[] = [];
  private readonly preparing = new Set<string>();
  // User review concerns the exact task, never a tool permission. Do not persist it or accept it from tool arguments.
  private readonly reviewedTasks = new Map<string, Pick<Entry, "from" | "to" | "text" | "sourceScope" | "targetScope">>();
  private readonly now: () => number;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private storageError = false;

  constructor(private readonly host: MailboxHost) {
    this.now = host.now ?? Date.now;
    if (!host.file || !fs.existsSync(host.file)) return;
    try {
      const data = JSON.parse(fs.readFileSync(host.file, "utf8"));
      if (data.version !== 1 || !Array.isArray(data.entries) || !Array.isArray(data.preferences)) throw new Error();
      for (const [id, pref] of data.preferences) {
        if (!["ask", "accept", "refuse"].includes(pref.policy) || !Array.isArray(pref.trusted) || !Array.isArray(pref.blocked)) throw new Error();
        const grants = pref.grants ?? [];
        if (!Array.isArray(grants) || grants.some((g) => !g || !["session", "project"].includes(g.scope) ||
          ![g.id, g.targetId, g.sourceScope, g.targetScope, g.label].every((v) => typeof v === "string" && v.length) ||
          ["once", "return"].includes(g.id))) throw new Error();
        this.prefs.set(id, { ...pref, grants, autoAcceptTasks: pref.autoAcceptTasks === true });
      }
      const live = new Map(host.sessions().map((s) => [s.id, s]));
      for (const m of data.entries as Entry[]) {
        const sender = live.get(m.from);
        const recipient = live.get(m.to);
        if (!sender || !recipient || typeof m.text !== "string") continue;
        // Earlier ledgers had no outbound grants. Their cross-project drafts still need sender consent.
        // Never replay interrupted turns. Previously queued work requires review.
        if (PENDING.has(m.status) && !m.grantId && sender.projectId !== recipient.projectId) {
          this.entries.push({ ...m, status: "held", awaitingSender: true, approved: false });
        } else if (ACTIVE.has(m.status) || (m.waitForTask && PENDING.has(m.status))) {
          this.entries.push({ ...m, status: "unconfirmed", reason: "Interrupted by restart" });
        } else if (m.status === "queued") this.entries.push({ ...m, status: "held", approved: false, reason: "Review after restart" });
        else this.entries.push(m);
      }
      this.expire();
      this.armExpiry();
    } catch {
      // Do not deliver or overwrite a damaged permission ledger.
      this.prefs.clear();
      this.entries = [];
      this.storageError = true;
    }
  }

  private checkAvailable(): void {
    if (this.storageError || this.disposed) throw new Error("Session messaging is unavailable. Check local storage.");
  }

  private changed(...ids: string[]): void {
    this.checkAvailable();
    for (const [id, review] of this.reviewedTasks) {
      if (!this.entries.some((m) => m.id === id && (PENDING.has(m.status) || ACTIVE.has(m.status)) &&
          m.sourceScope === review.sourceScope && m.targetScope === review.targetScope)) this.reviewedTasks.delete(id);
    }
    const file = this.host.file;
    if (file) {
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: this.entries, preferences: [...this.prefs] }), { mode: 0o600 });
        fs.renameSync(tmp, file);
      } catch {
        this.storageError = true;
        try { fs.unlinkSync(tmp); } catch { /* Not created. */ }
        throw new Error("Unable to save the session inbox. Delivery paused.");
      }
    }
    this.armExpiry();
    this.host.changed([...new Set(ids)]);
  }

  // A receipt failure must never block Stop, abort the host's turn cleanup or restart delivery.
  private lifecycleChange(...ids: string[]): void {
    if (this.disposed || this.storageError) return;
    try {
      this.changed(...ids);
    } catch {
      this.storageError = true;
      clearTimeout(this.timer);
    }
  }

  private armExpiry(): void {
    clearTimeout(this.timer);
    const first = this.entries.find((e) => PENDING.has(e.status));
    if (!first || this.disposed || this.storageError) return;
    this.timer = setTimeout(() => {
      try { this.expire(); } catch { /* Fail closed on storage errors. */ }
    }, Math.max(1, Math.min(TTL, first.createdAt + TTL - this.now())));
    this.timer.unref();
  }

  private expire(): void {
    const now = this.now();
    const dirty: string[] = [];
    this.entries = this.entries.map((m) => {
      if (!PENDING.has(m.status) || now - m.createdAt < TTL) return m;
      dirty.push(m.to, m.from);
      return { ...m, status: "expired", updatedAt: now };
    });
    if (dirty.length) this.changed(...dirty);
  }

  private session(id: string): PeerSession {
    const session = this.host.sessions().find((s) => s.id === id);
    if (!session) throw new Error("Conversation unavailable or archived.");
    return session;
  }

  private patch(id: string, update: Partial<Entry>, lifecycle = false): void {
    const i = this.entries.findIndex((e) => e.id === id);
    const prev = this.entries[i];
    if (!prev) return;
    this.entries[i] = { ...prev, ...update, updatedAt: this.now() };
    if (update.status && !PENDING.has(update.status) && !ACTIVE.has(update.status)) this.reviewedTasks.delete(id);
    if (lifecycle) this.lifecycleChange(prev.from, prev.to);
    else this.changed(prev.from, prev.to);
  }

  private matchGrant(sender: PeerSession, target: PeerSession, id?: string): StoredGrant | undefined {
    return this.prefs.get(sender.id)?.grants.find((grant) => (!id || grant.id === id) &&
      grant.sourceScope === scope(sender) && grant.targetScope === grantScope(target, grant.scope) &&
      (grant.scope === "session" ? grant.targetId === target.id : !!target.projectId.trim() && grant.targetId === target.projectId));
  }

  private authorized(sender: PeerSession, target: PeerSession, m: Entry): boolean {
    if (m.awaitingSender) return false;
    if (!m.grantId) return sender.projectId === target.projectId;
    if (scope(sender) !== m.sourceScope || scope(target) !== m.targetScope) return false;
    if (m.grantId === "return") {
      const original = this.entries.find((e) => e.id === m.replyTo);
      return !!original && original.kind !== "reply" && original.from === target.id && original.to === sender.id &&
        original.sourceScope === scope(target) && original.targetScope === scope(sender) &&
        ["processing", "delivered", "completed"].includes(original.status) && this.authorized(target, sender, original);
    }
    return m.grantId === "once" || !!this.matchGrant(sender, target, m.grantId);
  }

  private mayAccept(sender: PeerSession, recipient: PeerSession, m: Entry): boolean {
    const pref = this.prefs.get(recipient.id) ?? defaultPrefs();
    if (!this.authorized(sender, recipient, m) || pref.policy === "refuse" || pref.blocked.includes(sender.id) ||
        !sender.online || !recipient.online || (m.kind === "task" && !pref.autoAcceptTasks)) return false;
    if (m.grantId) return true;
    return sameProject(sender, recipient) && sender.permission === recipient.permission &&
      ((sender.projectTrusted === true && recipient.projectTrusted === true) || pref.policy === "accept" || pref.trusted.includes(sender.id));
  }

  private send(input: Send, fromAgent = false): PeerMessage {
    this.checkAvailable();
    const sender = this.session(input.sessionId);
    const recipient = this.session(input.to);
    if (sender.id === recipient.id) throw new Error("Choose a different conversation.");
    const text = typeof input.message === "string" ? input.message.trim() : "";
    const kind = input.kind ?? (input.replyTo ? "reply" : "message");
    if (!text || text.length > 8000 || text.startsWith("/") || !["message", "task", "reply"].includes(kind)) {
      throw new Error("Send plain text (1–8000 characters), without a leading slash command.");
    }
    if (typeof input.requestId !== "string" || !input.requestId.trim() || input.requestId.length > 256) throw new Error("Missing message ID.");
    const previous = this.entries.find((m) => m.from === sender.id && m.requestId === input.requestId);
    if (previous) {
      if (previous.to !== recipient.id || previous.text !== text || previous.kind !== kind || previous.replyTo !== input.replyTo) throw new Error("Message ID already in use.");
      return view(previous);
    }
    let grantId = sender.projectId !== recipient.projectId ? this.matchGrant(sender, recipient)?.id : undefined;
    let waitForTask = false;
    if (kind === "reply" || input.replyTo !== undefined) {
      const original = this.entries.find((m) => m.id === input.replyTo);
      if (kind !== "reply" || !original || original.kind === "reply" || original.to !== sender.id || original.from !== recipient.id ||
          !["delivered", "processing", "completed"].includes(original.status) || original.sourceScope !== scope(recipient) ||
          original.targetScope !== scope(sender) || !this.authorized(recipient, sender, original)) {
        throw new Error("Reply must address the original sender of an accepted message.");
      }
      if (this.entries.some((m) => m.replyTo === original.id && !["cancelled", "declined", "failed", "expired"].includes(m.status))) {
        throw new Error("This message was already answered.");
      }
      if (original.kind === "task" || original.grantId) grantId = "return";
      waitForTask = fromAgent && original.kind === "task" && original.status === "processing";
    }
    const pref = this.prefs.get(recipient.id) ?? defaultPrefs();
    if (pref.policy === "refuse" || pref.blocked.includes(sender.id)) throw new Error("Recipient declined messages from this conversation.");
    const now = this.now();
    const recent = this.entries.filter((m) => pair(m, sender.id, recipient.id) && now - m.createdAt < 60_000);
    if (recent.some((m) => m.from === sender.id && normalized(m.text) === normalized(text) && m.replyTo === input.replyTo && m.kind === kind && !["cancelled", "failed", "declined"].includes(m.status))) {
      throw new Error("This message was already sent. Check the receipt before sending again.");
    }
    if (recent.length >= 12 || this.entries.filter((m) => m.to === recipient.id && PENDING.has(m.status)).length >= 32) throw new Error("Too many pending or recent messages. Pause and review the conversation.");
    const entry: Entry = {
      id: randomUUID(), requestId: input.requestId, from: sender.id, to: recipient.id,
      fromTitle: sender.title, toTitle: recipient.title, sourceScope: scope(sender), targetScope: scope(recipient),
      kind, text, ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      ...(grantId ? { grantId } : sender.projectId !== recipient.projectId ? { awaitingSender: true } : {}),
      ...(waitForTask ? { waitForTask: true } : {}),
      createdAt: now, updatedAt: now, status: "held",
    };
    const message: Entry = this.mayAccept(sender, recipient, entry) ? { ...entry, status: "queued" } : entry;
    this.entries.push(message);
    if (this.entries.length > MAX_HISTORY) {
      const protectedIds = new Set(this.entries.filter((m) => PENDING.has(m.status) || ACTIVE.has(m.status) || m.status === "delivered")
        .flatMap((m) => [m.id, m.replyTo]));
      const removable = this.entries.findIndex((m) => !protectedIds.has(m.id) &&
        (!m.replyTo || !protectedIds.has(m.replyTo)) && now - m.updatedAt >= 60_000);
      if (removable >= 0) this.entries.splice(removable, 1);
      else {
        this.entries.pop();
        throw new Error("Too many pending messages. Review the inbox before sending more.");
      }
    }
    if (!fromAgent && input.confirmTask === true && kind === "task" && !message.awaitingSender) {
      this.reviewedTasks.set(message.id, message);
    }
    if (visible(message, recipient.id)) {
      this.changed(sender.id, recipient.id);
      this.wake(recipient.id);
    } else this.changed(sender.id);
    return view(message);
  }

  /** Privileged UI commands enter through the trusted desktop renderer only. */
  manage(command: PeerCommand): PeerSnapshot {
    this.checkAvailable();
    this.expire();
    const sid = command.sessionId;
    const current = this.session(sid);
    const pref = this.prefs.get(sid) ?? defaultPrefs();
    switch (command.action) {
      case "send": this.send(command); break;
      case "list": break;
      case "authorize": {
        const item = this.entries.find((m) => m.id === command.id && m.from === sid && m.awaitingSender && m.status === "held");
        if (!item || !["once", "session", "project"].includes(command.scope)) throw new Error("Invalid outgoing request.");
        const target = this.session(item.to);
        if (scope(current) !== item.sourceScope || scope(target) !== item.targetScope) throw new Error("PEER_SCOPE_CHANGED");
        const receiver = this.prefs.get(target.id);
        if (receiver?.policy === "refuse" || receiver?.blocked.includes(sid)) throw new Error("Recipient declined messages from this conversation.");
        let grantId = "once";
        if (command.scope !== "once") {
          const project = command.scope === "project";
          if (project && !target.projectId.trim()) throw new Error("A project is required.");
          const targetId = project ? target.projectId : target.id;
          const existing = pref.grants.find((g) => g.scope === command.scope && g.targetId === targetId && this.matchGrant(current, target, g.id));
          grantId = existing?.id ?? randomUUID();
          if (!existing) pref.grants.push({ id: grantId, scope: command.scope, targetId,
            label: project ? target.project : `${target.title} · ${target.project}`,
            sourceScope: scope(current), targetScope: grantScope(target, command.scope) });
          this.prefs.set(sid, pref);
        }
        const granted = { ...item, grantId, awaitingSender: undefined };
        if (item.kind === "task" && command.confirmTask === true) this.reviewedTasks.set(item.id, item);
        this.patch(item.id, { grantId, awaitingSender: undefined, status: this.mayAccept(current, target, granted) ? "queued" : "held" });
        this.wake(target.id);
        break;
      }
      case "revoke": {
        if (!pref.grants.some((g) => g.id === command.grantId)) throw new Error("Unknown permission.");
        pref.grants = pref.grants.filter((g) => g.id !== command.grantId);
        const affected = [sid];
        const originals = new Set(this.entries.filter((m) => m.from === sid && m.grantId === command.grantId).map((m) => m.id));
        this.entries = this.entries.map((m) => {
          if (!PENDING.has(m.status) || !(originals.has(m.id) || (m.replyTo && originals.has(m.replyTo)))) return m;
          affected.push(m.from, m.to);
          return { ...m, status: "cancelled", updatedAt: this.now() };
        });
        this.changed(...affected);
        break;
      }
      case "read": case "accept": case "decline": case "cancel": {
        const item = this.entries.find((m) => m.id === command.id);
        if (!item || !visible(item, sid) || (command.action === "cancel" ? item.from : item.to) !== sid) throw new Error("Message unavailable.");
        if (command.action === "read") {
          if (!item.readAt) this.patch(item.id, { readAt: this.now() });
          break;
        }
        if (!PENDING.has(item.status)) throw new Error("Message has already been handled.");
        if (command.action === "accept") {
          const sender = this.session(item.from);
          if (pref.policy === "refuse" || pref.blocked.includes(sender.id)) throw new Error("Sender is blocked.");
          if (!this.authorized(sender, current, item)) throw new Error("PEER_SCOPE_CHANGED");
          this.patch(item.id, { status: "queued", approved: true, reason: undefined, readAt: item.readAt ?? this.now(), sourceScope: scope(sender), targetScope: scope(current) });
          this.wake(sid);
        } else this.patch(item.id, { status: command.action === "cancel" ? "cancelled" : "declined" });
        break;
      }
      case "pause": case "resume": case "policy": case "trust": case "reset": case "block": case "autoAcceptTasks": {
        if (command.action === "autoAcceptTasks") {
          if (typeof command.enabled !== "boolean") throw new Error("Invalid task preference.");
          pref.autoAcceptTasks = command.enabled;
        } else if (command.action === "policy") {
          if (!["ask", "refuse", "accept"].includes(command.policy)) throw new Error("Invalid receipt policy.");
          pref.policy = command.policy;
        } else if ("peerId" in command) {
          const other = this.session(command.peerId);
          if (other.id === sid || (command.action === "trust" && !sameProject(current, other))) throw new Error("Only same-project senders may be trusted.");
          pref.trusted = pref.trusted.filter((id) => id !== other.id);
          pref.blocked = pref.blocked.filter((id) => id !== other.id);
          if (command.action === "trust") pref.trusted.push(other.id);
          if (command.action === "block") pref.blocked.push(other.id);
        } else pref.paused = command.action === "pause";
        this.prefs.set(sid, pref);
        const affected = [sid];
        this.entries = this.entries.map((m) => {
          if (m.to !== sid || !PENDING.has(m.status)) return m;
          affected.push(m.from);
          if (pref.policy === "refuse" || pref.blocked.includes(m.from)) return { ...m, status: "declined", updatedAt: this.now() };
          if (m.kind === "task" && !pref.autoAcceptTasks && !m.approved && m.status === "queued") {
            return { ...m, status: "held", updatedAt: this.now() };
          }
          return m;
        });
        this.changed(...affected);
        if (!pref.paused) this.wake(sid);
        break;
      }
      default: throw new Error("Unknown inbox operation.");
    }
    const pendingBySession: Record<string, number> = {};
    for (const m of this.entries) {
      if (m.waitForTask) continue;
      if (m.status === "held" || m.status === "queued" || (!m.readAt && ["processing", "delivered", "completed"].includes(m.status))) {
        const owner = m.awaitingSender ? m.from : m.to;
        pendingBySession[owner] = (pendingBySession[owner] ?? 0) + 1;
      }
    }
    return {
      sessionId: sid,
      messages: this.entries.filter((m) => visible(m, sid)).map(view),
      contacts: this.host.sessions().filter((s) => s.id !== sid).map(contact),
      ...pref, pendingBySession, projectTrusted: current.projectTrusted === true,
      grants: pref.grants.map(({ sourceScope, targetScope, ...grant }) => grant),
    };
  }

  /** Only these three actions are exposed to the tool runtime. No approval surface here. */
  request(senderId: string, args: Record<string, unknown>): Record<string, unknown> {
    try {
      this.checkAvailable();
      this.expire();
      this.session(senderId);
      if (args.action === "list") {
        const sessions = this.host.sessions().filter((s) => s.id !== senderId && s.online &&
          this.prefs.get(s.id)?.policy !== "refuse" && !this.prefs.get(s.id)?.blocked.includes(senderId)).map(contact);
        return { ok: true, sessions };
      }
      if (args.action === "events") {
        const events = this.entries.filter((m) => visible(m, senderId) &&
          (!args.to || pair(m, senderId, String(args.to)))).slice(-30).map((m) => {
          const { text, ...receipt } = view(m);
          return m.to === senderId && m.kind === "reply" && m.status === "completed" ? { ...receipt, text } : receipt;
        });
        return { ok: true, events };
      }
      if (args.action !== "send") throw new Error("Unknown peer operation.");
      const current = this.active(senderId);
      // A reply to the originating session can wait in its inbox even if its engine went away.
      const correlated = current && args.kind === "reply" && args.replyTo === current.id && args.to === current.from;
      if (typeof args.to !== "string" || (!this.session(args.to).online && !correlated)) {
        throw new Error("Recipient is offline. Ask the user to open that conversation.");
      }
      if (current && (current.kind === "reply" || args.replyTo !== current.id || args.to !== current.from || args.kind !== "reply")) {
        throw new Error("A peer turn may only reply to its original sender.");
      }
      return { ok: true, receipt: this.send({
        sessionId: senderId, action: "send", to: args.to, message: args.message as string,
        requestId: args.requestId as string, kind: args.kind as PeerMessage["kind"], replyTo: args.replyTo as string | undefined,
      }, true) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Message failed." };
    }
  }

  /** Removing either end of a pending exchange would discard work or consent requests. */
  hasPendingExchange(sid: string): boolean {
    return this.preparing.has(sid) || this.entries.some((m) => (m.to === sid || m.from === sid) &&
      (PENDING.has(m.status) || ACTIVE.has(m.status) || (m.status === "delivered" && !m.readAt)));
  }

  active(sid: string): PeerMessage | undefined {
    return this.entries.find((m) => m.to === sid && ACTIVE.has(m.status));
  }

  /** A live receipt can present an approval to the local user, never grant execution by itself. */
  taskContext(sid: string, id: string) {
    if (this.disposed || this.storageError) return;
    const task = this.entries.find((m) => m.id === id && m.to === sid && m.kind === "task" && ACTIVE.has(m.status));
    if (!task || this.now() - task.createdAt >= TTL) return;
    const sessions = this.host.sessions();
    const sender = sessions.find((s) => s.id === task.from);
    const recipient = sessions.find((s) => s.id === task.to);
    const pref = this.prefs.get(task.to);
    if (!sender || !recipient || pref?.policy === "refuse" || pref?.blocked.includes(task.from) ||
        task.sourceScope !== scope(sender) || task.targetScope !== scope(recipient) || !this.authorized(sender, recipient, task)) return;
    const reviewed = this.reviewedTasks.get(id);
    const confirmed = !!reviewed && reviewed.text === task.text && reviewed.from === task.from && reviewed.to === sid &&
      reviewed.sourceScope === task.sourceScope && reviewed.targetScope === task.targetScope;
    return { confirmed, senderId: sender.id, recipientTitle: recipient.title, expiresAt: task.createdAt + TTL };
  }

  private nextQueued(sid: string): Entry | undefined {
    return this.entries.find((m) => m.to === sid && m.status === "queued" && !m.waitForTask);
  }

  wake(sid: string): void {
    if (this.disposed || this.storageError || this.preparing.has(sid) || this.active(sid) || this.prefs.get(sid)?.paused) return;
    if (!this.nextQueued(sid)) return;
    this.preparing.add(sid);
    void this.deliver(sid).catch(() => { /* Storage errors disable further automatic delivery. */ }).finally(() => {
      this.preparing.delete(sid);
      if (!this.active(sid) && this.host.sessions().some((s) => s.id === sid && !s.busy)) this.wake(sid);
    });
  }

  private async deliver(sid: string): Promise<void> {
    const next = this.nextQueued(sid);
    if (!next || this.session(sid).busy) return;
    let ready = false;
    try { ready = await this.host.prepare(sid); } catch { /* A failed warmup is a failed delivery. */ }
    const item = this.entries.find((m) => m.id === next.id);
    const pref = this.prefs.get(sid);
    if (this.disposed || this.storageError || pref?.paused || item?.status !== "queued" || item.waitForTask) return;
    if (pref?.policy === "refuse" || pref?.blocked.includes(item.from)) return this.patch(item.id, { status: "declined" });
    const all = this.host.sessions();
    const target = all.find((s) => s.id === sid);
    const sender = all.find((s) => s.id === item.from);
    if (!ready || !sender || !target) return this.patch(item.id, { status: "failed", reason: "Conversation or engine unavailable" });
    if (target.busy) return;
    if (this.now() - item.createdAt >= TTL) return this.patch(item.id, { status: "expired" });
    if (!this.authorized(sender, target, item)) {
      // A move can create a new boundary. Never send the old draft into the new workspace.
      if (!item.grantId && sender.projectId !== target.projectId) {
        return this.patch(item.id, { status: "held", approved: false, reason: "Review after a change of project or permissions" });
      }
      return this.patch(item.id, { status: "cancelled", reason: "Send permission changed" });
    }
    if (scope(sender) !== item.sourceScope || scope(target) !== item.targetScope || (!item.approved && !this.mayAccept(sender, target, item))) {
      return this.patch(item.id, { status: "held", approved: false, reason: "Review after a change of project or permissions" });
    }
    this.patch(item.id, { status: "sending" });
    try {
      await this.host.dispatch(view(item));
    } catch {
      if (this.active(sid)?.id === item.id) this.patch(item.id, { status: "failed", reason: "Unable to start the recipient's turn" });
    }
  }

  started(sid: string, id: string): void {
    const current = this.active(sid);
    if (current?.id === id) this.patch(id, { status: "processing" }, true);
  }

  settle(sid: string, id: string, result: "success" | "failed" | "cancelled" | "unconfirmed", peerResult?: string): void {
    const current = this.active(sid);
    if (current?.id !== id) return;
    // A fast reply may finish first. Keep the task active (including its approval context)
    // until both the receiver's own turn and a correlated reply have settled successfully.
    const answered = current.kind !== "task" || this.entries.some((m) =>
      m.replyTo === id && m.from === current.to && m.to === current.from && m.status === "completed",
    );
    const status = result !== "success" ? result : answered ? "completed" : "delivered";
    this.patch(id, { status }, true);
    if (current.kind === "task") {
      const reply = this.entries.findLast((m) => m.replyTo === id && m.from === sid && m.to === current.from);
      if (reply?.waitForTask && PENDING.has(reply.status)) {
        this.patch(reply.id, result === "success" ? { waitForTask: false } : { status: "cancelled" }, true);
        if (result === "success") this.wake(current.from);
      } else if (result === "success" && peerResult && !reply) {
        // Never forward the local transcript or retry an uncertain send. A blocked return leaves the task delivered.
        try {
          this.send({ action: "send", sessionId: sid, requestId: `result:${id}`, to: current.from,
            kind: "reply", replyTo: id, message: peerResult });
        } catch { /* Consent or availability can change while the task is running. */ }
      }
    }
    if (result === "success" && current.replyTo) {
      const original = this.entries.find((m) => m.id === current.replyTo && m.to === current.from && m.from === current.to);
      if (original?.status === "delivered") this.patch(original.id, { status: "completed" }, true);
    }
    this.wake(sid);
  }

  stop(sid: string): void {
    const current = this.active(sid);
    if (current) this.patch(current.id, { status: "cancelled" }, true);
    if (current || this.entries.some((e) =>
      (PENDING.has(e.status) && visible(e, sid)) ||
      (e.from === sid && (ACTIVE.has(e.status) || e.status === "delivered")),
    )) {
      const pref = this.prefs.get(sid) ?? defaultPrefs();
      this.prefs.set(sid, { ...pref, paused: true });
      const affected = [sid];
      this.entries = this.entries.map((m) => {
        if (m.from !== sid || !PENDING.has(m.status)) return m;
        affected.push(m.to);
        return { ...m, status: "cancelled", updatedAt: this.now() };
      });
      this.lifecycleChange(...affected);
    }
  }

  detach(sid: string, deleted = false): void {
    if (this.disposed || this.storageError) return;
    const changed = new Set([sid]);
    this.entries = this.entries.flatMap((m) => {
      if (m.to !== sid && m.from !== sid) return [m];
      changed.add(m.from); changed.add(m.to);
      if (deleted) return [];
      if (PENDING.has(m.status)) return [{ ...m, status: "cancelled" as const, updatedAt: this.now() }];
      if (m.to === sid && ACTIVE.has(m.status)) return [{ ...m, status: "unconfirmed" as const, updatedAt: this.now() }];
      return [m];
    });
    const previous = this.prefs.delete(sid);
    for (const [id, p] of this.prefs) {
      if (p.trusted.includes(sid) || (deleted && p.blocked.includes(sid))) changed.add(id);
      const remaining = p.grants.filter((g) => g.scope !== "session" || g.targetId !== sid);
      if (remaining.length !== p.grants.length) changed.add(id);
      p.grants = remaining;
      p.trusted = p.trusted.filter((v) => v !== sid);
      if (deleted) p.blocked = p.blocked.filter((v) => v !== sid);
    }
    if (previous || changed.size > 1) this.lifecycleChange(...changed);
  }

  disconnect(): void {
    this.reviewedTasks.clear();
    if (this.storageError || this.disposed) return;
    const affected = new Set<string>();
    this.entries = this.entries.map((m) => {
      if (!ACTIVE.has(m.status) && m.status !== "queued" && !(m.waitForTask && PENDING.has(m.status))) return m;
      affected.add(m.from);
      affected.add(m.to);
      return m.status === "queued" && !m.waitForTask
        ? { ...m, status: "held", approved: false, reason: "Review after restart", updatedAt: this.now() }
        : { ...m, status: "unconfirmed", reason: "Interrupted by restart", updatedAt: this.now() };
    });
    if (affected.size) this.lifecycleChange(...affected);
  }

  dispose(): void {
    this.reviewedTasks.clear();
    this.disposed = true;
    clearTimeout(this.timer);
  }
}
