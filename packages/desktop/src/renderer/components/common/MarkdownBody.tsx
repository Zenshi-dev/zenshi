import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  Info,
  Lightbulb,
  ShieldAlert,
} from "lucide-react";
import { copyTextToClipboard } from "../../lib/clipboard.js";
import { tokenizeCodeLine } from "../../lib/syntax-highlight.js";

export interface MarkdownBodyProps {
  readonly content: string;
  readonly className?: string;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
}

type AlertKind = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";
type TableAlign = "left" | "center" | "right";

interface ListItemNode {
  readonly content: string;
  readonly checked?: boolean;
  readonly indent: number;
  readonly ordered: boolean;
  readonly children: ListNode[];
}

interface ListNode {
  readonly ordered: boolean;
  readonly start: number;
  readonly items: ListItemNode[];
}

export type MarkdownBlock =
  | { readonly type: "heading"; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly text: string }
  | { readonly type: "code"; readonly language: string; readonly code: string }
  | {
      readonly type: "table";
      readonly headers: readonly string[];
      readonly alignments: readonly TableAlign[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly type: "alert"; readonly kind: AlertKind; readonly body: string }
  | { readonly type: "blockquote"; readonly body: string }
  | { readonly type: "list"; readonly list: ListNode }
  | { readonly type: "hr" }
  | { readonly type: "paragraph"; readonly text: string };

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`~]*).*$/;
const HR_RE = /^ {0,3}(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const ALERT_HEADER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i;
const UL_ITEM_RE = /^(\s*)([-*+])\s+(.*)$/;
const OL_ITEM_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\]\s+(.*)$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(separatorLine: string, expectedCount: number): TableAlign[] {
  const raw = splitTableRow(separatorLine);
  const result: TableAlign[] = [];
  for (let i = 0; i < expectedCount; i += 1) {
    const token = (raw[i] ?? "").trim();
    if (token.startsWith(":") && token.endsWith(":")) {
      result.push("center");
    } else if (token.endsWith(":")) {
      result.push("right");
    } else {
      result.push("left");
    }
  }
  return result;
}

function isListLine(line: string): { indent: number; ordered: boolean; start: number; text: string } | null {
  const ul = UL_ITEM_RE.exec(line);
  if (ul) {
    return {
      indent: (ul[1] ?? "").replace(/\t/g, "  ").length,
      ordered: false,
      start: 1,
      text: ul[3] ?? "",
    };
  }
  const ol = OL_ITEM_RE.exec(line);
  if (ol) {
    return {
      indent: (ol[1] ?? "").replace(/\t/g, "  ").length,
      ordered: true,
      start: Math.max(1, Number.parseInt(ol[2] ?? "1", 10) || 1),
      text: ol[3] ?? "",
    };
  }
  return null;
}

function buildListTree(
  rawItems: readonly { indent: number; ordered: boolean; start: number; text: string }[],
): ListNode {
  const root: ListNode = {
    ordered: rawItems[0]?.ordered ?? false,
    start: rawItems[0]?.start ?? 1,
    items: [],
  };
  const stack: ListNode[] = [root];
  const indents: number[] = [rawItems[0]?.indent ?? 0];

  for (const raw of rawItems) {
    const taskMatch = TASK_PREFIX_RE.exec(raw.text);
    const node: ListItemNode = {
      content: taskMatch ? (taskMatch[2] ?? "") : raw.text,
      ...(taskMatch ? { checked: (taskMatch[1] ?? "").toLowerCase() === "x" } : {}),
      indent: raw.indent,
      ordered: raw.ordered,
      children: [],
    };

    const topIndent = indents[indents.length - 1] ?? 0;
    if (raw.indent > topIndent) {
      const currentList = stack[stack.length - 1]!;
      const parentItem = currentList.items[currentList.items.length - 1];
      if (parentItem) {
        const nested: ListNode = { ordered: raw.ordered, start: raw.start, items: [node] };
        parentItem.children.push(nested);
        stack.push(nested);
        indents.push(raw.indent);
        continue;
      }
    }

    while (stack.length > 1 && raw.indent < (indents[indents.length - 1] ?? 0)) {
      stack.pop();
      indents.pop();
    }

    const activeList = stack[stack.length - 1]!;
    if (activeList.ordered !== raw.ordered && stack.length > 1) {
      stack.pop();
      indents.pop();
      const parentList = stack[stack.length - 1]!;
      const parentItem = parentList.items[parentList.items.length - 1];
      if (parentItem) {
        const siblingList: ListNode = { ordered: raw.ordered, start: raw.start, items: [node] };
        parentItem.children.push(siblingList);
        stack.push(siblingList);
        indents.push(raw.indent);
        continue;
      }
    }

    activeList.items.push(node);
  }

  return root;
}

function isBlockStart(lines: readonly string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  if (FENCE_OPEN_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (isListLine(line) !== null) return true;
  if (
    line.includes("|") &&
    idx + 1 < lines.length &&
    TABLE_SEP_RE.test(lines[idx + 1] ?? "")
  ) {
    return true;
  }
  return false;
}

export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const markerChar = marker[0]!;
      const markerLen = marker.length;
      const language = (fenceMatch[2] ?? "").trim();
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^ {0,3}${markerChar}{${markerLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      blocks.push({ type: "code", language, code: codeLines.join("\n") });
      continue;
    }

    // Heading h1-h6
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = Math.min(6, Math.max(1, headingMatch[1]!.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: "heading", level, text: (headingMatch[2] ?? "").trim() });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      TABLE_SEP_RE.test(lines[i + 1] ?? "")
    ) {
      const headers = splitTableRow(line);
      const alignments = parseTableAlignments(lines[i + 1] ?? "", headers.length);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        const cells = splitTableRow(rowLine);
        while (cells.length < headers.length) cells.push("");
        rows.push(cells.slice(0, headers.length));
        i += 1;
      }
      blocks.push({ type: "table", headers, alignments, rows });
      continue;
    }

    // Blockquote / GitHub Alert
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? "")) {
        quoteLines.push((lines[i] ?? "").replace(/^\s*>\s?/, ""));
        i += 1;
      }
      const firstLine = (quoteLines[0] ?? "").trim();
      const alertMatch = ALERT_HEADER_RE.exec(firstLine);
      if (alertMatch) {
        const kind = alertMatch[1]!.toUpperCase() as AlertKind;
        blocks.push({ type: "alert", kind, body: quoteLines.slice(1).join("\n").trim() });
      } else {
        blocks.push({ type: "blockquote", body: quoteLines.join("\n").trim() });
      }
      continue;
    }

    // Ordered / unordered list
    if (isListLine(line) !== null) {
      const rawItems: { indent: number; ordered: boolean; start: number; text: string }[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? "";
        const item = isListLine(current);
        if (item) {
          rawItems.push(item);
          i += 1;
          continue;
        }
        // Continuation line indented inside the previous item
        if (
          rawItems.length > 0 &&
          current.trim().length > 0 &&
          /^\s{2,}/.test(current) &&
          !isBlockStart(lines, i)
        ) {
          const prev = rawItems[rawItems.length - 1]!;
          rawItems[rawItems.length - 1] = {
            ...prev,
            text: `${prev.text} ${current.trim()}`,
          };
          i += 1;
          continue;
        }
        break;
      }
      blocks.push({ type: "list", list: buildListTree(rawItems) });
      continue;
    }

    // Paragraph (join consecutive non-block lines)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? "";
      if (!next.trim() || isBlockStart(lines, i)) break;
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: "paragraph", text: paraLines.join("\n") });
  }

  return blocks;
}

function isSafeExternalUrl(url: string): boolean {
  return /^(?:https?:\/\/|mailto:)/i.test(url.trim());
}

function isUnsafeScheme(url: string): boolean {
  return /^(?:javascript|vbscript|data):/i.test(url.trim());
}

function parseWorkspaceTarget(rawUrl: string): { filePath: string; line?: number } {
  const trimmed = rawUrl.trim();
  const hashMatch = /^(.*?)#L(\d+)$/i.exec(trimmed);
  if (hashMatch) {
    return {
      filePath: hashMatch[1] ?? trimmed,
      line: Number.parseInt(hashMatch[2]!, 10),
    };
  }
  const colonMatch = /^(.+?):(\d+)$/.exec(trimmed);
  if (colonMatch) {
    return {
      filePath: colonMatch[1]!,
      line: Number.parseInt(colonMatch[2]!, 10),
    };
  }
  return { filePath: trimmed };
}

interface InlineContext {
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onOpenWorkspaceFile?: (filePath: string, line?: number) => void;
}

function renderInline(text: string, ctx: InlineContext, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches: inline code, link, bold (** or __), strike (~~), italic (* or _)
  const pattern =
    /(`+)([^`\n]+?)\1|\[([^\]]+)\]\(([^)\s]+(?:\s+"[^"]*")?)\)|\*\*([^*]+?)\*\*|__([^_]+?)__|~~([^~]+?)~~|\*([^*\n]+?)\*|(?<![A-Za-z0-9_])_([^_\n]+?)_(?![A-Za-z0-9_])/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const key = `${keyPrefix}-${tokenIdx++}`;

    if (match[2] !== undefined) {
      // Inline code
      nodes.push(
        <code
          key={key}
          className="rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--zenshi-code-fg)]"
        >
          {match[2]}
        </code>,
      );
    } else if (match[3] !== undefined && match[4] !== undefined) {
      // Link [label](url)
      const label = match[3];
      const rawUrl = match[4].replace(/\s+"[^"]*"$/, "").trim();
      const linkChildren = renderInline(label, ctx, key);
      if (isUnsafeScheme(rawUrl)) {
        nodes.push(<span key={key}>{linkChildren}</span>);
      } else if (isSafeExternalUrl(rawUrl)) {
        nodes.push(
          <a
            key={key}
            href={rawUrl}
            target="_blank"
            rel="noreferrer noopener"
            onClick={(ev) => {
              if (ctx.onOpenExternalUrl) {
                ev.preventDefault();
                ctx.onOpenExternalUrl(rawUrl);
              }
            }}
            className="text-[var(--zenshi-link)] underline decoration-[var(--zenshi-border-strong)] underline-offset-2 outline-none transition-colors duration-150 hover:decoration-[var(--zenshi-link)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            {linkChildren}
          </a>,
        );
      } else if (rawUrl.startsWith("#")) {
        nodes.push(
          <a
            key={key}
            href={rawUrl}
            className="text-[var(--zenshi-link)] underline decoration-[var(--zenshi-border-strong)] underline-offset-2 outline-none transition-colors duration-150 hover:decoration-[var(--zenshi-link)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            {linkChildren}
          </a>,
        );
      } else if (ctx.onOpenWorkspaceFile) {
        const target = parseWorkspaceTarget(rawUrl);
        nodes.push(
          <button
            key={key}
            type="button"
            onClick={() => ctx.onOpenWorkspaceFile?.(target.filePath, target.line)}
            className="inline text-left text-[var(--zenshi-link)] underline decoration-[var(--zenshi-border-strong)] underline-offset-2 outline-none transition-colors duration-150 hover:decoration-[var(--zenshi-link)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            {linkChildren}
          </button>,
        );
      } else {
        nodes.push(
          <a
            key={key}
            href={rawUrl}
            className="text-[var(--zenshi-link)] underline decoration-[var(--zenshi-border-strong)] underline-offset-2 outline-none transition-colors duration-150 hover:decoration-[var(--zenshi-link)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            {linkChildren}
          </a>,
        );
      }
    } else if (match[5] !== undefined || match[6] !== undefined) {
      // Bold
      nodes.push(
        <strong key={key} className="font-semibold text-zenshi-fg">
          {renderInline(match[5] ?? match[6] ?? "", ctx, key)}
        </strong>,
      );
    } else if (match[7] !== undefined) {
      // Strikethrough
      nodes.push(
        <del key={key} className="text-zenshi-muted line-through">
          {renderInline(match[7], ctx, key)}
        </del>,
      );
    } else if (match[8] !== undefined || match[9] !== undefined) {
      // Italic
      nodes.push(
        <em key={key} className="italic">
          {renderInline(match[8] ?? match[9] ?? "", ctx, key)}
        </em>,
      );
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function FencedCodeBlock({ language, code }: { readonly language: string; readonly code: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const codeLines = useMemo(() => code.split("\n"), [code]);

  const handleCopy = (): void => {
    void copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, 1500);
    });
  };

  return (
    <div className="my-2 overflow-x-clip rounded-lg border border-zenshi-border bg-[var(--zenshi-fill-subtle)]">
      <div className="flex h-8 items-center justify-between gap-2 border-b border-zenshi-border bg-zenshi-surface px-3">
        <span className="truncate font-mono text-[11px] font-medium text-zenshi-muted">
          {language || "text"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied code" : "Copy code"}
          className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
        >
          {copied ? (
            <Check className="h-3 w-3 text-zenshi-success" aria-hidden="true" />
          ) : (
            <Copy className="h-3 w-3" aria-hidden="true" />
          )}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-5 text-zenshi-fg">
        <code>
          {codeLines.map((ln, idx) => {
            const tokens = tokenizeCodeLine(ln);
            return (
              <div key={idx} className="min-h-5">
                {tokens.length === 0
                  ? "\u00A0"
                  : tokens.map((tok, tIdx) => (
                      <span
                        key={tIdx}
                        style={tok.colorVar ? { color: tok.colorVar } : undefined}
                      >
                        {tok.text}
                      </span>
                    ))}
              </div>
            );
          })}
        </code>
      </pre>
    </div>
  );
}

const ALERT_STYLES: Readonly<
  Record<
    AlertKind,
    {
      readonly label: string;
      readonly containerClass: string;
      readonly titleClass: string;
      readonly icon: typeof Info;
    }
  >
> = {
  NOTE: {
    label: "Note",
    containerClass: "border-l-2 border-zenshi-primary bg-[var(--zenshi-accent-soft)]",
    titleClass: "text-zenshi-primary",
    icon: Info,
  },
  TIP: {
    label: "Tip",
    containerClass: "border-l-2 border-zenshi-success bg-[var(--zenshi-success-soft)]",
    titleClass: "text-zenshi-success",
    icon: Lightbulb,
  },
  IMPORTANT: {
    label: "Important",
    containerClass: "border-l-2 border-zenshi-primary bg-[var(--zenshi-accent-soft)]",
    titleClass: "text-zenshi-primary",
    icon: AlertCircle,
  },
  WARNING: {
    label: "Warning",
    containerClass: "border-l-2 border-zenshi-warning bg-[var(--zenshi-warning-soft)]",
    titleClass: "text-zenshi-warning",
    icon: AlertTriangle,
  },
  CAUTION: {
    label: "Caution",
    containerClass: "border-l-2 border-zenshi-danger bg-[var(--zenshi-danger-soft)]",
    titleClass: "text-zenshi-danger",
    icon: ShieldAlert,
  },
};

function renderListNode(list: ListNode, ctx: InlineContext, keyPrefix: string): ReactNode {
  const ListTag = list.ordered ? "ol" : "ul";
  const listClass = list.ordered
    ? "my-1.5 list-decimal space-y-1 pl-5 text-xs leading-relaxed text-zenshi-fg-secondary"
    : "my-1.5 list-disc space-y-1 pl-5 text-xs leading-relaxed text-zenshi-fg-secondary";

  return (
    <ListTag
      key={keyPrefix}
      start={list.ordered && list.start !== 1 ? list.start : undefined}
      className={listClass}
    >
      {list.items.map((item, idx) => {
        const itemKey = `${keyPrefix}-${idx}`;
        const isTask = item.checked !== undefined;
        return (
          <li key={itemKey} className={isTask ? "list-none -ml-5 flex items-start gap-2" : undefined}>
            {isTask ? (
              <input
                type="checkbox"
                checked={item.checked}
                readOnly
                disabled
                aria-label={item.checked ? "Completed task" : "Incomplete task"}
                className="mt-1 h-3.5 w-3.5 shrink-0 accent-[var(--zenshi-primary)]"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <span className="max-w-[65ch]">{renderInline(item.content, ctx, itemKey)}</span>
              {item.children.map((child, cIdx) =>
                renderListNode(child, ctx, `${itemKey}-c${cIdx}`),
              )}
            </div>
          </li>
        );
      })}
    </ListTag>
  );
}

const HEADING_CLASSES: Readonly<Record<1 | 2 | 3 | 4 | 5 | 6, string>> = {
  1: "mt-4 mb-2 border-b border-zenshi-border pb-1.5 text-lg font-semibold tracking-tight text-zenshi-fg",
  2: "mt-3.5 mb-1.5 border-b border-zenshi-border pb-1 text-base font-semibold tracking-tight text-zenshi-fg",
  3: "mt-3 mb-1 text-sm font-semibold text-zenshi-fg",
  4: "mt-2.5 mb-1 text-xs font-semibold text-zenshi-fg",
  5: "mt-2 mb-1 text-xs font-medium text-zenshi-fg-secondary",
  6: "mt-2 mb-1 text-[11px] font-medium uppercase tracking-wide text-zenshi-muted",
};

function alignClass(align: TableAlign): string {
  if (align === "center") return "text-center";
  if (align === "right") return "text-right";
  return "text-left";
}

export function MarkdownBody({
  content,
  className = "",
  onOpenExternalUrl,
  onOpenWorkspaceFile,
}: MarkdownBodyProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  const inlineCtx: InlineContext = useMemo(
    () => ({ onOpenExternalUrl, onOpenWorkspaceFile }),
    [onOpenExternalUrl, onOpenWorkspaceFile],
  );

  return (
    <div className={`space-y-2 text-xs leading-relaxed text-zenshi-fg ${className}`.trim()}>
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;
        switch (block.type) {
          case "heading": {
            const Tag = `h${block.level}` as const;
            return (
              <Tag key={key} className={HEADING_CLASSES[block.level]}>
                {renderInline(block.text, inlineCtx, key)}
              </Tag>
            );
          }
          case "code":
            return <FencedCodeBlock key={key} language={block.language} code={block.code} />;
          case "hr":
            return <hr key={key} className="my-3 border-0 border-t border-zenshi-border" />;
          case "table":
            return (
              <div
                key={key}
                className="my-2 overflow-x-auto rounded-lg border border-zenshi-border"
              >
                <table className="w-full border-collapse text-xs">
                  <thead className="bg-zenshi-surface">
                    <tr>
                      {block.headers.map((header, hIdx) => (
                        <th
                          key={`${key}-h-${hIdx}`}
                          className={`border-b border-zenshi-border px-3 py-1.5 font-semibold text-zenshi-fg ${alignClass(block.alignments[hIdx] ?? "left")}`}
                        >
                          {renderInline(header, inlineCtx, `${key}-h-${hIdx}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr
                        key={`${key}-r-${rIdx}`}
                        className="border-b border-zenshi-border last:border-b-0 odd:bg-zenshi-card even:bg-[var(--zenshi-fill-subtle)]"
                      >
                        {row.map((cell, cIdx) => (
                          <td
                            key={`${key}-r-${rIdx}-c-${cIdx}`}
                            className={`px-3 py-1.5 text-zenshi-fg-secondary ${alignClass(block.alignments[cIdx] ?? "left")}`}
                          >
                            {renderInline(cell, inlineCtx, `${key}-r-${rIdx}-c-${cIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "alert": {
            const style = ALERT_STYLES[block.kind];
            const Icon = style.icon;
            return (
              <div
                key={key}
                role="note"
                data-alert-kind={block.kind}
                className={`my-2 rounded-md px-3 py-2 ${style.containerClass}`}
              >
                <div className={`mb-1 flex items-center gap-1.5 text-xs font-semibold ${style.titleClass}`}>
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{style.label}</span>
                </div>
                {block.body ? (
                  <MarkdownBody
                    content={block.body}
                    onOpenExternalUrl={onOpenExternalUrl}
                    onOpenWorkspaceFile={onOpenWorkspaceFile}
                  />
                ) : null}
              </div>
            );
          }
          case "blockquote":
            return (
              <blockquote
                key={key}
                className="my-2 border-l-2 border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)] py-1.5 pl-3 pr-2 text-zenshi-fg-secondary"
              >
                <MarkdownBody
                  content={block.body}
                  onOpenExternalUrl={onOpenExternalUrl}
                  onOpenWorkspaceFile={onOpenWorkspaceFile}
                />
              </blockquote>
            );
          case "list":
            return renderListNode(block.list, inlineCtx, key);
          case "paragraph":
            return (
              <p key={key} className="max-w-[65ch] whitespace-pre-wrap text-zenshi-fg-secondary">
                {renderInline(block.text, inlineCtx, key)}
              </p>
            );
        }
      })}
    </div>
  );
}
