import crypto from "node:crypto";
import { truncateToolOutput, type CoreTool, type ToolExecutionContext, type ToolResult } from "@zenshi/core";

const EXA_PUBLIC_MCP_URL =
  "https://mcp.exa.ai/mcp?tools=web_search_exa,get_code_context_exa,web_fetch_exa";
const PARALLEL_PUBLIC_MCP_URL = "https://search.parallel.ai/mcp";
const KEENABLE_PUBLIC_API_URL = "https://api.keenable.ai";
const EXA_REST_SEARCH_URL = "https://api.exa.ai/search";
const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const TAVILY_EXTRACT_URL = "https://api.tavily.com/extract";
const FIRECRAWL_SEARCH_URL = "https://api.firecrawl.dev/v1/search";
const FIRECRAWL_SCRAPE_URL = "https://api.firecrawl.dev/v1/scrape";
const PERPLEXITY_CHAT_URL = "https://api.perplexity.ai/chat/completions";
const BRAVE_SEARCH_URL = "https://api.search.brave.com/res/v1/web/search";
const XAI_RESPONSES_URL = "https://api.x.ai/v1/responses";
const DDG_LITE_URL = "https://lite.duckduckgo.com/lite/";

const DEFAULT_WEB_TIMEOUT_MS = 18_000;
const WEB_CACHE_TTL_MS = 5 * 60 * 1000;
const WEB_CACHE_MAX_ENTRIES = 128;

// Random per-process correlation ID for keyless Parallel MCP rate-limit bucketing (never persisted).
const EPHEMERAL_RING_SESSION_ID = crypto.randomBytes(16).toString("hex");
let keylessRingCursor = 0;

export type WebBackendId =
  | "auto"
  | "firecrawl"
  | "parallel"
  | "tavily"
  | "perplexity"
  | "exa"
  | "brave"
  | "keenable"
  | "searxng"
  | "xai"
  | "ddg";

export interface CreateWebToolsOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly preferredBackend?: WebBackendId;
  readonly exaApiKey?: string;
  readonly exaMcpUrl?: string;
  readonly parallelApiKey?: string;
  readonly parallelMcpUrl?: string;
  readonly tavilyApiKey?: string;
  readonly firecrawlApiKey?: string;
  readonly perplexityApiKey?: string;
  readonly braveApiKey?: string;
  readonly keenableApiKey?: string;
  readonly searxngUrl?: string;
  readonly xaiApiKey?: string;
  readonly enableCache?: boolean;
}

interface CachedWebEntry {
  readonly content: string;
  readonly provider: string;
  readonly expiresAt: number;
}

class LruWebResultCache {
  private readonly map = new Map<string, CachedWebEntry>();

  get(key: string): CachedWebEntry | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (Date.now() > hit.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, content: string, provider: string): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, {
      content,
      provider,
      expiresAt: Date.now() + WEB_CACHE_TTL_MS,
    });
    if (this.map.size > WEB_CACHE_MAX_ENTRIES) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16) || 32),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10) || 32),
    );
}

/**
 * Clean zero-dependency HTML-to-Markdown converter stripping scripts, styles,
 * SVGs, and boilerplate while preserving headings, code blocks, links, and lists.
 */
