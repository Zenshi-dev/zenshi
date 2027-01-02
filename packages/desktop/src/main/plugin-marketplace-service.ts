import fs from "node:fs";
import path from "node:path";
import { githubRepository } from "./plugin-catalog-identity.js";
import type {
  PluginCatalogItem,
  PluginCategory,
  PluginMarketplaceShelf,
} from "../shared/contracts.js";

export const DEFAULT_MARKETPLACE_REGISTRY_URL =
  "https://raw.githubusercontent.com/Zenshi-dev/zenshi-plugins/main/index.json";

export const DEFAULT_MARKETPLACE_MIRROR_URL =
  "https://cdn.jsdelivr.net/gh/Zenshi-dev/zenshi-plugins@main/index.json";

export const DEFAULT_TAGGED_CATALOG_URL =
  "https://raw.githubusercontent.com/Zenshi-dev/zenshi-plugins/dist/tagged.json";

export const DEFAULT_TAGGED_CATALOG_MIRROR_URL =
  "https://cdn.jsdelivr.net/gh/Zenshi-dev/zenshi-plugins@dist/tagged.json";

const OWNER_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RFC3339_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;

const ALLOWED_CATEGORIES = new Set<PluginCategory>(["plugin", "skill", "agent", "mcp"]);
const ALLOWED_SHELVES = new Set<PluginMarketplaceShelf>([
  "featured",
  "developer-tools",
  "cloud-deploy",
  "research-browser",
  "productivity",
  "community",
]);

/**
 * Safely resolve a plugin icon from manifest fields (`iconUrl`, `icon`, `iconEmoji`)
 * or conventional local files (`icon.svg`, `icon.png`, `icon.webp`, capped at 32 KB).
 */
