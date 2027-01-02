import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  Code2,
  Copy,
  Eye,
  FileCode2,
  FileDiff,
  FileText,
  FolderOpen,
  GitFork,
  Globe,
  Layers,
  LayoutTemplate,
} from "lucide-react";
import type {
  ArtifactKind,
  ArtifactSummary,
  ResolvedTheme,
} from "../../../shared/contracts.js";
import { getDesktopClient, type ZenshiDesktopClient } from "../../lib/client.js";
import { copyTextToClipboard } from "../../lib/clipboard.js";
import { useI18n } from "../../lib/i18n.js";

export interface ArtifactsTabProps {
  readonly artifacts: readonly ArtifactSummary[];
  readonly selectedArtifactId?: string | null;
  readonly onSelectArtifact?: (artifactId: string) => void;
  readonly resolvedTheme: ResolvedTheme;
  readonly client?: ZenshiDesktopClient;
  readonly activeCwd?: string;
  readonly onOpenInBrowser?: (filePath: string) => void;
  readonly onOpenInEditor?: (filePath: string, line?: number) => void;
}

/**
 * Strict iframe sandbox attribute for Generative UI HTML artifacts.
 * Deliberately omits `allow-same-origin`, `allow-top-navigation`, and `allow-popups`.
 */
export const ARTIFACT_IFRAME_SANDBOX = "allow-scripts" as const;

/**
 * Strict Content Security Policy embedded inside sandboxed HTML artifact iframes.
 */
export const ARTIFACT_SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none';";

/**
 * Canonical `--zenshi-*` custom properties synchronized into sandboxed HTML artifacts.
 */
export const SYNCED_ZENSHI_TOKEN_NAMES: readonly string[] = Object.freeze([
  "--zenshi-bg",
  "--zenshi-surface",
  "--zenshi-card",
  "--zenshi-sidebar",
  "--zenshi-viewport",
  "--zenshi-fg",
  "--zenshi-fg-secondary",
  "--zenshi-muted",
  "--zenshi-placeholder",
  "--zenshi-code-fg",
  "--zenshi-primary",
  "--zenshi-primary-fg",
  "--zenshi-link",
  "--zenshi-success",
  "--zenshi-warning",
  "--zenshi-danger",
  "--zenshi-error",
  "--zenshi-hover",
  "--zenshi-press",
  "--zenshi-border",
  "--zenshi-border-strong",
  "--zenshi-fill-subtle",
  "--zenshi-fill-muted",
  "--zenshi-accent-soft",
  "--zenshi-success-soft",
  "--zenshi-warning-soft",
  "--zenshi-danger-soft",
  "--zenshi-focus-ring",
  "--zenshi-font-display",
  "--zenshi-font-sans",
  "--zenshi-font-mono",
  "--zenshi-radius-sm",
  "--zenshi-radius-md",
  "--zenshi-radius-lg",
  "--zenshi-diff-add-bg",
  "--zenshi-diff-add-text",
  "--zenshi-diff-del-bg",
  "--zenshi-diff-del-text",
]);

export interface SandboxIframeAttributes {
  readonly sandbox: typeof ARTIFACT_IFRAME_SANDBOX;
  readonly csp: string;
  readonly referrerPolicy: "no-referrer";
  readonly srcDoc: string;
}

export interface MermaidDiagramNode {
  readonly id: string;
  readonly label: string;
}

export interface MermaidDiagramEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
}

export interface MermaidDiagramSummary {
  readonly diagramType: string;
  readonly direction: "TD" | "LR";
  readonly nodes: readonly MermaidDiagramNode[];
  readonly edges: readonly MermaidDiagramEdge[];
}

const VALID_TOKEN_NAME_RE = /^--zenshi-[a-z0-9-]+$/i;

function sanitizeCssValue(raw: string): string {
  return raw.replace(/[;<>{}]/g, "").trim();
}

/**
 * Read live computed `--zenshi-*` design tokens from the host document root.
 */
export function collectLatThemeTokens(
  rootElement?: Element | null,
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return result;
  }
  const el = rootElement ?? document.documentElement;
  if (!el) return result;
  const computed = window.getComputedStyle(el);
  for (const name of SYNCED_ZENSHI_TOKEN_NAMES) {
    const val = computed.getPropertyValue(name).trim();
    if (val) {
      result[name] = val;
    }
  }
  return result;
}