export function htmlToCleanMarkdown(rawHtml: string): string {
  let text = rawHtml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|svg|noscript|iframe|canvas)[^>]*>[\s\S]*?<\/\1>/gi, "");

  text = text.replace(
    /<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi,
    (_, code: string) => `\n\`\`\`\n${decodeHtmlEntities(code.replace(/<[^>]+>/g, "")).trim()}\n\`\`\`\n`,
  );
  text = text.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, code: string) => {
    const clean = decodeHtmlEntities(code.replace(/<[^>]+>/g, "")).trim();
    return clean ? `\`${clean}\`` : "";
  });

  for (let level = 1; level <= 6; level += 1) {
    const hashes = "#".repeat(level);
    const re = new RegExp(`<h${level}[^>]*>([\\s\\S]*?)<\\/h${level}>`, "gi");
    text = text.replace(re, (_, inner: string) => {
      const clean = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      return clean ? `\n\n${hashes} ${clean}\n` : "";
    });
  }

  text = text.replace(
    /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_, href: string, label: string) => {
      const cleanLabel = decodeHtmlEntities(label.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
      if (!cleanLabel) return "";
      if (href.startsWith("javascript:") || href.startsWith("#")) return cleanLabel;
      return `[${cleanLabel}](${href})`;
    },
  );

  text = text
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/li>/gi, "")
    .replace(/<(p|div|section|article|header|main|tr|blockquote)[^>]*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<td[^>]*>/gi, " | ")
    .replace(/<th[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, "");

  return decodeHtmlEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Parse JSON-RPC or SSE `data: {...}` MCP responses using strict `\r\n|\r|\n`
 * splitting so Unicode U+0085 / U+2028 / U+2029 inside CJK text never corrupts frames.
 */
function parseMcpTextPayload(rawBody: string): string {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    throw new Error("Empty MCP response");
  }

  const candidates: string[] = [];
  if (trimmed.startsWith("{")) {
    candidates.push(trimmed);
  }
  for (const line of rawBody.split(/\r\n|\r|\n/)) {
    if (line.startsWith("data:")) {
      const slice = line.slice(5).trim();
      if (slice && slice !== "[DONE]") {
        candidates.push(slice);
      }
    }
  }

  for (const candidate of candidates) {
    let rpc: Record<string, unknown>;
    try {
      rpc = JSON.parse(candidate) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (rpc["error"]) {
      const errObj = rpc["error"] as Record<string, unknown>;
      throw new Error(String(errObj["message"] ?? "MCP JSON-RPC error"));
    }
    const resultObj = rpc["result"] as Record<string, unknown> | undefined;
    const contentArr = Array.isArray(resultObj?.["content"])
      ? (resultObj!["content"] as Array<Record<string, unknown>>)
      : [];
    const texts = contentArr
      .filter((c) => c["type"] === "text" && typeof c["text"] === "string")
      .map((c) => String(c["text"]).trim())
      .filter(Boolean);
    if (resultObj?.["isError"]) {
      throw new Error(texts.join(" ") || "MCP tool returned isError=true");
    }
    if (texts.length > 0) {
      return texts.join("\n\n");
    }
  }

  throw new Error("MCP response contained zero text blocks");
}

async function withTimeoutFetch(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), DEFAULT_WEB_TIMEOUT_MS);
  const onAbort = (): void => ac.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetchImpl(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function callStreamableMcpTool(
  fetchImpl: typeof globalThis.fetch,
  mcpUrl: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
  extraHeaders?: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await withTimeoutFetch(
    fetchImpl,
    mcpUrl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "User-Agent": "Zenshi-Agent/0.2",
        ...(extraHeaders ?? {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: toolName,
          arguments: toolArgs,
        },
      }),
    },
    signal,
  );
  if (!resp.ok) {
    throw new Error(`MCP HTTP ${resp.status}`);
  }
  const buf = await resp.arrayBuffer();
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  return parseMcpTextPayload(text);
}

function formatResultRows(
  rows: readonly { readonly title?: string; readonly url?: string; readonly snippet?: string; readonly published?: string }[],
  query: string,
): string {
  if (rows.length === 0) return `No results found for "${query}".`;
  return rows
    .map((r, i) =>
      [
        `[${i + 1}] ${r.title || "(untitled)"}`,
        r.url ? `URL: ${r.url}` : "",
        r.published ? `Published: ${r.published}` : "",
        r.snippet ? r.snippet.trim() : "",
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n---\n\n");
}

// ---------------------------------------------------------------------------
// Keyed & Self-Hosted Search / Extract Providers
// ---------------------------------------------------------------------------

async function searchFirecrawlKeyed(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string,
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await withTimeoutFetch(
    fetchImpl,
    FIRECRAWL_SEARCH_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ query, limit }),
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Firecrawl HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    data?: Array<{ title?: string; url?: string; description?: string; markdown?: string }>;
  };
  return formatResultRows(
    (data.data ?? []).slice(0, limit).map((d) => ({
      ...(d.title ? { title: d.title } : {}),
      ...(d.url ? { url: d.url } : {}),
      snippet: (d.markdown ?? d.description ?? "").slice(0, 2000),
    })),
    query,
  );
}

