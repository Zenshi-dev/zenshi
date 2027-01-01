import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  ArrowUp,
  AtSign,
  BookOpen,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  Info,
  Languages,
  Loader2,
  Lock,
  MessageSquare,
  Monitor,
  Paperclip,
  Pin,
  PinOff,
  Plug,
  Plus,
  Search,
  Send,
  Settings2,
  Shield,
  ShieldCheck,
  Slash,
  Sparkles,
  Square,
  Star,
  Terminal,
  Undo2,
  Wand2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  inferDesktopModelContextWindow,
  type ContextBreakdownSnapshot,
  ContextMentionCandidate,
  ConversationAttachment,
  ConversationWidthPreset,
  ExecutionPolicyMode,
  MascotCompanionStyle,
  ModelEndpointConfig,
  type PluginMascotContract,
  type PluginUiSlotContract,
  type DesktopRpcMap,
  ProjectWorkspace,
  QueuedTurnItem,
  ReasoningEffort,
  RouteTraceRecord,
  RoutingGroupConfig,
  SessionCompactionStatus,
  SessionSummary,
  SlashCommandItem,
  TerminalSessionInfo,
  VoiceTranscriptionResult,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { formatEndpointWithProvider } from "../../lib/model-grouping.js";
import type { PeerTarget } from "../../lib/peer-messages.js";
import { ModelBrandIcon } from "../common/ModelBrandIcon.js";
import { PeriodicModelConsole, type ModelPickerViewMode } from "./PeriodicModelConsole.js";
import {
  describeRouteSwitch,
  formatCompactionDoneLabel,
  getCompactionBlockReason,
  QuotaVialPopover,
} from "./QuotaVialPopover.js";
export { formatCompactionDoneLabel, getCompactionBlockReason };
import { VoiceBarsGlyph, VoiceMicGlyph } from "./VoiceGlyphs.js";
import { VoiceStage } from "./VoiceStage.js";
import { ComposerMascotRig } from "../mascot/ComposerMascotRig.js";

// ---------------------------------------------------------------------------
// Pure Exported Composer Logic (Tested Directly in test/chat-composer.test.ts)
// ---------------------------------------------------------------------------

export const DEFAULT_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { name: "/goal", description: "Relentless autonomous loop with quality gates & verification judge", category: "workflow", usage: "/goal <objective|status|pause|clear|gate add <cmd>>" },
  { name: "/subgoal", description: "Add or manage acceptance criteria on the active /goal", category: "workflow", usage: "/subgoal <criterion|remove N|clear>" },
  { name: "/moa", description: "Parallel multi-model Mixture-of-Agents advisory consultation", category: "workflow", usage: "/moa <question or task>" },
  { name: "/boost", description: "Alias for /moa multi-perspective deep architectural synthesis", category: "workflow", usage: "/boost <task>" },
  { name: "/review", description: "Independent read-only audit of current workspace git diff", category: "workflow", usage: "/review [focus]" },
  { name: "/grill-me", description: "Interactive specification interview before coding", category: "workflow", usage: "/grill-me <topic>" },
  { name: "/swarm", description: "Coordinate multi-agent workers over shared board", category: "workflow", usage: "/swarm <goal>" },
  { name: "/ui-craft", description: "Generate token-verified, anti-slop checked UI", category: "skill", usage: "/ui-craft <view>" },
  { name: "/plan", description: "Create a read-only dependency-ordered implementation plan", category: "workflow", usage: "/plan <feature>" },
  { name: "/workflow", description: "Run a staged multi-step orchestration script", category: "workflow", usage: "/workflow <script>" },
  { name: "/btw", description: "Ask an ephemeral side-question without mutating conversation history", category: "session", usage: "/btw <question>" },
  { name: "/rollback", description: "Restore pre-edit file checkpoints while preserving manual edits", category: "session", usage: "/rollback [N|--all]" },
  { name: "/undo", description: "Rewind N turns and restore modified workspace files", category: "session", usage: "/undo [N]" },
  { name: "/init", description: "Scan repository manifests and synthesize or update AGENTS.md", category: "skill", usage: "/init [notes]" },
  { name: "/refine", description: "Distill session fixes into MEMORY.md and reusable SKILL.md", category: "skill", usage: "/refine [focus]" },
  { name: "/loop", description: "Run a recurring proactive check when the session is idle", category: "workflow", usage: "/loop <interval> <prompt>" },
  { name: "/verify", description: "Toggle automatic verify-on-stop check after code edits", category: "system", usage: "/verify [on|off]" },
  { name: "/browser", description: "Open built-in visual browser pane and optionally navigate", category: "system", usage: "/browser [url]" },
  { name: "/lang", description: "Switch interface language between Chinese and English", category: "system", usage: "/lang [zh|en]" },
  { name: "/theme", description: "Switch Light, Dark, or System desktop palette", category: "system", usage: "/theme [light|dark|system]" },
  { name: "/plugin", description: "Inspect, enable, or install local plugins", category: "system", usage: "/plugin [list|install]" },
  { name: "/ui", description: "Generate interactive token-synced HTML widget or artifact", category: "skill", usage: "/ui <widget>" },
  { name: "/layout", description: "Toggle workbench panes and layout density", category: "system", usage: "/layout [aux|sidebar]" },
  { name: "/learn", description: "Propose a workspace memory entry from this session", category: "skill", usage: "/learn <insight>" },
  { name: "/memory", description: "Review or curate project memory rules with confirmation", category: "skill", usage: "/memory [list|review]" },
  { name: "/compact", description: "Summarize older turns while keeping the prefix cache stable", category: "session", usage: "/compact [focus]" },
  { name: "/context", description: "Inspect current context window usage and KV cache prefix hash", category: "session", usage: "/context" },
  { name: "/mcp", description: "Inspect connected MCP servers, tools, and resources", category: "system", usage: "/mcp" },
  { name: "/hooks", description: "Inspect configured PreToolUse/PostToolUse/Compact lifecycle hooks", category: "system", usage: "/hooks" },
  { name: "/doctor", description: "Run local environment, runtime, and configuration diagnostics", category: "system", usage: "/doctor" },
  { name: "/fork", description: "Fork the conversation tree from the active or selected turn", category: "session", usage: "/fork [entryId]" },
  { name: "/tree", description: "Inspect branches and switch leaf nodes in this session", category: "session", usage: "/tree" },
  { name: "/reload", description: "Reload skills, plugins, and workspace configuration", category: "system", usage: "/reload" },
];

export const SLASH_DESCRIPTIONS_ZH: Readonly<Record<string, string>> = {
  "/goal": "带质量门与验收判定的自治闭环执行",
  "/subgoal": "管理当前 /goal 的验收标准",
  "/moa": "多模型 Mixture-of-Agents 并行会诊",
  "/boost": "多视角深度架构综合分析",
  "/review": "只读审查当前工作区 Git 更改",
  "/grill-me": "编码前进行交互式需求对齐访谈",
  "/swarm": "通过共享看板与独立 Worktree 协调多智能体 Swarm",
  "/ui-craft": "生成经 Token 校验的界面组件",
  "/plan": "生成按依赖排序的只读实施计划",
  "/workflow": "运行分阶段多步编排脚本",
  "/btw": "发起不写入主对话历史的支线提问",
  "/rollback": "恢复编辑前的文件检查点",
  "/undo": "回退 N 轮并还原已修改的工作区文件",
  "/init": "扫描仓库清单并生成或更新 AGENTS.md",
  "/refine": "将本次经验提炼至 MEMORY.md 与可复用 Skill",
  "/loop": "会话空闲时运行周期性检查",
  "/verify": "切换编辑停止后的自动验证检查",
  "/browser": "打开内置浏览器面板并跳转 URL",
  "/lang": "切换界面语言",
  "/theme": "切换浅色、深色或跟随系统主题",
  "/plugin": "查看、启用或安装插件",
  "/ui": "生成交互式 HTML 组件产物",
  "/layout": "切换侧边栏与辅助面板布局",
  "/learn": "从当前对话提议一条工作区记忆",
  "/memory": "查看或整理项目记忆规则",
  "/compact": "压缩较早的对话轮次以释放上下文窗口",
  "/context": "查看当前上下文窗口占用与缓存前缀指纹",
  "/mcp": "查看已连接的 MCP 服务、工具与资源",
  "/hooks": "查看已配置的生命周期钩子",
  "/doctor": "运行本地环境、运行时与配置诊断",
  "/fork": "从指定轮次创建 Fork 对话分支",
  "/tree": "查看当前会话的分支树并切换节点",
  "/reload": "重新加载 Skill、插件与工作区配置",
};