const OFFLINE_SANDBOX_UTILITY_CSS = [
  "*,*::before,*::after{box-sizing:border-box}",
  ".flex{display:flex}.inline-flex{display:inline-flex}.grid{display:grid}.block{display:block}.hidden{display:none}",
  ".flex-col{flex-direction:column}.flex-wrap{flex-wrap:wrap}.flex-1{flex:1 1 0%}.items-center{align-items:center}.justify-between{justify-content:space-between}.justify-center{justify-content:center}",
  ".grid-cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}.grid-cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}",
  ".gap-1{gap:4px}.gap-2{gap:8px}.gap-3{gap:12px}.gap-4{gap:16px}",
  ".p-2{padding:8px}.p-3{padding:12px}.p-4{padding:16px}.px-2{padding-left:8px;padding-right:8px}.px-3{padding-left:12px;padding-right:12px}.py-1{padding-top:4px;padding-bottom:4px}.py-2{padding-top:8px;padding-bottom:8px}",
  ".m-0{margin:0}.mt-2{margin-top:8px}.mt-3{margin-top:12px}.mb-2{margin-bottom:8px}.w-full{width:100%}.min-w-0{min-width:0}",
  ".rounded,.rounded-md,.rounded-lg,button{corner-shape:superellipse(1.5)}",
  ".rounded{border-radius:var(--zenshi-radius-sm,4px)}.rounded-md{border-radius:var(--zenshi-radius-md,6px)}.rounded-lg{border-radius:var(--zenshi-radius-lg,8px)}",
  ".border{border:1px solid var(--zenshi-border,rgba(128,128,128,0.22))}.border-b{border-bottom:1px solid var(--zenshi-border,rgba(128,128,128,0.22))}",
  ".bg-card{background:var(--zenshi-card,transparent)}.bg-surface{background:var(--zenshi-surface,transparent)}.bg-transparent{background:transparent}",
  ".text-xs{font-size:12px;line-height:1.4}.text-sm{font-size:13px;line-height:1.5}.text-base{font-size:14px;line-height:1.5}.text-lg{font-size:16px;line-height:1.4}.text-xl{font-size:20px;line-height:1.3}",
  ".font-medium{font-weight:500}.font-semibold{font-weight:600}.font-mono{font-family:var(--zenshi-font-mono,monospace)}.tabular-nums{font-variant-numeric:tabular-nums}",
  ".text-fg{color:var(--zenshi-fg,inherit)}.text-muted{color:var(--zenshi-muted,inherit)}.text-primary{color:var(--zenshi-primary,inherit)}.text-success{color:var(--zenshi-success,inherit)}.text-warning{color:var(--zenshi-warning,inherit)}.text-danger{color:var(--zenshi-danger,inherit)}",
  "button,input,select{font:inherit;color:inherit}button{cursor:pointer;border:1px solid var(--zenshi-border-strong,rgba(128,128,128,0.3));border-radius:var(--zenshi-radius-sm,4px);background:var(--zenshi-card,transparent);padding:4px 10px}input[type='range']{accent-color:var(--zenshi-primary,currentColor)}",
  "table{width:100%;border-collapse:collapse;font-size:12px}th,td{padding:6px 8px;border-bottom:1px solid var(--zenshi-border,rgba(128,128,128,0.2));text-align:left}",
].join("");

export interface ArtifactSandboxOptions {
  readonly flushInline?: boolean;
  readonly embedId?: string;
}

/**
 * Build hardened sandboxed iframe attributes + theme-synced `srcDoc` for HTML
 * Generative UI artifacts and inline `<agent-embed>` widgets. Only `--zenshi-*`
 * tokens are injected; `sandbox` is locked strictly to `"allow-scripts"` and
 * theme updates broadcast `themechange`.
 */
export function buildArtifactSandboxAttributes(
  htmlContent: string,
  theme: ResolvedTheme,
  tokenValues: Readonly<Record<string, string>> = {},
  options: ArtifactSandboxOptions = {},
): SandboxIframeAttributes {
  const cssDecls: string[] = [`color-scheme: ${theme};`];
  for (const [key, value] of Object.entries(tokenValues)) {
    if (!VALID_TOKEN_NAME_RE.test(key)) continue;
    const cleanVal = sanitizeCssValue(value);
    if (cleanVal) {
      cssDecls.push(`${key}: ${cleanVal};`);
    }
  }

  const bodySurfaceRule = options.flushInline
    ? "html,body{margin:0;padding:0;height:auto!important;min-height:0!important;background:transparent;color:var(--zenshi-fg,CanvasText);font-family:var(--zenshi-font-sans,system-ui,sans-serif);font-size:14px;overflow-x:hidden;}"
    : "html,body{margin:0;padding:0;background:var(--zenshi-bg,transparent);color:var(--zenshi-fg,CanvasText);font-family:var(--zenshi-font-sans,system-ui,sans-serif);font-size:14px;}";

  const resizeReporterScript = options.embedId
    ? `var eid=${JSON.stringify(options.embedId)};function postH(){var h=Math.ceil(document.body?document.body.scrollHeight:0);if(h>0&&window.parent){window.parent.postMessage({type:"zenshi:embed-height",embedId:eid,height:h},"*");}}window.addEventListener("load",postH);if(typeof ResizeObserver==="function"){new ResizeObserver(postH).observe(document.documentElement);}setTimeout(postH,60);`
    : "";

  const themeSyncHead = [
    `<meta charset="utf-8" />`,
    `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_SANDBOX_CSP}" />`,
    `<style data-zenshi-host-tokens="true">:root{${cssDecls.join("")}}${bodySurfaceRule}${OFFLINE_SANDBOX_UTILITY_CSS}</style>`,
    `<script>(function(){var r=document.documentElement;r.classList.toggle("dark",${JSON.stringify(theme === "dark")});r.classList.toggle("light",${JSON.stringify(theme === "light")});r.dataset.theme=${JSON.stringify(theme)};window.addEventListener("message",function(ev){var d=ev&&ev.data;if(!d||d.type!=="zenshi:theme-sync")return;var next=d.theme==="dark"?"dark":"light";r.classList.toggle("dark",next==="dark");r.classList.toggle("light",next==="light");r.dataset.theme=next;r.style.colorScheme=next;if(d.tokens&&typeof d.tokens==="object"){Object.keys(d.tokens).forEach(function(k){if(/^--zenshi-[a-z0-9-]+$/i.test(k)){r.style.setProperty(k,String(d.tokens[k]));}});}window.dispatchEvent(new CustomEvent("themechange",{detail:{theme:next}}));});${resizeReporterScript}})();</script>`,
  ].join("");

  let srcDoc: string;
  if (/<head\b[^>]*>/i.test(htmlContent)) {
    srcDoc = htmlContent.replace(/<head\b([^>]*)>/i, `<head$1>${themeSyncHead}`);
  } else if (/<html\b[^>]*>/i.test(htmlContent)) {
    srcDoc = htmlContent.replace(/<html\b([^>]*)>/i, `<html$1><head>${themeSyncHead}</head>`);
  } else {
    srcDoc = `<!doctype html><html class="${theme}" data-theme="${theme}"><head>${themeSyncHead}</head><body>${htmlContent}</body></html>`;
  }

  return {
    sandbox: ARTIFACT_IFRAME_SANDBOX,
    csp: ARTIFACT_SANDBOX_CSP,
    referrerPolicy: "no-referrer",
    srcDoc,
  };
}