async function scrapeFirecrawlKeyed(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string,
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await withTimeoutFetch(
    fetchImpl,
    FIRECRAWL_SCRAPE_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ url, formats: ["markdown"] }),
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Firecrawl scrape HTTP ${resp.status}`);
  const json = (await resp.json()) as { data?: { markdown?: string; content?: string } };
  const md = json.data?.markdown ?? json.data?.content ?? "";
  if (!md.trim()) throw new Error("Firecrawl returned empty markdown");
  return md;
}

async function searchTavilyKeyed(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string,
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await withTimeoutFetch(
    fetchImpl,
    TAVILY_SEARCH_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        max_results: limit,
        include_answer: true,
        search_depth: "advanced",
      }),
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Tavily HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    answer?: string;
    results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
  };
  const formatted = formatResultRows(
    (json.results ?? []).slice(0, limit).map((r) => ({
      ...(r.title ? { title: r.title } : {}),
      ...(r.url ? { url: r.url } : {}),
      ...(r.published_date ? { published: r.published_date } : {}),
      ...(r.content ? { snippet: r.content } : {}),
    })),
    query,
  );
  return json.answer ? `Summary: ${json.answer}\n\n${formatted}` : formatted;
}

async function extractTavilyKeyed(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string,
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await withTimeoutFetch(
    fetchImpl,
    TAVILY_EXTRACT_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ urls: [url] }),
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Tavily extract HTTP ${resp.status}`);
  const json = (await resp.json()) as { results?: Array<{ raw_content?: string }> };
  const body = json.results?.[0]?.raw_content ?? "";
  if (!body.trim()) throw new Error("Tavily extract returned empty content");
  return body;
}

async function searchPerplexityKeyed(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string,
  query: string,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await withTimeoutFetch(
    fetchImpl,
    PERPLEXITY_CHAT_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "sonar",
        messages: [{ role: "user", content: query }],
      }),
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Perplexity HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    citations?: string[];
  };
  const answer = json.choices?.[0]?.message?.content ?? "";
  const cites = (json.citations ?? []).map((c, idx) => `[${idx + 1}] ${c}`).join("\n");
  if (!answer.trim()) throw new Error("Empty Perplexity response");
  return cites ? `${answer}\n\nSources:\n${cites}` : answer;
}

async function searchExaRestKeyed(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string,
  query: string,
  numResults: number,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await withTimeoutFetch(
    fetchImpl,
    EXA_REST_SEARCH_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        query,
        numResults,
        type: "auto",
        contents: { text: { maxCharacters: 2400 } },
      }),
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Exa REST HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; publishedDate?: string; text?: string }>;
  };
  return formatResultRows(
    (json.results ?? []).map((r) => ({
      ...(r.title ? { title: r.title } : {}),
      ...(r.url ? { url: r.url } : {}),
      ...(r.publishedDate ? { published: r.publishedDate } : {}),
      ...(r.text ? { snippet: r.text } : {}),
    })),
    query,
  );
}

async function searchBraveKeyed(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string,
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<string> {
  const u = new URL(BRAVE_SEARCH_URL);
  u.searchParams.set("q", query);
  u.searchParams.set("count", String(limit));
  const resp = await withTimeoutFetch(
    fetchImpl,
    u.toString(),
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": apiKey,
      },
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Brave HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string }> };
  };
  return formatResultRows(
    (json.web?.results ?? []).slice(0, limit).map((r) => ({
      ...(r.title ? { title: r.title } : {}),
      ...(r.url ? { url: r.url } : {}),
      ...(r.age ? { published: r.age } : {}),
      ...(r.description ? { snippet: decodeHtmlEntities(r.description.replace(/<[^>]+>/g, "")) } : {}),
    })),
    query,
  );
}