export interface TokenTriggerMatch {
  readonly trigger: "/" | "@";
  readonly query: string;
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface ParsedContextMention {
  readonly raw: string;
  readonly value: string;
  readonly kind: ContextMentionCandidate["kind"];
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface ThreadDraftRecord {
  readonly text: string;
  readonly attachments: readonly ConversationAttachment[];
  readonly scrollTop: number;
  readonly updatedAt: number;
  readonly version?: number;
}

export type ThreadDraftMap = Readonly<Record<string, ThreadDraftRecord>>;

export type MidTurnMode = "steer" | "followUp";
export type ComposerSubmissionAction = "noop" | "prompt" | "steer" | "followUp";

const EMPTY_DRAFT: ThreadDraftRecord = Object.freeze({
  text: "",
  attachments: [],
  scrollTop: 0,
  updatedAt: 0,
  version: 0,
});

/**
 * Detect an active `/` slash command token at the current caret index.
 * Triggers only at the beginning of input or immediately after whitespace.
 */
export function detectSlashQuery(
  text: string,
  caretPosition: number,
): TokenTriggerMatch | null {
  const clamped = Math.max(0, Math.min(caretPosition, text.length));
  const prefix = text.slice(0, clamped);
  const match = /(^|\s)\/([^\s/]*)$/.exec(prefix);
  if (!match) return null;
  const leadingSpace = match[1]?.length ?? 0;
  const startIndex = match.index + leadingSpace;
  return {
    trigger: "/",
    query: match[2] ?? "",
    startIndex,
    endIndex: clamped,
  };
}

/**
 * Filter slash commands by prefix or substring across name, description, and category.
 * Exact prefix matches on command name are ranked ahead of description substring matches.
 */
export function filterSlashCommands(
  commands: readonly SlashCommandItem[],
  query: string,
): readonly SlashCommandItem[] {
  const normalized = query.trim().replace(/^\/+/, "").toLowerCase();
  if (!normalized) return commands;

  const exactMatches: SlashCommandItem[] = [];
  const prefixMatches: SlashCommandItem[] = [];
  const otherMatches: SlashCommandItem[] = [];

  for (const cmd of commands) {
    const bareName = cmd.name.replace(/^\/+/, "").toLowerCase();
    if (bareName === normalized) {
      exactMatches.push(cmd);
    } else if (bareName.startsWith(normalized)) {
      prefixMatches.push(cmd);
    } else if (
      bareName.includes(normalized) ||
      cmd.description.toLowerCase().includes(normalized) ||
      cmd.category.toLowerCase().includes(normalized)
    ) {
      otherMatches.push(cmd);
    }
  }

  return [...exactMatches, ...prefixMatches, ...otherMatches];
}

/**
 * Detect an active `@` context mention token at the current caret index.
 */
export function detectMentionQuery(
  text: string,
  caretPosition: number,
): TokenTriggerMatch | null {
  const clamped = Math.max(0, Math.min(caretPosition, text.length));
  const prefix = text.slice(0, clamped);
  const match = /(^|\s)@([^\s@]*)$/.exec(prefix);
  if (!match) return null;
  const leadingSpace = match[1]?.length ?? 0;
  const startIndex = match.index + leadingSpace;
  return {
    trigger: "@",
    query: match[2] ?? "",
    startIndex,
    endIndex: clamped,
  };
}

/**
 * Classify an `@...` context mention value into its canonical category.
 */
export function classifyMentionKind(value: string): ContextMentionCandidate["kind"] {
  const bare = value.startsWith("@") ? value.slice(1) : value;
  if (bare.startsWith("terminal:")) return "terminal";
  if (bare.startsWith("conversation:") || bare.startsWith("thread:")) return "conversation";
  if (bare.startsWith("rule:")) return "rule";
  if (bare.startsWith("mcp:")) return "mcp-tool";
  if (bare.endsWith("/")) return "folder";
  return "file";
}

const MENTION_TRAILING_PUNCT_RE = /[,;!?，。；：！？、》」』】）”’]$/;

function stripMentionTrailingPunctuation(raw: string): string {
  let out = raw;
  while (out.length > 1) {
    if (MENTION_TRAILING_PUNCT_RE.test(out)) {
      out = out.slice(0, -1);
      continue;
    }
    if (out.endsWith(")")) {
      const openCount = (out.match(/\(/g) ?? []).length;
      const closeCount = (out.match(/\)/g) ?? []).length;
      if (closeCount > openCount) {
        out = out.slice(0, -1);
        continue;
      }
    }
    if (out.endsWith("]")) {
      const openCount = (out.match(/\[/g) ?? []).length;
      const closeCount = (out.match(/\]/g) ?? []).length;
      if (closeCount > openCount) {
        out = out.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return out;
}

/**
 * Extract all `@` context mentions from a composer prompt while ignoring email addresses.
 * Preserves CJK paths, `(group)` / `[param]` route segments, `+page.svelte`, and
 * extensionless filenames while stripping unambiguous trailing punctuation.
 */
export function extractContextMentions(text: string): readonly ParsedContextMention[] {
  const mentions: ParsedContextMention[] = [];
  const mentionRe = /(^|\s)(@[^\s@]+)/g;
  let match: RegExpExecArray | null;

  while ((match = mentionRe.exec(text)) !== null) {
    const leadingLen = match[1]?.length ?? 0;
    const raw = stripMentionTrailingPunctuation(match[2]!);
    if (raw.length <= 1) continue;
    const startIndex = match.index + leadingLen;
    mentions.push({
      raw,
      value: raw.slice(1),
      kind: classifyMentionKind(raw),
      startIndex,
      endIndex: startIndex + raw.length,
    });
  }
  return mentions;
}

/**
 * Replace an active `/` or `@` token match with the chosen completion plus a trailing space.
 */
export function applyTokenReplacement(
  text: string,
  match: TokenTriggerMatch,
  replacement: string,
): { readonly text: string; readonly caretPosition: number } {
  const before = text.slice(0, match.startIndex);
  const after = text.slice(match.endIndex);
  const needsSpace = after.length === 0 || !after.startsWith(" ");
  const inserted = needsSpace ? `${replacement} ` : replacement;
  return {
    text: `${before}${inserted}${after}`,
    caretPosition: before.length + inserted.length,
  };
}

// Per-Thread Draft & Scroll Position Preservation Store

export function createThreadDraftMap(): ThreadDraftMap {
  return {};
}

export function getThreadDraft(
  map: ThreadDraftMap,
  sessionId: string | null,
): ThreadDraftRecord {
  if (!sessionId) return EMPTY_DRAFT;
  return map[sessionId] ?? EMPTY_DRAFT;
}

export function updateThreadDraft(
  map: ThreadDraftMap,
  sessionId: string,
  text: string,
  attachments?: readonly ConversationAttachment[],
  editorVersion = 0,
): ThreadDraftMap {
  const existing = map[sessionId] ?? EMPTY_DRAFT;
  return {
    ...map,
    [sessionId]: {
      ...existing,
      text,
      attachments: attachments ?? existing.attachments,
      updatedAt: Date.now(),
      // A single debounced commit may include many editor revisions.
      version: Math.max((existing.version ?? 0) + 1, editorVersion),
    },
  };
}

export function updateThreadScroll(
  map: ThreadDraftMap,
  sessionId: string,
  scrollTop: number,
): ThreadDraftMap {
  const existing = map[sessionId] ?? EMPTY_DRAFT;
  return {
    ...map,
    [sessionId]: {
      ...existing,
      scrollTop: Math.max(0, scrollTop),
    },
  };
}

export function clearThreadDraftText(
  map: ThreadDraftMap,
  sessionId: string,
  editorVersion = 0,
): ThreadDraftMap {
  return updateThreadDraft(map, sessionId, "", [], editorVersion);
}

/**
 * Restore a previously cleared draft only if the thread draft is still at
 * `expectedVersion` and currently empty. Never overwrites a newer draft or
 * attachment the user added while a send request was in flight.
 */
export function restoreThreadDraftIfUnchanged(
  map: ThreadDraftMap,
  sessionId: string,
  expectedVersion: number,
  text: string,
  attachments: readonly ConversationAttachment[],
): ThreadDraftMap {
  const existing = map[sessionId] ?? EMPTY_DRAFT;
  const currentVersion = existing.version ?? 0;
  const isCurrentlyEmpty =
    existing.text.trim().length === 0 && existing.attachments.length === 0;
  if (currentVersion !== expectedVersion || !isCurrentlyEmpty) {
    return map;
  }
  return {
    ...map,
    [sessionId]: {
      ...existing,
      text,
      attachments,
      updatedAt: Date.now(),
      version: currentVersion + 1,
    },
  };
}

export function getDraftSessionIds(map: ThreadDraftMap): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [id, rec] of Object.entries(map)) {
    if (rec.text.trim().length > 0 || rec.attachments.length > 0) {
      ids.add(id);
    }
  }
  return ids;
}

// Mid-Turn Steering vs Queue Logic

export function draftHoldReason(waiting: boolean, peerTurn: boolean, isZh: boolean): string | null {
  if (waiting) return isZh
    ? "请先处理待确认项或停止当前任务。草稿已保留。"
    : "Respond to the pending request or stop this turn. Your draft is saved.";
  if (peerTurn) return isZh
    ? "正在处理其他会话的消息，请稍后发送。草稿已保留。"
    : "A conversation message is being processed. Send your draft when it finishes.";
  return null;
}

export function resolveSubmissionAction(input: {
  readonly isStreaming: boolean;
  readonly mascotStyle?: MascotCompanionStyle;
  readonly smoothCaret?: boolean;
  readonly reducedMotion?: boolean;
  readonly isThinking?: boolean;
  readonly hasError?: boolean;
  readonly hasPendingApproval?: boolean;
  readonly activeToolName?: string;
  readonly activeGoalRunning?: boolean;
  readonly swarmWorkerCount?: number;
  readonly latestRouteTrace?: RouteTraceRecord | null;
  readonly liveStreamSpeed?: { readonly ttftMs?: number; readonly tps?: number } | null;
  readonly midTurnMode: MidTurnMode;
  readonly text: string;
  readonly attachmentsCount: number;
}): ComposerSubmissionAction {
  const hasPayload = input.text.trim().length > 0 || input.attachmentsCount > 0;
  if (!hasPayload) return "noop";
  if (!input.isStreaming) return "prompt";
  return input.midTurnMode;
}

// ---------------------------------------------------------------------------
// Issue #107: IME Composition Enter Guard
// ---------------------------------------------------------------------------

export const IME_COMPOSITION_END_GUARD_MS = 80;

export function isImeCompositionEnterGuardActive(input: {
  readonly isComposingEvent?: boolean;
  readonly keyCode?: number;
  readonly isComposingRefValue: boolean;
  readonly lastCompositionEndAt: number;
  readonly now: number;
  readonly guardWindowMs?: number;
}): boolean {
  if (input.isComposingEvent) return true;
  if (input.keyCode === 229) return true;
  if (input.isComposingRefValue) return true;
  const windowMs = input.guardWindowMs ?? IME_COMPOSITION_END_GUARD_MS;
  if (input.lastCompositionEndAt > 0 && input.now - input.lastCompositionEndAt < windowMs) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Issues #110 / #111 / #112: Unified Draft Version, Safe Undo & Directive Apply
// ---------------------------------------------------------------------------

export interface PluginDraftUndoEntry {
  readonly previousText: string;
  readonly appliedText: string;
  readonly version: number;
}

export function getSessionDraftVersion(
  versions: Readonly<Record<string, number>>,
  sessionKey: string,
): number {
  return versions[sessionKey] ?? 0;
}

export function bumpSessionDraftVersion(
  versions: Record<string, number>,
  sessionKey: string,
): number {
  const next = (versions[sessionKey] ?? 0) + 1;
  versions[sessionKey] = next;
  return next;
}

export function syncSessionExternalDraftVersion(
  versions: Record<string, number>,
  sessionKey: string,
  externalVersion: number,
): number {
  const current = versions[sessionKey] ?? 0;
  const next = Math.max(current, externalVersion);
  versions[sessionKey] = next;
  return next;
}

export function pushPluginDraftUndo(
  stacks: Record<string, PluginDraftUndoEntry[]>,
  sessionKey: string,
  entry: PluginDraftUndoEntry,
  maxEntries = 20,
): void {
  let stack = stacks[sessionKey];
  if (!stack) {
    stack = [];
    stacks[sessionKey] = stack;
  }
  stack.push(entry);
  if (stack.length > maxEntries) stack.shift();
}

export function clearPluginDraftUndoForSession(
  stacks: Record<string, PluginDraftUndoEntry[]>,
  sessionKey: string,
): void {
  delete stacks[sessionKey];
}

export function popPluginDraftUndoIfSafe(
  stacks: Record<string, PluginDraftUndoEntry[]>,
  sessionKey: string,
  currentText: string,
): {
  readonly applied: boolean;
  readonly reason?: "empty" | "draft_modified";
  readonly restoredText?: string;
  readonly remaining: number;
} {
  const stack = stacks[sessionKey];
  if (!stack || stack.length === 0) {
    return { applied: false, reason: "empty", remaining: 0 };
  }
  const top = stack[stack.length - 1]!;
  if (currentText !== top.appliedText) {
    return {
      applied: false,
      reason: "draft_modified",
      remaining: stack.length,
    };
  }
  stack.pop();
  return {
    applied: true,
    restoredText: top.previousText,
    remaining: stack.length,
  };
}

export interface ComposerLiveDraftSnapshot {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectedText: string;
  readonly sessionId?: string;
  readonly version: number;
}

export interface ComposerDraftDirectiveInput {
  readonly action:
    | "insert"
    | "replaceSelection"
    | "replaceAll"
    | "setCursor"
    | "openPanel"
    | "closePanel"
    | "noop";
  readonly text?: string;
  readonly cursor?: number;
  readonly expectedSessionId?: string;
  readonly expectedVersion?: number;
}

export interface ComposerDraftDirectiveOutcome {
  readonly applied: boolean;
  readonly reason?:
    | "noop"
    | "session_mismatch"
    | "stale_version"
    | "no_selection"
    | "invalid_payload";
  readonly nextText: string;
  readonly nextSelectionStart: number;
  readonly nextSelectionEnd: number;
}

export function normalizeDraftSelection(
  textLength: number,
  rawStart?: number | null,
  rawEnd?: number | null,
): { readonly selectionStart: number; readonly selectionEnd: number } {
  const safeLen = Math.max(0, textLength);
  const start =
    typeof rawStart === "number" && Number.isFinite(rawStart)
      ? Math.max(0, Math.min(safeLen, Math.floor(rawStart)))
      : safeLen;
  const end =
    typeof rawEnd === "number" && Number.isFinite(rawEnd)
      ? Math.max(start, Math.min(safeLen, Math.floor(rawEnd)))
      : start;
  return { selectionStart: start, selectionEnd: end };
}

export function applyComposerDraftDirective(
  snapshot: ComposerLiveDraftSnapshot,
  directive: ComposerDraftDirectiveInput,
): ComposerDraftDirectiveOutcome {
  const { text, selectionStart, selectionEnd } = snapshot;
  const normalized = normalizeDraftSelection(text.length, selectionStart, selectionEnd);

  if (
    directive.action === "noop" ||
    directive.action === "openPanel" ||
    directive.action === "closePanel"
  ) {
    return {
      applied: false,
      reason: "noop",
      nextText: text,
      nextSelectionStart: normalized.selectionStart,
      nextSelectionEnd: normalized.selectionEnd,
    };
  }

  if (
    directive.expectedSessionId !== undefined &&
    directive.expectedSessionId !== (snapshot.sessionId ?? undefined)
  ) {
    return {
      applied: false,
      reason: "session_mismatch",
      nextText: text,
      nextSelectionStart: normalized.selectionStart,
      nextSelectionEnd: normalized.selectionEnd,
    };
  }

  if (
    directive.expectedVersion !== undefined &&
    directive.expectedVersion !== snapshot.version
  ) {
    return {
      applied: false,
      reason: "stale_version",
      nextText: text,
      nextSelectionStart: normalized.selectionStart,
      nextSelectionEnd: normalized.selectionEnd,
    };
  }

  if (directive.action === "setCursor") {
    const pos = Math.max(0, Math.min(text.length, directive.cursor ?? normalized.selectionEnd));
    return {
      applied: true,
      nextText: text,
      nextSelectionStart: pos,
      nextSelectionEnd: pos,
    };
  }

  if (typeof directive.text !== "string") {
    return {
      applied: false,
      reason: "invalid_payload",
      nextText: text,
      nextSelectionStart: normalized.selectionStart,
      nextSelectionEnd: normalized.selectionEnd,
    };
  }

  const inserted = directive.text;
  if (directive.action === "replaceAll") {
    const pos = Math.max(0, Math.min(inserted.length, directive.cursor ?? inserted.length));
    return {
      applied: true,
      nextText: inserted,
      nextSelectionStart: pos,
      nextSelectionEnd: pos,
    };
  }

  if (directive.action === "replaceSelection") {
    if (normalized.selectionStart >= normalized.selectionEnd) {
      return {
        applied: false,
        reason: "no_selection",
        nextText: text,
        nextSelectionStart: normalized.selectionStart,
        nextSelectionEnd: normalized.selectionEnd,
      };
    }
    const nextText = `${text.slice(0, normalized.selectionStart)}${inserted}${text.slice(normalized.selectionEnd)}`;
    const pos = Math.max(
      0,
      Math.min(nextText.length, directive.cursor ?? normalized.selectionStart + inserted.length),
    );
    return {
      applied: true,
      nextText,
      nextSelectionStart: pos,
      nextSelectionEnd: pos,
    };
  }

  const nextText = `${text.slice(0, normalized.selectionEnd)}${inserted}${text.slice(normalized.selectionEnd)}`;
  const pos = Math.max(
    0,
    Math.min(nextText.length, directive.cursor ?? normalized.selectionEnd + inserted.length),
  );
  return {
    applied: true,
    nextText,
    nextSelectionStart: pos,
    nextSelectionEnd: pos,
  };
}

// ---------------------------------------------------------------------------
// Issue #114: Pinned Action Menu Visibility & Settings Association
// ---------------------------------------------------------------------------

export function isComposerActionHiddenInMenu(input: {
  readonly action: {
    readonly id: string;
    readonly hideMenuWhenPinned?: boolean;
  };
  readonly isPinned: boolean;
  readonly hideMenuOverrides: Readonly<Record<string, boolean>>;
}): boolean {
  if (!input.isPinned) return false;
  if (input.action.id in input.hideMenuOverrides) {
    return Boolean(input.hideMenuOverrides[input.action.id]);
  }
  return Boolean(input.action.hideMenuWhenPinned);
}

export function resolveAssociatedSettingsAction<
  T extends {
    readonly id: string;
    readonly pluginId: string;
    readonly label: string;
    readonly settingsActionId?: string;
  },
>(target: T, allActions: readonly T[]): T | null {
  const settingsId = target.settingsActionId?.trim();
  if (settingsId) {
    return allActions.find(
      (a) =>
        a.pluginId === target.pluginId &&
        a.id !== target.id &&
        (a.id === settingsId || a.id === `${target.pluginId}:${settingsId}`),
    ) ?? null;
  }
  const fallback = allActions.find(
    (a) =>
      a.id !== target.id &&
      a.pluginId === target.pluginId &&
      /\bsettings\b|设置/i.test(`${a.id} ${a.label}`),
  );
  return fallback ?? null;
}

export function resolvePluginSlotActionId(slot: Pick<PluginUiSlotContract, "pluginId" | "actionId">) {
  const id = slot.actionId?.trim();
  if (!id) return undefined;
  return id.startsWith(`${slot.pluginId}:`) ? id : `${slot.pluginId}:${id}`;
}

export function moveQueuedTurn(
  turns: readonly QueuedTurnItem[],
  turnId: string,
  direction: "up" | "down",
): readonly QueuedTurnItem[] {
  const index = turns.findIndex((t) => t.id === turnId);
  if (index < 0) return turns;
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= turns.length) return turns;
  const copy = [...turns];
  const [moved] = copy.splice(index, 1);
  if (!moved) return turns;
  copy.splice(targetIndex, 0, moved);
  return copy;
}

export function removeQueuedTurn(
  turns: readonly QueuedTurnItem[],
  turnId: string,
): readonly QueuedTurnItem[] {
  return turns.filter((t) => t.id !== turnId);
}

/**
 * Downsample Float32 mono audio chunks to target sample rate (`16000 Hz`) and
 * encode a standard 16-bit RIFF PCM `.wav` byte array (`Uint8Array`).
 */
export function encodeMonoWavBytes(
  chunks: readonly Float32Array[],
  inputSampleRate: number,
  targetSampleRate = 16_000,
): Uint8Array {
  const totalInput = chunks.reduce((acc, c) => acc + c.length, 0);
  const merged = new Float32Array(totalInput);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const safeInRate = Math.max(8_000, Math.round(inputSampleRate || 16_000));
  const safeOutRate = Math.max(8_000, Math.round(targetSampleRate));
  const ratio = safeInRate / safeOutRate;
  const outSamples = Math.max(1, Math.floor(merged.length / ratio));
  const wavBytes = new Uint8Array(44 + outSamples * 2);
  const view = new DataView(wavBytes.buffer);

  const writeAscii = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(pos + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + outSamples * 2, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, 1, true); // Mono = 1 channel
  view.setUint32(24, safeOutRate, true);
  view.setUint32(28, safeOutRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeAscii(36, "data");
  view.setUint32(40, outSamples * 2, true);

  for (let i = 0; i < outSamples; i += 1) {
    const srcIdx = Math.min(merged.length - 1, Math.floor(i * ratio));
    const sample = Math.max(-1, Math.min(1, merged[srcIdx] ?? 0));
    const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
    view.setInt16(44 + i * 2, int16, true);
  }

  return wavBytes;
}

export function encodeMonoWavBase64(
  chunks: readonly Float32Array[],
  inputSampleRate: number,
  targetSampleRate = 16_000,
): string {
  const bytes = encodeMonoWavBytes(chunks, inputSampleRate, targetSampleRate);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return typeof btoa === "function"
    ? btoa(binary)
    : Buffer.from(bytes).toString("base64");
}

export function CompactionStatusStrip({
  status,
  onDismiss,
}: {
  readonly status?: SessionCompactionStatus | null | undefined;
  readonly onDismiss?: (() => void) | undefined;
}) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  if (!status || status.phase === "idle") return null;

  if (status.phase === "running") {
    const label = isZh ? "正在压缩上下文…" : "Compacting session…";
    return (
      <div
        role="status"
        data-testid="compaction-status-strip"
        data-phase="running"
        className="mb-2 flex items-center gap-2 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-3 py-1.5 text-xs text-zenshi-fg-secondary"
      >
        <span className="zenshi-shimmer-text truncate font-medium">
          <span className="shimmer-text-mask">
            <span className="shimmer-text-track">{label}</span>
          </span>
        </span>
      </div>
    );
  }

  const isError = status.phase === "error";
  const text =
    status.phase === "done"
      ? formatCompactionDoneLabel(status, isZh)
      : status.phase === "skipped"
        ? isZh
          ? "无需压缩，当前上下文尚未达到压缩阈值"
          : "No compaction needed — context is below the threshold"
        : status.error || (isZh ? "上下文压缩失败" : "Context compaction failed");

  return (
    <div
      role="status"
      data-testid="compaction-status-strip"
      data-phase={status.phase}
      className={`mb-2 flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-xs ${
        isError
          ? "border border-zenshi-danger/30 bg-[var(--zenshi-danger-soft)] text-zenshi-danger"
          : "border border-zenshi-border bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary"
      }`}
    >
      <span className="min-w-0 truncate">{text}</span>
      {onDismiss ? (
        <button
          type="button"
          data-testid="compaction-status-dismiss"
          onClick={onDismiss}
          aria-label={isZh ? "关闭压缩状态提示" : "Dismiss compaction status"}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Composer Component
// ---------------------------------------------------------------------------

export interface ComposerProps {
  readonly session: SessionSummary | null;
  readonly sessions: readonly SessionSummary[];
  readonly terminals: readonly TerminalSessionInfo[];
  readonly projects?: readonly ProjectWorkspace[];
  readonly activeProject?: ProjectWorkspace | null;
  readonly executionPolicy?: ExecutionPolicyMode;
  readonly conversationWidth: ConversationWidthPreset;
  readonly draftText: string;
  readonly draftVersion?: number;
  readonly onDraftSnapshotChange?: (snapshot: ComposerLiveDraftSnapshot) => void;
  readonly attachments: readonly ConversationAttachment[];
  readonly slashCommands: readonly SlashCommandItem[];
  readonly contextCandidates: readonly ContextMentionCandidate[];
  readonly onOpenPeer?: (target: PeerTarget) => void;
  readonly endpoints?: readonly ModelEndpointConfig[];
  readonly routingGroups: readonly RoutingGroupConfig[];
  readonly activeGroupId: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly persistentReasoning?: boolean;
  readonly sendKey?: "enter" | "ctrl-enter";
  readonly isStreaming: boolean;
  readonly peerTurnActive?: boolean;
  readonly mascotStyle?: MascotCompanionStyle;
  readonly smoothCaret?: boolean;
  readonly reducedMotion?: boolean;
  readonly isThinking?: boolean;
  readonly hasError?: boolean;
  readonly hasPendingApproval?: boolean;
  readonly activeToolName?: string;
  readonly activeGoalRunning?: boolean;
  readonly swarmWorkerCount?: number;
  readonly latestRouteTrace?: RouteTraceRecord | null;
  readonly liveStreamSpeed?: { readonly ttftMs?: number; readonly tps?: number } | null;
  readonly midTurnMode: MidTurnMode;
  readonly onDraftChange: (text: string, editorVersion?: number) => void;
  readonly onAttachmentsChange: (attachments: readonly ConversationAttachment[]) => void;
  readonly onMidTurnModeChange: (mode: MidTurnMode) => void;
  readonly onQueryMentions: (query: string) => void;
  readonly onSubmit: (text: string, attachments: readonly ConversationAttachment[]) => void;
  readonly onAbort: () => void;
  readonly onChangeGroup: (groupId: string) => void;
  readonly onChangeReasoningEffort: (effort: ReasoningEffort) => void;
  readonly onChangePersistentReasoning?: (enabled: boolean) => void;
  readonly onOpenRoutingSettings: () => void;
  readonly onOpenUsageSettings?: () => void;
  readonly onRefreshModels?: () => void;
  readonly onSelectProject?: (projectId: string | null) => void;
  readonly onPickProjectFolder?: () => Promise<string | null> | void;
  readonly onOpenProjectPath?: (path: string) => void;
  readonly onCreateWorktree?: () => Promise<void> | void;
  readonly onChangeExecutionPolicy?: (policy: ExecutionPolicyMode) => void;
  readonly onOpenExecutionSettings?: () => void;
  readonly onTranscribeVoice?: (
    audioWavBase64: string,
    locale: string,
  ) => Promise<VoiceTranscriptionResult>;
  readonly onNotice?: (message: string) => void;
  readonly onInspectContext?: () => Promise<ContextBreakdownSnapshot | null>;
  readonly onCompactSession?: () => void;
  readonly compactionStatus?: SessionCompactionStatus | null;
  readonly onDismissCompactionStatus?: () => void;
  readonly onPickFiles?: () => Promise<readonly ConversationAttachment[]>;
  readonly onPickFolderAttachment?: () => Promise<ConversationAttachment | null>;
  readonly onOpenBrowser?: () => void;
  readonly onCaptureScreenshot?: () => Promise<ConversationAttachment | null>;
  readonly onListMcpResources?: () => Promise<
    readonly {
      readonly server: string;
      readonly uri: string;
      readonly name?: string;
      readonly description?: string;
      readonly mimeType?: string;
    }[]
  >;
  readonly onReadMcpResource?: (
    server: string,
    uri: string,
  ) => Promise<{ readonly server: string; readonly uri: string; readonly content: string; readonly mimeType?: string } | null>;
  readonly pluginComposerActions?: readonly PluginComposerActionItem[];
  readonly onInvokeComposerAction?: (
    actionId: string,
    draft: ComposerLiveDraftSnapshot,
  ) => Promise<DesktopRpcMap["plugins.invokeComposerAction"]["result"]>;
  readonly pluginSlots?: readonly PluginUiSlotContract[];
  readonly pluginMascots?: readonly PluginMascotContract[];
}

type PluginComposerActionItem = DesktopRpcMap["plugins.listComposerActions"]["result"]["actions"][number];

const PINNED_COMPOSER_ACTIONS_KEY = "zenshi.pinnedComposerActions";
const HIDE_MENU_WHEN_PINNED_KEY = "zenshi.composer.hideMenuWhenPinned";

export const FAVORITE_COMMANDS_STORAGE_KEY = "zenshi.composer.favoriteCommands.v1";

/**
 * Deduplicate, trim, and keep valid `/command` entries while preserving order.
 */
export function normalizeFavoriteCommands(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (!name.startsWith("/") || name.length < 2 || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

export function loadFavoriteCommands(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(FAVORITE_COMMANDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return normalizeFavoriteCommands(parsed);
  } catch {
    return [];
  }
}

export function saveFavoriteCommands(commands: readonly string[]): void {
  if (typeof window === "undefined") return;
  try {
    const normalized = normalizeFavoriteCommands(commands);
    window.localStorage.setItem(FAVORITE_COMMANDS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or sandbox errors
  }
}

export function toggleFavoriteCommand(list: readonly string[], name: string): string[] {
  const normalized = normalizeFavoriteCommands(list);
  const trimmed = name.trim();
  if (!trimmed.startsWith("/") || trimmed.length < 2) return normalized;
  return normalized.includes(trimmed)
    ? normalized.filter((item) => item !== trimmed)
    : [...normalized, trimmed];
}

function readPinnedActionOverrides(): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PINNED_COMPOSER_ACTIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "boolean") out[k] = v;
      }
      return out;
    }
  } catch {
    // Ignore malformed localStorage
  }
  return {};
}

function writePinnedActionOverrides(next: Readonly<Record<string, boolean>>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PINNED_COMPOSER_ACTIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors
  }
}

export function readHideMenuWhenPinnedOverrides(): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(HIDE_MENU_WHEN_PINNED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "boolean") out[k] = v;
      }
      return out;
    }
  } catch {
    // Ignore malformed localStorage
  }
  return {};
}

