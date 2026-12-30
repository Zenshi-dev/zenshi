import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Eraser,
  Plus,
  Square,
  Terminal,
  X,
  ZapOff,
} from "lucide-react";
import type {
  TerminalChunkEvent,
  TerminalSessionInfo,
} from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";

export interface TerminalsTabProps {
  readonly terminals: readonly TerminalSessionInfo[];
  readonly client: ZenshiDesktopClient;
  readonly activeCwd?: string;
  readonly onTerminalsChange?: (terminals: readonly TerminalSessionInfo[]) => void;
}

export type AnsiTone =
  | "default"
  | "muted"
  | "primary"
  | "success"
  | "warning"
  | "danger"
  | "code";

export interface AnsiSegment {
  readonly text: string;
  readonly tone: AnsiTone;
  readonly bold: boolean;
}

interface BufferedTerminalChunk {
  readonly id: number;
  readonly stream: TerminalChunkEvent["stream"];
  readonly data: string;
}

const MAX_CHUNKS_PER_TERMINAL = 1500;
const ANSI_ALL_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g;
const ANSI_SGR_RE = /\u001b\[([0-9;]*)m/g;

/**
 * Process bare `\r` carriage returns and `\x1b[2K` / `\x1b[K` line-clear sequences
 * so terminal progress bars and CLI spinners overwrite cleanly instead of piling up.
 */
export function normalizeCarriageReturns(input: string): string {
  if (!input.includes("\r") && !input.includes("\u001b[")) {
    return input;
  }
  const normalizedCrlf = input.replace(/\r\n/g, "\n");
  if (!normalizedCrlf.includes("\r") && !/\u001b\[[0-2]?K/.test(normalizedCrlf)) {
    return normalizedCrlf;
  }
  return normalizedCrlf
    .split("\n")
    .map((line) => {
      if (!line.includes("\r") && !/\u001b\[[0-2]?K/.test(line)) return line;
      let acc = "";
      let cursor = 0;
      let i = 0;
      while (i < line.length) {
        if (line[i] === "\r") {
          cursor = 0;
          i += 1;
          continue;
        }
        if (line[i] === "\u001b" && line[i + 1] === "[") {
          const eraseMatch = /^\u001b\[([0-2]?)K/.exec(line.slice(i));
          if (eraseMatch) {
            const mode = eraseMatch[1] || "0";
            if (mode === "2") {
              acc = "";
              cursor = 0;
            } else if (mode === "0") {
              acc = acc.slice(0, cursor);
            }
            i += eraseMatch[0].length;
            continue;
          }
          const csiMatch = /^\u001b\[[0-9;?]*[ -/]*[@-~]/.exec(line.slice(i));
          if (csiMatch) {
            acc = `${acc.slice(0, cursor)}${csiMatch[0]}${acc.slice(cursor)}`;
            cursor += csiMatch[0].length;
            i += csiMatch[0].length;
            continue;
          }
        }
        if (cursor >= acc.length) {
          acc += line[i];
        } else {
          acc = `${acc.slice(0, cursor)}${line[i]}${acc.slice(cursor + 1)}`;
        }
        cursor += 1;
        i += 1;
      }
      return acc;
    })
    .join("\n");
}

/**
 * Strip CSI and OSC ANSI escape codes cleanly from terminal output.
 */
export function stripAnsi(input: string): string {
  return normalizeCarriageReturns(input).replace(ANSI_ALL_RE, "");
}

function mapSgrToTone(code: number): AnsiTone | null {
  if (code === 30 || code === 90) return "muted";
  if (code === 31 || code === 91) return "danger";
  if (code === 32 || code === 92) return "success";
  if (code === 33 || code === 93) return "warning";
  if (code === 34 || code === 94) return "primary";
  if (code === 35 || code === 95 || code === 36 || code === 96) return "code";
  if (code === 37 || code === 97 || code === 39) return "default";
  return null;
}

function map256ColorToTone(idx: number): AnsiTone {
  if (idx === 0 || idx === 8 || idx >= 238) return "muted";
  if (idx === 1 || idx === 9 || idx === 196 || idx === 160) return "danger";
  if (idx === 2 || idx === 10 || idx === 34 || idx === 40 || idx === 46) return "success";
  if (idx === 3 || idx === 11 || idx === 208 || idx === 214 || idx === 220) return "warning";
  if (idx === 4 || idx === 12 || idx === 27 || idx === 33 || idx === 39 || idx === 75) {
    return "primary";
  }
  if (idx === 5 || idx === 6 || idx === 13 || idx === 14) return "code";
  return "default";
}

/**
 * Parse SGR ANSI color sequences into semantic token segments mapped strictly
 * onto `--zenshi-*` design tokens (zero hardcoded hex colors).
 */
export function parseAnsiSegments(input: string): readonly AnsiSegment[] {
  const crNormalized = normalizeCarriageReturns(input);
  // Strip non-SGR sequences first while retaining `\x1b[...m` for styling.
  const withoutOscAndMove = crNormalized.replace(
    /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-9;?]*[ -/]*[A-LN-Za-ln-z@`~])/g,
    "",
  );
  const segments: AnsiSegment[] = [];
  let tone: AnsiTone = "default";
  let bold = false;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  ANSI_SGR_RE.lastIndex = 0;

  while ((match = ANSI_SGR_RE.exec(withoutOscAndMove)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        text: withoutOscAndMove.slice(lastIndex, match.index),
        tone,
        bold,
      });
    }
    const rawParams = match[1] ?? "";
    const codes = rawParams
      .split(";")
      .filter((part) => part.length > 0)
      .map((part) => Number.parseInt(part, 10));

    if (codes.length === 0 || (codes.length === 1 && codes[0] === 0)) {
      tone = "default";
      bold = false;
    } else {
      for (let ci = 0; ci < codes.length; ci += 1) {
        const code = codes[ci]!;
        if (code === 0) {
          tone = "default";
          bold = false;
        } else if (code === 1) {
          bold = true;
        } else if (code === 22) {
          bold = false;
        } else if (code === 2) {
          tone = "muted";
        } else if (code === 38 || code === 48) {
          const mode = codes[ci + 1];
          if (mode === 5) {
            const colorIdx = codes[ci + 2];
            if (code === 38 && typeof colorIdx === "number") {
              tone = map256ColorToTone(colorIdx);
            }
            ci += 2;
          } else if (mode === 2) {
            const r = codes[ci + 2] ?? 0;
            const g = codes[ci + 3] ?? 0;
            const b = codes[ci + 4] ?? 0;
            if (code === 38) {
              if (r > 190 && g < 100 && b < 100) tone = "danger";
              else if (g > 170 && r < 120) tone = "success";
              else if (r > 190 && g > 140 && b < 90) tone = "warning";
              else if (b > 180 && r < 120) tone = "primary";
              else if (r < 120 && g < 120 && b < 120) tone = "muted";
              else tone = "default";
            }
            ci += 4;
          }
        } else {
          const nextTone = mapSgrToTone(code);
          if (nextTone) tone = nextTone;
        }
      }
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < withoutOscAndMove.length) {
    segments.push({
      text: withoutOscAndMove.slice(lastIndex),
      tone,
      bold,
    });
  }

  return segments;
}

function toneToCssColor(tone: AnsiTone, stream: TerminalChunkEvent["stream"]): string {
  if (stream === "stderr" && tone === "default") return "var(--zenshi-danger)";
  if (stream === "system" && tone === "default") return "var(--zenshi-muted)";
  switch (tone) {
    case "muted":
      return "var(--zenshi-muted)";
    case "primary":
      return "var(--zenshi-primary)";
    case "success":
      return "var(--zenshi-success)";
    case "warning":
      return "var(--zenshi-warning)";
    case "danger":
      return "var(--zenshi-danger)";
    case "code":
      return "var(--zenshi-code-fg)";
    case "default":
      return "var(--zenshi-fg)";
  }
}

export function TerminalsTab({
  terminals,
  client,
  activeCwd,
  onTerminalsChange,
}: TerminalsTabProps) {
  const { t } = useI18n();
  const [sessions, setSessions] = useState<readonly TerminalSessionInfo[]>(terminals);
  const [activeId, setActiveId] = useState<string | null>(terminals[0]?.id ?? null);
  const [buffers, setBuffers] = useState<Readonly<Record<string, readonly BufferedTerminalChunk[]>>>(
    {},
  );
  const [commandInput, setCommandInput] = useState("");
  const [history, setHistory] = useState<readonly string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [coloredAnsi, setColoredAnsi] = useState(true);
  const [confirmKillId, setConfirmKillId] = useState<string | null>(null);
  const [canvasFocused, setCanvasFocused] = useState(false);
  const chunkCounterRef = useRef(1);
  const hydratedIdsRef = useRef<Set<string>>(new Set());
  const outputEndRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSessions(terminals);
    setActiveId((prev) =>
      prev && terminals.some((t) => t.id === prev) ? prev : (terminals[0]?.id ?? null),
    );
    for (const term of terminals) {
      if (hydratedIdsRef.current.has(term.id)) continue;
      hydratedIdsRef.current.add(term.id);
      void client
        .invoke("terminal.getScrollback", { terminalId: term.id, maxChars: 32_000 })
        .then((res) => {
          if (!res.scrollback) return;
          const nextId = chunkCounterRef.current;
          chunkCounterRef.current += 1;
          setBuffers((prev) => {
            const existing = prev[term.id] ?? [];
            if (existing.length > 0) return prev;
            return {
              ...prev,
              [term.id]: [{ id: nextId, stream: "stdout", data: res.scrollback }],
            };
          });
        })
        .catch(() => undefined);
    }
  }, [terminals, client]);

  useEffect(() => {
    const unsubData = client.on("terminal:data", (chunk) => {
      const nextId = chunkCounterRef.current;
      chunkCounterRef.current += 1;
      setBuffers((prev) => {
        const current = prev[chunk.terminalId] ?? [];
        const appended = [
          ...current,
          { id: nextId, stream: chunk.stream, data: chunk.data },
        ];
        const trimmed =
          appended.length > MAX_CHUNKS_PER_TERMINAL
            ? appended.slice(appended.length - MAX_CHUNKS_PER_TERMINAL)
            : appended;
        return { ...prev, [chunk.terminalId]: trimmed };
      });
    });

    const unsubExit = client.on("terminal:exit", (ev) => {
      setSessions((prev) => {
        const next = prev.map((t) =>
          t.id === ev.terminalId
            ? {
                ...t,
                status: "exited" as const,
                ...(ev.exitCode !== null ? { exitCode: ev.exitCode } : {}),
              }
            : t,
        );
        onTerminalsChange?.(next);
        return next;
      });
    });

    return () => {
      unsubData();
      unsubExit();
    };
  }, [client, onTerminalsChange]);

  const activeSession = useMemo(() => {
    return sessions.find((s) => s.id === activeId) ?? sessions[0] ?? null;
  }, [sessions, activeId]);

  const activeChunks = useMemo(() => {
    if (!activeSession) return [];
    return buffers[activeSession.id] ?? [];
  }, [buffers, activeSession]);

  useEffect(() => {
    if (outputEndRef.current && typeof outputEndRef.current.scrollIntoView === "function") {
      outputEndRef.current.scrollIntoView({ block: "end" });
    }
  }, [activeSession?.id, activeChunks.length, commandInput]);

  useEffect(() => {
    if (!activeSession || typeof ResizeObserver === "undefined" || !viewportRef.current) return;
    const el = viewportRef.current;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 60 || rect.height < 60) return;
      const cols = Math.max(40, Math.floor((rect.width - 24) / 7.4));
      const rows = Math.max(10, Math.floor((rect.height - 24) / 18));
      void client
        .invoke("terminal.resize", { terminalId: activeSession.id, cols, rows })
        .catch(() => undefined);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeSession?.id, client]);

  const handleCreateTerminal = async (): Promise<void> => {
    const created = await client.invoke("terminal.create", {
      ...(activeCwd ? { cwd: activeCwd } : {}),
    });
    setSessions((prev) => {
      const next = [...prev, created];
      onTerminalsChange?.(next);
      return next;
    });
    setActiveId(created.id);
  };

  const handleKillTerminal = async (terminalId: string): Promise<void> => {
    await client.invoke("terminal.kill", { terminalId });
    setSessions((prev) => {
      const next = prev.filter((t) => t.id !== terminalId);
      onTerminalsChange?.(next);
      return next;
    });
    setBuffers((prev) => {
      const next = { ...prev };
      delete next[terminalId];
      return next;
    });
    setActiveId((prev) => {
      if (prev !== terminalId) return prev;
      const remaining = sessions.filter((s) => s.id !== terminalId);
      return remaining[0]?.id ?? null;
    });
  };

  const handleSendInterrupt = async (): Promise<void> => {
    if (!activeSession || activeSession.status !== "running") return;
    await client.invoke("terminal.write", { terminalId: activeSession.id, data: "\u0003" });
  };

  const handleClearBuffer = (): void => {
    if (!activeSession) return;
    setBuffers((prev) => ({ ...prev, [activeSession.id]: [] }));
  };

  const handleSubmitCommand = async (): Promise<void> => {
    if (!activeSession || activeSession.status !== "running") return;
    const text = commandInput;
    setCommandInput("");
    setHistoryIdx(-1);
    if (text.trim()) {
      setHistory((prev) => [text, ...prev.slice(0, 49)]);
    }
    await client.invoke("terminal.write", {
      terminalId: activeSession.id,
      data: `${text}\n`,
    });
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "ArrowUp") {
      if (history.length === 0) return;
      e.preventDefault();
      const nextIdx = Math.min(history.length - 1, historyIdx + 1);
      setHistoryIdx(nextIdx);
      setCommandInput(history[nextIdx] ?? "");
    } else if (e.key === "ArrowDown") {
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setCommandInput("");
        return;
      }
      e.preventDefault();
      const nextIdx = historyIdx - 1;
      setHistoryIdx(nextIdx);
      setCommandInput(history[nextIdx] ?? "");
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && !commandInput) {
      e.preventDefault();
      void handleSendInterrupt();
    }
  };

  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!activeSession || activeSession.status !== "running") return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
      const sel = typeof window !== "undefined" ? window.getSelection()?.toString() : "";
      if (sel && sel.length > 0) return;
      e.preventDefault();
      setCommandInput("");
      void handleSendInterrupt();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") {
      e.preventDefault();
      handleClearBuffer();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      void client.invoke("terminal.write", {
        terminalId: activeSession.id,
        data: `${commandInput}\t`,
      });
      setCommandInput("");
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      void handleSubmitCommand();
      return;
    }
    if (e.key === "Backspace") {
      e.preventDefault();
      setCommandInput((prev) => prev.slice(0, -1));
      return;
    }
    if (e.key === "ArrowUp") {
      if (history.length === 0) return;
      e.preventDefault();
      const nextIdx = Math.min(history.length - 1, historyIdx + 1);
      setHistoryIdx(nextIdx);
      setCommandInput(history[nextIdx] ?? "");
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setCommandInput("");
        return;
      }
      const nextIdx = historyIdx - 1;
      setHistoryIdx(nextIdx);
      setCommandInput(history[nextIdx] ?? "");
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      setCommandInput((prev) => `${prev}${e.key}`);
    }
  };

  const handleCanvasPaste = (e: React.ClipboardEvent<HTMLDivElement>): void => {
    if (!activeSession || activeSession.status !== "running") return;
    const text = e.clipboardData.getData("text");
    if (!text) return;
    e.preventDefault();
    if (text.includes("\n")) {
      void client.invoke("terminal.write", { terminalId: activeSession.id, data: text });
    } else {
      setCommandInput((prev) => `${prev}${text}`);
    }
  };

  return (
    <div
      className="flex h-full flex-col overflow-hidden text-zenshi-fg"
      data-testid="aux-terminals-tab"
    >
      {/* Multi-Tab Strip */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-zenshi-border px-2 py-1.5">
        {sessions.map((session) => {
          const isSelected = activeSession?.id === session.id;
          return (
            <div
              key={session.id}
              className={`flex shrink-0 items-center rounded border transition-colors duration-150 motion-reduce:transition-none ${
                isSelected
                  ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)]"
                  : "border-transparent bg-transparent hover:bg-[var(--zenshi-hover)]"
              }`}
            >
              <button
                type="button"
                onClick={() => setActiveId(session.id)}
                className="flex items-center gap-1.5 px-2 py-1 text-xs focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
              >
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{
                    backgroundColor:
                      session.status === "running"
                        ? "var(--zenshi-success)"
                        : "var(--zenshi-muted)",
                  }}
                />
                <span className="max-w-28 truncate font-mono text-[11px] text-zenshi-fg">
                  {session.title}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleKillTerminal(session.id);
                }}
                className="inline-flex h-7 w-7 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                aria-label={`Kill ${session.title}`}
                title={`Kill ${session.title}`}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => {
            void handleCreateTerminal();
          }}
          className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] font-medium text-zenshi-fg-secondary transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
          title="New terminal session"
        >
          <Plus className="h-3 w-3" />
          <span>{t("terminals.new")}</span>
        </button>
      </div>

      {/* Active Terminal Controls */}
      {activeSession ? (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-zenshi-border px-3 py-1.5 text-[11px] text-zenshi-muted">
            <div className="min-w-0 truncate font-mono" title={activeSession.cwd}>
              {activeSession.shell} · {activeSession.cwd}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setColoredAnsi((prev) => !prev)}
                className="inline-flex h-7 items-center rounded border border-zenshi-border px-2 font-mono text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                title="Toggle ANSI color rendering"
              >
                {coloredAnsi ? "ANSI" : t("terminals.plainText")}
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleSendInterrupt();
                }}
                disabled={activeSession.status !== "running"}
                className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 font-mono text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                title="Send Ctrl+C interrupt"
              >
                <ZapOff className="h-3 w-3" />
                <span>Ctrl+C</span>
              </button>
              <button
                type="button"
                onClick={handleClearBuffer}
                className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                title={t("terminals.clear")}
              >
                <Eraser className="h-3 w-3" />
                <span>{t("terminals.clear")}</span>
              </button>
              {confirmKillId === activeSession.id ? (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmKillId(null);
                    void handleKillTerminal(activeSession.id);
                  }}
                  onBlur={() => setConfirmKillId(null)}
                  className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-danger bg-[var(--zenshi-danger-soft)] px-2 text-[11px] font-medium text-zenshi-danger"
                >
                  <span>{t("common.confirm")}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (activeSession.status === "running") {
                      setConfirmKillId(activeSession.id);
                    } else {
                      void handleKillTerminal(activeSession.id);
                    }
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-danger-soft)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  style={{ color: "var(--zenshi-danger)" }}
                  title={t("terminals.kill")}
                >
                  <Square className="h-3 w-3" />
                  <span>{t("terminals.kill")}</span>
                </button>
              )}
            </div>
          </div>

          {/* Direct Keyboard-Interactive Terminal Viewport */}
          <div
            ref={viewportRef}
            tabIndex={0}
            role="region"
            aria-label={`Interactive terminal ${activeSession.title}`}
            onFocus={() => setCanvasFocused(true)}
            onBlur={() => setCanvasFocused(false)}
            onKeyDown={handleCanvasKeyDown}
            onPaste={handleCanvasPaste}
            className="min-h-0 flex-1 cursor-text overflow-auto bg-[var(--zenshi-viewport)] p-3 font-mono text-xs leading-relaxed outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
          >
            {activeChunks.map((chunk) => {
              if (!coloredAnsi) {
                return (
                  <span
                    key={chunk.id}
                    className="whitespace-pre-wrap break-all"
                    style={{ color: toneToCssColor("default", chunk.stream) }}
                  >
                    {stripAnsi(chunk.data)}
                  </span>
                );
              }
              const segments = parseAnsiSegments(chunk.data);
              return (
                <span key={chunk.id} className="whitespace-pre-wrap break-all">
                  {segments.map((seg, idx) => (
                    <span
                      key={idx}
                      className={seg.bold ? "font-semibold" : undefined}
                      style={{ color: toneToCssColor(seg.tone, chunk.stream) }}
                    >
                      {seg.text}
                    </span>
                  ))}
                </span>
              );
            })}
            {activeSession.status === "running" && (canvasFocused || commandInput.length > 0) ? (
              <div className="mt-1 flex items-center whitespace-pre-wrap break-all text-zenshi-fg">
                <span>{commandInput}</span>
                <span
                  aria-hidden="true"
                  className="ml-0.5 inline-block h-3.5 w-1.5 align-middle"
                  style={{
                    backgroundColor: canvasFocused
                      ? "var(--zenshi-primary)"
                      : "var(--zenshi-border-strong)",
                  }}
                />
              </div>
            ) : null}
            <div ref={outputEndRef} />
          </div>

          {/* Interactive Command Input Prompt */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmitCommand();
            }}
            className="flex items-center gap-2 border-t border-zenshi-border bg-zenshi-surface px-3 py-2"
          >
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zenshi-primary" />
            <input
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              onKeyDown={handleInputKeyDown}
              disabled={activeSession.status !== "running"}
              aria-label={t("terminals.inputPlaceholder")}
              placeholder={
                activeSession.status === "running"
                  ? t("terminals.inputPlaceholder")
                  : t("terminals.exited", { code: activeSession.exitCode ?? 0 })
              }
              className="h-7 flex-1 bg-transparent font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
            />
            <button
              type="submit"
              disabled={activeSession.status !== "running"}
              className="rounded border border-zenshi-border px-2 py-1 font-mono text-[11px] text-zenshi-fg-secondary transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
            >
              {t("terminals.run")}
            </button>
          </form>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center px-4 text-center text-zenshi-muted">
          <Terminal className="h-5 w-5" />
          <p className="mt-2 text-xs">{t("terminals.empty")}</p>
          <button
            type="button"
            onClick={() => {
              void handleCreateTerminal();
            }}
            className="mt-3 inline-flex items-center gap-1 rounded border border-zenshi-border px-3 py-1.5 text-xs font-medium text-zenshi-fg transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("terminals.newTerminal")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