async function searchSearxng(
  fetchImpl: typeof globalThis.fetch,
  baseUrl: string,
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<string> {
  const u = new URL("/search", baseUrl);
  u.searchParams.set("q", query);
  u.searchParams.set("format", "json");
  const resp = await withTimeoutFetch(
    fetchImpl,
    u.toString(),
    { method: "GET", headers: { Accept: "application/json" } },
    signal,
  );
  if (!resp.ok) throw new Error(`SearXNG HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string; publishedDate?: string }>;
  };
  return formatResultRows(
    (json.results ?? []).slice(0, limit).map((r) => ({
      ...(r.title ? { title: r.title } : {}),
      ...(r.url ? { url: r.url } : {}),
      ...(r.publishedDate ? { published: r.publishedDate } : {}),
      ...(r.content ? { snippet: r.content } : {}),
    })),
    query,
  );
}

async function searchXaiPosts(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string,
  query: string,
  signal?: AbortSignal,
): Promise<string> {
  const resp = await withTimeoutFetch(
    fetchImpl,
    XAI_RESPONSES_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "grok-4-fast",
        input: query,
        tools: [{ type: "x_search" }],
      }),
    },
    signal,
  );
  if (!resp.ok) throw new Error(`xAI x_search HTTP ${resp.status}`);
  const json = (await resp.json()) as { output_text?: string };
  if (json.output_text && json.output_text.trim()) return json.output_text.trim();
  return JSON.stringify(json, null, 2);
}

// ---------------------------------------------------------------------------
// 4-Vendor Keyless Public Failover Ring (Exa MCP -> Parallel MCP -> Keenable -> DDG)
// ---------------------------------------------------------------------------

async function searchParallelKeylessMcp(
  fetchImpl: typeof globalThis.fetch,
  parallelMcpUrl: string,
  apiKey: string | undefined,
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<string> {
  const raw = await callStreamableMcpTool(
    fetchImpl,
    parallelMcpUrl,
    "web_search",
    {
      objective: query,
      search_queries: [query],
      session_id: EPHEMERAL_RING_SESSION_ID,
    },
    apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    signal,
  );
  try {
    const parsed = JSON.parse(raw) as {
      results?: Array<{ title?: string; url?: string; excerpts?: string[] }>;
    };
    if (Array.isArray(parsed.results)) {
      return formatResultRows(
        parsed.results.slice(0, limit).map((r) => ({
          ...(r.title ? { title: r.title } : {}),
          ...(r.url ? { url: r.url } : {}),
          snippet: (r.excerpts ?? []).join("\n"),
        })),
        query,
      );
    }
  } catch {
    // Plain text MCP output
  }
  return raw;
}

async function fetchParallelKeylessMcp(
  fetchImpl: typeof globalThis.fetch,
  parallelMcpUrl: string,
  apiKey: string | undefined,
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  const raw = await callStreamableMcpTool(
    fetchImpl,
    parallelMcpUrl,
    "web_fetch",
    {
      urls: [url],
      objective: "Full page content",
      session_id: EPHEMERAL_RING_SESSION_ID,
    },
    apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    signal,
  );
  try {
    const parsed = JSON.parse(raw) as {
      results?: Array<{ full_content?: string; content?: string; excerpts?: string[] }>;
    };
    const r = parsed.results?.[0];
    const body = r?.full_content ?? r?.content ?? (r?.excerpts ?? []).join("\n\n");
    if (body && body.trim()) return body;
  } catch {
    // Plain text MCP payload
  }
  if (!raw.trim()) throw new Error("Parallel web_fetch returned empty content");
  return raw;
}

async function searchKeenablePublic(
  fetchImpl: typeof globalThis.fetch,
  apiKey: string | undefined,
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<string> {
  const endpoint = apiKey ? `${KEENABLE_PUBLIC_API_URL}/v1/search` : `${KEENABLE_PUBLIC_API_URL}/v1/search/public`;
  const resp = await withTimeoutFetch(
    fetchImpl,
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Keenable-Title": "zenshi-agent",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ query, max_results: limit }),
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Keenable HTTP ${resp.status}`);
  const json = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; snippet?: string; description?: string }>;
  };
  return formatResultRows(
    (json.results ?? []).slice(0, limit).map((r) => ({
      ...(r.title ? { title: r.title } : {}),
      ...(r.url ? { url: r.url } : {}),
      snippet: r.snippet ?? r.description ?? "",
    })),
    query,
  );
}

async function fetchKeenablePublic(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  const u = new URL("/v1/fetch/public", KEENABLE_PUBLIC_API_URL);
  u.searchParams.set("url", url);
  const resp = await withTimeoutFetch(
    fetchImpl,
    u.toString(),
    {
      method: "GET",
      headers: { "X-Keenable-Title": "zenshi-agent" },
    },
    signal,
  );
  if (!resp.ok) throw new Error(`Keenable fetch HTTP ${resp.status}`);
  const json = (await resp.json()) as { content?: string };
  if (!json.content || !json.content.trim()) throw new Error("Keenable returned empty content");
  return json.content;
}