export function writeHideMenuWhenPinnedOverrides(next: Readonly<Record<string, boolean>>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HIDE_MENU_WHEN_PINNED_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors
  }
}

function matchesActionShortcut(ev: KeyboardEvent, shortcut: string): boolean {
  const parts = shortcut
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return false;
  const key = parts[parts.length - 1]!;
  const needsMod = parts.includes("mod");
  const needsCtrl = parts.includes("ctrl") || parts.includes("control");
  const needsMeta = parts.includes("meta") || parts.includes("cmd") || parts.includes("command");
  const needsAlt = parts.includes("alt") || parts.includes("option");
  const needsShift = parts.includes("shift");
  if (needsMod && !(ev.ctrlKey || ev.metaKey)) return false;
  if (needsCtrl && !ev.ctrlKey) return false;
  if (needsMeta && !ev.metaKey) return false;
  if (!needsMod && !needsCtrl && !needsMeta && (ev.ctrlKey || ev.metaKey)) return false;
  if (needsAlt !== ev.altKey) return false;
  if (needsShift !== ev.shiftKey) return false;
  return ev.key.toLowerCase() === key;
}

function PluginActionIcon({
  name,
  className = "h-3.5 w-3.5 shrink-0",
}: {
  readonly name?: string;
  readonly className?: string;
}) {
  switch ((name ?? "").trim().toLowerCase()) {
    case "sparkles":
    case "enhance":
    case "ai":
      return <Sparkles className={className} aria-hidden="true" />;
    case "wand":
    case "wand2":
    case "magic":
      return <Wand2 className={className} aria-hidden="true" />;
    case "zap":
    case "bolt":
    case "fast":
      return <Zap className={className} aria-hidden="true" />;
    case "code":
    case "code2":
      return <Code2 className={className} aria-hidden="true" />;
    case "languages":
    case "translate":
      return <Languages className={className} aria-hidden="true" />;
    case "search":
      return <Search className={className} aria-hidden="true" />;
    case "wrench":
    case "tool":
      return <Wrench className={className} aria-hidden="true" />;
    case "terminal":
      return <Terminal className={className} aria-hidden="true" />;
    case "file":
    case "file-text":
      return <FileText className={className} aria-hidden="true" />;
    case "book":
      return <BookOpen className={className} aria-hidden="true" />;
    case "shield":
      return <Shield className={className} aria-hidden="true" />;
    default:
      return <Plug className={className} aria-hidden="true" />;
  }
}

const MENTION_CATEGORY_META: Readonly<
  Record<ContextMentionCandidate["kind"], { readonly group: string; readonly label: string }>
> = {
  file: { group: "Files & Folders", label: "File" },
  folder: { group: "Files & Folders", label: "Folder" },
  conversation: { group: "Conversations", label: "Thread" },
  terminal: { group: "Terminals", label: "Terminal" },
  rule: { group: "Rules", label: "Rule" },
  "mcp-tool": { group: "MCP Tools", label: "MCP" },
};

function MentionKindIcon({ kind }: { readonly kind: ContextMentionCandidate["kind"] }) {
  switch (kind) {
    case "file":
      return <FileText className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />;
    case "folder":
      return <Folder className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />;
    case "conversation":
      return <MessageSquare className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />;
    case "terminal":
      return <Terminal className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />;
    case "rule":
      return <BookOpen className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />;
    case "mcp-tool":
      return <Plug className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />;
  }
}