export function resolveLocalPluginIconAsset(
  baseDir: string,
  manifest: Record<string, unknown>,
): { readonly iconUrl?: string; readonly iconEmoji?: string } {
  const rawIcon =
    typeof manifest["iconUrl"] === "string"
      ? manifest["iconUrl"].trim()
      : typeof manifest["icon"] === "string"
        ? manifest["icon"].trim()
        : "";
  if (/^https:\/\/[^\s]+$/i.test(rawIcon)) {
    return { iconUrl: rawIcon };
  }
  if (/^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]{1,48000}$/i.test(rawIcon)) {
    return { iconUrl: rawIcon };
  }
  if (
    rawIcon.length > 0 &&
    rawIcon.length <= 4 &&
    !rawIcon.includes("/") &&
    !rawIcon.includes("\\") &&
    !rawIcon.includes(".")
  ) {
    return { iconEmoji: rawIcon };
  }
  const candidates = rawIcon
    ? [rawIcon, "icon.svg", "icon.png", "icon.webp"]
    : ["icon.svg", "icon.png", "icon.webp"];
  for (const rel of candidates) {
    const full = path.resolve(baseDir, rel);
    if (!full.startsWith(path.resolve(baseDir)) || !fs.existsSync(full)) continue;
    try {
      const st = fs.statSync(full);
      if (!st.isFile() || st.size === 0 || st.size > 32 * 1024) continue;
      const ext = path.extname(full).toLowerCase();
      const mime =
        ext === ".svg"
          ? "image/svg+xml"
          : ext === ".png"
            ? "image/png"
            : ext === ".webp"
              ? "image/webp"
              : null;
      if (!mime) continue;
      const b64 = fs.readFileSync(full).toString("base64");
      return { iconUrl: `data:${mime};base64,${b64}` };
    } catch {
      // Ignore unreadable icon asset
    }
  }
  return {};
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  headers: Record<string, string> = { accept: "application/json" },
  timeoutMs = 10_000,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchCuratedMarketplaceIndex(
  registryUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  readonly updatedAt: string;
  readonly plugins: readonly PluginCatalogItem[];
}> {
  if (!registryUrl.startsWith("https://")) {
    throw new Error(`Registry URL must use HTTPS: ${registryUrl}`);
  }
  const candidates =
    registryUrl === DEFAULT_MARKETPLACE_REGISTRY_URL
      ? [registryUrl, DEFAULT_MARKETPLACE_MIRROR_URL]
      : [registryUrl];
  let payload: unknown;
  const errors: string[] = [];
  for (const candidateUrl of candidates) {
    try {
      payload = await fetchJsonWithTimeout(candidateUrl, fetchImpl);
      break;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (payload === undefined) {
    throw new Error(errors.join(" | ") || `Failed to fetch ${registryUrl}`);
  }

  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid marketplace index JSON object.");
  }
  const doc = payload as {
    readonly schemaVersion?: number;
    readonly updatedAt?: string;
    readonly plugins?: unknown[];
  };
  if (doc.schemaVersion !== 1 || !Array.isArray(doc.plugins)) {
    throw new Error("Unsupported marketplace index schema (expected schemaVersion: 1).");
  }

  const validItems: PluginCatalogItem[] = [];
  const seen = new Set<string>();
  for (const raw of doc.plugins) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const id = typeof r["id"] === "string" ? r["id"].trim() : "";
    const name = typeof r["name"] === "string" ? r["name"].trim() : "";
    const version = typeof r["version"] === "string" ? r["version"].trim() : "";
    const description = typeof r["description"] === "string" ? r["description"].trim() : "";
    const category =
      typeof r["category"] === "string" && ALLOWED_CATEGORIES.has(r["category"] as PluginCategory)
        ? (r["category"] as PluginCategory)
        : null;
    const author = typeof r["author"] === "string" ? r["author"].trim() : "";
    if (!id || !name || !version || !description || !category || !author || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const shelfRaw =
      typeof r["shelf"] === "string" ? (r["shelf"] as PluginMarketplaceShelf) : undefined;
    const shelf = shelfRaw && ALLOWED_SHELVES.has(shelfRaw) ? shelfRaw : undefined;
    const repository =
      typeof r["repository"] === "string" && r["repository"].startsWith("https://")
        ? r["repository"]
        : undefined;
    const homepage =
      typeof r["homepage"] === "string" && r["homepage"].startsWith("https://")
        ? r["homepage"]
        : undefined;
    const installSpecRaw = r["installSpec"];
    let installSpec: { readonly sourceKind: "github" | "npm"; readonly spec: string } | undefined;
    if (installSpecRaw && typeof installSpecRaw === "object") {
      const isr = installSpecRaw as Record<string, unknown>;
      const sk = isr["sourceKind"];
      const sp = isr["spec"];
      if ((sk === "github" || sk === "npm") && typeof sp === "string" && sp.trim()) {
        installSpec = { sourceKind: sk, spec: sp.trim() };
      }
    }

    const iconUrlRaw =
      typeof r["iconUrl"] === "string"
        ? r["iconUrl"].trim()
        : typeof r["icon"] === "string"
          ? r["icon"].trim()
          : "";
    const iconUrl =
      /^https:\/\/[^\s]+$/i.test(iconUrlRaw) ||
      /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]{1,48000}$/i.test(iconUrlRaw)
        ? iconUrlRaw
        : undefined;
    const iconEmoji =
      typeof r["iconEmoji"] === "string" &&
      r["iconEmoji"].trim().length > 0 &&
      r["iconEmoji"].trim().length <= 4
        ? r["iconEmoji"].trim()
        : !iconUrl && iconUrlRaw.length > 0 && iconUrlRaw.length <= 4 && !iconUrlRaw.includes("/")
          ? iconUrlRaw
          : undefined;
    const stars =
      typeof r["stars"] === "number" && Number.isFinite(r["stars"]) ? r["stars"] : undefined;
    const likes =
      typeof r["likes"] === "number" && Number.isFinite(r["likes"]) ? r["likes"] : undefined;
    const userCount =
      typeof r["userCount"] === "number" && Number.isFinite(r["userCount"])
        ? r["userCount"]
        : undefined;
    const weeklyInstalls =
      typeof r["weeklyInstalls"] === "number" && Number.isFinite(r["weeklyInstalls"])
        ? r["weeklyInstalls"]
        : undefined;

    validItems.push({
      id,
      name,
      version,
      description,
      ...(typeof r["descriptionZh"] === "string" ? { descriptionZh: r["descriptionZh"] } : {}),
      category,
      ...(shelf ? { shelf } : {}),
      ...(typeof r["hasAuxPanel"] === "boolean" ? { hasAuxPanel: r["hasAuxPanel"] } : {}),
      author,
      ...(repository ? { repository } : {}),
      ...(homepage ? { homepage } : {}),
      ...(iconUrl ? { iconUrl } : {}),
      ...(iconEmoji ? { iconEmoji } : {}),
      ...(stars !== undefined ? { stars } : {}),
      ...(likes !== undefined ? { likes } : {}),
      ...(userCount !== undefined ? { userCount } : {}),
      ...(weeklyInstalls !== undefined ? { weeklyInstalls } : {}),
      ...(Array.isArray(r["capabilities"])
        ? { capabilities: r["capabilities"].filter((c): c is string => typeof c === "string") }
        : {}),
      ...(installSpec ? { installSpec } : {}),
      installed: false,
      enabled: false,
      verifiedSignature: Boolean(r["verifiedSignature"]),
      source: "registry",
    });
  }

  const updatedAt =
    typeof doc.updatedAt === "string" && doc.updatedAt.trim()
      ? doc.updatedAt.trim()
      : new Date().toISOString();
  return { updatedAt, plugins: validItems };
}

