import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import type { SwarmBoardMessageItem, SwarmBoardPage, SwarmBoardPageRequest } from "../shared/contracts.js";

const PAGE_ROWS = 200;
const PAGE_BYTES = 512 * 1024;
const CHUNK_BYTES = 64 * 1024;
const ANCHOR_BYTES = 128;
const MAX_BOARDS = 4;
const MAX_CHECKPOINTS = 2048;

type Row = { offset: number; bytes: number; raw: string; message: SwarmBoardMessageItem };
type Query = { key: string; matches: (message: SwarmBoardMessageItem) => boolean };

function boardQuery(options: SwarmBoardPageRequest): Query | undefined {
  const search = options.search?.trim().toLowerCase();
  const agent = options.agent?.trim().toLowerCase();
  const group = agent?.replace(/-\d+$/, "");
  const channel = options.channel?.trim().toLowerCase();
  const filter = options.filter ?? "all";
  if (!search && !agent && (!channel || channel === "all") && filter === "all") return;
  return {
    key: JSON.stringify([search, agent, channel, filter]),
    matches(msg) {
      if (channel && channel !== "all" && (msg.channel ?? "main").toLowerCase() !== channel &&
          !msg.mentions.some((name) => name.toLowerCase() === `#${channel}`)) return false;
      if (agent && msg.agent.toLowerCase() !== agent && !msg.mentions.some((name) => {
        const target = name.toLowerCase();
        return target === agent || target === group;
      })) return false;
      if (filter === "done" && msg.kind !== "done" && !/\[done\]/i.test(msg.text)) return false;
      if (filter === "stall" && msg.kind !== "stall" && !/\[stall\]/i.test(msg.text)) return false;
      return !search || `#${msg.seq} ${msg.agent} ${msg.text}`.toLowerCase().includes(search);
    },
  };
}