function formatByteSize(bytes?: number): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function Composer({
  session,
  sessions,
  terminals,
  projects = [],
  activeProject = null,
  executionPolicy = "always-proceed",
  conversationWidth,
  draftText: propDraftText,
  draftVersion: propDraftVersion,
  onDraftSnapshotChange,
  attachments,
  slashCommands,
  contextCandidates,
  onOpenPeer,
  endpoints = [],
  routingGroups,
  activeGroupId,
  reasoningEffort,
  persistentReasoning = false,
  sendKey = "enter",
  isStreaming,
  peerTurnActive = false,
  mascotStyle = "obsidian",
  smoothCaret = true,
  reducedMotion = false,
  isThinking = false,
  hasError = false,
  hasPendingApproval = false,
  activeToolName,
  activeGoalRunning = false,
  swarmWorkerCount = 0,
  latestRouteTrace = null,
  liveStreamSpeed = null,
  midTurnMode,
  onDraftChange,
  onAttachmentsChange,
  onMidTurnModeChange,
  onQueryMentions,
  onSubmit,
  onAbort,
  onChangeGroup,
  onChangeReasoningEffort,
  onChangePersistentReasoning,
  onOpenRoutingSettings,
  onOpenUsageSettings,
  onRefreshModels,
  onSelectProject,
  onPickProjectFolder,
  onOpenProjectPath,
  onCreateWorktree,
  onChangeExecutionPolicy,
  onOpenExecutionSettings,
  onTranscribeVoice,
  onNotice,
  onInspectContext,
  onCompactSession,
  compactionStatus = null,
  onDismissCompactionStatus,
  onPickFiles,
  onPickFolderAttachment,
  onOpenBrowser,
  onCaptureScreenshot,
  onListMcpResources,
  onReadMcpResource,
  pluginComposerActions = [],
  onInvokeComposerAction,
  pluginSlots = [],
  pluginMascots = [],
}: ComposerProps) {
  const { t, locale } = useI18n();
  const [pinnedActionOverrides, setPinnedActionOverrides] = useState<Record<string, boolean>>(() =>
    readPinnedActionOverrides(),
  );
  const [hideMenuWhenPinnedOverrides, setHideMenuWhenPinnedOverrides] = useState<
    Record<string, boolean>
  >(() => readHideMenuWhenPinnedOverrides());
  const [pinnedContextMenu, setPinnedContextMenu] = useState<{
    readonly action: PluginComposerActionItem;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const pinnedContextMenuRef = useRef<HTMLDivElement | null>(null);
  const [inFlightActionIds, setInFlightActionIds] = useState<ReadonlySet<string>>(() => new Set());
  const draftVersionMapRef = useRef<Record<string, number>>({});
  const pluginUndoStackRef = useRef<Record<string, PluginDraftUndoEntry[]>>({});
  const [canUndoPluginDraft, setCanUndoPluginDraft] = useState(false);
  const isComposingRef = useRef(false);
  const compositionEndAtRef = useRef(0);
  const lastSelectionRef = useRef<{ start: number; end: number }>({
    start: propDraftText.length,
    end: propDraftText.length,
  });

  const activeDraftSessionKey = session?.id ?? "__default__";
  const waiting = session?.status === "waiting" || Boolean(session && hasPendingApproval);
  const holdReason = draftHoldReason(waiting, peerTurnActive, locale.startsWith("zh"));
  const canStop = isStreaming || waiting || peerTurnActive;
  const canStopRef = useRef(canStop);
  canStopRef.current = canStop;

  const getCurrentDraftVersion = useCallback((): number => {
    return getSessionDraftVersion(draftVersionMapRef.current, activeDraftSessionKey);
  }, [activeDraftSessionKey]);

  const bumpDraftVersion = useCallback((): number => {
    return bumpSessionDraftVersion(draftVersionMapRef.current, activeDraftSessionKey);
  }, [activeDraftSessionKey]);

  const publishDraftSnapshot = useCallback(
    (text: string, rawStart?: number, rawEnd?: number, versionOverride?: number) => {
      const sel = normalizeDraftSelection(
        text.length,
        rawStart ?? lastSelectionRef.current.start,
        rawEnd ?? lastSelectionRef.current.end,
      );
      lastSelectionRef.current = { start: sel.selectionStart, end: sel.selectionEnd };
      const version = versionOverride ?? getCurrentDraftVersion();
      onDraftSnapshotChange?.({
        text,
        selectionStart: sel.selectionStart,
        selectionEnd: sel.selectionEnd,
        selectedText: text.slice(sel.selectionStart, sel.selectionEnd),
        ...(session?.id ? { sessionId: session.id } : {}),
        version,
      });
    },
    [getCurrentDraftVersion, onDraftSnapshotChange, session?.id],
  );

  useEffect(() => {
    const stack = pluginUndoStackRef.current[activeDraftSessionKey];
    setCanUndoPluginDraft(Boolean(stack && stack.length > 0));
  }, [activeDraftSessionKey]);

  useEffect(() => {
    if (!pinnedContextMenu) return;
    const onDocDown = (ev: MouseEvent) => {
      if (
        pinnedContextMenuRef.current &&
        !pinnedContextMenuRef.current.contains(ev.target as Node)
      ) {
        setPinnedContextMenu(null);
      }
    };
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setPinnedContextMenu(null);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [pinnedContextMenu]);

  useEffect(() => {
    setPinnedContextMenu(null);
  }, [session?.id]);

  const isActionPinned = useCallback(
    (act: PluginComposerActionItem): boolean => {
      if (act.id in pinnedActionOverrides) {
        return Boolean(pinnedActionOverrides[act.id]);
      }
      return Boolean(
        act.defaultPinned ||
          act.placement === "toolbar-left" ||
          act.placement === "toolbar-right",
      );
    },
    [pinnedActionOverrides],
  );

  const togglePinAction = useCallback((act: PluginComposerActionItem) => {
    setPinnedActionOverrides((prev) => {
      const currentlyPinned =
        act.id in prev
          ? Boolean(prev[act.id])
          : Boolean(
              act.defaultPinned ||
                act.placement === "toolbar-left" ||
                act.placement === "toolbar-right",
            );
      const next = { ...prev, [act.id]: !currentlyPinned };
      writePinnedActionOverrides(next);
      return next;
    });
  }, []);

  const toggleHideMenuWhenPinned = useCallback((act: PluginComposerActionItem) => {
    setHideMenuWhenPinnedOverrides((prev) => {
      const current =
        act.id in prev ? Boolean(prev[act.id]) : Boolean(act.hideMenuWhenPinned);
      const next = { ...prev, [act.id]: !current };
      writeHideMenuWhenPinnedOverrides(next);
      return next;
    });
  }, []);

  const openPinnedContextMenu = useCallback(
    (act: PluginComposerActionItem, x: number, y: number) => {
      const clampedX =
        typeof window !== "undefined" ? Math.max(8, Math.min(window.innerWidth - 208, x)) : x;
      const clampedY =
        typeof window !== "undefined" ? Math.max(8, Math.min(window.innerHeight - 140, y)) : y;
      setOpenMenu(null);
      setPinnedContextMenu({ action: act, x: clampedX, y: clampedY });
    },
    [],
  );

  const visibleMenuPluginActions = useMemo(
    () =>
      pluginComposerActions.filter(
        (act) =>
          !isComposerActionHiddenInMenu({
            action: act,
            isPinned: isActionPinned(act),
            hideMenuOverrides: hideMenuWhenPinnedOverrides,
          }),
      ),
    [pluginComposerActions, isActionPinned, hideMenuWhenPinnedOverrides],
  );

  const pinnedLeftActions = useMemo(
    () =>
      pluginComposerActions.filter(
        (act) => isActionPinned(act) && act.placement !== "toolbar-right",
      ),
    [pluginComposerActions, isActionPinned],
  );

  const pinnedRightActions = useMemo(
    () =>
      pluginComposerActions.filter(
        (act) => isActionPinned(act) && act.placement === "toolbar-right",
      ),
    [pluginComposerActions, isActionPinned],
  );

  const abovePluginSlots = useMemo(
    () =>
      pluginSlots
        .filter((s) => s.slot === "composer.above")
        .sort((a, b) => (a.order ?? a.priority ?? 0) - (b.order ?? b.priority ?? 0)),
    [pluginSlots],
  );

  const belowPluginSlots = useMemo(
    () =>
      pluginSlots
        .filter((s) => s.slot === "composer.below")
        .sort((a, b) => (a.order ?? a.priority ?? 0) - (b.order ?? b.priority ?? 0)),
    [pluginSlots],
  );

  const undoLastPluginDraftEdit = useCallback(() => {
    const res = popPluginDraftUndoIfSafe(
      pluginUndoStackRef.current,
      activeDraftSessionKey,
      draftTextRef.current,
    );
    if (!res.applied) {
      if (res.reason === "draft_modified") {
        onNotice?.(
          locale.startsWith("zh")
            ? "草稿已在插件修改后被手动编辑，已取消撤销。"
            : "Draft was edited after the plugin change; undo skipped.",
        );
      } else {
        setCanUndoPluginDraft(false);
      }
      return;
    }
    const prevText = res.restoredText ?? "";
    setCanUndoPluginDraft(res.remaining > 0);
    const nextVersion = bumpDraftVersion();
    setLocalDraftText(prevText);
    lastSyncedDraftRef.current = prevText;
    publishDraftSnapshot(prevText, prevText.length, prevText.length, nextVersion);
    onDraftChange(prevText, nextVersion);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(prevText.length, prevText.length);
    });
  }, [activeDraftSessionKey, bumpDraftVersion, locale, onDraftChange, onNotice, publishDraftSnapshot]);

  const applyPluginComposerDirective = (
    directive: {
      readonly action:
        | "insert"
        | "replaceSelection"
        | "replaceAll"
        | "setCursor"
        | "openPanel"
        | "closePanel"
        | "noop";
      readonly text?: string;
      readonly cursor?: number;
      readonly title?: string;
      readonly html?: string;
      readonly notice?: string;
      readonly expectedSessionId?: string;
      readonly expectedVersion?: number;
    },
    start: number,
    end: number,
  ) => {
    const el = textareaRef.current;
    if (
      directive.action === "noop" ||
      directive.action === "openPanel" ||
      directive.action === "closePanel"
    ) {
      return;
    }

    const currentText = draftTextRef.current;
    const currentVersion = getCurrentDraftVersion();
    const outcome = applyComposerDraftDirective(
      {
        text: currentText,
        selectionStart: start,
        selectionEnd: end,
        selectedText: currentText.slice(start, end),
        ...(session?.id ? { sessionId: session.id } : {}),
        version: currentVersion,
      },
      directive,
    );

    if (!outcome.applied) {
      if (outcome.reason === "session_mismatch") {
        onNotice?.(
          locale.startsWith("zh")
            ? "草稿已切换会话，已忽略过期的插件修改。"
            : "Ignored stale plugin draft edit (session changed).",
        );
      } else if (outcome.reason === "stale_version") {
        onNotice?.(
          locale.startsWith("zh")
            ? "草稿已更新，已忽略过期的插件修改。"
            : "Ignored stale plugin draft edit (draft changed).",
        );
      } else if (outcome.reason === "no_selection") {
        onNotice?.(
          locale.startsWith("zh")
            ? "请先选中一段草稿文本再替换。"
            : "Select draft text before replacing selection.",
        );
      }
      return;
    }

    if (directive.action === "setCursor") {
      publishDraftSnapshot(
        currentText,
        outcome.nextSelectionStart,
        outcome.nextSelectionEnd,
        currentVersion,
      );
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(outcome.nextSelectionStart, outcome.nextSelectionEnd);
      });
      return;
    }

    if (draftSyncTimerRef.current) {
      clearTimeout(draftSyncTimerRef.current);
      draftSyncTimerRef.current = null;
    }
    const nextVersion = bumpDraftVersion();
    pushPluginDraftUndo(pluginUndoStackRef.current, activeDraftSessionKey, {
      previousText: currentText,
      appliedText: outcome.nextText,
      version: nextVersion,
    });
    setCanUndoPluginDraft(true);

    setLocalDraftText(outcome.nextText);
    lastSyncedDraftRef.current = outcome.nextText;
    publishDraftSnapshot(
      outcome.nextText,
      outcome.nextSelectionStart,
      outcome.nextSelectionEnd,
      nextVersion,
    );
    onDraftChange(outcome.nextText, nextVersion);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(outcome.nextSelectionStart, outcome.nextSelectionEnd);
    });
  };
  const applyPluginComposerDirectiveRef = useRef(applyPluginComposerDirective);
  applyPluginComposerDirectiveRef.current = applyPluginComposerDirective;

  const triggerPluginComposerAction = useCallback(
    (act: PluginComposerActionItem) => {
      if (!onInvokeComposerAction) return;
      if (!act.allowConcurrent && inFlightActionIds.has(act.id)) {
        return;
      }
      const el = textareaRef.current;
      const currentText = draftTextRef.current;
      const rawStart =
        el && document.activeElement === el
          ? el.selectionStart
          : lastSelectionRef.current.start;
      const rawEnd =
        el && document.activeElement === el
          ? el.selectionEnd
          : lastSelectionRef.current.end;
      const { selectionStart: start, selectionEnd: end } = normalizeDraftSelection(
        currentText.length,
        rawStart,
        rawEnd,
      );
      const version = getCurrentDraftVersion();
      publishDraftSnapshot(currentText, start, end, version);

      setInFlightActionIds((prev) => {
        const next = new Set(prev);
        next.add(act.id);
        return next;
      });

      void onInvokeComposerAction(act.id, {
        text: currentText,
        selectionStart: start,
        selectionEnd: end,
        selectedText: currentText.slice(start, end),
        ...(session?.id ? { sessionId: session.id } : {}),
        version,
      })
        .then((directive) => {
          applyPluginComposerDirectiveRef.current(directive, start, end);
        })
        .catch(() => {})
        .finally(() => {
          setInFlightActionIds((prev) => {
            if (!prev.has(act.id)) return prev;
            const next = new Set(prev);
            next.delete(act.id);
            return next;
          });
        });
    },
    [
      getCurrentDraftVersion,
      inFlightActionIds,
      onInvokeComposerAction,
      publishDraftSnapshot,
      session?.id,
    ],
  );

  // Keyboard shortcut listener for plugin composer actions with `shortcut`
  useEffect(() => {
    const withShortcut = pluginComposerActions.filter((a) => Boolean(a.shortcut));
    if (withShortcut.length === 0 || !onInvokeComposerAction) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      const root = composerRootRef.current;
      if (!root || !root.contains(document.activeElement)) return;
      for (const act of withShortcut) {
        if (act.shortcut && matchesActionShortcut(ev, act.shortcut)) {
          ev.preventDefault();
          triggerPluginComposerAction(act);
          return;
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onInvokeComposerAction, pluginComposerActions, triggerPluginComposerAction]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRootRef = useRef<HTMLDivElement | null>(null);
  const audioSessionRef = useRef<{
    stream: MediaStream;
    ctx: AudioContext;
    captureNode: AudioWorkletNode | ScriptProcessorNode;
    sinkGain: GainNode;
    chunks: Float32Array[];
    sampleRate: number;
    rafId: number | null;
    timerId: ReturnType<typeof setInterval> | null;
  } | null>(null);
  const [draftText, setLocalDraftText] = useState(propDraftText);
  const lastSyncedDraftRef = useRef(propDraftText);
  const draftSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftSessionIdRef = useRef<string | null>(session?.id ?? null);
  const draftTextRef = useRef(draftText);
  draftTextRef.current = draftText;

  // Sync external draft updates (session switch, Undo-to-Here restore, quote/command insert, submit clear)
  useEffect(() => {
    const sid = session?.id ?? null;
    const sessionKey = sid ?? "__default__";
    const sessionChanged = sid !== draftSessionIdRef.current;
    if (sessionChanged) {
      if (draftSyncTimerRef.current) {
        clearTimeout(draftSyncTimerRef.current);
        draftSyncTimerRef.current = null;
      }
      draftSessionIdRef.current = sid;
      lastSyncedDraftRef.current = propDraftText;
      const syncedVersion = syncSessionExternalDraftVersion(
        draftVersionMapRef.current,
        sessionKey,
        propDraftVersion ?? 0,
      );
      setLocalDraftText(propDraftText);
      publishDraftSnapshot(
        propDraftText,
        propDraftText.length,
        propDraftText.length,
        syncedVersion,
      );
      return;
    }
    const prevVersion = getSessionDraftVersion(draftVersionMapRef.current, sessionKey);
    if (propDraftText !== lastSyncedDraftRef.current) {
      const wasNonEmpty = lastSyncedDraftRef.current.length > 0;
      if (draftSyncTimerRef.current) {
        clearTimeout(draftSyncTimerRef.current);
        draftSyncTimerRef.current = null;
      }
      const nextVersion =
        propDraftVersion !== undefined && propDraftVersion > prevVersion
          ? syncSessionExternalDraftVersion(
              draftVersionMapRef.current,
              sessionKey,
              propDraftVersion,
            )
          : bumpSessionDraftVersion(draftVersionMapRef.current, sessionKey);
      lastSyncedDraftRef.current = propDraftText;
      setLocalDraftText(propDraftText);
      if (wasNonEmpty && propDraftText.length === 0) {
        clearPluginDraftUndoForSession(pluginUndoStackRef.current, sessionKey);
        setCanUndoPluginDraft(false);
      }
      const sel = normalizeDraftSelection(
        propDraftText.length,
        propDraftText.length === 0 ? 0 : lastSelectionRef.current.start,
        propDraftText.length === 0 ? 0 : lastSelectionRef.current.end,
      );
      publishDraftSnapshot(propDraftText, sel.selectionStart, sel.selectionEnd, nextVersion);
      return;
    }
    if (propDraftVersion !== undefined && propDraftVersion > prevVersion) {
      const nextVersion = syncSessionExternalDraftVersion(
        draftVersionMapRef.current,
        sessionKey,
        propDraftVersion,
      );
      publishDraftSnapshot(
        draftTextRef.current,
        lastSelectionRef.current.start,
        lastSelectionRef.current.end,
        nextVersion,
      );
    }
  }, [propDraftText, propDraftVersion, publishDraftSnapshot, session?.id]);

  useEffect(() => {
    return () => {
      if (draftSyncTimerRef.current) {
        clearTimeout(draftSyncTimerRef.current);
        draftSyncTimerRef.current = null;
      }
    };
  }, []);

  const commitDraftImmediate = (next: string) => {
    if (draftSyncTimerRef.current) {
      clearTimeout(draftSyncTimerRef.current);
      draftSyncTimerRef.current = null;
    }
    const nextVersion = bumpDraftVersion();
    setLocalDraftText(next);
    lastSyncedDraftRef.current = next;
    publishDraftSnapshot(next, next.length, next.length, nextVersion);
    onDraftChange(next, nextVersion);
  };

  const scheduleDraftSync = (next: string, selStart?: number, selEnd?: number) => {
    const nextVersion = bumpDraftVersion();
    setLocalDraftText(next);
    publishDraftSnapshot(next, selStart ?? next.length, selEnd ?? next.length, nextVersion);
    if (draftSyncTimerRef.current) clearTimeout(draftSyncTimerRef.current);
    draftSyncTimerRef.current = setTimeout(() => {
      draftSyncTimerRef.current = null;
      lastSyncedDraftRef.current = next;
      onDraftChange(next, nextVersion);
    }, 180);
  };

  const [caretPos, setCaretPos] = useState(propDraftText.length);
  const [activeIndex, setActiveIndex] = useState(0);
  const [popoverDismissed, setPopoverDismissed] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [isDictating, setIsDictating] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [dictationSeconds, setDictationSeconds] = useState(0);
  const [waveBars, setWaveBars] = useState<readonly number[]>(() => Array(20).fill(0.18));
  const [voiceErrorBanner, setVoiceErrorBanner] = useState<string | null>(null);
  const [voiceOverlayMode, setVoiceOverlayMode] = useState<"inline" | "stage">("inline");
  const voiceAutoSendRef = useRef(false);
  const [openMenu, setOpenMenu] = useState<
    "env" | "project" | "model" | "permissions" | "context" | "add-context" | null
  >(null);
  const [favoriteCommandNames, setFavoriteCommandNames] = useState<string[]>(() =>
    loadFavoriteCommands(),
  );
  const [plusView, setPlusView] = useState<"root" | "favorites">("root");
  const [mcpResources, setMcpResources] = useState<
    readonly {
      readonly server: string;
      readonly uri: string;
      readonly name?: string;
      readonly description?: string;
      readonly mimeType?: string;
    }[]
  >([]);
  const [mcpResourcesOpen, setMcpResourcesOpen] = useState(false);
  const [mcpResourcesLoading, setMcpResourcesLoading] = useState(false);
  const popoverListRef = useRef<HTMLDivElement | null>(null);
  const [manualProjectInput, setManualProjectInput] = useState("");
  const [showManualPathForm, setShowManualPathForm] = useState(false);
  const [contextBreakdown, setContextBreakdown] = useState<ContextBreakdownSnapshot | null>(null);
  const [previewAttachmentId, setPreviewAttachmentId] = useState<string | null>(null);
  const [previewEditDraft, setPreviewEditDraft] = useState("");
  const previewAttachment = useMemo(
    () =>
      previewAttachmentId
        ? (attachments.find((item) => item.id === previewAttachmentId) ?? null)
        : null,
    [attachments, previewAttachmentId],
  );
  const openAttachmentModal = useCallback((att: ConversationAttachment) => {
    setPreviewAttachmentId(att.id);
    setPreviewEditDraft(att.textContent ?? "");
  }, []);
  const closeAttachmentModal = useCallback(() => {
    setPreviewAttachmentId(null);
    setPreviewEditDraft("");
  }, []);
  const saveAttachmentEdit = useCallback(
    (att: ConversationAttachment, nextText: string) => {
      if (nextText.trim().length === 0) {
        onAttachmentsChange(attachments.filter((item) => item.id !== att.id));
        closeAttachmentModal();
        return;
      }
      const lineCount = nextText.split(/\r?\n/).length;
      const nextName =
        att.chipKind === "paste"
          ? locale.startsWith("zh")
            ? `粘贴代码片段 (${lineCount} 行)`
            : `Pasted Text (${lineCount} lines)`
          : att.name;
      onAttachmentsChange(
        attachments.map((item) =>
          item.id === att.id
            ? {
                ...item,
                name: nextName,
                textContent: nextText,
                sizeBytes: nextText.length,
                meta: { ...item.meta, lineCount },
              }
            : item,
        ),
      );
      closeAttachmentModal();
    },
    [attachments, closeAttachmentModal, locale, onAttachmentsChange],
  );
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [selectionCollapsed, setSelectionCollapsed] = useState(true);
  const caretMirrorRef = useRef<HTMLDivElement | null>(null);
  const caretMarkerRef = useRef<HTMLSpanElement | null>(null);
  const composerCardRef = useRef<HTMLDivElement | null>(null);
  const [floatingCaret, setFloatingCaret] = useState<{
    readonly x: number;
    readonly y: number;
    readonly h: number;
    readonly active: boolean;
    readonly typingHold: boolean;
  }>({ x: 0, y: 0, h: 18, active: false, typingHold: false });
  const typingHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const smoothCaretActive =
    smoothCaret && !reducedMotion && isInputFocused && selectionCollapsed;

  const mirrorFontCachedRef = useRef(false);

  // Read/write-separated rAF floating glide caret measurement (cached font metrics to avoid per-keystroke reflow)
  useEffect(() => {
    if (!smoothCaretActive) {
      setFloatingCaret((prev) => (prev.active ? { ...prev, active: false } : prev));
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const ta = textareaRef.current;
      const mirror = caretMirrorRef.current;
      const marker = caretMarkerRef.current;
      if (!ta || !mirror || !marker) return;
      if (!mirrorFontCachedRef.current) {
        const cs = window.getComputedStyle(ta);
        mirror.style.font = cs.font;
        mirror.style.letterSpacing = cs.letterSpacing;
        mirror.style.lineHeight = cs.lineHeight;
        mirror.style.padding = cs.padding;
        mirrorFontCachedRef.current = true;
      }
      const nextWidth = `${ta.clientWidth}px`;
      if (mirror.style.width !== nextWidth) {
        mirror.style.width = nextWidth;
      }
      const dpr = window.devicePixelRatio || 1;
      const snap = (v: number) => Math.round(v * dpr) / dpr;
      const x = snap(marker.offsetLeft - ta.scrollLeft);
      const y = snap(marker.offsetTop - ta.scrollTop);
      const h = snap(Math.max(15, marker.offsetHeight || 18));
      const visible = y >= -4 && y <= ta.clientHeight - 4;
      setFloatingCaret((prev) =>
        prev.x === x && prev.y === y && prev.h === h && prev.active === visible
          ? prev
          : {
              x,
              y,
              h,
              active: visible,
              typingHold: prev.typingHold,
            },
      );
    });
    return () => window.cancelAnimationFrame(raf);
  }, [smoothCaretActive, draftText, caretPos]);

  useEffect(() => {
    if (!openMenu) return;
    const onDocDown = (ev: MouseEvent) => {
      if (composerRootRef.current && !composerRootRef.current.contains(ev.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [openMenu]);

  useEffect(() => {
    if (!openMenu) return;
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [openMenu]);

  useEffect(() => {
    if (openMenu !== "add-context") {
      setPlusView("root");
    }
  }, [openMenu]);
  useEffect(() => {
    if (!previewAttachment) return;
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeAttachmentModal();
      }
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [previewAttachment, closeAttachmentModal]);

  const effectiveCommands = slashCommands.length > 0 ? slashCommands : DEFAULT_SLASH_COMMANDS;

  const favoriteCommands = useMemo(() => {
    const byName = new Map<string, SlashCommandItem>();
    for (const cmd of effectiveCommands) byName.set(cmd.name, cmd);
    const out: SlashCommandItem[] = [];
    for (const name of favoriteCommandNames) {
      const cmd = byName.get(name);
      if (cmd) out.push(cmd);
    }
    return out;
  }, [effectiveCommands, favoriteCommandNames]);

  const favoriteCommandSet = useMemo(
    () => new Set(favoriteCommandNames),
    [favoriteCommandNames],
  );

  const unpinnedCommands = useMemo(
    () => effectiveCommands.filter((cmd) => !favoriteCommandSet.has(cmd.name)),
    [effectiveCommands, favoriteCommandSet],
  );

  const handleToggleFavoriteCommand = useCallback((name: string) => {
    setFavoriteCommandNames((prev) => {
      const next = toggleFavoriteCommand(prev, name);
      saveFavoriteCommands(next);
      return next;
    });
  }, []);

  const slashMatch = useMemo(
    () => (popoverDismissed ? null : detectSlashQuery(draftText, caretPos)),
    [draftText, caretPos, popoverDismissed],
  );

  const mentionMatch = useMemo(
    () => (popoverDismissed || slashMatch ? null : detectMentionQuery(draftText, caretPos)),
    [draftText, caretPos, popoverDismissed, slashMatch],
  );

  useEffect(() => {
    if (mentionMatch) {
      onQueryMentions(mentionMatch.query);
    }
  }, [mentionMatch, onQueryMentions]);

  const filteredSlash = useMemo(
    () => (slashMatch ? filterSlashCommands(effectiveCommands, slashMatch.query) : []),
    [effectiveCommands, slashMatch],
  );

  const mentionRecipients = useMemo(() => {
    const recipients = new Map<string, SessionSummary>();
    if (mentionMatch && session && !session.archived && onOpenPeer) {
      for (const peer of sessions) {
        if (!peer.archived && peer.id !== session.id) recipients.set(`@conversation:${peer.id}`, peer);
      }
    }
    return recipients;
  }, [Boolean(mentionMatch), sessions, session?.id, session?.archived, onOpenPeer]);

  const mergedMentionCandidates = useMemo((): readonly ContextMentionCandidate[] => {
    if (!mentionMatch) return [];
    const seen = new Set<string>();
    const combined: ContextMentionCandidate[] = [];

    const pushUnique = (item: ContextMentionCandidate) => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      if (item.kind === "conversation") {
        const target = mentionRecipients.get(item.value);
        if (target) {
          const project = projects.find((p) => p.id === target.projectId)?.name;
          const detail = [project, target.id.slice(-6), item.detail].filter(Boolean).join(" · ");
          combined.push({ ...item, detail });
          return;
        }
      }
      combined.push(item);
    };

    for (const c of contextCandidates) pushUnique(c);

    for (const s of sessions) {
      if (s.id === session?.id) continue;
      pushUnique({
        id: `conv:${s.id}`,
        kind: "conversation",
        label: s.title,
        detail: `${s.messageCount} messages`,
        value: `@conversation:${s.id}`,
      });
    }

    for (const t of terminals) {
      pushUnique({
        id: `term:${t.id}`,
        kind: "terminal",
        label: t.title,
        detail: `${t.shell} · ${t.cwd}`,
        value: `@terminal:${t.title.replace(/\s+/g, "-")}`,
      });
    }

    const q = mentionMatch.query.trim().toLowerCase();
    if (!q) return combined;
    return combined.filter((c) =>
      `${c.label} ${c.detail} ${c.value} ${MENTION_CATEGORY_META[c.kind].group}`
        .toLowerCase()
        .includes(q),
    );
  }, [mentionMatch, contextCandidates, sessions, session?.id, terminals, projects, mentionRecipients]);

  const activePopoverKind: "slash" | "mention" | null =
    slashMatch && filteredSlash.length > 0
      ? "slash"
      : mentionMatch && mergedMentionCandidates.length > 0
        ? "mention"
        : null;

  const popoverCount =
    activePopoverKind === "slash"
      ? filteredSlash.length
      : activePopoverKind === "mention"
        ? mergedMentionCandidates.length
        : 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [activePopoverKind, slashMatch?.query, mentionMatch?.query]);

  // Keep keyboard-selected `/` or `@` option scrolled into view
  useEffect(() => {
    if (!activePopoverKind || !popoverListRef.current) return;
    const activeEl = popoverListRef.current.querySelector<HTMLElement>('[aria-selected="true"]');
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, activePopoverKind]);

  // Auto-resize textarea height cleanly (up to 200px)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`;
  }, [draftText]);

  const ingestFiles = (files: FileList | readonly File[]) => {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return;

    const pending: Promise<ConversationAttachment>[] = fileArray.map(async (file) => {
      const isImage = file.type.startsWith("image/");
      const nativePath =
        (typeof window !== "undefined" ? window.zenshiBridge?.getPathForFile?.(file) : "") ||
        (file as File & { path?: string }).path ||
        "";
      const base: ConversationAttachment = {
        id: `att-${Math.random().toString(36).slice(2, 9)}`,
        kind: isImage ? "image" : "file",
        name: file.name || (isImage ? "pasted-image.png" : "attachment"),
        ...(nativePath ? { path: nativePath } : {}),
        mimeType: file.type || "application/octet-stream",
        sizeBytes: file.size,
      };
      if (isImage) {
        if (typeof FileReader === "undefined") return base;
        return await new Promise<ConversationAttachment>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => {
            resolve({
              ...base,
              ...(typeof reader.result === "string" ? { previewDataUrl: reader.result } : {}),
            });
          };
          reader.onerror = () => resolve(base);
          reader.readAsDataURL(file);
        });
      }

      if (file.size <= 256 * 1024) {
        try {
          const text =
            typeof file.text === "function"
              ? await file.text()
              : typeof FileReader !== "undefined"
                ? await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () =>
                      resolve(typeof reader.result === "string" ? reader.result : "");
                    reader.onerror = () => reject(reader.error);
                    reader.readAsText(file);
                  })
                : "";
          if (text && !text.includes("\u0000")) {
            return { ...base, textContent: text };
          }
        } catch {
          // Binary or unreadable file: fall back to path metadata
        }
      }
      return base;
    });

    void Promise.all(pending).then((added) => {
      onAttachmentsChange([...attachments, ...added]);
    });
  };

  const insertSlashCommand = (cmd: SlashCommandItem, matchOverride?: TokenTriggerMatch | null) => {
    const activeMatch = matchOverride ?? slashMatch;
    let next: { readonly text: string; readonly caretPosition: number };
    if (activeMatch) {
      next = applyTokenReplacement(draftText, activeMatch, cmd.name);
    } else if (draftText.trim().length === 0) {
      next = { text: `${cmd.name} `, caretPosition: cmd.name.length + 1 };
    } else {
      const pos = Math.max(0, Math.min(caretPos, draftText.length));
      const before = draftText.slice(0, pos);
      const after = draftText.slice(pos);
      const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
      const prefix = needsLeadingSpace ? " " : "";
      const needsTrailingSpace = after.length === 0 || !after.startsWith(" ");
      const suffix = needsTrailingSpace ? " " : "";
      const inserted = `${prefix}${cmd.name}${suffix}`;
      next = {
        text: `${before}${inserted}${after}`,
        caretPosition: before.length + inserted.length,
      };
    }
    commitDraftImmediate(next.text);
    setCaretPos(next.caretPosition);
    setPopoverDismissed(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.caretPosition, next.caretPosition);
      }
    });
  };

  const applySlashSelection = (cmd: SlashCommandItem) => {
    if (!slashMatch) return;
    insertSlashCommand(cmd, slashMatch);
  };

  const applyMentionSelection = (candidate: ContextMentionCandidate) => {
    if (!mentionMatch) return;
    const next = applyTokenReplacement(draftText, mentionMatch, candidate.value);
    commitDraftImmediate(next.text);
    setCaretPos(next.caretPosition);
    setPopoverDismissed(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.caretPosition, next.caretPosition);
      }
    });
  };

  const triggerSubmit = () => {
    if (holdReason) {
      if (canSubmit) onNotice?.(holdReason);
      return;
    }
    const firstWord = draftText.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (firstWord === "/compact") {
      const compactBlockReason = getCompactionBlockReason({
        isStreaming,
        hasPendingApproval,
        compactionPhase: compactionStatus?.phase,
        isZh: locale.startsWith("zh"),
      });
      if (compactBlockReason) {
        onNotice?.(compactBlockReason);
        return;
      }
    }
    const action = resolveSubmissionAction({
      isStreaming,
      midTurnMode,
      text: draftText,
      attachmentsCount: attachments.length,
    });
    if (action === "noop") return;
    if (draftSyncTimerRef.current) {
      clearTimeout(draftSyncTimerRef.current);
      draftSyncTimerRef.current = null;
    }
    const payloadText = draftText.trim();
    const nextVersion = bumpDraftVersion();
    clearPluginDraftUndoForSession(pluginUndoStackRef.current, activeDraftSessionKey);
    setCanUndoPluginDraft(false);
    lastSyncedDraftRef.current = "";
    setLocalDraftText("");
    publishDraftSnapshot("", 0, 0, nextVersion);
    setPreviewAttachmentId(null);
    setPreviewEditDraft("");
    onSubmit(payloadText, attachments);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      isImeCompositionEnterGuardActive({
        isComposingEvent: Boolean(event.nativeEvent?.isComposing),
        keyCode: event.keyCode,
        isComposingRefValue: isComposingRef.current,
        lastCompositionEndAt: compositionEndAtRef.current,
        now: Date.now(),
      })
    ) {
      return;
    }
    if (event.nativeEvent?.isComposing || event.keyCode === 229 || isComposingRef.current) {
      return;
    }
    if (activePopoverKind && popoverCount > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % popoverCount);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((prev) => (prev - 1 + popoverCount) % popoverCount);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        if (activePopoverKind === "slash") {
          const item = filteredSlash[activeIndex];
          if (item) applySlashSelection(item);
        } else {
          const item = mergedMentionCandidates[activeIndex];
          if (item) applyMentionSelection(item);
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setPopoverDismissed(true);
        return;
      }
    }

    if (event.key === "Tab" && event.shiftKey && onChangeExecutionPolicy) {
      event.preventDefault();
      const order: readonly ExecutionPolicyMode[] = [
        "plan",
        "request-review",
        "accept-edits",
        "proceed-in-sandbox",
        "always-proceed",
      ];
      const idx = order.indexOf(executionPolicy);
      const nextPolicy = order[(idx + 1) % order.length] ?? "request-review";
      onChangeExecutionPolicy(nextPolicy);
      return;
    }

    if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "t") {
      event.preventDefault();
      const order: readonly ReasoningEffort[] = ["none", "low", "medium", "high", "max"];
      const idx = order.indexOf(reasoningEffort);
      const nextEffort = order[(idx + 1) % order.length] ?? "medium";
      onChangeReasoningEffort(nextEffort);
      return;
    }

    if (sendKey === "ctrl-enter") {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (!event.repeat) triggerSubmit();
      }
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) triggerSubmit();
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (items) {
      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length > 0) {
        event.preventDefault();
        ingestFiles(files);
        return;
      }
    }

    const pastedText = event.clipboardData?.getData("text/plain") ?? "";
    if (pastedText) {
      const lineCount = pastedText.split(/\r?\n/).length;
      if (lineCount >= 25) {
        event.preventDefault();
        const chip: ConversationAttachment = {
          id: `att-paste-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          kind: "context",
          chipKind: "paste",
          name: locale.startsWith("zh")
            ? `粘贴代码片段 (${lineCount} 行)`
            : `Pasted Text (${lineCount} lines)`,
          mimeType: "text/plain",
          meta: { lineCount },
          sizeBytes: pastedText.length,
          textContent: pastedText,
        };
        onAttachmentsChange([...attachments, chip]);
      }
    }
  };

  const columnMaxStyle =
    conversationWidth === "full"
      ? { maxWidth: "100%" }
      : conversationWidth === "920px"
        ? { maxWidth: "920px" }
        : { maxWidth: "var(--zenshi-col-max)" };

  const contextUsed = session?.contextUsedTokens ?? 0;
  const contextWindow = Math.max(1, session?.contextWindowTokens ?? 200_000);
  const contextPct = Math.min(100, Math.round((contextUsed / contextWindow) * 100));
  const cacheHitPct = session?.cacheHitRatePct ?? 0;
  const estCostUsd = session?.estimatedCostUsd ?? 0;
  const canSubmit = draftText.trim().length > 0 || attachments.length > 0;
  const hasConversationMessages = (session?.messageCount ?? 0) > 0;

  const enabledEndpoints = useMemo(
    () => endpoints.filter((ep) => ep.enabled),
    [endpoints],
  );

  const activeEndpoint = useMemo(() => {
    if (enabledEndpoints.length === 0) return null;
    if (activeGroupId.startsWith("model/")) {
      return enabledEndpoints.find((e) => `model/${e.id}` === activeGroupId) ?? null;
    }
    return null;
  }, [enabledEndpoints, activeGroupId]);

  const activeEndpointDisplay = useMemo(
    () => (activeEndpoint ? formatEndpointWithProvider(activeEndpoint) : null),
    [activeEndpoint],
  );

  const activeGroupLabel = useMemo(() => {
    if (activeGroupId.startsWith("model/")) {
      if (activeEndpointDisplay) return activeEndpointDisplay.combined;
      const missing = endpoints.find((ep) => `model/${ep.id}` === activeGroupId);
      return `${missing?.model ?? activeGroupId} · ${locale.startsWith("zh") ? "不可用" : "Unavailable"}`;
    }
    if (enabledEndpoints.length === 0) return t("composer.configureModel");
    return routingGroups.find((g) => g.id === activeGroupId)?.label ?? activeGroupId;
  }, [activeEndpointDisplay, endpoints, enabledEndpoints, routingGroups, activeGroupId, locale, t]);

  const switchReason = describeRouteSwitch(latestRouteTrace, locale.startsWith("zh"));
  const switchedTo = latestRouteTrace?.status === "complete" && switchReason
    ? latestRouteTrace.targetModel ?? latestRouteTrace.targetNode
    : undefined;
  const effortBadgeFor = (effort: ReasoningEffort): string => {
    switch (effort) {
      case "none":
        return t("composer.thinkOff");
      case "low":
        return t("composer.thinkLow");
      case "medium":
        return t("composer.thinkMed");
      case "high":
        return t("composer.thinkHigh");
      case "xhigh":
        return t("composer.thinkXHigh");
      case "max":
        return t("composer.thinkMax");
    }
  };

  const isZhLocale = locale.startsWith("zh");

  const normalizedPermMode: "plan" | "review" | "accept-edits" | "auto" | "turbo" =
    executionPolicy === "plan"
      ? "plan"
      : executionPolicy === "accept-edits"
        ? "accept-edits"
        : executionPolicy === "always-proceed"
          ? "turbo"
          : executionPolicy === "proceed-in-sandbox"
            ? "auto"
            : "review";

  const permissionShortLabel =
    normalizedPermMode === "plan"
      ? isZhLocale
        ? "规划只读"
        : "Plan"
      : normalizedPermMode === "accept-edits"
        ? isZhLocale
          ? "接受编辑"
          : "Accept edits"
        : normalizedPermMode === "turbo"
          ? t("composer.permTurbo")
          : normalizedPermMode === "auto"
            ? t("composer.permAuto")
            : t("composer.permReview");

  const executionPolicyLabel =
    executionPolicy === "plan"
      ? isZhLocale
        ? "规划只读模式"
        : "Plan Mode (Read-Only)"
      : executionPolicy === "accept-edits"
        ? isZhLocale
          ? "自动接受文件编辑"
          : "Accept File Edits"
        : executionPolicy === "always-proceed"
          ? t("settings.policy.alwaysProceed")
          : executionPolicy === "request-review"
            ? t("settings.policy.requestReview")
            : executionPolicy === "proceed-in-sandbox"
              ? t("settings.policy.proceedInSandbox")
              : t("settings.policy.strict");

  const teardownAudioCapture = async () => {
    const sess = audioSessionRef.current;
    audioSessionRef.current = null;
    if (!sess) return null;
    if (sess.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(sess.rafId);
    }
    if (sess.timerId !== null) {
      clearInterval(sess.timerId);
    }
    // Flush final partial PCM frame if running on AudioWorkletNode
    if ("port" in sess.captureNode && sess.captureNode.port) {
      const workletPort = sess.captureNode.port;
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 120);
        const prevHandler = workletPort.onmessage;
        workletPort.onmessage = (ev: MessageEvent) => {
          if (ev.data === "done") {
            clearTimeout(timeout);
            resolve();
            return;
          }
          if (prevHandler) {
            prevHandler.call(workletPort, ev);
          }
        };
        try {
          workletPort.postMessage("stop");
        } catch {
          clearTimeout(timeout);
          resolve();
        }
      });
    }
    try {
      sess.captureNode.disconnect();
      sess.sinkGain.disconnect();
    } catch {
      // Ignore disconnect error
    }
    for (const track of sess.stream.getTracks()) {
      track.stop();
    }
    void sess.ctx.close().catch(() => {});
    return sess;
  };

  useEffect(() => {
    return () => {
      void teardownAudioCapture();
    };
  }, []);

  const handleCancelVoiceDictation = () => {
    voiceAutoSendRef.current = false;
    void teardownAudioCapture();
    setIsDictating(false);
    setDictationSeconds(0);
  };

  const handleFinishVoiceDictation = async () => {
    const shouldAutoSend = voiceAutoSendRef.current;
    voiceAutoSendRef.current = false;
    const captured = await teardownAudioCapture();
    setIsDictating(false);
    setDictationSeconds(0);
    if (!captured || captured.chunks.length === 0) {
      return;
    }

    setIsTranscribing(true);
    setVoiceErrorBanner(null);
    try {
      const wavB64 = encodeMonoWavBase64(captured.chunks, captured.sampleRate, 16_000);
      if (onTranscribeVoice) {
        const res = await onTranscribeVoice(wavB64, locale);
        if (res.ok && res.text.trim().length > 0) {
          if (draftSessionIdRef.current !== (session?.id ?? null)) return;
          const clean = res.text.trim();
          const draft = draftTextRef.current.trim();
          const next = draft ? `${draft} ${clean}` : clean;
          if (shouldAutoSend && !canStopRef.current) {
            const nextVersion = bumpDraftVersion();
            clearPluginDraftUndoForSession(pluginUndoStackRef.current, activeDraftSessionKey);
            setCanUndoPluginDraft(false);
            lastSyncedDraftRef.current = "";
            setLocalDraftText("");
            publishDraftSnapshot("", 0, 0, nextVersion);
            onSubmit(next, attachments);
          } else {
            commitDraftImmediate(next);
            setCaretPos(next.length);
            requestAnimationFrame(() => textareaRef.current?.focus());
          }
        } else {
          setVoiceErrorBanner(
            !res.error
              ? t("composer.voiceNoSpeech")
              : locale.startsWith("zh") && !/[\u4e00-\u9fff]/.test(res.error)
                ? t("composer.voiceUnsupported")
                : res.error,
          );
        }
      }
    } catch (err) {
      setVoiceErrorBanner(
        err instanceof Error ? err.message : t("composer.voiceUnsupported"),
      );
    } finally {
      setIsTranscribing(false);
    }
  };

  const handleToggleVoiceDictation = async (autoSend = false) => {
    if (isTranscribing) return;
    if (isDictating) {
      await handleFinishVoiceDictation();
      return;
    }
    voiceAutoSendRef.current = autoSend;
    setVoiceOverlayMode(autoSend ? "stage" : "inline");

    setVoiceErrorBanner(null);
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setVoiceErrorBanner(t("composer.voiceUnsupported"));
      onNotice?.(t("composer.voiceUnsupported"));
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
        },
      });
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      const sinkGain = ctx.createGain();
      sinkGain.gain.value = 0;
      const chunks: Float32Array[] = [];

      let captureNode: AudioWorkletNode | ScriptProcessorNode | null = null;
      if (ctx.audioWorklet && typeof AudioWorkletNode === "function") {
        try {
          const workletUrl = new URL("./audio-processor.js", window.location.href).href;
          await ctx.audioWorklet.addModule(workletUrl);
          const workletNode = new AudioWorkletNode(ctx, "zenshi-audio-capture");
          workletNode.port.onmessage = (ev: MessageEvent) => {
            if (ev.data instanceof ArrayBuffer) {
              chunks.push(new Float32Array(ev.data));
            }
          };
          captureNode = workletNode;
        } catch {
          // Fall back cleanly if file:// protocol or headless test restricts AudioWorklet module loading
          captureNode = null;
        }
      }

      if (!captureNode) {
        const scriptProc = ctx.createScriptProcessor(4096, 1, 1);
        scriptProc.onaudioprocess = (ev) => {
          const channel = ev.inputBuffer.getChannelData(0);
          chunks.push(new Float32Array(channel));
        };
        captureNode = scriptProc;
      }

      source.connect(analyser);
      analyser.connect(captureNode);
      captureNode.connect(sinkGain);
      sinkGain.connect(ctx.destination);

      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const startedAt = Date.now();
      const timerId = setInterval(() => {
        setDictationSeconds(Math.floor((Date.now() - startedAt) / 1000));
      }, 250);

      let rafId: number | null = null;
      const pumpWaveform = () => {
        analyser.getByteFrequencyData(freqData);
        const bars: number[] = [];
        for (let i = 0; i < 20; i += 1) {
          const bin = freqData[i % freqData.length] ?? 0;
          bars.push(Math.max(0.16, Math.min(1, bin / 220)));
        }
        setWaveBars(bars);
        rafId = requestAnimationFrame(pumpWaveform);
        if (audioSessionRef.current) {
          audioSessionRef.current.rafId = rafId;
        }
      };
      rafId = requestAnimationFrame(pumpWaveform);

      audioSessionRef.current = {
        stream,
        ctx,
        captureNode,
        sinkGain,
        chunks,
        sampleRate: ctx.sampleRate,
        rafId,
        timerId,
      };
      setDictationSeconds(0);
      setIsDictating(true);
    } catch {
      setIsDictating(false);
      setVoiceErrorBanner(t("composer.voiceUnsupported"));
      onNotice?.(t("composer.voiceUnsupported"));
    }
  };

  const showMascot = mascotStyle !== "off" && hasConversationMessages;

  return (
    <div
      className={`zenshi-stage-enter relative z-10 shrink-0 bg-transparent px-4 pb-6 ${
        showMascot ? "pt-12" : "pt-2"
      }`}
      data-testid="composer-region"
    >
      <div ref={composerRootRef} className="relative mx-auto w-full" style={columnMaxStyle}>
        {/* Floating `/` Slash Command Popover */}
        {activePopoverKind === "slash" ? (
          <div
            ref={popoverListRef}
            role="listbox"
            aria-label={locale.startsWith("zh") ? "斜杠命令" : "Slash commands"}
            className="absolute right-0 bottom-full left-0 z-30 mb-2 max-h-64 overflow-y-auto rounded-xl border border-zenshi-border-strong bg-zenshi-card py-1"
            style={{ boxShadow: "var(--zenshi-shadow-md)" }}
            data-testid="slash-command-popover"
          >
            <div className="flex items-center justify-between border-b border-zenshi-border px-3 py-1.5 text-[11px] font-medium text-zenshi-muted">
              <span className="inline-flex items-center gap-1.5">
                <Slash className="h-3 w-3" aria-hidden="true" />
                <span>{t("composer.commands")}</span>
              </span>
              <span className="font-mono tabular-nums">{filteredSlash.length}</span>
            </div>
            {filteredSlash.map((cmd, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={cmd.name}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => applySlashSelection(cmd)}
                  className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs transition-colors duration-150 ease-out motion-reduce:transition-none ${
                    selected ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg" : "text-zenshi-fg-secondary"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 font-mono font-semibold text-zenshi-fg">
                      {cmd.name}
                    </span>
                    <span className="truncate text-zenshi-muted">
                      {locale.startsWith("zh")
                        ? (SLASH_DESCRIPTIONS_ZH[cmd.name] ?? cmd.description)
                        : cmd.description}
                    </span>
                  </span>
                  {cmd.usage ? (
                    <span className="hidden shrink-0 font-mono text-[11px] text-zenshi-muted sm:inline">
                      {cmd.usage}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Floating `@` Context Mention Popover */}
        {activePopoverKind === "mention" ? (
          <div
            ref={popoverListRef}
            role="listbox"
            aria-label="Context mentions"
            className="absolute right-0 bottom-full left-0 z-30 mb-2 max-h-64 overflow-y-auto rounded-xl border border-zenshi-border-strong bg-zenshi-card py-1"
            style={{ boxShadow: "var(--zenshi-shadow-md)" }}
            data-testid="mention-popover"
          >
            <div className="flex items-center justify-between border-b border-zenshi-border px-3 py-1.5 text-[11px] font-medium text-zenshi-muted">
              <span className="inline-flex items-center gap-1.5">
                <AtSign className="h-3 w-3" aria-hidden="true" />
                <span>{t("composer.mentions")}</span>
              </span>
              <span className="font-mono tabular-nums">{mergedMentionCandidates.length}</span>
            </div>
            {mergedMentionCandidates.map((item, idx) => {
              const selected = idx === activeIndex;
              const meta = MENTION_CATEGORY_META[item.kind];
              const recipient = item.kind === "conversation" && mentionRecipients.get(item.value);
              return (
                <div key={item.id} className="flex items-center" onMouseEnter={() => setActiveIndex(idx)}>
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => applyMentionSelection(item)}
                  className={`flex min-w-0 flex-1 items-center justify-between gap-3 px-3 py-1.5 text-left text-xs transition-colors duration-150 ease-out motion-reduce:transition-none ${
                    selected ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg" : "text-zenshi-fg-secondary"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <MentionKindIcon kind={item.kind} />
                    <span className="max-w-[60%] truncate font-medium text-zenshi-fg">{item.label}</span>
                    <span className="truncate font-mono text-[11px] text-zenshi-muted">
                      {item.detail}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 text-[11px] text-zenshi-muted">
                    {meta.group}
                  </span>
                </button>
                {recipient && onOpenPeer && session ? (
                  <button
                    type="button"
                    data-testid="mention-send-message"
                    aria-label={isZhLocale ? `向 ${recipient.title} 发送消息` : `Send message to ${recipient.title}`}
                    title={isZhLocale ? "发送消息" : "Send message"}
                    className="mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-zenshi-primary"
                    onClick={() => {
                      setPopoverDismissed(true);
                      onOpenPeer({ sessionId: session.id, to: recipient.id });
                    }}
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Single Crisp Elevated Composer Card (`rounded-2xl`, `1px --zenshi-composer-ring`) + Below-Card Chin */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingFiles(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDraggingFiles(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingFiles(false);
            if (e.dataTransfer.files.length > 0) {
              ingestFiles(e.dataTransfer.files);
            }
          }}
          className="relative"
        >
          {/* Plugin UI Slot: composer.above */}
          {abovePluginSlots.length > 0 ? (
            <div
              data-testid="composer-plugin-slots-above"
              className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1"
            >
              {abovePluginSlots.map((slot) => {
                const actionId = resolvePluginSlotActionId(slot);
                const matchedAction = pluginComposerActions.find((a) => a.id === actionId);
                const clickable = Boolean(actionId && onInvokeComposerAction);
                const toneClass =
                  slot.tone === "primary"
                    ? "border-zenshi-primary/30 bg-zenshi-primary/10 text-zenshi-primary"
                    : slot.tone === "success"
                      ? "border-zenshi-border bg-[var(--zenshi-fill-subtle)] text-zenshi-fg"
                      : slot.tone === "warning"
                        ? "border-zenshi-border bg-[var(--zenshi-warning-soft)] text-zenshi-warning"
                        : slot.tone === "danger"
                          ? "border-zenshi-border bg-zenshi-danger/10 text-zenshi-danger"
                          : "border-zenshi-border bg-zenshi-card text-zenshi-fg-secondary";
                return clickable ? (
                  <button
                    key={slot.id}
                    type="button"
                    data-testid={`composer-slot-${slot.id}`}
                    title={slot.tooltip ?? slot.label}
                    onClick={() => {
                      if (actionId) triggerPluginComposerAction(
                        matchedAction ?? { id: actionId, pluginId: slot.pluginId, label: slot.label },
                      );
                    }}
                    className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${toneClass}`}
                  >
                    {slot.icon ? <PluginActionIcon name={slot.icon} className="h-3 w-3 shrink-0" /> : null}
                    <span className="truncate">{slot.label}</span>
                  </button>
                ) : (
                  <span
                    key={slot.id}
                    data-testid={`composer-slot-${slot.id}`}
                    title={slot.tooltip ?? slot.label}
                    className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium ${toneClass}`}
                  >
                    {slot.icon ? <PluginActionIcon name={slot.icon} className="h-3 w-3 shrink-0" /> : null}
                    <span className="truncate">{slot.label}</span>
                  </span>
                );
              })}
            </div>
          ) : null}

          {/* Perched Zenshi Starflower Ink Spirit Mascot & Swarm Sprouts along Top Roof Rim (Active Threads Only) */}
          {showMascot ? (
            <ComposerMascotRig
              styleMode={mascotStyle}
              {...(pluginMascots.length > 0 ? { pluginMascots } : {})}
              isStreaming={isStreaming}
              isThinking={isThinking}
              hasError={hasError}
              hasPendingApproval={hasPendingApproval}
              {...(activeToolName ? { activeToolName } : {})}
              activeGoalRunning={activeGoalRunning}
              swarmWorkerCount={swarmWorkerCount}
              reasoningEffort={reasoningEffort}
              draftText={draftText}
              caretRatio={
                draftText.length > 0 ? Math.min(1, Math.max(0, caretPos / draftText.length)) : 0.5
              }
              isInputFocused={isInputFocused}
              yieldPeek={Boolean(activePopoverKind || openMenu || previewAttachment)}
              reducedMotion={reducedMotion}
            />
          ) : null}

          <span className="sr-only">{t("composer.contextPct", { pct: contextPct })}</span>

          {/* Crisp Single Elevated Input Card (`rounded-2xl`, proximity specular rim) */}
          <div
            ref={composerCardRef}
            onPointerMove={(e) => {
              if (reducedMotion || !composerCardRef.current) return;
              const rect = composerCardRef.current.getBoundingClientRect();
              const relX = Math.round(e.clientX - rect.left);
              composerCardRef.current.style.setProperty("--zenshi-rim-x", `${relX}px`);
              composerCardRef.current.style.setProperty("--zenshi-rim-alpha", "1");
            }}
            onPointerLeave={() => {
              if (!composerCardRef.current) return;
              composerCardRef.current.style.setProperty(
                "--zenshi-rim-alpha",
                isInputFocused && !reducedMotion ? "0.65" : "0",
              );
            }}
            className={`zenshi-composer-elevated zenshi-composer-optical-rim rounded-2xl px-4 pt-3 pb-2.5 motion-reduce:transition-none ${
              isDraggingFiles ? "ring-2 ring-zenshi-primary" : ""
            }`}
          >
            {/* Attachment Chips */}
            {attachments.length > 0 ? (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-1 rounded-md bg-zenshi-surface pl-2 pr-1 py-0.5 text-xs text-zenshi-fg-secondary"
                  >
                    <button
                      type="button"
                      onClick={() => openAttachmentModal(att)}
                      className="inline-flex min-h-[24px] items-center gap-1.5 text-left hover:text-zenshi-fg"
                    >
                      {att.kind === "image" && att.previewDataUrl ? (
                        <img
                          src={att.previewDataUrl}
                          alt={att.name}
                          className="h-4 w-4 rounded-md object-cover"
                        />
                      ) : att.kind === "image" ? (
                        <ImageIcon className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      ) : att.chipKind === "folder" ? (
                        <Folder className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      ) : att.chipKind === "browser-element" || att.chipKind === "browser-page" ? (
                        <Monitor className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                      ) : att.chipKind === "console-errors" ? (
                        <Terminal className="h-3.5 w-3.5 text-zenshi-danger" aria-hidden="true" />
                      ) : att.chipKind === "mcp-resource" ? (
                        <Plug className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      ) : att.chipKind === "paste" ? (
                        <FileText className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      ) : (
                        <Paperclip className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      )}
                      <span className="max-w-44 truncate">{att.name}</span>
                      {att.sizeBytes !== undefined ? (
                        <span className="tabular-nums text-[11px] text-zenshi-muted">
                          {formatByteSize(att.sizeBytes)}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (previewAttachmentId === att.id) {
                          closeAttachmentModal();
                        }
                        onAttachmentsChange(attachments.filter((item) => item.id !== att.id));
                      }}
                      aria-label={`Remove ${att.name}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            {previewAttachment && typeof document !== "undefined"
              ? createPortal(
                  <div
                    data-state="open"
                    className="zenshi-scrim fixed inset-0 z-[120] flex items-center justify-center p-4"
                    style={{ backgroundColor: "var(--zenshi-scrim)" }}
                    onClick={closeAttachmentModal}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        closeAttachmentModal();
                      }
                    }}
                  >
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-label={previewAttachment.name}
                      data-testid="composer-attachment-modal"
                      data-state="open"
                      onClick={(e) => e.stopPropagation()}
                      className="zenshi-dialog flex max-h-[min(85vh,calc(100vh-2rem))] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zenshi-border bg-zenshi-bg text-xs shadow-2xl"
                    >
                      {/* Fixed Header */}
                      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zenshi-border px-4 py-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-sm font-medium text-zenshi-fg">
                            {previewAttachment.chipKind === "paste"
                              ? locale.startsWith("zh")
                                ? "粘贴代码片段"
                                : "Pasted text"
                              : previewAttachment.name}
                          </span>
                          {previewAttachment.textContent !== undefined ? (
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                              {locale.startsWith("zh")
                                ? `${previewEditDraft.split(/\r?\n/).length} 行 · ${formatByteSize(previewEditDraft.length)}`
                                : `${previewEditDraft.split(/\r?\n/).length} lines · ${formatByteSize(previewEditDraft.length)}`}
                            </span>
                          ) : previewAttachment.sizeBytes !== undefined ? (
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                              {formatByteSize(previewAttachment.sizeBytes)}
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={closeAttachmentModal}
                          aria-label={t("common.cancel")}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>

                      {/* Scrollable / Flexible Body */}
                      {previewAttachment.previewDataUrl ? (
                        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-zenshi-card p-4">
                          <img
                            src={previewAttachment.previewDataUrl}
                            alt={previewAttachment.name}
                            className="max-h-full max-w-full rounded-md object-contain"
                          />
                        </div>
                      ) : previewAttachment.textContent !== undefined ? (
                        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-zenshi-card">
                          <textarea
                            value={previewEditDraft}
                            onChange={(e) => setPreviewEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                                e.preventDefault();
                                if (previewEditDraft !== (previewAttachment.textContent ?? "")) {
                                  saveAttachmentEdit(previewAttachment, previewEditDraft);
                                }
                              }
                            }}
                            aria-label={
                              locale.startsWith("zh") ? "编辑粘贴代码片段" : "Edit pasted text"
                            }
                            data-testid="pasted-attachment-editor"
                            spellCheck={false}
                            className="min-h-[240px] w-full flex-1 resize-none overflow-y-auto bg-transparent px-4 py-3 font-mono text-xs leading-relaxed text-zenshi-fg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--zenshi-focus-ring)]"
                          />
                        </div>
                      ) : (
                        <div className="flex min-h-0 flex-1 flex-col overflow-auto bg-zenshi-card p-4">
                          <pre className="font-mono text-[11px] text-zenshi-fg-secondary">
                            {previewAttachment.path ?? previewAttachment.name}
                          </pre>
                        </div>
                      )}

                      {/* Fixed Footer */}
                      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-zenshi-border px-4 py-3">
                        <button
                          type="button"
                          data-testid="pasted-attachment-remove-btn"
                          onClick={() => {
                            const targetId = previewAttachment.id;
                            closeAttachmentModal();
                            onAttachmentsChange(attachments.filter((item) => item.id !== targetId));
                          }}
                          className="inline-flex h-8 items-center rounded-md px-2.5 text-xs text-zenshi-danger outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                        >
                          {locale.startsWith("zh") ? "移除" : "Remove"}
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={closeAttachmentModal}
                            className="inline-flex h-8 items-center rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                          >
                            {t("common.cancel")}
                          </button>
                          {previewAttachment.textContent !== undefined ? (
                            <button
                              type="button"
                              data-testid="pasted-attachment-save-btn"
                              disabled={previewEditDraft === (previewAttachment.textContent ?? "")}
                              onClick={() =>
                                saveAttachmentEdit(previewAttachment, previewEditDraft)
                              }
                              className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3.5 text-xs font-medium text-zenshi-primary-fg outline-none transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-45 motion-reduce:transition-none"
                            >
                              {locale.startsWith("zh") ? "保存" : "Save"}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>,
                  document.body,
                )
              : null}

            <CompactionStatusStrip
              status={compactionStatus}
              {...(onDismissCompactionStatus ? { onDismiss: onDismissCompactionStatus } : {})}
            />

            {voiceErrorBanner ? (
              <div
                role="status"
                data-testid="composer-voice-status"
                className="mb-2 flex items-center justify-between gap-2 rounded-md bg-[var(--zenshi-warning-soft)] px-3 py-1.5 text-xs text-zenshi-warning"
              >
                <span className="truncate">{voiceErrorBanner}</span>
                <button
                  type="button"
                  onClick={() => setVoiceErrorBanner(null)}
                  aria-label="Dismiss voice notice"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md hover:bg-[var(--zenshi-hover)]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ) : null}

            {/* Non-Blocking Inline Dictation Strip (keeps chat & code editor fully visible) */}
            {voiceOverlayMode === "inline" && (isDictating || isTranscribing) ? (
              <div
                role="status"
                data-testid="composer-inline-dictation"
                className="mb-2 flex items-center justify-between gap-3 rounded-xl border border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)] px-3 py-1.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-zenshi-danger" />
                  <span className="font-mono tabular-nums text-zenshi-fg">
                    {isTranscribing
                      ? locale.startsWith("zh")
                        ? "转写中…"
                        : "Transcribing…"
                      : `${Math.floor(dictationSeconds / 60)}:${String(dictationSeconds % 60).padStart(2, "0")}`}
                  </span>
                  <div className="flex h-4 items-center gap-0.5" aria-hidden="true">
                    {waveBars.slice(0, 16).map((lv, idx) => (
                      <span
                        key={idx}
                        className="w-0.5 rounded-full bg-zenshi-fg transition-all duration-75"
                        style={{ height: `${Math.round(Math.max(3, lv * 15))}px` }}
                      />
                    ))}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={handleCancelVoiceDictation}
                    className="inline-flex h-6 items-center rounded-md px-2 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    disabled={isTranscribing}
                    onClick={() => void handleFinishVoiceDictation()}
                    className="inline-flex h-6 items-center gap-1 rounded-md bg-zenshi-fg px-2.5 text-[11px] font-medium text-zenshi-card disabled:opacity-45"
                  >
                    <Check className="h-3 w-3" aria-hidden="true" />
                    <span>{locale.startsWith("zh") ? "完成" : "Done"}</span>
                  </button>
                </div>
              </div>
            ) : null}

            {/* Main Borderless Input Textarea + Optional Smooth Glide Caret */}
            <div className="relative">
              {smoothCaret && !reducedMotion ? (
                <>
                  <div
                    ref={caretMirrorRef}
                    aria-hidden="true"
                    className="pointer-events-none invisible fixed -top-96 left-0 overflow-hidden whitespace-pre-wrap break-words"
                  >
                    <span>{draftText.slice(0, caretPos)}</span>
                    <span ref={caretMarkerRef}>&#8203;</span>
                  </div>
                  {floatingCaret.active ? (
                    <span
                      aria-hidden="true"
                      data-testid="zenshi-smooth-caret"
                      className={`pointer-events-none absolute top-0 left-0 w-0.5 rounded-full ${
                        floatingCaret.typingHold ? "opacity-100" : "opacity-95"
                      }`}
                      style={{
                        height: `${floatingCaret.h}px`,
                        backgroundColor: "var(--zenshi-caret-bg)",
                        boxShadow: "0 0 6px var(--zenshi-caret-glow)",
                        transform: `translate3d(${floatingCaret.x}px, ${floatingCaret.y}px, 0)`,
                        transition: "transform 65ms var(--zenshi-ease-expo-out)",
                      }}
                    />
                  ) : null}
                </>
              ) : null}

              <textarea
                ref={textareaRef}
                value={draftText}
                onFocus={(e) => {
                  setOpenMenu(null);
                  setIsInputFocused(true);
                  const st = e.currentTarget.selectionStart ?? 0;
                  const en = e.currentTarget.selectionEnd ?? st;
                  setSelectionCollapsed(st === en);
                  publishDraftSnapshot(draftTextRef.current, st, en);
                  if (!reducedMotion && composerCardRef.current) {
                    composerCardRef.current.style.setProperty("--zenshi-rim-alpha", "0.65");
                  }
                }}
                onBlur={(e) => {
                  setIsInputFocused(false);
                  const st = e.currentTarget.selectionStart ?? lastSelectionRef.current.start;
                  const en = e.currentTarget.selectionEnd ?? st;
                  publishDraftSnapshot(draftTextRef.current, st, en);
                  if (draftSyncTimerRef.current) {
                    clearTimeout(draftSyncTimerRef.current);
                    draftSyncTimerRef.current = null;
                    lastSyncedDraftRef.current = draftTextRef.current;
                    onDraftChange(draftTextRef.current, getCurrentDraftVersion());
                  }
                  if (composerCardRef.current) {
                    composerCardRef.current.style.setProperty("--zenshi-rim-alpha", "0");
                  }
                }}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  isComposingRef.current = false;
                  compositionEndAtRef.current = Date.now();
                  const st = e.currentTarget.selectionStart ?? e.currentTarget.value.length;
                  const en = e.currentTarget.selectionEnd ?? st;
                  setCaretPos(st);
                  setSelectionCollapsed(st === en);
                  publishDraftSnapshot(e.currentTarget.value, st, en);
                }}
                onSelect={(e) => {
                  const st = e.currentTarget.selectionStart ?? 0;
                  const en = e.currentTarget.selectionEnd ?? st;
                  setCaretPos(st);
                  setSelectionCollapsed(st === en);
                  publishDraftSnapshot(draftTextRef.current, st, en);
                }}
                onChange={(e) => {
                  setPopoverDismissed(false);
                  const st = e.target.selectionStart ?? e.target.value.length;
                  const en = e.target.selectionEnd ?? st;
                  scheduleDraftSync(e.target.value, st, en);
                  setCaretPos(st);
                  setSelectionCollapsed(st === en);
                  setFloatingCaret((prev) => (prev.typingHold ? prev : { ...prev, typingHold: true }));
                  if (typingHoldTimerRef.current) clearTimeout(typingHoldTimerRef.current);
                  typingHoldTimerRef.current = setTimeout(() => {
                    setFloatingCaret((prev) => (prev.typingHold ? { ...prev, typingHold: false } : prev));
                  }, 360);
                }}
                onClick={(e) => {
                  setOpenMenu(null);
                  const st = e.currentTarget.selectionStart ?? draftText.length;
                  const en = e.currentTarget.selectionEnd ?? st;
                  setCaretPos(st);
                  setSelectionCollapsed(st === en);
                  publishDraftSnapshot(draftTextRef.current, st, en);
                }}
                onKeyUp={(e) => {
                  const st = e.currentTarget.selectionStart ?? draftText.length;
                  const en = e.currentTarget.selectionEnd ?? st;
                  setCaretPos(st);
                  setSelectionCollapsed(st === en);
                  publishDraftSnapshot(draftTextRef.current, st, en);
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                rows={1}
                placeholder={
                  holdReason ? (isZhLocale ? "起草下一条消息…" : "Draft your next message…")
                    : isStreaming ? t("composer.placeholderStreaming") : t("composer.placeholder")
                }
                aria-label="Message composer"
                data-testid="agent-input-box"
                style={floatingCaret.active ? { caretColor: "transparent" } : undefined}
                className="zenshi-bare-input min-h-9 w-full resize-none bg-transparent text-sm leading-relaxed text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
              />
            </div>

            {/* Bottom Action Toolbar inside White Input Card */}
            <div
              className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs"
              data-testid="input-box-bottom-toolbar"
            >
              {/* Left Cluster: `+` Attach + `✦ Model / Router + Effort ▾` */}
              <div className="flex flex-wrap items-center gap-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) {
                      ingestFiles(e.target.files);
                      e.target.value = "";
                    }
                  }}
                />
                <div className="relative">
                  <button
                    type="button"
                    data-testid="add-context-button"
                    aria-expanded={openMenu === "add-context"}
                    onClick={() => {
                      setMcpResourcesOpen(false);
                      setPlusView("root");
                      setOpenMenu((m) => (m === "add-context" ? null : "add-context"));
                    }}
                    aria-label={locale.startsWith("zh") ? "添加上下文" : "Add Context"}
                    title={locale.startsWith("zh") ? "添加上下文" : "Add Context"}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-full outline-none transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      openMenu === "add-context"
                        ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    }`}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>

                  {openMenu === "add-context" ? (
                    <div
                      role="menu"
                      data-testid="add-context-popover"
                      aria-label={
                        plusView === "favorites"
                          ? t("composer.favorites.title")
                          : locale.startsWith("zh")
                            ? "添加上下文"
                            : "Add Context"
                      }
                      className={`absolute bottom-full left-0 z-40 mb-2 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1.5 text-xs ${
                        plusView === "favorites" ? "w-72" : "w-56"
                      }`}
                      style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                    >
                      {plusView === "favorites" ? (
                        <div data-testid="composer-favorites-view">
                          <div className="mb-1 flex items-center gap-1.5 border-b border-zenshi-border pb-1.5">
                            <button
                              type="button"
                              data-testid="composer-favorites-back"
                              aria-label={locale.startsWith("zh") ? "返回" : "Back"}
                              title={locale.startsWith("zh") ? "返回" : "Back"}
                              onClick={() => setPlusView("root")}
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                            >
                              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <span className="truncate text-xs font-medium text-zenshi-fg">
                              {t("composer.favorites.title")}
                            </span>
                            {favoriteCommands.length > 0 ? (
                              <span className="ml-auto shrink-0 rounded-full bg-[var(--zenshi-fill-muted)] px-1.5 py-0.5 font-mono text-[11px] leading-none text-zenshi-muted tabular-nums">
                                {favoriteCommands.length}
                              </span>
                            ) : null}
                          </div>

                          <div className="max-h-72 overflow-y-auto">
                            {favoriteCommands.length > 0 ? (
                              <div className="flex flex-col gap-0.5">
                                {favoriteCommands.map((cmd) => (
                                  <div
                                    key={cmd.name}
                                    className="group flex min-h-8 items-center gap-1 rounded-md px-1 transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      data-testid={`composer-favorite-item-${cmd.name.slice(1)}`}
                                      onClick={() => {
                                        setOpenMenu(null);
                                        insertSlashCommand(cmd);
                                      }}
                                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 text-left outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                                    >
                                      <span className="shrink-0 font-mono text-xs font-medium text-zenshi-fg">
                                        {cmd.name}
                                      </span>
                                      <span className="truncate text-[11px] text-zenshi-muted">
                                        {locale.startsWith("zh")
                                          ? (SLASH_DESCRIPTIONS_ZH[cmd.name] ?? cmd.description)
                                          : cmd.description}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      data-testid={`composer-favorite-toggle-${cmd.name.slice(1)}`}
                                      aria-pressed={true}
                                      aria-label={`${t("composer.favorites.unpin")} ${cmd.name}`}
                                      title={t("composer.favorites.unpin")}
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        handleToggleFavoriteCommand(cmd.name);
                                      }}
                                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-warning outline-none transition-colors duration-150 hover:bg-[var(--zenshi-fill-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                                    >
                                      <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="px-2 py-1.5 text-[11px] text-zenshi-muted">
                                {t("composer.favorites.empty")}
                              </div>
                            )}

                            {unpinnedCommands.length > 0 ? (
                              <div
                                className={`flex flex-col gap-0.5 ${
                                  favoriteCommands.length > 0
                                    ? "mt-1.5 border-t border-zenshi-border pt-1.5"
                                    : ""
                                }`}
                              >
                                {unpinnedCommands.map((cmd) => (
                                  <div
                                    key={cmd.name}
                                    className="group flex min-h-8 items-center gap-1 rounded-md px-1 transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      data-testid={`composer-favorite-item-${cmd.name.slice(1)}`}
                                      onClick={() => {
                                        setOpenMenu(null);
                                        insertSlashCommand(cmd);
                                      }}
                                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 text-left outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                                    >
                                      <span className="shrink-0 font-mono text-xs font-medium text-zenshi-fg">
                                        {cmd.name}
                                      </span>
                                      <span className="truncate text-[11px] text-zenshi-muted">
                                        {locale.startsWith("zh")
                                          ? (SLASH_DESCRIPTIONS_ZH[cmd.name] ?? cmd.description)
                                          : cmd.description}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      data-testid={`composer-favorite-toggle-${cmd.name.slice(1)}`}
                                      aria-pressed={false}
                                      aria-label={`${t("composer.favorites.pin")} ${cmd.name}`}
                                      title={t("composer.favorites.pin")}
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        handleToggleFavoriteCommand(cmd.name);
                                      }}
                                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted/50 outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] transition-colors duration-150 hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-warning focus-visible:text-zenshi-warning group-hover:text-zenshi-muted motion-reduce:transition-none"
                                    >
                                      <Star className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        <>
                          {favoriteCommands.length > 0 ? (
                            <div className="mb-1 flex max-h-36 flex-col gap-0.5 overflow-y-auto">
                              {favoriteCommands.map((cmd) => (
                                <button
                                  key={cmd.name}
                                  type="button"
                                  role="menuitem"
                                  data-testid={`composer-plus-favorite-${cmd.name.slice(1)}`}
                                  onClick={() => {
                                    setOpenMenu(null);
                                    insertSlashCommand(cmd);
                                  }}
                                  className="flex min-h-[32px] w-full items-center gap-2 rounded-md px-2 py-1 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                                >
                                  <Star
                                    className="h-3 w-3 shrink-0 fill-current text-zenshi-warning"
                                    aria-hidden="true"
                                  />
                                  <span className="shrink-0 font-mono text-xs font-medium text-zenshi-fg">
                                    {cmd.name}
                                  </span>
                                  <span className="truncate text-[11px] text-zenshi-muted">
                                    {locale.startsWith("zh")
                                      ? (SLASH_DESCRIPTIONS_ZH[cmd.name] ?? cmd.description)
                                      : cmd.description}
                                  </span>
                                </button>
                              ))}
                            </div>
                          ) : null}

                          <button
                            type="button"
                            role="menuitem"
                            data-testid="composer-plus-favorites-trigger"
                            aria-haspopup="menu"
                            onClick={() => setPlusView("favorites")}
                            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                          >
                            <Bookmark
                              className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {t("composer.favorites.title")}
                            </span>
                            {favoriteCommands.length > 0 ? (
                              <span className="shrink-0 rounded-full bg-[var(--zenshi-fill-muted)] px-1.5 py-0.5 font-mono text-[11px] leading-none text-zenshi-muted tabular-nums">
                                {favoriteCommands.length}
                              </span>
                            ) : null}
                            <ChevronRight
                              className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                              aria-hidden="true"
                            />
                          </button>

                          <div className="my-1 border-t border-zenshi-border" />

                          <div className="px-2 pt-0.5 pb-1 text-[11px] font-medium text-zenshi-muted">
                            {locale.startsWith("zh") ? "添加上下文" : "Add Context"}
                          </div>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenu(null);
                              if (onPickFiles) {
                                void onPickFiles().then((picked) => {
                                  if (picked.length > 0) {
                                    onAttachmentsChange([...attachments, ...picked]);
                                  }
                                });
                              } else {
                                fileInputRef.current?.click();
                              }
                            }}
                            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                          >
                            <Paperclip className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
                            <span>{locale.startsWith("zh") ? "文件" : "Files"}</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenu(null);
                              if (onPickFolderAttachment) {
                                void onPickFolderAttachment().then((att) => {
                                  if (att) {
                                    onAttachmentsChange([...attachments, att]);
                                  }
                                });
                              } else if (onPickProjectFolder) {
                                void onPickProjectFolder();
                              }
                            }}
                            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                          >
                            <Folder className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
                            <span>{locale.startsWith("zh") ? "文件夹" : "Folder"}</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenu(null);
                              const sep = draftText && !/\s$/.test(draftText) ? " " : "";
                              const next = `${draftText}${sep}@`;
                              commitDraftImmediate(next);
                              setCaretPos(next.length);
                              setPopoverDismissed(false);
                              onQueryMentions("");
                              requestAnimationFrame(() => {
                                const ta = textareaRef.current;
                                if (ta) {
                                  ta.focus();
                                  ta.setSelectionRange(next.length, next.length);
                                }
                              });
                            }}
                            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                          >
                            <AtSign className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
                            <span>{locale.startsWith("zh") ? "提及" : "Mentions"}</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenu(null);
                              const next = draftText.trim().length === 0 ? "/" : `${draftText} /`;
                              commitDraftImmediate(next);
                              setCaretPos(next.length);
                              setPopoverDismissed(false);
                              requestAnimationFrame(() => {
                                const ta = textareaRef.current;
                                if (ta) {
                                  ta.focus();
                                  ta.setSelectionRange(next.length, next.length);
                                }
                              });
                            }}
                            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                          >
                            <Slash className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
                            <span>{locale.startsWith("zh") ? "操作" : "Actions"}</span>
                          </button>

                          {onOpenBrowser ? (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenu(null);
                                onOpenBrowser();
                              }}
                              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                            >
                              <Monitor className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
                              <span>{locale.startsWith("zh") ? "浏览器" : "Browser"}</span>
                            </button>
                          ) : null}

                          {onCaptureScreenshot ? (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenu(null);
                                void onCaptureScreenshot().then((att) => {
                                  if (att) {
                                    onAttachmentsChange([...attachments, att]);
                                  }
                                });
                              }}
                              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                            >
                              <ImageIcon className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
                              <span>{locale.startsWith("zh") ? "屏幕截图" : "Screenshot"}</span>
                            </button>
                          ) : null}

                          {onListMcpResources ? (
                            <div className="mt-1 border-t border-zenshi-border pt-1">
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  const nextOpen = !mcpResourcesOpen;
                                  setMcpResourcesOpen(nextOpen);
                                  if (nextOpen) {
                                    setMcpResourcesLoading(true);
                                    void onListMcpResources()
                                      .then((list) => setMcpResources(list))
                                      .catch(() => setMcpResources([]))
                                      .finally(() => setMcpResourcesLoading(false));
                                  }
                                }}
                                className="flex h-8 w-full items-center justify-between rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                              >
                                <span className="inline-flex items-center gap-2.5">
                                  <Plug className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
                                  <span>{locale.startsWith("zh") ? "MCP 资源" : "MCP Resources"}</span>
                                </span>
                                <ChevronDown className={`h-3 w-3 text-zenshi-muted transition-transform ${mcpResourcesOpen ? "rotate-180" : ""}`} aria-hidden="true" />
                              </button>

                              {mcpResourcesOpen ? (
                                <div className="mt-0.5 max-h-36 overflow-y-auto px-1 pb-1">
                                  {mcpResourcesLoading ? (
                                    <div className="px-2 py-1 text-[11px] text-zenshi-muted">
                                      {locale.startsWith("zh") ? "正在读取…" : "Loading…"}
                                    </div>
                                  ) : mcpResources.length === 0 ? (
                                    <div className="px-2 py-1 text-[11px] text-zenshi-muted">
                                      {locale.startsWith("zh") ? "暂无可用资源" : "No resources"}
                                    </div>
                                  ) : (
                                    mcpResources.map((res) => (
                                      <button
                                        key={`${res.server}:${res.uri}`}
                                        type="button"
                                        onClick={() => {
                                          setOpenMenu(null);
                                          if (onReadMcpResource) {
                                            void onReadMcpResource(res.server, res.uri).then((loaded) => {
                                              if (!loaded) return;
                                              onAttachmentsChange([
                                                ...attachments,
                                                {
                                                  id: `att-mcp-${Date.now().toString(36)}`,
                                                  kind: "context",
                                                  chipKind: "mcp-resource",
                                                  name: res.name || res.uri,
                                                  mimeType: loaded.mimeType ?? "text/plain",
                                                  textContent: loaded.content,
                                                  meta: { server: res.server, uri: res.uri },
                                                },
                                              ]);
                                            });
                                          }
                                        }}
                                        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-zenshi-fg-secondary outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                                      >
                                        <span className="truncate">{res.name || res.uri}</span>
                                      </button>
                                    ))
                                  )}
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          {visibleMenuPluginActions.length > 0 && onInvokeComposerAction ? (
                            <div className="mt-1 border-t border-zenshi-border pt-1" data-testid="composer-plugin-actions">
                              {visibleMenuPluginActions.map((act) => {
                                const pending = inFlightActionIds.has(act.id);
                                const pinned = isActionPinned(act);
                                return (
                                  <div
                                    key={act.id}
                                    className="flex items-center gap-1 rounded-md hover:bg-[var(--zenshi-hover)]"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      disabled={pending && !act.allowConcurrent}
                                      data-testid={`composer-plugin-action-${act.id}`}
                                      title={
                                        act.shortcut
                                          ? `${act.tooltip ?? act.label} (${act.shortcut})`
                                          : (act.tooltip ?? act.label)
                                      }
                                      onClick={() => {
                                        setOpenMenu(null);
                                        triggerPluginComposerAction(act);
                                      }}
                                      className="flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50 motion-reduce:transition-none"
                                    >
                                      {pending ? (
                                        <Loader2
                                          className="h-3.5 w-3.5 shrink-0 animate-spin text-zenshi-primary"
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <PluginActionIcon
                                          name={act.icon}
                                          className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary"
                                        />
                                      )}
                                      <span className="truncate">
                                        {pending && act.loadingLabel ? act.loadingLabel : act.label}
                                      </span>
                                      {act.shortcut ? (
                                        <span className="ml-auto shrink-0 font-mono text-[11px] text-zenshi-muted">
                                          {act.shortcut}
                                        </span>
                                      ) : null}
                                    </button>
                                    <button
                                      type="button"
                                      data-testid={`composer-plugin-pin-${act.id}`}
                                      aria-label={
                                        pinned
                                          ? locale.startsWith("zh")
                                            ? "取消固定到工具栏"
                                            : "Unpin from toolbar"
                                          : locale.startsWith("zh")
                                            ? "固定到工具栏"
                                            : "Pin to toolbar"
                                      }
                                      title={
                                        pinned
                                          ? locale.startsWith("zh")
                                            ? "取消固定"
                                            : "Unpin"
                                          : locale.startsWith("zh")
                                            ? "固定到工具栏"
                                            : "Pin to toolbar"
                                      }
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        togglePinAction(act);
                                      }}
                                      className="mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                                    >
                                      {pinned ? (
                                        <PinOff className="h-3 w-3" aria-hidden="true" />
                                      ) : (
                                        <Pin className="h-3 w-3" aria-hidden="true" />
                                      )}
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : null}
                </div>

                <div className="relative">
                  <button
                    type="button"
                    data-testid="model-selector-trigger"
                    onClick={() => {
                      setOpenMenu((m) => (m === "model" ? null : "model"));
                    }}
                    aria-label="Routing group or model"
                    aria-expanded={openMenu === "model"}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    <ModelBrandIcon
                      model={activeEndpoint?.model}
                      label={activeEndpoint?.label}
                      baseUrl={activeEndpoint?.baseUrl}
                      className="h-4 w-4"
                    />
                    <span
                      className="max-w-56 truncate"
                      data-testid="model-selector-trigger-label"
                      title={switchedTo ? `${activeGroupLabel} → ${switchedTo} · ${switchReason}` : activeGroupLabel}
                    >
                      {activeEndpointDisplay &&
                      activeEndpointDisplay.provider &&
                      activeEndpointDisplay.provider.toLowerCase() !==
                        activeEndpointDisplay.model.toLowerCase() &&
                      activeGroupLabel === activeEndpointDisplay.combined ? (
                        <>
                          <span className="font-normal text-zenshi-muted">
                            {activeEndpointDisplay.provider}
                          </span>
                          <span className="mx-1 font-normal text-zenshi-muted/70">·</span>
                          <span>{activeEndpointDisplay.model}</span>
                        </>
                      ) : (
                        activeGroupLabel
                      )}
                      {switchedTo && <span className="text-zenshi-muted"> → {switchedTo}</span>}
                      {enabledEndpoints.length > 0 && persistentReasoning ? (
                        <span className="ml-1 font-normal text-zenshi-primary">
                          {locale.startsWith("zh") ? "持续" : "Persistent"}
                        </span>
                      ) : enabledEndpoints.length > 0 && reasoningEffort !== "none" ? (
                        <span className="ml-1 font-normal text-zenshi-muted">
                          {effortBadgeFor(reasoningEffort)}
                        </span>
                      ) : null}
                    </span>
                    <ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />
                  </button>

                  {openMenu === "model" ? (
                    <PeriodicModelConsole
                      enabledEndpoints={enabledEndpoints}
                      routingGroups={routingGroups}
                      activeGroupId={activeGroupId}
                      reasoningEffort={reasoningEffort}
                      persistentReasoning={persistentReasoning}
                      onSelectGroup={onChangeGroup}
                      onChangeReasoningEffort={onChangeReasoningEffort}
                      {...(onChangePersistentReasoning
                        ? { onChangePersistentReasoning }
                        : {})}
                      {...(onRefreshModels ? { onRefreshModels } : {})}
                      {...(onOpenUsageSettings ? { onOpenUsageSettings } : {})}
                      onOpenRoutingSettings={onOpenRoutingSettings}
                      onClose={() => setOpenMenu(null)}
                      effortLabelFor={effortBadgeFor}
                    />
                  ) : null}
                </div>

                {/* Pinned Plugin Actions (toolbar-left) */}
                {pinnedLeftActions.length > 0 && onInvokeComposerAction ? (
                  <div
                    data-testid="composer-pinned-actions-left"
                    className="flex items-center gap-0.5"
                  >
                    {pinnedLeftActions.map((act) => {
                      const pending = inFlightActionIds.has(act.id);
                      return (
                        <button
                          key={act.id}
                          type="button"
                          disabled={pending && !act.allowConcurrent}
                          data-testid={`composer-pinned-action-${act.id}`}
                          aria-label={act.label}
                          title={
                            act.shortcut
                              ? `${act.tooltip ?? act.label} (${act.shortcut})`
                              : (act.tooltip ?? act.label)
                          }
                          onClick={() => triggerPluginComposerAction(act)}
                          onContextMenu={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            openPinnedContextMenu(act, ev.clientX, ev.clientY);
                          }}
                          onKeyDown={(ev) => {
                            if (ev.key === "F10" && ev.shiftKey) {
                              ev.preventDefault();
                              ev.stopPropagation();
                              const rect = ev.currentTarget.getBoundingClientRect();
                              openPinnedContextMenu(act, rect.left, Math.max(8, rect.top - 4));
                            }
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50 motion-reduce:transition-none"
                        >
                          {pending ? (
                            <Loader2
                              className="h-3.5 w-3.5 shrink-0 animate-spin text-zenshi-primary"
                              aria-hidden="true"
                            />
                          ) : (
                            <PluginActionIcon name={act.icon} className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="max-w-24 truncate">
                            {pending && act.loadingLabel ? act.loadingLabel : act.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {canUndoPluginDraft ? (
                  <button
                    type="button"
                    data-testid="composer-plugin-undo-btn"
                    onClick={undoLastPluginDraftEdit}
                    title={locale.startsWith("zh") ? "撤销插件草稿修改" : "Undo plugin draft edit"}
                    aria-label={locale.startsWith("zh") ? "撤销插件草稿修改" : "Undo plugin draft edit"}
                    className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                  >
                    <Undo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{locale.startsWith("zh") ? "撤销" : "Undo"}</span>
                  </button>
                ) : null}

              </div>

              {/* Right Cluster inside Card: Pinned Plugin Actions (toolbar-right) + Voice Mic + Send / Stop Action Button */}
              <div className="flex items-center gap-1">
                {pinnedRightActions.length > 0 && onInvokeComposerAction ? (
                  <div
                    data-testid="composer-pinned-actions-right"
                    className="flex items-center gap-0.5"
                  >
                    {pinnedRightActions.map((act) => {
                      const pending = inFlightActionIds.has(act.id);
                      return (
                        <button
                          key={act.id}
                          type="button"
                          disabled={pending && !act.allowConcurrent}
                          data-testid={`composer-pinned-action-${act.id}`}
                          aria-label={act.label}
                          title={
                            act.shortcut
                              ? `${act.tooltip ?? act.label} (${act.shortcut})`
                              : (act.tooltip ?? act.label)
                          }
                          onClick={() => triggerPluginComposerAction(act)}
                          onContextMenu={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            openPinnedContextMenu(act, ev.clientX, ev.clientY);
                          }}
                          onKeyDown={(ev) => {
                            if (ev.key === "F10" && ev.shiftKey) {
                              ev.preventDefault();
                              ev.stopPropagation();
                              const rect = ev.currentTarget.getBoundingClientRect();
                              openPinnedContextMenu(act, rect.left, Math.max(8, rect.top - 4));
                            }
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50 motion-reduce:transition-none"
                        >
                          {pending ? (
                            <Loader2
                              className="h-3.5 w-3.5 shrink-0 animate-spin text-zenshi-primary"
                              aria-hidden="true"
                            />
                          ) : (
                            <PluginActionIcon name={act.icon} className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="max-w-24 truncate">
                            {pending && act.loadingLabel ? act.loadingLabel : act.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    void handleToggleVoiceDictation(false);
                  }}
                  aria-label={t("composer.voiceInput")}
                  aria-pressed={isDictating}
                  title={t("composer.voiceInput")}
                  data-testid="composer-mic-button"
                  className={`zenshi-voice-trigger inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors duration-150 ease-out motion-reduce:transition-none ${
                    isDictating && voiceOverlayMode === "inline"
                      ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                      : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  <VoiceMicGlyph className="h-4 w-4" />
                </button>

                {canStop ? (
                  <div className="ml-0.5 flex items-center gap-1.5">
                    {canSubmit && !holdReason ? (
                      <button
                        type="button"
                        onClick={triggerSubmit}
                        aria-label={
                          isZhLocale
                            ? midTurnMode === "steer"
                              ? "立即发送"
                              : "追加发送"
                            : midTurnMode === "steer"
                              ? "Send now"
                              : "Queue message"
                        }
                        title={
                          isZhLocale
                            ? "Shift+点击可切换立即发送 / 结束后发送"
                            : "Send follow-up while running"
                        }
                        className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--zenshi-fill-muted)] px-2.5 text-xs font-medium text-zenshi-fg transition-colors duration-150 ease-out hover:bg-[var(--zenshi-press)] motion-reduce:transition-none"
                      >
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{isZhLocale ? "发送" : "Send"}</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={onAbort}
                      data-testid="composer-stop-button"
                      aria-label={t("composer.stop")}
                      title={t("composer.stop")}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-zenshi-fg text-zenshi-card transition-opacity duration-150 ease-out hover:opacity-90 motion-reduce:transition-none"
                    >
                      <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                    </button>
                  </div>
                ) : canSubmit ? (
                  <button
                    type="button"
                    onClick={triggerSubmit}
                    aria-label={t("composer.send")}
                    title={t("composer.send")}
                    data-testid="composer-send-button"
                    className="ml-0.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-zenshi-primary text-zenshi-primary-fg transition-colors duration-150 ease-out hover:opacity-90 motion-reduce:transition-none"
                  >
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      void handleToggleVoiceDictation(true);
                    }}
                    aria-label={t("composer.voiceQuickSend")}
                    title={t("composer.voiceQuickSend")}
                    data-testid="composer-idle-button"
                    className="zenshi-voice-trigger ml-0.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-zenshi-fg text-zenshi-card transition-colors duration-150 ease-out hover:opacity-90 motion-reduce:transition-none"
                  >
                    <VoiceBarsGlyph className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Lightweight Below-Card Chin (`min-h-8`: Left [Workspace Folder · Branch · Worktree], Right [Context/Speed · Shift+Tab Permission Mode]) */}
          <div
            data-testid="composer-chin"
            className="mt-1.5 flex min-h-8 flex-wrap items-center justify-between gap-2 px-1.5 text-xs text-zenshi-muted"
          >
            {/* Left Chin Cluster: Workspace Folder + Git Branch + 1-Click Worktree */}
            <div className="flex min-w-0 items-center gap-1">
              <div className="relative min-w-0">
                <button
                  type="button"
                  data-testid="composer-project-pill"
                  onClick={() => setOpenMenu((m) => (m === "project" ? null : "project"))}
                  aria-expanded={openMenu === "project"}
                  className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span className="max-w-44 truncate">
                    {activeProject ? activeProject.name : t("composer.noProject")}
                  </span>
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-65" aria-hidden="true" />
                </button>

                {openMenu === "project" ? (
                  <div
                    role="menu"
                    aria-label={t("sidebar.projects")}
                    className="absolute bottom-full left-0 z-30 mb-1.5 w-72 rounded-xl border border-zenshi-border-strong bg-zenshi-card py-1.5 text-xs"
                    style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                  >
                    <div className="flex items-center justify-between border-b border-zenshi-border px-3 py-1 text-[11px] text-zenshi-muted">
                      <span className="inline-flex items-center gap-1.5">
                        <Monitor className="h-3 w-3" aria-hidden="true" />
                        <span>{t("composer.thisComputer")}</span>
                      </span>
                      <span className="truncate">{executionPolicyLabel}</span>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onSelectProject?.(null);
                        setOpenMenu(null);
                      }}
                      className="flex h-8 w-full items-center justify-between px-3 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <span>{t("composer.noProject")}</span>
                      {!activeProject ? (
                        <Check className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                      ) : null}
                    </button>

                    {projects.length > 0 ? (
                      <div className="my-1 max-h-48 overflow-y-auto border-t border-zenshi-border pt-1">
                        {projects.map((proj) => {
                          const selected = activeProject?.id === proj.id;
                          return (
                            <button
                              key={proj.id}
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                onSelectProject?.(proj.id);
                                setOpenMenu(null);
                              }}
                              className="flex h-8 w-full items-center justify-between gap-2 px-3 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <Folder
                                  className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-medium text-zenshi-fg">
                                  {proj.name}
                                </span>
                                {proj.gitBranch ? (
                                  <span className="shrink-0 font-mono text-[11px] text-zenshi-muted">
                                    {proj.gitBranch}
                                  </span>
                                ) : null}
                              </span>
                              {selected ? (
                                <Check
                                  className="h-3.5 w-3.5 shrink-0 text-zenshi-primary"
                                  aria-hidden="true"
                                />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}

                    {activeProject && activeProject.worktrees.length > 1 && onOpenProjectPath ? (
                      <div className="border-t border-zenshi-border py-1">
                        <div className="px-3 py-1 text-[11px] font-medium text-zenshi-muted">
                          Git Worktrees ({activeProject.worktrees.length})
                        </div>
                        {activeProject.worktrees.map((wt) => {
                          const isCurrentWt = wt.path === activeProject.path;
                          return (
                            <button
                              key={wt.path}
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                onOpenProjectPath(wt.path);
                                setOpenMenu(null);
                              }}
                              className="flex h-7 w-full items-center justify-between gap-2 px-3 text-left text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <GitBranch
                                  className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-mono">
                                  {wt.branch || wt.path.split(/[\\/]/).pop()}
                                </span>
                              </span>
                              {isCurrentWt ? (
                                <Check
                                  className="h-3.5 w-3.5 shrink-0 text-zenshi-fg"
                                  aria-hidden="true"
                                />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}

                    <div className="border-t border-zenshi-border pt-1">
                      {activeProject?.gitBranch && onCreateWorktree ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenu(null);
                            void onCreateWorktree();
                          }}
                          className="flex h-8 w-full items-center gap-2 px-3 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                        >
                          <GitBranch className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                          <span>
                            {isZhLocale ? "新建隔离 Worktree 分支" : "New isolated Git worktree"}
                          </span>
                        </button>
                      ) : null}

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          if (onPickProjectFolder) {
                            void Promise.resolve(onPickProjectFolder()).then((picked) => {
                              if (picked) {
                                setOpenMenu(null);
                              } else if (onOpenProjectPath) {
                                setShowManualPathForm((v) => !v);
                              }
                            });
                          } else if (onOpenProjectPath) {
                            setShowManualPathForm((v) => !v);
                          }
                        }}
                        className="flex h-8 w-full items-center gap-2 px-3 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                        <span>{t("composer.openFolder")}</span>
                      </button>

                      {showManualPathForm && onOpenProjectPath ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const trimmed = manualProjectInput.trim();
                            if (!trimmed) return;
                            onOpenProjectPath(trimmed);
                            setManualProjectInput("");
                            setShowManualPathForm(false);
                            setOpenMenu(null);
                          }}
                          className="flex items-center gap-1 px-2.5 pt-1 pb-0.5"
                        >
                          <input
                            type="text"
                            value={manualProjectInput}
                            onChange={(e) => setManualProjectInput(e.target.value)}
                            placeholder="/path/to/project"
                            aria-label={t("composer.openFolder")}
                            className="h-7 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
                            autoFocus
                          />
                          <button
                            type="submit"
                            className="h-7 rounded-md bg-zenshi-primary px-2 text-xs font-medium text-zenshi-primary-fg"
                          >
                            {t("sidebar.add")}
                          </button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>

              {activeProject?.gitBranch ? (
                <button
                  type="button"
                  data-testid="composer-worktree-pill"
                  onClick={() => {
                    if (onCreateWorktree) {
                      void onCreateWorktree();
                    } else {
                      setOpenMenu((m) => (m === "project" ? null : "project"));
                    }
                  }}
                  title={
                    onCreateWorktree
                      ? isZhLocale
                        ? `当前分支 ${activeProject.gitBranch} · 点击创建隔离 Worktree`
                        : `Branch ${activeProject.gitBranch} · Click to create isolated worktree`
                      : activeProject.gitBranch
                  }
                  className="inline-flex h-7 items-center gap-1 rounded-full px-2 font-mono text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="max-w-28 truncate">{activeProject.gitBranch}</span>
                </button>
              ) : null}
            </div>

            {/* Right Chin Cluster: Quiet Context & Compaction Meter + Shift+Tab Permission Mode Pill */}
            <div className="flex items-center gap-1">
              <QuotaVialPopover
                open={openMenu === "context"}
                onToggle={() => {
                  const next = openMenu === "context" ? null : "context";
                  setOpenMenu(next);
                  if (next === "context" && onInspectContext) {
                    void onInspectContext().then((bd) => {
                      if (bd) setContextBreakdown(bd);
                    });
                  }
                }}
                onClose={() => setOpenMenu(null)}
                contextUsed={contextUsed}
                contextWindow={
                  session?.contextWindowTokens ??
                  activeEndpoint?.contextWindow ??
                  (activeEndpoint
                    ? inferDesktopModelContextWindow(
                        activeEndpoint.model,
                        activeEndpoint.baseUrl,
                      )
                    : 200_000)
                }
                cacheHitPct={cacheHitPct}
                estCostUsd={estCostUsd}
                messageCount={session?.messageCount ?? 0}
                isStreaming={isStreaming}
                hasPendingApproval={hasPendingApproval}
                compactionStatus={compactionStatus}
                activeGroupLabel={activeGroupLabel}
                enabledEndpoints={enabledEndpoints}
                latestRouteTrace={latestRouteTrace}
                liveStreamSpeed={liveStreamSpeed}
                contextBreakdown={contextBreakdown}
                {...(onRefreshModels ? { onRefreshModels } : {})}
                {...(onCompactSession ? { onCompactSession } : {})}
              />

              <div className="relative">
                <button
                  type="button"
                  data-testid="composer-permission-pill"
                  onClick={() =>
                    setOpenMenu((m) => (m === "permissions" ? null : "permissions"))
                  }
                  aria-label={t("composer.localPermissions")}
                  aria-expanded={openMenu === "permissions"}
                  title={`${t("composer.localPermissions")} (Shift+Tab)`}
                  className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs transition-colors duration-150 ease-out motion-reduce:transition-none ${
                    normalizedPermMode === "plan"
                      ? "bg-[var(--zenshi-accent-soft)] font-medium text-zenshi-primary"
                      : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  {normalizedPermMode === "plan" ? (
                    <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : normalizedPermMode === "review" ? (
                    <Lock className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  ) : normalizedPermMode === "accept-edits" || normalizedPermMode === "auto" ? (
                    <Shield className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  )}
                  <span>{permissionShortLabel}</span>
                  <ChevronDown className="h-3 w-3 opacity-65" aria-hidden="true" />
                </button>

                {openMenu === "permissions" ? (
                  <div
                    role="menu"
                    aria-label={t("composer.localPermissions")}
                    className="absolute right-0 bottom-full z-30 mb-2 w-72 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1.5 text-xs"
                    style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                    data-testid="local-permissions-popover"
                  >
                    <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-zenshi-muted">
                      <span>{t("composer.localPermissions")}</span>
                      <kbd className="zenshi-keycap">Shift+Tab</kbd>
                    </div>

                    {(
                      [
                        {
                          id: "plan" as const,
                          policy: "plan" as ExecutionPolicyMode,
                          title: isZhLocale ? "规划只读" : "Plan mode",
                          desc: isZhLocale
                            ? "物理锁定写入与修改命令；先调研并提交方案待审批。"
                            : "Read-only analysis & planning; locks edits until plan is approved.",
                          Icon: BookOpen,
                        },
                        {
                          id: "review" as const,
                          policy: "request-review" as ExecutionPolicyMode,
                          title: t("composer.permReview"),
                          desc: t("composer.permReviewDesc"),
                          Icon: Lock,
                        },
                        {
                          id: "accept-edits" as const,
                          policy: "accept-edits" as ExecutionPolicyMode,
                          title: isZhLocale ? "自动接受编辑" : "Accept edits",
                          desc: isZhLocale
                            ? "自动放行工作区内文件编辑；运行终端命令前仍询问。"
                            : "Auto-approve workspace file edits; still ask before running commands.",
                          Icon: Shield,
                        },
                        {
                          id: "auto" as const,
                          policy: "proceed-in-sandbox" as ExecutionPolicyMode,
                          title: t("composer.permAuto"),
                          desc: t("composer.permAutoDesc"),
                          Icon: Shield,
                        },
                        {
                          id: "turbo" as const,
                          policy: "always-proceed" as ExecutionPolicyMode,
                          title: t("composer.permTurbo"),
                          desc: t("composer.permTurboDesc"),
                          Icon: ShieldCheck,
                        },
                      ] as const
                    ).map((opt) => {
                      const selected = normalizedPermMode === opt.id;
                      const PermIcon = opt.Icon;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onChangeExecutionPolicy?.(opt.policy);
                            setOpenMenu(null);
                          }}
                          className="flex w-full items-start justify-between gap-2 rounded-md px-2.5 py-2 text-left transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                        >
                          <span className="flex min-w-0 items-start gap-2.5">
                            <PermIcon
                              className="mt-0.5 h-4 w-4 shrink-0 text-zenshi-fg-secondary"
                              aria-hidden="true"
                            />
                            <span className="min-w-0">
                              <span className="block font-medium text-zenshi-fg">
                                {opt.title}
                              </span>
                              <span className="mt-0.5 block text-[11px] leading-snug text-zenshi-muted">
                                {opt.desc}
                              </span>
                            </span>
                          </span>
                          {selected ? (
                            <Check
                              className="mt-1 h-4 w-4 shrink-0 text-zenshi-fg"
                              aria-hidden="true"
                            />
                          ) : null}
                        </button>
                      );
                    })}

                    {onOpenExecutionSettings ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setOpenMenu(null);
                          onOpenExecutionSettings();
                        }}
                        className="mt-1 flex h-8 w-full items-center gap-2 border-t border-zenshi-border px-2.5 pt-1 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                      >
                        <Settings2 className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                        <span>{t("settings.nav.execution")}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* Plugin UI Slot: composer.below */}
          {belowPluginSlots.length > 0 ? (
            <div
              data-testid="composer-plugin-slots-below"
              className="mt-1 flex flex-wrap items-center gap-1.5 px-1.5"
            >
              {belowPluginSlots.map((slot) => {
                const actionId = resolvePluginSlotActionId(slot);
                const matchedAction = pluginComposerActions.find((a) => a.id === actionId);
                const clickable = Boolean(actionId && onInvokeComposerAction);
                const toneClass =
                  slot.tone === "primary"
                    ? "border-zenshi-primary/30 bg-zenshi-primary/10 text-zenshi-primary"
                    : slot.tone === "success"
                      ? "border-zenshi-border bg-[var(--zenshi-fill-subtle)] text-zenshi-fg"
                      : slot.tone === "warning"
                        ? "border-zenshi-border bg-[var(--zenshi-warning-soft)] text-zenshi-warning"
                        : slot.tone === "danger"
                          ? "border-zenshi-border bg-zenshi-danger/10 text-zenshi-danger"
                          : "border-zenshi-border bg-zenshi-card text-zenshi-fg-secondary";
                return clickable ? (
                  <button
                    key={slot.id}
                    type="button"
                    data-testid={`composer-slot-${slot.id}`}
                    title={slot.tooltip ?? slot.label}
                    onClick={() => {
                      if (actionId) triggerPluginComposerAction(
                        matchedAction ?? { id: actionId, pluginId: slot.pluginId, label: slot.label },
                      );
                    }}
                    className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${toneClass}`}
                  >
                    {slot.icon ? <PluginActionIcon name={slot.icon} className="h-3 w-3 shrink-0" /> : null}
                    <span className="truncate">{slot.label}</span>
                  </button>
                ) : (
                  <span
                    key={slot.id}
                    data-testid={`composer-slot-${slot.id}`}
                    title={slot.tooltip ?? slot.label}
                    className={`inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium ${toneClass}`}
                  >
                    {slot.icon ? <PluginActionIcon name={slot.icon} className="h-3 w-3 shrink-0" /> : null}
                    <span className="truncate">{slot.label}</span>
                  </span>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
      {pinnedContextMenu && typeof document !== "undefined"
        ? (() => {
            const target = pinnedContextMenu.action;
            const settingsAction = resolveAssociatedSettingsAction(
              target,
              pluginComposerActions,
            );
            const hiddenInMenu = isComposerActionHiddenInMenu({
              action: target,
              isPinned: true,
              hideMenuOverrides: hideMenuWhenPinnedOverrides,
            });
            return createPortal(
              <div
                ref={pinnedContextMenuRef}
                role="menu"
                data-testid="composer-pinned-action-context-menu"
                aria-label={target.label}
                style={{
                  position: "fixed",
                  left: `${pinnedContextMenu.x}px`,
                  top: `${pinnedContextMenu.y}px`,
                  zIndex: 140,
                  boxShadow: "var(--zenshi-shadow-md)",
                }}
                className="w-48 rounded-lg border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
              >
                {settingsAction ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid={`composer-pinned-ctx-settings-${target.id}`}
                    onClick={() => {
                      setPinnedContextMenu(null);
                      triggerPluginComposerAction(settingsAction);
                    }}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                  >
                    <Settings2
                      className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {settingsAction.label || (isZhLocale ? "设置" : "Settings")}
                    </span>
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  data-testid={`composer-pinned-ctx-menu-toggle-${target.id}`}
                  onClick={() => {
                    toggleHideMenuWhenPinned(target);
                    setPinnedContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span className="truncate">
                    {hiddenInMenu
                      ? isZhLocale
                        ? "在 + 菜单中显示"
                        : "Show in + menu"
                      : isZhLocale
                        ? "在 + 菜单中隐藏"
                        : "Hide in + menu"}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid={`composer-pinned-ctx-unpin-${target.id}`}
                  onClick={() => {
                    togglePinAction(target);
                    setPinnedContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                >
                  <PinOff className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span className="truncate">{isZhLocale ? "取消固定" : "Unpin"}</span>
                </button>
              </div>,
              document.body,
            );
          })()
        : null}
      {voiceOverlayMode === "stage" && (isDictating || isTranscribing) ? (
        <VoiceStage
          phase={isTranscribing ? "transcribing" : "listening"}
          levels={waveBars}
          seconds={dictationSeconds}
          onCancel={handleCancelVoiceDictation}
          onFinish={() => {
            void handleFinishVoiceDictation();
          }}
        />
      ) : null}
    </div>
  );
}