function formatGitHubRateLimitError(res: Response, bodyText: string): string {
  const remaining = res.headers.get("x-ratelimit-remaining");
  const resetHeader = res.headers.get("x-ratelimit-reset");
  const retryAfterHeader = res.headers.get("retry-after");
  const isRateLimit =
    res.status === 429 ||
    remaining === "0" ||
    /rate limit/i.test(bodyText) ||
    /secondary rate limit/i.test(bodyText);

  if (!isRateLimit) {
    return `GitHub topic discovery returned HTTP ${res.status}`;
  }

  let resetHint = "";
  if (retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())) {
    resetHint = ` (retry after ${retryAfterHeader.trim()}s)`;
  } else if (resetHeader && /^\d+$/.test(resetHeader.trim())) {
    const resetMs = Number(resetHeader.trim()) * 1000;
    if (Number.isFinite(resetMs) && resetMs > 0) {
      resetHint = ` (resets at ${new Date(resetMs).toISOString()})`;
    }
  }
  return `GitHub topic discovery rate limit exceeded (HTTP ${res.status})${resetHint}. Wait for reset or configure a GitHub token.`;
}

function parseTaggedInstallSpec(raw: unknown): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return OWNER_REPO_RE.test(trimmed) ? trimmed : null;
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (obj["sourceKind"] === "github" && typeof obj["spec"] === "string") {
      const trimmed = obj["spec"].trim();
      return OWNER_REPO_RE.test(trimmed) ? trimmed : null;
    }
  }
  return null;
}