/**
 * Lightweight pure parser for Mermaid flowcharts / graphs so Mermaid artifacts
 * render a clean semantic SVG preview alongside raw Mermaid source.
 */
export function parseMermaidSummary(source: string): MermaidDiagramSummary {
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("%%"));

  const firstLine = lines[0] ?? "";
  const headerMatch =
    /^(flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram)(?:\s+(LR|RL|TD|TB|BT))?\b/i.exec(
      firstLine,
    );
  const diagramType = headerMatch ? headerMatch[1]! : "diagram";
  const rawDir = (headerMatch?.[2] ?? "TD").toUpperCase();
  const direction: "TD" | "LR" = rawDir === "LR" || rawDir === "RL" ? "LR" : "TD";

  const nodeMap = new Map<string, string>();
  const edges: MermaidDiagramEdge[] = [];

  const registerNode = (token: string): string => {
    const cleaned = token.trim().replace(/^state\s+/i, "");
    if (cleaned === "[*]") {
      nodeMap.set("__start__", "●");
      return "__start__";
    }
    const bracketMatch =
      /^([A-Za-z0-9_.-]+)\s*(?:\[\s*"?([^"\]]+)"?\s*\]|\(\s*"?([^")]+)"?\s*\)|\{\s*"?([^"}]+)"?\s*\})/.exec(
        cleaned,
      );
    if (bracketMatch) {
      const id = bracketMatch[1]!;
      const label = (bracketMatch[2] ?? bracketMatch[3] ?? bracketMatch[4] ?? id).trim();
      nodeMap.set(id, label);
      return id;
    }
    const plain = /^([A-Za-z0-9_.-]+)/.exec(cleaned)?.[1] ?? cleaned;
    if (plain && !nodeMap.has(plain)) {
      nodeMap.set(plain, plain);
    }
    return plain;
  };

  const isSeq = diagramType.toLowerCase() === "sequencediagram";
  const seqParticipantRe = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i;
  const seqMsgRe = /^([A-Za-z0-9_.-]+)\s*(?:->>|-->>|->|-->|-x|--x)\s*([A-Za-z0-9_.-]+)\s*:\s*(.+)$/;
  const stateLabelEdgeRe = /^(.+?)\s*-->\s*([A-Za-z0-9_.*[\]-]+)\s*:\s*(.+)$/;
  const edgeRe = /^(.+?)\s*(?:-->|-\.->|==>|-->>|->>|---)\s*(?:\|([^|]+)\|\s*)?(.+)$/;

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^(?:subgraph|end|style|classDef|class|direction|loop|alt|else|opt|par|rect|note)\b/i.test(line)) {
      continue;
    }
    if (isSeq) {
      const pm = seqParticipantRe.exec(line);
      if (pm) {
        nodeMap.set(pm[1]!, (pm[2] ?? pm[1]!).replace(/^"|"$/g, "").trim());
        continue;
      }
      const sm = seqMsgRe.exec(line);
      if (sm) {
        const from = registerNode(sm[1]!);
        const to = registerNode(sm[2]!);
        const label = sm[3]!.trim();
        edges.push({ from, to, label });
        continue;
      }
    }
    const stMatch = stateLabelEdgeRe.exec(line);
    if (stMatch && !line.includes("|")) {
      const from = registerNode(stMatch[1]!);
      const to = registerNode(stMatch[2]!);
      const label = stMatch[3]!.trim();
      if (from && to) {
        edges.push({ from, to, label });
        continue;
      }
    }
    const edgeMatch = edgeRe.exec(line);
    if (edgeMatch) {
      const from = registerNode(edgeMatch[1]!);
      const label = edgeMatch[2]?.trim();
      const to = registerNode(edgeMatch[3]!);
      if (from && to) {
        edges.push(label ? { from, to, label } : { from, to });
      }
    }
  }

  return {
    diagramType,
    direction,
    nodes: [...nodeMap.entries()].map(([id, label]) => ({ id, label })),
    edges,
  };
}