function parseMessage(raw: string, ordinal: number): SwarmBoardMessageItem | undefined {
  if (!raw.trim()) return;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw);
  } catch {
    return; // Ignore this damaged line and continue with the next one.
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const text = typeof value.text === "string" ? value.text : value.body;
  if (typeof text !== "string") return;
  const agent = typeof value.agent === "string" ? value.agent : value.author;
  const kind = value.kind;
  return {
    seq: typeof value.seq === "number" ? value.seq : ordinal,
    agent: typeof agent === "string" ? agent : "worker",
    ...(typeof value.channel === "string" ? { channel: value.channel } : {}),
    ...(typeof value.replyTo === "number" ? { replyTo: value.replyTo } : {}),
    text,
    ...(kind === "message" || kind === "brief" || kind === "done" || kind === "stall" || kind === "system" ? { kind } : {}),
    mentions: Array.from(text.matchAll(/(?:^|[^a-zA-Z0-9._%+-])@(#?[a-zA-Z0-9][a-zA-Z0-9_-]{0,31})\b/g), (m) => m[1]!),
    timestamp: typeof value.timestamp === "string" ? value.timestamp : "1970-01-01T00:00:00.000Z",
  };
}

function readBytes(fd: number, offset: number, length: number): Buffer {
  const buffer = Buffer.allocUnsafe(length);
  for (let read = 0; read < length;) {
    const n = fs.readSync(fd, buffer, read, length - read, offset + read);
    if (!n) throw new Error("Board changed during read");
    read += n;
  }
  return buffer;
}

// Split bytes before decoding. A multibyte character or a whole post may span chunks.
function* lines(fd: number, start: number, end: number) {
  let offset = start;
  const parts: Buffer[] = [];
  for (let pos = start; pos < end; pos += CHUNK_BYTES) {
    const chunk = readBytes(fd, pos, Math.min(CHUNK_BYTES, end - pos));
    for (let i = 0; i < chunk.length;) {
      const lf = chunk.indexOf(10, i);
      const piece = chunk.subarray(i, lf < 0 ? chunk.length : lf);
      if (lf < 0 && pos + chunk.length < end) {
        parts.push(piece);
        break;
      }
      const line = parts.length ? Buffer.concat([...parts, piece]) : piece;
      parts.length = 0;
      const next = lf < 0 ? end : pos + lf + 1;
      const raw = isUtf8(line) ? line.toString("utf8").replace(/^\uFEFF|\r$/g, "") : "";
      yield { offset, next, raw, complete: lf >= 0 };
      offset = next;
      i = next - pos;
    }
  }
}

class PageWindow {
  readonly rows: Row[] = [];
  bytes = 0;
  hasOlder = false;

  push(row: Row): void {
    this.rows.push(row);
    this.bytes += row.bytes;
    // Always keep the newest row whole, even if it alone exceeds the byte cap.
    while (this.rows.length > 1 && (this.rows.length > PAGE_ROWS || this.bytes > PAGE_BYTES)) {
      this.bytes -= this.rows.shift()!.bytes;
      this.hasOlder = true;
    }
  }
}

class BoardIndex {
  stats?: fs.Stats;
  head?: Buffer;
  tail?: Buffer;
  offset = 0;
  count = 0;
  pending?: Row;
  readonly channels = new Set<string>();
  readonly latest = new PageWindow();
  filtered?: { query: Query; page: PageWindow };
  checkpoints = [{ offset: 0, count: 0 }];
  stride = 2 * CHUNK_BYTES;

  reusable(fd: number, stat: fs.Stats): boolean {
    const prev = this.stats;
    if (!prev || prev.dev !== stat.dev || prev.ino !== stat.ino || prev.size > stat.size) return false;
    if (prev.size === stat.size && (prev.mtimeMs !== stat.mtimeMs || prev.ctimeMs !== stat.ctimeMs)) return false;
    const length = Math.min(ANCHOR_BYTES, prev.size);
    return readBytes(fd, 0, length).equals(this.head!) &&
      readBytes(fd, prev.size - length, length).equals(this.tail!);
  }

  // Count once, then resume at the last LF. A valid final JSON object without
  // an LF is shown provisionally and replaced on the next append.
  advance(fd: number, stat: fs.Stats): void {
    if (stat.size === this.stats?.size) return;
    this.pending = undefined;
    for (const line of lines(fd, this.offset, stat.size)) {
      const message = parseMessage(line.raw, this.count + 1);
      if (message) {
        const row = { offset: line.offset, bytes: line.next - line.offset, raw: line.raw, message };
        if (!line.complete) {
          this.pending = row;
          break;
        }
        this.count++;
        if (message.channel) this.channels.add(message.channel.toLowerCase());
        this.latest.push(row);
        if (this.filtered?.query.matches(message)) this.filtered.page.push(row);
      }
      if (!line.complete) break;
      this.offset = line.next;
      if (this.offset - this.checkpoints.at(-1)!.offset >= this.stride) {
        this.checkpoints.push({ offset: this.offset, count: this.count });
        if (this.checkpoints.length > MAX_CHECKPOINTS) {
          this.checkpoints = this.checkpoints.filter((_, i) => i % 2 === 0);
          this.stride *= 2;
        }
      }
    }
    this.stats = stat;
    const length = Math.min(ANCHOR_BYTES, stat.size);
    this.head = readBytes(fd, 0, length);
    this.tail = readBytes(fd, stat.size - length, length);
  }

  // Visit blocks newest first. Checkpoints preserve fallback sequence numbers
  // even across damaged lines, sparse filters and duplicate persisted seqs.
  earlier(fd: number, end: number, query?: Query): PageWindow {
    let page = new PageWindow();
    for (let i = this.checkpoints.length - 1; i >= 0; i--) {
      const checkpoint = this.checkpoints[i]!;
      if (checkpoint.offset >= end) continue;
      let count = checkpoint.count;
      const block = new PageWindow();
      for (const line of lines(fd, checkpoint.offset, end)) {
        const message = parseMessage(line.raw, count + 1);
        if (!message || !line.complete) continue;
        count++;
        if (!query || query.matches(message)) {
          block.push({ offset: line.offset, bytes: line.next - line.offset, raw: line.raw, message });
        }
      }
      end = checkpoint.offset;
      if (!block.rows.length) continue;
      for (const row of page.rows) block.push(row);
      page = block;
      if (page.hasOlder) break;
    }
    return page;
  }

  read(fd: number, stat: fs.Stats, options: SwarmBoardPageRequest): SwarmBoardPage {
    const query = boardQuery(options);
    const { before } = options;
    if (before === undefined && query && this.filtered?.query.key !== query.key) {
      const page = this.latest.hasOlder ? this.earlier(fd, this.offset, query) : new PageWindow();
      if (!this.latest.hasOlder) {
        for (const row of this.latest.rows) if (query.matches(row.message)) page.push(row);
      }
      this.filtered = { query, page };
    }
    this.advance(fd, stat);
    let page: PageWindow;
    if (before !== undefined) {
      page = Number.isSafeInteger(before) && before > 0 && before <= this.offset
        ? this.earlier(fd, before, query) : new PageWindow();
    } else {
      page = query ? this.filtered!.page : this.latest;
      if (this.pending && (!query || query.matches(this.pending.message))) {
        const preview = new PageWindow();
        preview.hasOlder = page.hasOlder;
        for (const row of page.rows) preview.push(row);
        preview.push(this.pending);
        page = preview;
      }
    }
    const channels = new Set(this.channels);
    if (this.pending?.message.channel) channels.add(this.pending.message.channel.toLowerCase());
    return {
      messages: page.rows.map((row) => row.message),
      raw: page.rows.map((row) => row.raw).join("\n"),
      total: this.count + (this.pending ? 1 : 0),
      ...(page.hasOlder ? { before: page.rows[0]!.offset } : {}),
      ...(channels.size ? { channels: [...channels] } : {}),
    };
  }
}

export class SwarmBoardReader {
  private readonly boards = new Map<string, BoardIndex>();

  read(filePath: string, options: SwarmBoardPageRequest = {}): SwarmBoardPage {
    let fd: number | undefined;
    try {
      fd = fs.openSync(filePath, "r");
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) throw new Error("Board is not a regular file");
      const cached = this.boards.get(filePath);
      const board = cached?.reusable(fd, stat) ? cached : new BoardIndex();
      const page = board.read(fd, stat, options);
      this.boards.delete(filePath);
      this.boards.set(filePath, board);
      if (this.boards.size > MAX_BOARDS) this.boards.delete(this.boards.keys().next().value!);
      return page;
    } catch {
      this.boards.delete(filePath);
      return { messages: [], raw: "", total: 0 };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
}