export async function fetchPrebuiltTaggedCatalog(
  url = DEFAULT_TAGGED_CATALOG_URL,
  maxAgeMs = 48 * 3600 * 1000,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  readonly topic: string;
  readonly updatedAt: string;
  readonly plugins: readonly PluginCatalogItem[];
}> {
  if (!url.startsWith("https://")) {
    throw new Error(`Tagged catalog URL must use HTTPS: ${url}`);
  }
  let payload: unknown;
  try {
    payload = await fetchJsonWithTimeout(url, fetchImpl);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("HTTP ")) {
      throw new Error(`${err.message} (tagged catalog)`);
    }
    throw err;
  }

  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid tagged catalog JSON object.");
  }
  const doc = payload as {
    readonly version?: unknown;
    readonly generated?: unknown;
    readonly plugins?: unknown;
  };
  if (doc.version !== 1) {
    throw new Error("Unsupported tagged catalog version (expected version: 1).");
  }
  if (typeof doc.generated !== "string" || !RFC3339_TIMESTAMP_RE.test(doc.generated.trim())) {
    throw new Error("Invalid tagged catalog generated timestamp (expected RFC3339).");
  }
  const generated = doc.generated.trim();
  const generatedMs = Date.parse(generated);
  if (!Number.isFinite(generatedMs)) {
    throw new Error("Unparseable tagged catalog generated timestamp.");
  }
  const ageMs = Date.now() - generatedMs;
  if (ageMs > maxAgeMs) {
    throw new Error(
      `Tagged catalog is stale (${Math.round(ageMs / 3_600_000)}h old; max ${Math.round(maxAgeMs / 3_600_000)}h).`,
    );
  }
  if (!Array.isArray(doc.plugins) || doc.plugins.length === 0) {
    throw new Error("Tagged catalog contains no plugins.");
  }

  const valid: PluginCatalogItem[] = [];
  const seen = new Set<string>();
  for (const raw of doc.plugins) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const installSpec = parseTaggedInstallSpec(r["installSpec"]);
    if (!installSpec) continue;

    const repoName = installSpec.split("/")[1] || installSpec;
    const defaultOwner = installSpec.split("/")[0] || "community";
    const id =
      typeof r["id"] === "string" && r["id"].trim()
        ? r["id"].trim()
        : `gh-topic.${installSpec.toLowerCase().replace("/", ".")}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const name = typeof r["name"] === "string" && r["name"].trim() ? r["name"].trim() : repoName;
    const version =
      typeof r["version"] === "string" && r["version"].trim() ? r["version"].trim() : "0.0.0";
    const description =
      typeof r["description"] === "string" && r["description"].trim()
        ? r["description"].trim()
        : `Community GitHub repository (${installSpec})`;
    const author =
      typeof r["author"] === "string" && r["author"].trim() ? r["author"].trim() : defaultOwner;
    const repository = `https://github.com/${installSpec}`;
    const homepage =
      typeof r["homepage"] === "string" && r["homepage"].startsWith("https://")
        ? r["homepage"]
        : repository;
    const topics = Array.isArray(r["capabilities"])
      ? r["capabilities"].filter((t): t is string => typeof t === "string")
      : Array.isArray(r["topics"])
        ? r["topics"].filter((t): t is string => typeof t === "string")
        : [];
    const hay = `${name} ${description} ${topics.join(" ")}`.toLowerCase();
    const categoryRaw = r["category"];
    const category: PluginCategory =
      typeof categoryRaw === "string" && ALLOWED_CATEGORIES.has(categoryRaw as PluginCategory)
        ? (categoryRaw as PluginCategory)
        : hay.includes("mcp")
          ? "mcp"
          : hay.includes("skill")
            ? "skill"
            : "plugin";
    const iconUrlRaw =
      typeof r["iconUrl"] === "string"
        ? r["iconUrl"].trim()
        : typeof r["icon"] === "string"
          ? r["icon"].trim()
          : "";
    const iconUrl =
      /^https:\/\/[^\s]+$/i.test(iconUrlRaw) ||
      /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]{1,48000}$/i.test(iconUrlRaw)
        ? iconUrlRaw
        : undefined;
    const iconEmoji =
      typeof r["iconEmoji"] === "string" &&
      r["iconEmoji"].trim().length > 0 &&
      r["iconEmoji"].trim().length <= 4
        ? r["iconEmoji"].trim()
        : undefined;
    const stars =
      typeof r["stars"] === "number" && Number.isFinite(r["stars"]) ? r["stars"] : undefined;
    const likes =
      typeof r["likes"] === "number" && Number.isFinite(r["likes"]) ? r["likes"] : stars;

    valid.push({
      id,
      name,
      version,
      description,
      ...(typeof r["descriptionZh"] === "string" ? { descriptionZh: r["descriptionZh"] } : {}),
      category,
      shelf: "community",
      author,
      repository,
      homepage,
      ...(iconUrl ? { iconUrl } : {}),
      ...(iconEmoji ? { iconEmoji } : {}),
      ...(stars !== undefined ? { stars } : {}),
      ...(likes !== undefined ? { likes } : {}),
      ...(topics.length > 0 ? { capabilities: topics.slice(0, 4) } : {}),
      installSpec: { sourceKind: "github", spec: installSpec },
      installSource: "github-topic",
      installed: false,
      enabled: false,
      verifiedSignature: false,
      source: "registry",
    });
  }

  if (valid.length === 0) {
    throw new Error("Tagged catalog contained no valid plugin entries.");
  }

  return {
    topic: "zenshi-plugin",
    updatedAt: generated,
    plugins: valid,
  };
}

