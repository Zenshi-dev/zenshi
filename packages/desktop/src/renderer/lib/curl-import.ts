import type { ProtocolDialect } from "../../shared/contracts.js";

export interface ParsedCurlProviderSpec {
  readonly baseUrl: string;
  readonly dialect: ProtocolDialect;
  readonly apiKey?: string;
  readonly model?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly keyIsPlaceholder?: boolean;
}

const KEY_PLACEHOLDER_RE =
  /^(?:\$[A-Z0-9_]+|\$\{[A-Z0-9_]+\}|%[A-Z0-9_]+%|<[^>]+>|YOUR_[A-Z0-9_]+|API_KEY|sk-\.\.\.|sk-xxx+)$/i;

function unquoteToken(token: string): string {
  const t = token.trim();
  if (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    return t.slice(1, -1);
  }
  return t;
}

function tokenizeShellArgs(raw: string): string[] {
  // Collapse POSIX `\`, Windows CMD `^`, and PowerShell backtick `` ` `` line continuations
  const normalized = raw
    .replace(/\\\r?\n/g, " ")
    .replace(/\^\r?\n/g, " ")
    .replace(/`\r?\n/g, " ");

  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < normalized.length) {
        current += normalized[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function normalizeEndpointUrlToBase(rawUrl: string): {
  readonly baseUrl: string;
  readonly dialect: ProtocolDialect;
  readonly urlModel?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { baseUrl: rawUrl.trim(), dialect: "openai-chat" };
  }

  let dialect: ProtocolDialect = "openai-chat";
  let urlModel: string | undefined;
  let pathname = parsed.pathname.replace(/\/+$/, "");

  // Gemini REST pattern: `/v1beta/models/{model}:generateContent` or `:streamGenerateContent`
  const geminiMatch = /^(.*\/v1(?:beta)?)\/models\/([^/:]+)(?::[A-Za-z]+)?$/i.exec(pathname);
  if (geminiMatch || parsed.hostname.includes("generativelanguage.googleapis.com")) {
    dialect = "gemini";
    if (geminiMatch) {
      pathname = geminiMatch[1]!;
      urlModel = decodeURIComponent(geminiMatch[2]!);
    }
  } else if (/\/v1\/messages$/i.test(pathname) || /\/messages$/i.test(pathname)) {
    dialect = "anthropic-messages";
    pathname = pathname.replace(/\/v1\/messages$/i, "").replace(/\/messages$/i, "");
  } else if (/\/v1\/responses$/i.test(pathname) || /\/responses$/i.test(pathname)) {
    dialect = "openai-responses";
    pathname = pathname.replace(/\/responses$/i, "");
  } else if (
    /\/v1\/chat\/completions$/i.test(pathname) ||
    /\/chat\/completions$/i.test(pathname)
  ) {
    dialect = "openai-chat";
    pathname = pathname.replace(/\/chat\/completions$/i, "");
  }

  const keyParam = parsed.searchParams.get("key");
  const cleanOrigin = `${parsed.protocol}//${parsed.host}${pathname}`;
  return {
    baseUrl: cleanOrigin || `${parsed.protocol}//${parsed.host}`,
    dialect,
    ...(urlModel ? { urlModel } : {}),
    ...(keyParam ? {} : {}),
  };
}

/**
 * Parse a pasted `curl` command (POSIX bash, Windows CMD, or PowerShell `curl.exe`)
 * and extract Base URL, wire protocol dialect, API key, model ID, and custom headers.
 * Returns `null` if the input does not look like a cURL invocation.
 */
export function parseCurlProviderSnippet(rawText: string): ParsedCurlProviderSpec | null {
  const trimmed = rawText.trim();
  if (!/^(?:curl(?:\.exe)?)\s+/i.test(trimmed)) {
    return null;
  }

  const tokens = tokenizeShellArgs(trimmed);
  let targetUrl = "";
  const rawHeaders: Record<string, string> = {};
  const bodyChunks: string[] = [];

  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if ((tok === "-H" || tok === "--header") && i + 1 < tokens.length) {
      const hdr = unquoteToken(tokens[i + 1]!);
      const colonIdx = hdr.indexOf(":");
      if (colonIdx > 0) {
        const k = hdr.slice(0, colonIdx).trim();
        const v = hdr.slice(colonIdx + 1).trim();
        if (k) rawHeaders[k] = v;
      }
      i += 1;
    } else if (
      (tok === "-d" ||
        tok === "--data" ||
        tok === "--data-raw" ||
        tok === "--data-binary") &&
      i + 1 < tokens.length
    ) {
      bodyChunks.push(unquoteToken(tokens[i + 1]!));
      i += 1;
    } else if ((tok === "--url" || tok === "-u") && i + 1 < tokens.length) {
      if (tok === "--url") {
        targetUrl = unquoteToken(tokens[i + 1]!);
      }
      i += 1;
    } else if (/^https?:\/\//i.test(unquoteToken(tok))) {
      targetUrl = unquoteToken(tok);
    }
  }

  if (!targetUrl) return null;

  const { baseUrl, dialect: urlDialect, urlModel } = normalizeEndpointUrlToBase(targetUrl);
  let dialect: ProtocolDialect = urlDialect;
  let apiKey: string | undefined;
  const customHeaders: Record<string, string> = {};

  // Check Gemini `?key=...` query param
  try {
    const u = new URL(targetUrl);
    const qKey = u.searchParams.get("key");
    if (qKey) apiKey = qKey.trim();
  } catch {
    // Ignore malformed query
  }

  for (const [k, v] of Object.entries(rawHeaders)) {
    const lower = k.toLowerCase();
    if (lower === "content-type" || lower === "accept") continue;
    if (lower === "authorization") {
      const bearer = /^Bearer\s+(.+)$/i.exec(v);
      apiKey = (bearer ? bearer[1]! : v).trim();
      continue;
    }
    if (lower === "x-api-key") {
      apiKey = v.trim();
      if (dialect === "openai-chat" && !targetUrl.includes("/chat/completions")) {
        dialect = "anthropic-messages";
      }
      continue;
    }
    if (lower === "x-goog-api-key") {
      apiKey = v.trim();
      dialect = "gemini";
      continue;
    }
    if (lower === "anthropic-version") {
      dialect = "anthropic-messages";
      continue;
    }
    if (lower === "api-key") {
      apiKey = v.trim();
      continue;
    }
    customHeaders[k] = v;
  }

  let bodyModel: string | undefined;
  if (bodyChunks.length > 0) {
    try {
      const parsedBody = JSON.parse(bodyChunks.join("")) as Record<string, unknown>;
      if (typeof parsedBody["model"] === "string" && parsedBody["model"].trim()) {
        bodyModel = parsedBody["model"].trim();
      }
      if (parsedBody["input"] !== undefined && dialect === "openai-chat" && targetUrl.includes("/responses")) {
        dialect = "openai-responses";
      }
    } catch {
      const regexMatch = /"model"\s*:\s*"([^"]+)"/.exec(bodyChunks.join(" "));
      if (regexMatch?.[1]) {
        bodyModel = regexMatch[1].trim();
      }
    }
  }

  const keyIsPlaceholder = apiKey ? KEY_PLACEHOLDER_RE.test(apiKey) : false;
  const resolvedKey = apiKey && !keyIsPlaceholder ? apiKey : undefined;
  const model = bodyModel ?? urlModel;

  return {
    baseUrl,
    dialect,
    ...(resolvedKey ? { apiKey: resolvedKey } : {}),
    ...(model ? { model } : {}),
    ...(Object.keys(customHeaders).length > 0 ? { headers: customHeaders } : {}),
    ...(keyIsPlaceholder ? { keyIsPlaceholder: true } : {}),
  };
}

/**
 * Split multi-line, comma-separated, or whitespace-separated API keys pasted into a single field.
 */
export function splitPastedApiKeys(raw: string): readonly string[] {
  const parts = raw
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  return [...new Set(parts)];
}