function getKindIcon(kind: ArtifactKind) {
  switch (kind) {
    case "markdown":
      return FileText;
    case "mermaid":
      return GitFork;
    case "html":
      return LayoutTemplate;
    case "diff":
      return FileDiff;
    case "code":
      return FileCode2;
  }
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      parts.push(text.slice(last, m.index));
    }
    const token = m[0];
    if (token.startsWith("`")) {
      parts.push(
        <code
          key={idx}
          className="rounded px-1 py-0.5 font-mono text-xs"
          style={{
            backgroundColor: "var(--zenshi-fill-muted)",
            color: "var(--zenshi-code-fg)",
          }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      parts.push(
        <strong key={idx} className="font-semibold text-zenshi-fg">
          {token.slice(2, -2)}
        </strong>,
      );
    } else {
      parts.push(
        <em key={idx} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    last = m.index + token.length;
    idx += 1;
  }
  if (last < text.length) {
    parts.push(text.slice(last));
  }
  return parts;
}

function MarkdownPreview({ content }: { readonly content: string }) {
  const blocks = useMemo(() => {
    const lines = content.split(/\r?\n/);
    const out: ReactNode[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i] ?? "";

      if (line.startsWith("```")) {
        const lang = line.slice(3).trim();
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !(lines[i] ?? "").startsWith("```")) {
          codeLines.push(lines[i] ?? "");
          i += 1;
        }
        i += 1;
        out.push(
          <div
            key={`code-${i}`}
            className="my-2 overflow-x-auto rounded-md border border-zenshi-border bg-[var(--zenshi-viewport)]"
          >
            {lang && (
              <div className="border-b border-zenshi-border px-3 py-1 font-mono text-[11px] text-zenshi-muted">
                {lang}
              </div>
            )}
            <pre className="p-3 font-mono text-xs leading-relaxed text-[var(--zenshi-syntax-default-fg)]">
              <code>{codeLines.join("\n")}</code>
            </pre>
          </div>,
        );
        continue;
      }

      if (/^#{1,3}\s+/.test(line)) {
        const level = line.match(/^#+/)?.[0].length ?? 1;
        const text = line.replace(/^#+\s+/, "");
        if (level === 1) {
          out.push(
            <h1 key={`h1-${i}`} className="mt-2 mb-2 text-base font-semibold text-zenshi-fg">
              {renderInlineMarkdown(text)}
            </h1>,
          );
        } else if (level === 2) {
          out.push(
            <h2 key={`h2-${i}`} className="mt-3 mb-1.5 text-sm font-semibold text-zenshi-fg">
              {renderInlineMarkdown(text)}
            </h2>,
          );
        } else {
          out.push(
            <h3 key={`h3-${i}`} className="mt-2 mb-1 text-xs font-semibold text-zenshi-fg">
              {renderInlineMarkdown(text)}
            </h3>,
          );
        }
        i += 1;
        continue;
      }

      if (/^[-*]\s+/.test(line)) {
        const listItems: string[] = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i] ?? "")) {
          listItems.push((lines[i] ?? "").replace(/^[-*]\s+/, ""));
          i += 1;
        }
        out.push(
          <ul key={`ul-${i}`} className="my-1.5 list-disc space-y-1 pl-5 text-xs text-zenshi-fg-secondary">
            {listItems.map((item, idx) => (
              <li key={idx} className="max-w-[65ch]">
                {renderInlineMarkdown(item)}
              </li>
            ))}
          </ul>,
        );
        continue;
      }

      if (line.trim().length === 0) {
        i += 1;
        continue;
      }

      out.push(
        <p key={`p-${i}`} className="my-1.5 max-w-[65ch] text-xs leading-relaxed text-zenshi-fg-secondary">
          {renderInlineMarkdown(line)}
        </p>,
      );
      i += 1;
    }

    return out;
  }, [content]);

  return <div className="p-4">{blocks}</div>;
}