async function callDuckDuckGoFallback(
  fetchImpl: typeof globalThis.fetch,
  query: string,
  numResults: number,
  signal?: AbortSignal,
): Promise<string> {
  const body = new URLSearchParams({ q: query });
  const resp = await withTimeoutFetch(
    fetchImpl,
    DDG_LITE_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Zenshi-Agent/0.2",
      },
      body: body.toString(),
    },
    signal,
  );
  if (!resp.ok) {
    throw new Error(`DDG search HTTP ${resp.status}`);
  }
  const html = await resp.text();
  const linkRe = /<a[^>]+class=["']result-link["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<td[^>]+class=["']result-snippet["'][^>]*>([\s\S]*?)<\/td>/gi;

  const links: Array<{ url: string; title: string }> = [];
  const snippets: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null && links.length < numResults) {
    links.push({
      url: decodeHtmlEntities(m[1] ?? ""),
      title: decodeHtmlEntities((m[2] ?? "").replace(/<[^>]+>/g, "")).trim(),
    });
  }
  while ((m = snippetRe.exec(html)) !== null && snippets.length < numResults) {
    snippets.push(decodeHtmlEntities((m[1] ?? "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim());
  }

  if (links.length === 0) {
    throw new Error(`Zero DDG links matched "${query}"`);
  }

  return links
    .map((item, idx) =>
      [`[${idx + 1}] ${item.title}`, `URL: ${item.url}`, snippets[idx] ?? ""]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

/**
 * Create Zenshi's multi-provider Web & Code Search toolset:
 * - Keyed priority chain: Firecrawl -> Parallel -> Tavily -> Perplexity -> Exa -> Brave -> Keenable -> SearXNG (+ xAI `source: "x"`)
 * - 4-Vendor Keyless Public Failover Ring: Exa MCP -> Parallel MCP -> Keenable Public -> DuckDuckGo Lite
 * - 5-minute 128-entry LRU result cache
 */
export function createWebTools(options: CreateWebToolsOptions = {}): readonly CoreTool[] {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const exaMcpUrl = options.exaMcpUrl ?? process.env["ZENSHI_EXA_MCP_URL"] ?? EXA_PUBLIC_MCP_URL;
  const parallelMcpUrl =
    options.parallelMcpUrl ?? process.env["ZENSHI_PARALLEL_MCP_URL"] ?? PARALLEL_PUBLIC_MCP_URL;
  const cache = options.enableCache === false ? null : new LruWebResultCache();

  const resolveCredentials = () => ({
    preferred:
      options.preferredBackend ??
      (process.env["ZENSHI_WEB_BACKEND"] as WebBackendId | undefined) ??
      "auto",
    firecrawl: options.firecrawlApiKey ?? process.env["FIRECRAWL_API_KEY"],
    parallel: options.parallelApiKey ?? process.env["PARALLEL_API_KEY"],
    tavily: options.tavilyApiKey ?? process.env["TAVILY_API_KEY"],
    perplexity: options.perplexityApiKey ?? process.env["PERPLEXITY_API_KEY"],
    exa: options.exaApiKey ?? process.env["EXA_API_KEY"],
    brave: options.braveApiKey ?? process.env["BRAVE_API_KEY"],
    keenable: options.keenableApiKey ?? process.env["KEENABLE_API_KEY"],
    searxng: options.searxngUrl ?? process.env["SEARXNG_URL"],
    xai: options.xaiApiKey ?? process.env["XAI_API_KEY"],
  });

  const webSearchTool: CoreTool = {
    schema: {
      name: "web_search",
      description:
        "Multi-provider neural web search (Firecrawl/Parallel/Tavily/Perplexity/Exa/Brave/SearXNG + zero-key 4-vendor failover ring) returning clean markdown.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Natural-language search query.",
          },
          numResults: {
            type: "integer",
            description: "Number of results to retrieve (default 5, max 12).",
          },
          objective: {
            type: "string",
            description: "Optional focus hint describing what facts to extract.",
          },
          source: {
            type: "string",
            enum: ["web", "x"],
            description: "Optional target source ('web' default, or 'x' for live X/Twitter search when XAI_API_KEY is set).",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
    concurrency: "parallel",
    async execute(args, ctx: ToolExecutionContext): Promise<ToolResult> {
      const query = typeof args["query"] === "string" ? args["query"].trim() : "";
      if (!query) {
        return { content: "Parameter 'query' must be a non-empty string.", isError: true };
      }
      const rawNum = typeof args["numResults"] === "number" ? Math.floor(args["numResults"]) : 5;
      const numResults = Math.max(1, Math.min(12, rawNum));
      const objective =
        typeof args["objective"] === "string" && args["objective"].trim().length > 0
          ? args["objective"].trim()
          : undefined;
      const source = args["source"] === "x" ? "x" : "web";
      const creds = resolveCredentials();

      const cacheKey = `search:${source}:${creds.preferred}:${numResults}:${query}:${objective ?? ""}`;
      const cached = cache?.get(cacheKey);
      if (cached) {
        const budgeted = truncateToolOutput(cached.content, {
          ...ctx.outputBudget,
          spillPrefix: "web-search",
        });
        return {
          content: budgeted.text,
          isError: false,
          truncated: budgeted.truncated,
          ...(budgeted.spillPath ? { spillPath: budgeted.spillPath } : {}),
          metadata: { provider: cached.provider, query, numResults, cached: true },
        };
      }

      const attempts: Array<{
        readonly id: string;
        readonly run: () => Promise<string>;
      }> = [];

      if (source === "x" && creds.xai) {
        attempts.push({
          id: "xai-x-search",
          run: () => searchXaiPosts(fetchImpl, creds.xai!, query, ctx.signal),
        });
      }

      // 1. Keyed & self-hosted providers in priority order (respecting explicit preferredBackend first)
      const keyedCandidates: Array<{
        readonly backend: WebBackendId;
        readonly providerLabel: string;
        readonly available: boolean;
        readonly run: () => Promise<string>;
      }> = [
        {
          backend: "firecrawl",
          providerLabel: "firecrawl",
          available: Boolean(creds.firecrawl),
          run: () => searchFirecrawlKeyed(fetchImpl, creds.firecrawl!, query, numResults, ctx.signal),
        },
        {
          backend: "parallel",
          providerLabel: "parallel-keyed",
          available: Boolean(creds.parallel),
          run: () =>
            searchParallelKeylessMcp(
              fetchImpl,
              parallelMcpUrl,
              creds.parallel,
              query,
              numResults,
              ctx.signal,
            ),
        },
        {
          backend: "tavily",
          providerLabel: "tavily",
          available: Boolean(creds.tavily),
          run: () => searchTavilyKeyed(fetchImpl, creds.tavily!, query, numResults, ctx.signal),
        },
        {
          backend: "perplexity",
          providerLabel: "perplexity",
          available: Boolean(creds.perplexity),
          run: () => searchPerplexityKeyed(fetchImpl, creds.perplexity!, query, ctx.signal),
        },
        {
          backend: "exa",
          providerLabel: "exa-rest",
          available: Boolean(creds.exa),
          run: () => searchExaRestKeyed(fetchImpl, creds.exa!, query, numResults, ctx.signal),
        },
        {
          backend: "brave",
          providerLabel: "brave",
          available: Boolean(creds.brave),
          run: () => searchBraveKeyed(fetchImpl, creds.brave!, query, numResults, ctx.signal),
        },
        {
          backend: "keenable",
          providerLabel: "keenable-keyed",
          available: Boolean(creds.keenable),
          run: () => searchKeenablePublic(fetchImpl, creds.keenable, query, numResults, ctx.signal),
        },
        {
          backend: "searxng",
          providerLabel: "searxng",
          available: Boolean(creds.searxng),
          run: () => searchSearxng(fetchImpl, creds.searxng!, query, numResults, ctx.signal),
        },
      ];

      if (creds.preferred !== "auto") {
        const pinned = keyedCandidates.find((c) => c.backend === creds.preferred && c.available);
        if (pinned) attempts.push({ id: pinned.providerLabel, run: pinned.run });
      }
      for (const c of keyedCandidates) {
        if (c.available && !attempts.some((a) => a.id === c.providerLabel)) {
          attempts.push({ id: c.providerLabel, run: c.run });
        }
      }

      // 2. 4-Vendor Keyless Public Failover Ring (starts with Exa by default, rotates on failure)
      const keylessRing: Array<{ readonly id: string; readonly run: () => Promise<string> }> = [
        {
          id: "exa-mcp",
          run: () => {
            const urlObj = new URL(exaMcpUrl);
            if (creds.exa && !urlObj.searchParams.has("exaApiKey")) {
              urlObj.searchParams.set("exaApiKey", creds.exa);
            }
            return callStreamableMcpTool(
              fetchImpl,
              urlObj.toString(),
              "web_search_exa",
              { query, numResults, ...(objective ? { objective } : {}) },
              undefined,
              ctx.signal,
            );
          },
        },
        {
          id: "parallel-mcp",
          run: () =>
            searchParallelKeylessMcp(fetchImpl, parallelMcpUrl, undefined, query, numResults, ctx.signal),
        },
        {
          id: "keenable-public",
          run: () => searchKeenablePublic(fetchImpl, undefined, query, numResults, ctx.signal),
        },
        {
          id: "ddg-fallback",
          run: () => callDuckDuckGoFallback(fetchImpl, query, numResults, ctx.signal),
        },
      ];

      const startSlot = creds.preferred === "parallel" ? 1 : creds.preferred === "keenable" ? 2 : creds.preferred === "ddg" ? 3 : 0;
      const orderedRing = [...keylessRing.slice(startSlot), ...keylessRing.slice(0, startSlot)];
      attempts.push(...orderedRing);

      const errors: string[] = [];
      for (const attempt of attempts) {
        try {
          const rawContent = await attempt.run();
          if (rawContent && rawContent.trim().length > 0) {
            cache?.set(cacheKey, rawContent, attempt.id);
            const budgeted = truncateToolOutput(rawContent, {
              ...ctx.outputBudget,
              spillPrefix: "web-search",
            });
            return {
              content: budgeted.text,
              isError: false,
              truncated: budgeted.truncated,
              ...(budgeted.spillPath ? { spillPath: budgeted.spillPath } : {}),
              metadata: { provider: attempt.id, query, numResults },
            };
          }
        } catch (err) {
          keylessRingCursor = (keylessRingCursor + 1) % keylessRing.length;
          errors.push(`${attempt.id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      return {
        content: `Web search failed across all configured and keyless ring providers (${errors.join("; ")})`,
        isError: true,
        metadata: { ringCursor: keylessRingCursor },
      };
    },
  };

  const codeSearchTool: CoreTool = {
    schema: {
      name: "code_search",
      description:
        "Search live SDK documentation, open-source repositories, API signatures, and idiomatic code examples via Exa Code Context.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Library, API, error message, or code pattern query.",
          },
          numResults: {
            type: "integer",
            description: "Number of code context matches (default 5, max 10).",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
    concurrency: "parallel",
    async execute(args, ctx: ToolExecutionContext): Promise<ToolResult> {
      const query = typeof args["query"] === "string" ? args["query"].trim() : "";
      if (!query) {
        return { content: "Parameter 'query' must be a non-empty string.", isError: true };
      }
      const rawNum = typeof args["numResults"] === "number" ? Math.floor(args["numResults"]) : 5;
      const numResults = Math.max(1, Math.min(10, rawNum));
      const creds = resolveCredentials();

      const cacheKey = `code:${numResults}:${query}`;
      const cached = cache?.get(cacheKey);
      if (cached) {
        const budgeted = truncateToolOutput(cached.content, {
          ...ctx.outputBudget,
          spillPrefix: "code-search",
        });
        return {
          content: budgeted.text,
          isError: false,
          truncated: budgeted.truncated,
          ...(budgeted.spillPath ? { spillPath: budgeted.spillPath } : {}),
          metadata: { provider: cached.provider, query, cached: true },
        };
      }

      try {
        const urlObj = new URL(exaMcpUrl);
        if (creds.exa && !urlObj.searchParams.has("exaApiKey")) {
          urlObj.searchParams.set("exaApiKey", creds.exa);
        }
        const content = await callStreamableMcpTool(
          fetchImpl,
          urlObj.toString(),
          "get_code_context_exa",
          { query, numResults },
          undefined,
          ctx.signal,
        );
        cache?.set(cacheKey, content, "exa-code-context");
        const budgeted = truncateToolOutput(content, {
          ...ctx.outputBudget,
          spillPrefix: "code-search",
        });
        return {
          content: budgeted.text,
          isError: false,
          truncated: budgeted.truncated,
          ...(budgeted.spillPath ? { spillPath: budgeted.spillPath } : {}),
          metadata: { provider: "exa-code-context", query },
        };
      } catch {
        return await webSearchTool.execute(
          { query: `${query} documentation code example github`, numResults },
          ctx,
        );
      }
    },
  };

  const webFetchTool: CoreTool = {
    schema: {
      name: "web_fetch",
      description:
        "Fetch and extract clean Markdown or JSON from a URL via multi-provider extraction ring (Firecrawl/Tavily/Exa/Parallel/Keenable) + direct HTTP reader.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Target http:// or https:// URL to fetch.",
          },
          maxCharacters: {
            type: "integer",
            description: "Optional character budget cap (default 20000).",
          },
        },
        required: ["url"],
        additionalProperties: false,
      },
    },
    concurrency: "parallel",
    async execute(args, ctx: ToolExecutionContext): Promise<ToolResult> {
      const rawUrl = typeof args["url"] === "string" ? args["url"].trim() : "";
      if (!rawUrl) {
        return { content: "Parameter 'url' must be a non-empty string.", isError: true };
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl);
      } catch {
        return { content: `Invalid URL "${rawUrl}".`, isError: true };
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        return {
          content: `Unsupported URL protocol "${parsedUrl.protocol}". Only http: and https: are allowed.`,
          isError: true,
        };
      }

      const maxChars =
        typeof args["maxCharacters"] === "number"
          ? Math.max(500, Math.min(80_000, Math.floor(args["maxCharacters"])))
          : 20_000;
      const isLocal =
        parsedUrl.hostname === "localhost" ||
        parsedUrl.hostname === "127.0.0.1" ||
        parsedUrl.hostname === "::1";
      const creds = resolveCredentials();

      if (!isLocal && parsedUrl.protocol === "https:") {
        const extractRing: Array<{ readonly id: string; readonly run: () => Promise<string> }> = [];
        if (creds.firecrawl) {
          extractRing.push({
            id: "firecrawl-scrape",
            run: () => scrapeFirecrawlKeyed(fetchImpl, creds.firecrawl!, parsedUrl.toString(), ctx.signal),
          });
        }
        if (creds.tavily) {
          extractRing.push({
            id: "tavily-extract",
            run: () => extractTavilyKeyed(fetchImpl, creds.tavily!, parsedUrl.toString(), ctx.signal),
          });
        }
        extractRing.push(
          {
            id: "exa-fetch",
            run: () => {
              const urlObj = new URL(exaMcpUrl);
              if (creds.exa && !urlObj.searchParams.has("exaApiKey")) {
                urlObj.searchParams.set("exaApiKey", creds.exa);
              }
              return callStreamableMcpTool(
                fetchImpl,
                urlObj.toString(),
                "web_fetch_exa",
                { urls: [parsedUrl.toString()], maxCharacters: maxChars },
                undefined,
                ctx.signal,
              );
            },
          },
          {
            id: "parallel-fetch",
            run: () =>
              fetchParallelKeylessMcp(
                fetchImpl,
                parallelMcpUrl,
                creds.parallel,
                parsedUrl.toString(),
                ctx.signal,
              ),
          },
          {
            id: "keenable-fetch",
            run: () => fetchKeenablePublic(fetchImpl, parsedUrl.toString(), ctx.signal),
          },
        );

        for (const extractor of extractRing) {
          try {
            const extracted = await extractor.run();
            if (extracted && extracted.trim().length > 0) {
              const budgeted = truncateToolOutput(extracted.slice(0, maxChars), {
                ...ctx.outputBudget,
                spillPrefix: "web-fetch",
              });
              return {
                content: budgeted.text,
                isError: false,
                truncated: budgeted.truncated,
                ...(budgeted.spillPath ? { spillPath: budgeted.spillPath } : {}),
                metadata: { url: parsedUrl.toString(), provider: extractor.id },
              };
            }
          } catch {
            // Advance to next extractor or direct HTTP fallback
          }
        }
      }

      try {
        const resp = await withTimeoutFetch(
          fetchImpl,
          parsedUrl.toString(),
          {
            method: "GET",
            headers: {
              Accept: "text/markdown, text/html, application/json, text/plain;q=0.9, */*;q=0.5",
              "User-Agent": "Zenshi-Agent/0.2",
            },
          },
          ctx.signal,
        );
        if (!resp.ok) {
          return {
            content: `HTTP ${resp.status} ${resp.statusText} fetching ${parsedUrl.toString()}`,
            isError: true,
          };
        }
        const ct = (resp.headers.get("content-type") ?? "").toLowerCase();
        const bodyText = await resp.text();
        let formatted: string;
        if (ct.includes("application/json")) {
          try {
            formatted = JSON.stringify(JSON.parse(bodyText), null, 2);
          } catch {
            formatted = bodyText;
          }
        } else if (ct.includes("text/html") || /<!doctype html|<html[\s>]/i.test(bodyText)) {
          formatted = htmlToCleanMarkdown(bodyText);
        } else {
          formatted = bodyText;
        }

        const clipped = formatted.slice(0, maxChars);
        const budgeted = truncateToolOutput(clipped, {
          ...ctx.outputBudget,
          spillPrefix: "web-fetch",
        });
        return {
          content: budgeted.text || "(empty response body)",
          isError: false,
          truncated: budgeted.truncated || formatted.length > maxChars,
          ...(budgeted.spillPath ? { spillPath: budgeted.spillPath } : {}),
          metadata: { url: parsedUrl.toString(), contentType: ct, provider: "direct-fetch" },
        };
      } catch (err) {
        return {
          content: `Failed to fetch ${parsedUrl.toString()}: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    },
  };

  return [webSearchTool, codeSearchTool, webFetchTool];
}