export async function fetchGitHubTopicPlugins(
  topic = "zenshi-plugin",
  fetchImpl: typeof fetch = fetch,
): Promise<{
  readonly topic: string;
  readonly updatedAt: string;
  readonly plugins: readonly PluginCatalogItem[];
}> {
  const safeTopic = topic.trim().toLowerCase().replace(/[^a-z0-9-]/g, "") || "zenshi-plugin";
  if (safeTopic === "zenshi-plugin") {
    for (const candidateUrl of [DEFAULT_TAGGED_CATALOG_URL, DEFAULT_TAGGED_CATALOG_MIRROR_URL]) {
      try {
        return await fetchPrebuiltTaggedCatalog(candidateUrl, 48 * 3600 * 1000, fetchImpl);
      } catch {
        // Fall through to mirror or live GitHub topic search API when unavailable or stale.
      }
    }
  }
  const apiUrl = `https://api.github.com/search/repositories?q=topic:${encodeURIComponent(safeTopic)}&sort=stars&order=desc&per_page=50`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let payload: unknown;
  try {
    const res = await fetchImpl(apiUrl, {
      signal: controller.signal,
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "Zenshi-Desktop",
      },
    });
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) {
        const bodyText = await res.text().catch(() => "");
        throw new Error(formatGitHubRateLimitError(res, bodyText));
      }
      throw new Error(`GitHub topic discovery returned HTTP ${res.status}`);
    }
    payload = await res.json();
  } finally {
    clearTimeout(timer);
  }

  const items =
    payload && typeof payload === "object" && Array.isArray((payload as { items?: unknown }).items)
      ? ((payload as { items: unknown[] }).items)
      : [];
  const valid: PluginCatalogItem[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const fullName = typeof r["full_name"] === "string" ? r["full_name"].trim() : "";
    const htmlUrl = typeof r["html_url"] === "string" ? r["html_url"].trim() : "";
    if (!OWNER_REPO_RE.test(fullName) || !/^https:\/\/github\.com\//i.test(htmlUrl) ||
        !githubRepository(fullName) || githubRepository(htmlUrl) !== githubRepository(fullName)) {
      continue;
    }
    if (r["archived"] === true || r["disabled"] === true) continue;
    const id = `gh-topic.${fullName.toLowerCase().replace("/", ".")}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const repoName =
      typeof r["name"] === "string" && r["name"].trim() ? r["name"].trim() : fullName;
    const description =
      typeof r["description"] === "string" && r["description"].trim()
        ? r["description"].trim()
        : `Community GitHub repository (${fullName})`;
    const ownerObj = r["owner"] as { login?: unknown; avatar_url?: unknown } | undefined;
    const author =
      ownerObj && typeof ownerObj.login === "string" && ownerObj.login.trim()
        ? ownerObj.login.trim()
        : fullName.split("/")[0] || "community";
    const ownerAvatar =
      ownerObj && typeof ownerObj.avatar_url === "string" && ownerObj.avatar_url.startsWith("https://")
        ? ownerObj.avatar_url
        : undefined;
    const topics = Array.isArray(r["topics"])
      ? r["topics"].filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase())
      : [];
    const hay = `${repoName} ${description} ${topics.join(" ")}`.toLowerCase();
    const category: PluginCategory = hay.includes("mcp")
      ? "mcp"
      : hay.includes("skill")
        ? "skill"
        : "plugin";
    const stars = typeof r["stargazers_count"] === "number" ? r["stargazers_count"] : undefined;
    const homepage =
      typeof r["homepage"] === "string" && r["homepage"].startsWith("https://")
        ? r["homepage"]
        : htmlUrl;

    valid.push({
      id,
      name: repoName,
      version: "0.0.0",
      description,
      category,
      shelf: "community",
      author,
      repository: htmlUrl,
      homepage,
      ...(ownerAvatar ? { iconUrl: ownerAvatar } : {}),
      ...(stars !== undefined ? { stars, likes: stars } : {}),
      capabilities: topics.slice(0, 4),
      installSpec: { sourceKind: "github", spec: fullName },
      installSource: "github-topic",
      installed: false,
      enabled: false,
      verifiedSignature: false,
      source: "registry",
    });
  }

  return {
    topic: safeTopic,
    updatedAt: new Date().toISOString(),
    plugins: valid,
  };
}