export function MermaidDiagramPreview({
  source,
  compact = false,
}: {
  readonly source: string;
  readonly compact?: boolean;
}) {
  const parsed = useMemo(() => parseMermaidSummary(source), [source]);

  if (parsed.nodes.length === 0) {
    return (
      <div className={compact ? "my-2" : "p-4"}>
        <pre className="overflow-x-auto rounded-md border border-zenshi-border bg-[var(--zenshi-viewport)] p-3 font-mono text-xs text-zenshi-fg-secondary">
          {source}
        </pre>
      </div>
    );
  }

  const isSequence = parsed.diagramType.toLowerCase() === "sequencediagram";
  if (isSequence) {
    const colW = 148;
    const headH = 34;
    const rowGap = 38;
    const pad = 20;
    const svgW = Math.max(320, pad * 2 + parsed.nodes.length * colW);
    const svgH = Math.max(130, pad * 2 + headH + 24 + parsed.edges.length * rowGap);
    const xByNode = new Map<string, number>();
    parsed.nodes.forEach((n, idx) => {
      xByNode.set(n.id, pad + idx * colW + colW / 2);
    });

    return (
      <div className={compact ? "my-2" : "p-4"}>
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-zenshi-muted">
          <span className="font-mono">{parsed.diagramType}</span>
          <span className="font-mono tabular-nums">
            {parsed.nodes.length} actors · {parsed.edges.length} steps
          </span>
        </div>
        <div className="overflow-x-auto rounded-md border border-zenshi-border bg-zenshi-surface p-2">
          <svg
            width={svgW}
            height={svgH}
            viewBox={`0 0 ${svgW} ${svgH}`}
            role="img"
            aria-label="Mermaid sequenceDiagram"
            className="mx-auto block"
          >
            <defs>
              <marker
                id="zenshi-seq-arrow"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--zenshi-primary)" />
              </marker>
            </defs>
            {parsed.nodes.map((n) => {
              const cx = xByNode.get(n.id) ?? pad;
              const shortLabel = n.label.length > 16 ? `${n.label.slice(0, 15)}…` : n.label;
              return (
                <g key={n.id}>
                  <line
                    x1={cx}
                    y1={pad + headH}
                    x2={cx}
                    y2={svgH - pad}
                    stroke="var(--zenshi-border-strong)"
                    strokeDasharray="4 4"
                    strokeWidth="1"
                  />
                  <rect
                    x={cx - 58}
                    y={pad}
                    width={116}
                    height={headH}
                    rx="6"
                    fill="var(--zenshi-card)"
                    stroke="var(--zenshi-border-strong)"
                  />
                  <text
                    x={cx}
                    y={pad + headH / 2 + 4}
                    textAnchor="middle"
                    fill="var(--zenshi-fg)"
                    fontSize="12"
                    fontFamily="var(--zenshi-font-sans)"
                  >
                    {shortLabel}
                  </text>
                </g>
              );
            })}
            {parsed.edges.map((edge, idx) => {
              const x1 = xByNode.get(edge.from) ?? pad;
              const x2 = xByNode.get(edge.to) ?? pad;
              const y = pad + headH + 28 + idx * rowGap;
              const midX = (x1 + x2) / 2;
              return (
                <g key={`${edge.from}-${edge.to}-${idx}`}>
                  {x1 === x2 ? (
                    <path
                      d={`M ${x1} ${y - 6} L ${x1 + 32} ${y - 6} L ${x1 + 32} ${y + 8} L ${x1 + 4} ${y + 8}`}
                      fill="none"
                      stroke="var(--zenshi-primary)"
                      strokeWidth="1.5"
                      markerEnd="url(#zenshi-seq-arrow)"
                    />
                  ) : (
                    <line
                      x1={x1}
                      y1={y}
                      x2={x2}
                      y2={y}
                      stroke="var(--zenshi-primary)"
                      strokeWidth="1.5"
                      markerEnd="url(#zenshi-seq-arrow)"
                    />
                  )}
                  {edge.label ? (
                    <text
                      x={x1 === x2 ? x1 + 36 : midX}
                      y={y - 5}
                      textAnchor={x1 === x2 ? "start" : "middle"}
                      fill="var(--zenshi-fg-secondary)"
                      fontSize="11"
                      fontFamily="var(--zenshi-font-mono)"
                    >
                      {edge.label.length > 28 ? `${edge.label.slice(0, 27)}…` : edge.label}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    );
  }

  // Layered DAG rank layout for flowchart / graph / stateDiagram (supports LR and TD)
  const ranks = new Map<string, number>();
  for (const n of parsed.nodes) ranks.set(n.id, 0);
  for (let pass = 0; pass < parsed.nodes.length; pass += 1) {
    for (const e of parsed.edges) {
      if (e.from === e.to) continue;
      const rFrom = ranks.get(e.from) ?? 0;
      const rTo = ranks.get(e.to) ?? 0;
      if (rTo <= rFrom) {
        ranks.set(e.to, Math.min(parsed.nodes.length - 1, rFrom + 1));
      }
    }
  }
  const byRank = new Map<number, MermaidDiagramNode[]>();
  let maxRank = 0;
  let maxLayerSize = 1;
  for (const n of parsed.nodes) {
    const r = ranks.get(n.id) ?? 0;
    if (r > maxRank) maxRank = r;
    const list = byRank.get(r) ?? [];
    list.push(n);
    byRank.set(r, list);
    if (list.length > maxLayerSize) maxLayerSize = list.length;
  }

  const nodeW = 144;
  const nodeH = 38;
  const gapRank = parsed.direction === "LR" ? 56 : 36;
  const gapCross = 24;
  const pad = 20;
  const isLR = parsed.direction === "LR";

  const svgW = isLR
    ? Math.max(300, pad * 2 + (maxRank + 1) * nodeW + maxRank * gapRank)
    : Math.max(300, pad * 2 + maxLayerSize * nodeW + Math.max(0, maxLayerSize - 1) * gapCross);
  const svgH = isLR
    ? Math.max(120, pad * 2 + maxLayerSize * nodeH + Math.max(0, maxLayerSize - 1) * gapCross)
    : Math.max(120, pad * 2 + (maxRank + 1) * nodeH + maxRank * gapRank);

  const positions = new Map<string, { x: number; y: number }>();
  for (let r = 0; r <= maxRank; r += 1) {
    const layer = byRank.get(r) ?? [];
    const spanCross =
      layer.length * (isLR ? nodeH : nodeW) + Math.max(0, layer.length - 1) * gapCross;
    const startCross = ((isLR ? svgH : svgW) - spanCross) / 2;
    layer.forEach((node, idx) => {
      if (isLR) {
        positions.set(node.id, {
          x: pad + r * (nodeW + gapRank),
          y: startCross + idx * (nodeH + gapCross),
        });
      } else {
        positions.set(node.id, {
          x: startCross + idx * (nodeW + gapCross),
          y: pad + r * (nodeH + gapRank),
        });
      }
    });
  }

  return (
    <div className={compact ? "my-2" : "p-4"}>
      <div className="mb-1.5 flex items-center justify-between text-[11px] text-zenshi-muted">
        <span className="font-mono">
          {parsed.diagramType} ({parsed.direction})
        </span>
        <span className="font-mono tabular-nums">
          {parsed.nodes.length} nodes · {parsed.edges.length} edges
        </span>
      </div>
      <div className="overflow-x-auto rounded-md border border-zenshi-border bg-zenshi-surface p-2">
        <svg
          width={svgW}
          height={svgH}
          viewBox={`0 0 ${svgW} ${svgH}`}
          role="img"
          aria-label={`Mermaid ${parsed.diagramType} diagram`}
          className="mx-auto block"
        >
          <defs>
            <marker
              id="zenshi-mermaid-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--zenshi-muted)" />
            </marker>
          </defs>
          {parsed.edges.map((edge, idx) => {
            const from = positions.get(edge.from);
            const to = positions.get(edge.to);
            if (!from || !to) return null;
            const x1 = isLR ? from.x + nodeW : from.x + nodeW / 2;
            const y1 = isLR ? from.y + nodeH / 2 : from.y + nodeH;
            const x2 = isLR ? to.x : to.x + nodeW / 2;
            const y2 = isLR ? to.y + nodeH / 2 : to.y;
            const midX = (x1 + x2) / 2;
            const midY = (y1 + y2) / 2;
            const d = isLR
              ? `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`
              : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
            return (
              <g key={`${edge.from}-${edge.to}-${idx}`}>
                <path
                  d={d}
                  fill="none"
                  stroke="var(--zenshi-border-strong)"
                  strokeWidth="1.5"
                  markerEnd="url(#zenshi-mermaid-arrow)"
                />
                {edge.label && (
                  <text
                    x={midX}
                    y={midY - 4}
                    textAnchor="middle"
                    fill="var(--zenshi-muted)"
                    fontSize="11"
                    fontFamily="var(--zenshi-font-mono)"
                  >
                    {edge.label}
                  </text>
                )}
              </g>
            );
          })}
          {parsed.nodes.map((node) => {
            const pos = positions.get(node.id);
            if (!pos) return null;
            const displayLabel =
              node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label;
            return (
              <g key={node.id}>
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={nodeW}
                  height={nodeH}
                  rx="6"
                  fill="var(--zenshi-card)"
                  stroke="var(--zenshi-border-strong)"
                  strokeWidth="1"
                />
                <text
                  x={pos.x + nodeW / 2}
                  y={pos.y + nodeH / 2 + 4}
                  textAnchor="middle"
                  fill="var(--zenshi-fg)"
                  fontSize="12"
                  fontFamily="var(--zenshi-font-sans)"
                >
                  {displayLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function InlineAgentEmbed({
  embedId,
  title,
  htmlContent,
  resolvedTheme,
  onExpandToAux,
}: {
  readonly embedId: string;
  readonly title?: string;
  readonly htmlContent: string;
  readonly resolvedTheme: ResolvedTheme;
  readonly onExpandToAux?: () => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [heightPx, setHeightPx] = useState(220);

  const sandboxAttrs = useMemo(() => {
    const tokens = collectLatThemeTokens();
    return buildArtifactSandboxAttributes(htmlContent, resolvedTheme, tokens, {
      flushInline: true,
      embedId,
    });
  }, [embedId, htmlContent, resolvedTheme]);

  useEffect(() => {
    const onMessage = (ev: MessageEvent): void => {
      const data = ev.data as { type?: unknown; embedId?: unknown; height?: unknown } | null;
      if (
        data &&
        data.type === "zenshi:embed-height" &&
        data.embedId === embedId &&
        typeof data.height === "number" &&
        Number.isFinite(data.height)
      ) {
        setHeightPx(Math.max(72, Math.min(420, Math.round(data.height))));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embedId]);

  useEffect(() => {
    const pushTokens = (theme: ResolvedTheme): void => {
      iframeRef.current?.contentWindow?.postMessage(
        {
          type: "zenshi:theme-sync",
          theme,
          tokens: collectLatThemeTokens(),
        },
        "*",
      );
    };
    pushTokens(resolvedTheme);
    const onTheme = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ theme?: ResolvedTheme }>).detail;
      pushTokens(detail?.theme ?? resolvedTheme);
    };
    window.addEventListener("themechange", onTheme);
    return () => window.removeEventListener("themechange", onTheme);
  }, [resolvedTheme]);

  return (
    <div
      className="my-2 border-y border-zenshi-border py-2"
      data-testid="inline-agent-embed"
    >
      <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-zenshi-muted">
        <span className="font-mono">{title ?? "Interactive Widget"}</span>
        {onExpandToAux ? (
          <button
            type="button"
            onClick={onExpandToAux}
            className="rounded px-2 py-0.5 text-[11px] text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          >
            Open in Aux Pane
          </button>
        ) : null}
      </div>
      <iframe
        ref={iframeRef}
        title={title ?? "Inline interactive widget"}
        sandbox={sandboxAttrs.sandbox}
        referrerPolicy={sandboxAttrs.referrerPolicy}
        srcDoc={sandboxAttrs.srcDoc}
        style={{ height: `${heightPx}px` }}
        className="w-full border-0 bg-transparent"
      />
    </div>
  );
}

export function ArtifactsTab({
  artifacts,
  selectedArtifactId,
  onSelectArtifact,
  resolvedTheme,
  client,
  activeCwd,
  onOpenInBrowser,
  onOpenInEditor,
}: ArtifactsTabProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const desktopClient = useMemo(() => client ?? getDesktopClient(), [client]);
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(
    selectedArtifactId ?? artifacts[0]?.id ?? null,
  );
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [copied, setCopied] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [listHeightPx, setListHeightPx] = useState(144);
  const [contextMenu, setContextMenu] = useState<{
    readonly artifact: ArtifactSummary;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const activeId = selectedArtifactId ?? internalSelectedId;
  const activeArtifact = useMemo(() => {
    return artifacts.find((a) => a.id === activeId) ?? artifacts[0] ?? null;
  }, [artifacts, activeId]);

  const handleSelect = (id: string): void => {
    setInternalSelectedId(id);
    onSelectArtifact?.(id);
  };

  const sandboxAttrs = useMemo(() => {
    if (!activeArtifact || activeArtifact.kind !== "html") return null;
    const tokens = collectLatThemeTokens();
    return buildArtifactSandboxAttributes(activeArtifact.content, resolvedTheme, tokens);
  }, [activeArtifact, resolvedTheme]);

  // Synchronize live `--zenshi-*` tokens into mounted sandboxed iframe on themechange.
  useEffect(() => {
    if (!activeArtifact || activeArtifact.kind !== "html") return;
    const pushTokens = (theme: ResolvedTheme): void => {
      const targetWindow = iframeRef.current?.contentWindow;
      if (!targetWindow) return;
      targetWindow.postMessage(
        {
          type: "zenshi:theme-sync",
          theme,
          tokens: collectLatThemeTokens(),
        },
        "*",
      );
    };

    pushTokens(resolvedTheme);

    const onThemeChange = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ theme?: ResolvedTheme }>).detail;
      pushTokens(detail?.theme ?? resolvedTheme);
    };
    window.addEventListener("themechange", onThemeChange);
    return () => {
      window.removeEventListener("themechange", onThemeChange);
    };
  }, [activeArtifact, resolvedTheme]);

  const handleCopy = async (): Promise<void> => {
    if (!activeArtifact) return;
    const ok = await copyTextToClipboard(activeArtifact.content);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const resolveArtifactTargetPath = (art: ArtifactSummary): string | null => {
    const raw = art.path?.trim();
    if (!raw) return null;
    if (/^(?:[a-zA-Z]:[\\/]|\/)/.test(raw)) return raw;
    if (activeCwd && activeCwd !== ".") {
      const sep = activeCwd.includes("\\") ? "\\" : "/";
      return `${activeCwd.replace(/[\\/]+$/, "")}${sep}${raw.replace(/^[\\/]+/, "")}`;
    }
    return raw;
  };

  const handleRevealArtifact = (art: ArtifactSummary): void => {
    const target = resolveArtifactTargetPath(art);
    if (!target) return;
    void desktopClient.invoke("shell.revealPath", { path: target }).catch(() => {});
  };

  const handleCopyArtifactPath = async (art: ArtifactSummary): Promise<void> => {
    const target = resolveArtifactTargetPath(art);
    if (!target) return;
    const ok = await copyTextToClipboard(target);
    if (!ok) return;
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1500);
  };

  if (artifacts.length === 0) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center px-4 text-center text-zenshi-muted"
        data-testid="aux-artifacts-tab"
      >
        <Layers className="h-5 w-5" />
        <p className="mt-2 text-xs">{t("artifacts.empty")}</p>
      </div>
    );
  }

  return (
    <div
      className="relative flex h-full flex-col overflow-hidden text-zenshi-fg"
      data-testid="aux-artifacts-tab"
      onClick={() => {
        if (contextMenu) setContextMenu(null);
      }}
    >
      {/* Resizable Artifact Selector List */}
      <div
        className="shrink-0 overflow-y-auto border-b border-zenshi-border"
        style={{ height: `${listHeightPx}px` }}
        data-testid="artifacts-list-scroll"
      >
        <div className="divide-y divide-zenshi-border">
          {artifacts.map((art) => {
            const Icon = getKindIcon(art.kind);
            const selected = activeArtifact?.id === art.id;
            const targetPath = resolveArtifactTargetPath(art);
            return (
              <div
                key={art.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  handleSelect(art.id);
                  setContextMenu({
                    artifact: art,
                    x: Math.min(e.clientX, window.innerWidth - 190),
                    y: Math.min(e.clientY, window.innerHeight - 130),
                  });
                }}
                className={`group flex w-full items-center justify-between gap-2 px-3 py-1.5 transition-colors duration-150 motion-reduce:transition-none ${
                  selected ? "bg-[var(--zenshi-fill-muted)]" : "hover:bg-[var(--zenshi-hover)]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleSelect(art.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" />
                  <span className="truncate text-xs font-medium text-zenshi-fg">{art.title}</span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  {targetPath ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRevealArtifact(art);
                      }}
                      title={isZh ? "在文件夹中显示" : "Reveal in folder"}
                      aria-label={isZh ? "在文件夹中显示" : "Reveal in folder"}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-zenshi-muted opacity-0 transition-opacity duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg group-hover:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none"
                    >
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                  <span className="shrink-0 rounded border border-zenshi-border px-1.5 py-0.5 font-mono text-[11px] uppercase text-zenshi-muted">
                    {art.kind}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom Drag Handle to Resize Artifact List Height */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={isZh ? "调整产物列表高度" : "Resize artifacts list"}
        data-testid="artifacts-list-resizer"
        onPointerDown={(e) => {
          e.preventDefault();
          const startY = e.clientY;
          const startH = listHeightPx;
          const onMove = (ev: PointerEvent) => {
            const nextH = Math.max(72, Math.min(480, Math.round(startH + (ev.clientY - startY))));
            setListHeightPx(nextH);
          };
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        }}
        className="h-1.5 shrink-0 cursor-row-resize bg-transparent transition-colors duration-150 hover:bg-zenshi-primary/30"
      />

      {/* Viewer Toolbar */}
      {activeArtifact && (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-zenshi-border px-4 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-zenshi-fg">{activeArtifact.title}</div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {(activeArtifact.kind === "markdown" ||
                activeArtifact.kind === "mermaid" ||
                activeArtifact.kind === "html") && (
                <div className="flex items-center rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode("preview")}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      viewMode === "preview"
                        ? "bg-zenshi-card text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    <Eye className="h-3 w-3" />
                    <span>Preview</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("source")}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      viewMode === "source"
                        ? "bg-zenshi-card text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    <Code2 className="h-3 w-3" />
                    <span>Source</span>
                  </button>
                </div>
              )}

              {resolveArtifactTargetPath(activeArtifact) ? (
                <>
                  {activeArtifact.kind === "html" && onOpenInBrowser ? (
                    <button
                      type="button"
                      data-testid="artifact-open-in-browser"
                      onClick={() => {
                        const target = resolveArtifactTargetPath(activeArtifact);
                        if (target) onOpenInBrowser(target);
                      }}
                      title={isZh ? "在内置浏览器中打开" : "Open in Built-in Browser"}
                      className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted outline-none transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    >
                      <Globe className="h-3 w-3" aria-hidden="true" />
                      <span>{isZh ? "浏览器" : "Browser"}</span>
                    </button>
                  ) : null}
                  {onOpenInEditor ? (
                    <button
                      type="button"
                      data-testid="artifact-view-source-editor"
                      onClick={() => {
                        const target = resolveArtifactTargetPath(activeArtifact);
                        if (target) onOpenInEditor(target, 1);
                      }}
                      title={isZh ? "查看源码" : "View Source"}
                      className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted outline-none transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    >
                      <FileCode2 className="h-3 w-3" aria-hidden="true" />
                      <span>{isZh ? "查看源码" : "View Source"}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => handleRevealArtifact(activeArtifact)}
                    title={isZh ? "在文件夹中显示" : "Reveal in folder"}
                    className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  >
                    <FolderOpen className="h-3 w-3" />
                    <span>{isZh ? "目录" : "Folder"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void handleCopyArtifactPath(activeArtifact);
                    }}
                    title={isZh ? "复制文件路径" : "Copy file path"}
                    className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  >
                    {copiedPath ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedPath ? (isZh ? "已复制" : "Copied") : (isZh ? "路径" : "Path")}</span>
                  </button>
                </>
              ) : null}

              <button
                type="button"
                onClick={() => {
                  void handleCopy();
                }}
                className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
              >
                {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy")}</span>
              </button>
            </div>
          </div>

          {contextMenu ? (
            <div
              role="menu"
              style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px`, boxShadow: "var(--zenshi-shadow-md)" }}
              onClick={(e) => e.stopPropagation()}
              className="fixed z-50 w-44 rounded-lg border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
            >
              {resolveArtifactTargetPath(contextMenu.artifact) ? (
                <>
                  {contextMenu.artifact.kind === "html" && onOpenInBrowser ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const target = resolveArtifactTargetPath(contextMenu.artifact);
                        setContextMenu(null);
                        if (target) onOpenInBrowser(target);
                      }}
                      className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isZh ? "在内置浏览器中打开" : "Open in Built-in Browser"}</span>
                    </button>
                  ) : null}
                  {onOpenInEditor ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const target = resolveArtifactTargetPath(contextMenu.artifact);
                        setContextMenu(null);
                        if (target) onOpenInEditor(target, 1);
                      }}
                      className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isZh ? "查看源码" : "View Source"}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      handleRevealArtifact(contextMenu.artifact);
                      setContextMenu(null);
                    }}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{isZh ? "在文件夹中显示" : "Reveal in folder"}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void handleCopyArtifactPath(contextMenu.artifact);
                      setContextMenu(null);
                    }}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{isZh ? "复制文件路径" : "Copy file path"}</span>
                  </button>
                </>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void copyTextToClipboard(contextMenu.artifact.content);
                  setContextMenu(null);
                }}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isZh ? "复制内容" : "Copy content"}</span>
              </button>
            </div>
          ) : null}

          {/* Live Artifact Body */}
          <div className="min-h-0 flex-1 overflow-auto">
            {viewMode === "source" ||
            activeArtifact.kind === "code" ||
            activeArtifact.kind === "diff" ? (
              <div className="min-h-full bg-[var(--zenshi-viewport)] p-3 font-mono text-xs leading-relaxed">
                {activeArtifact.content.split(/\r?\n/).map((line, idx) => {
                  const isAdd = activeArtifact.kind === "diff" && line.startsWith("+");
                  const isDel = activeArtifact.kind === "diff" && line.startsWith("-");
                  return (
                    <div
                      key={idx}
                      className="flex gap-3 whitespace-pre"
                      style={
                        isAdd
                          ? {
                              backgroundColor: "var(--zenshi-diff-add-bg)",
                              color: "var(--zenshi-diff-add-text)",
                            }
                          : isDel
                            ? {
                                backgroundColor: "var(--zenshi-diff-del-bg)",
                                color: "var(--zenshi-diff-del-text)",
                              }
                            : undefined
                      }
                    >
                      <span className="w-7 shrink-0 select-none text-right text-[11px] tabular-nums text-zenshi-muted">
                        {idx + 1}
                      </span>
                      <span>{line}</span>
                    </div>
                  );
                })}
              </div>
            ) : activeArtifact.kind === "markdown" ? (
              <MarkdownPreview content={activeArtifact.content} />
            ) : activeArtifact.kind === "mermaid" ? (
              <MermaidDiagramPreview source={activeArtifact.content} />
            ) : sandboxAttrs ? (
              <iframe
                ref={iframeRef}
                title={activeArtifact.title}
                sandbox={sandboxAttrs.sandbox}
                referrerPolicy={sandboxAttrs.referrerPolicy}
                srcDoc={sandboxAttrs.srcDoc}
                data-csp={sandboxAttrs.csp}
                className="h-full min-h-64 w-full border-0 bg-transparent"
              />
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
