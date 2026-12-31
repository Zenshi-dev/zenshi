/**
 * Selective Streamer Mode redaction engine for Zenshi Desktop.
 *
 * Masks sensitive substrings inline so prose, code, and terminal output remain
 * readable while preventing accidental leaks during screen sharing or streaming:
 *  1. API keys & bearer/cloud/git tokens
 *  2. Password / secret / token assignments
 *  3. Email addresses
 *  4. IPv4 / IPv6 addresses
 *  5. Phone numbers (international & mainland CN mobile patterns)
 *  6. Local OS user home paths (`C:\Users\<name>\...`, `/Users/<name>/...`, `/home/<name>/...`)
 */

const SECRET_PREFIX_RE =
  /\b(?:sk-(?:ant|proj|org|live|test|svcacct)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,})\b/g;

const PEM_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----/g;

const BEARER_HEADER_RE = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi;

const KV_SECRET_RE =
  /(\b(?:password|passwd|pwd|api[_-]?key|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token)\b\s*[:=]\s*["'`]?)([^\s"',;}\]]{4,})(["'`]?)/gi;

const ZH_CREDENTIAL_LABEL =
  "(?:明文密码|登录密码|初始密码|管理员密码|账号密码|用户密码|密码|口令|密钥|秘钥|私钥|令牌|凭证)";

const ZH_KV_SECRET_RE = new RegExp(
  `(\\*{0,2}${ZH_CREDENTIAL_LABEL}\\*{0,2}\\s*[:：=]\\s*["'\`]?)(?!(?:已设置|未设置|为空|无|无密码|已脱敏|已隐藏|未知|待定))([^\\s"',;}\\]\\\`，。；：、（）【】]{3,})(["'\`]?)`,
  "gi",
);

// Matches credential pairs immediately following a password/secret label, e.g.:
//   **明文密码** account / `DemoPass123`
//   明文密码 ×2 (acct_a / acct_b + 管理员操作说明)
//   password: alice / `Secret456`
const CREDENTIAL_PAIR_RE = new RegExp(
  `(\\*{0,2}(?:${ZH_CREDENTIAL_LABEL}|password|passwd|pwd|secret)\\*{0,2}(?:\\s*[×xX]\\d+)?\\s*(?:[:：=]\\s*)?(?:\\(\\s*)?)(` +
    "`?[A-Za-z0-9._@-]{2,}`?" +
    `\\s*\\/\\s*` +
    "`?[^\\s\"',;}\\]\\\`，。；：、（）【】+]{3,}`?" +
    `)`,
  "gi",
);

// Matches a standalone backtick-wrapped credential shortly after a Chinese/English credential label
// (e.g. `明文密码 \`DemoPass987654\`` or `管理员密码是 \`Abc!2345\``).
const CREDENTIAL_BACKTICK_RE = new RegExp(
  `(\\*{0,2}(?:${ZH_CREDENTIAL_LABEL}|password|passwd|pwd|secret|token)\\*{0,2}[^\\r\\n\`]{0,16}\`)([^\`\\r\\n]{4,})(\`)`,
  "gi",
);

const EMAIL_RE = /\b([A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{0,63})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

const IPV4_RE =
  /(?<![A-Za-z0-9._-])(?:(?:25[0-5]|2[0-4]\d|1?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|1?\d\d?)(?![A-Za-z0-9._-])/g;
const IPV6_RE =
  /\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b/g;

const PHONE_CN_RE = /(?<![A-Za-z0-9])(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?![A-Za-z0-9])/g;
const PHONE_INTL_RE =
  /(?<![A-Za-z0-9])(?:\+1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![A-Za-z0-9])/g;

const WIN_HOME_RE = /([A-Za-z]:\\Users\\)([^\\/\r\n"'`<>|*?]+)/gi;
const POSIX_HOME_RE = /(\/(?:Users|home)\/)([^/\r\n"'`<>|*?]+)/g;
const DESKTOP_ALIAS_PATH_RE =
  /((?<![\\A-Za-z0-9_])(?:DESKTOP|DOCUMENTS|DOWNLOADS|桌面|文档|下载)\\)([^\\/\r\n"'`<>|*?\s]+)/gi;
const WIN_DRIVE_DIR_RE =
  /(^|[\s"'`(|])([A-Za-z]:\\)([^\\/\r\n"'`<>|*?\s]+)(\\)/gm;

function maskTokenPrefix(token: string): string {
  const dash = token.indexOf("-");
  const prefix = dash > 0 && dash <= 10 ? token.slice(0, dash + 1) : token.slice(0, 4);
  return `${prefix}••••••••`;
}

export interface StreamerSegment {
  readonly kind: "text" | "blur";
  readonly value: string;
}

const FILE_EXT_GROUP =
  "(?:txt|md|doc|docx|xls|xlsx|xlsm|csv|pdf|ppt|pptx|rtf|odt|zip|rar|7z|tar|gz|bz2|xz|exe|msi|dmg|pkg|appimage|deb|rpm|apk|ipa|dll|sys|so|dylib|sql|db|sqlite|sqlite3|env|ini|conf|cfg|log|bat|cmd|ps1|sh|py|js|jsx|ts|tsx|mjs|cjs|json|xml|yaml|yml|toml|html|htm|css|scss|png|jpg|jpeg|webp|gif|bmp|ico|svg|mp4|mkv|avi|mov|mp3|wav|flac|aac|psd|ai|fig|sketch|blend|bak|tmp|iso|vhd|vhdx|lnk|url)";

const GENERIC_NON_SENSITIVE_TERMS = new Set([
  "user",
  "root",
  "admin",
  "administrator",
  "home",
  "guest",
  "public",
  "default",
  "windows",
  "system",
  "desktop",
  "documents",
  "downloads",
  "local",
  "owner",
  "zenshi",
]);

/**
 * Matches local-machine paths, filenames & identifiers for lightweight visual blur
 * masking during live streaming/screen sharing:
 *  - Relative or absolute Windows backslash paths (including trailing backslash dirs like `示例目录\`, `通用模板\`, and `\notes\`, `\app-v2\`, `D:\...\`)
 *  - Bare filenames with extensions (e.g. `示例报表_测试数据_01.xlsx`, `installer_x64_1.2.3.4.exe`)
 *  - Tilde/system POSIX paths (`~/...`, `/var/...`, `/opt/...`, `/mnt/...`, `/Volumes/...`)
 *  - `user@host` shell prompts/identifiers
 * Skips lone JS/JSON escape tokens (`\n`, `\t`, `\r`, `\\`), pure version numbers (`v1.2.3.4`), and generic bare extensions (`.rar`, `.exe`, `.doc/.xlsx`).
 */
const LOCAL_MACHINE_BLUR_RE = new RegExp(
  [
    // Windows drive paths (D:\...)
    `[A-Za-z]:\\\\[^\\s"'\\x60<>|*?,;，。；：、（）【】]+`,
    // Leading backslash relative path (\app-v2\, \notes\, \tmp\) skipping lone \n/\t/\r
    `(?<![\\\\A-Za-z0-9])\\\\(?!(?:n|t|r)(?=[\\s"'\\x60<>|*?,;，。；：、（）【】]|$))[^\\s\\\\"'\\x60<>|*?,;，。；：、（）【】]{2,}[^\\s"'\\x60<>|*?,;，。；：、（）【】]*`,
    // Relative dir + backslash path including trailing-backslash dirs (示例目录\, 通用模板\, 03-示例文档\...\ )
    `(?:[\\u4e00-\\u9fa5]+|[^\\s"'\\x60<>|*?\\\\,;，。；：、（）【】]{2,})\\\\[^\\s"'\\x60<>|*?,;，。；：、（）【】]*`,
    // Tilde / POSIX system paths
    `~\\/[^\\s"'\\x60<>|*?,;，。；：、（）【】]+`,
    `\\/(?:var|opt|mnt|Volumes|Users|home)\\/[^\\s"'\\x60<>|*?,;，。；：、（）【】]+`,
    // user@host
    `[A-Za-z0-9._-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*`,
    // Desktop alias folders
    `\\b(?:DESKTOP|DOCUMENTS|DOWNLOADS|桌面|文档|下载)\\\\[^\\s"'\\x60<>|*?,;，。；：、（）【】]*`,
    // Bare filenames with real extensions (skips `.rar`, `.exe`, `.doc/.xlsx`, and version strings like `v1.2.3.4`)
    `(?<![A-Za-z0-9_.:/-])[^\\s"'\\x60<>|*?\\\\,:;，。；：、（）【】(./][^\\s"'\\x60<>|*?\\\\,:;，。；：、（）【】]*\\.${FILE_EXT_GROUP}(?:\\/\\.${FILE_EXT_GROUP})*(?![A-Za-z0-9_])`,
  ].join("|"),
  "gi",
);

const INLINE_CODE_FILENAME_RE = new RegExp(
  `^[^"'<>|*?\\r\\n./][^"'<>|*?\\r\\n]*\\.${FILE_EXT_GROUP}(?:\\/\\.${FILE_EXT_GROUP})*$`,
  "i",
);

const INLINE_CODE_DIR_RE = /^[^"'<>|*?\r\n]*[^\s"'<>|*?\r\n\\/][\\/]$/;

let cachedTermsKey = "";
let cachedTermsRe: RegExp | null = null;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getSensitiveTermsRegex(terms?: readonly string[]): RegExp | null {
  if (!terms || terms.length === 0) return null;
  const deduped = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of terms) {
    const t = raw.trim();
    const minLen = /^[\x00-\x7f]+$/.test(t) ? 3 : 2;
    if (t.length < minLen) continue;
    const lower = t.toLowerCase();
    if (GENERIC_NON_SENSITIVE_TERMS.has(lower) || deduped.has(lower)) continue;
    deduped.add(lower);
    cleaned.push(t);
  }
  if (cleaned.length === 0) return null;
  cleaned.sort((a, b) => b.length - a.length);
  const key = cleaned.join("\0");
  if (key === cachedTermsKey) return cachedTermsRe;
  const parts = cleaned.map((t) =>
    /^[A-Za-z0-9._-]+$/.test(t)
      ? `(?<![A-Za-z])${escapeRegex(t)}(?![A-Za-z])`
      : escapeRegex(t),
  );
  cachedTermsKey = key;
  cachedTermsRe = new RegExp(parts.join("|"), "gi");
  return cachedTermsRe;
}

/**
 * Returns `true` when an inline Markdown `<code>` token looks like a local file,
 * directory name, path, or configured personal/OS identifier.
 * Intentionally keeps bare extension patterns (`.rar`, `.exe`, `.doc/.xlsx`) readable.
 */
export function shouldBlurInlineCode(
  code: string,
  sensitiveTerms?: readonly string[],
): boolean {
  const trimmed = code.trim();
  if (!trimmed || trimmed === "/" || trimmed === "\\") return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  if (INLINE_CODE_FILENAME_RE.test(trimmed)) return true;
  if (INLINE_CODE_DIR_RE.test(trimmed) && !trimmed.includes("://")) return true;
  if (trimmed.includes("\\") && !/^\\[ntr\\]?$/.test(trimmed)) return true;
  const segs = splitLocalBlurSegments(trimmed, true, sensitiveTerms);
  return segs.some((s) => s.kind === "blur");
}

function collectMatchSpans(
  input: string,
  re: RegExp,
  out: Array<[number, number]>,
): void {
  const copy = new RegExp(re.source, re.flags);
  let match: RegExpExecArray | null;
  while ((match = copy.exec(input)) !== null) {
    const len = match[0].length;
    if (len === 0) break;
    out.push([match.index, match.index + len]);
  }
}

/**
 * Split text into plain and blurred local-machine segments without allocating
 * extra nodes when `enabled` is `false` or nothing matches.
 */
export function splitLocalBlurSegments(
  input: string,
  enabled = true,
  sensitiveTerms?: readonly string[],
): readonly StreamerSegment[] {
  if (!enabled || !input) {
    return [{ kind: "text", value: input }];
  }
  const spans: Array<[number, number]> = [];
  collectMatchSpans(input, LOCAL_MACHINE_BLUR_RE, spans);
  const termsRe = getSensitiveTermsRegex(sensitiveTerms);
  if (termsRe) {
    collectMatchSpans(input, termsRe, spans);
  }
  if (spans.length === 0) {
    return [{ kind: "text", value: input }];
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of spans) {
    const prev = merged[merged.length - 1];
    if (prev && start <= prev[1]) {
      if (end > prev[1]) prev[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  const out: StreamerSegment[] = [];
  let last = 0;
  for (const [start, end] of merged) {
    if (start > last) {
      out.push({ kind: "text", value: input.slice(last, start) });
    }
    out.push({ kind: "blur", value: input.slice(start, end) });
    last = end;
  }
  if (last < input.length) {
    out.push({ kind: "text", value: input.slice(last) });
  }
  return out;
}

/**
 * Redact sensitive patterns inline inside arbitrary display text.
 * Returns the original string untouched when `enabled` is `false`.
 */
export function redactForStreamerMode(input: string, enabled = true): string {
  if (!enabled || !input) return input;
  let out = input;
  // 1. Private key blocks, API keys, JWTs & cloud/git tokens
  out = out.replace(PEM_BLOCK_RE, "-----REDACTED PRIVATE KEY-----");
  out = out.replace(SECRET_PREFIX_RE, (match) => maskTokenPrefix(match));
  out = out.replace(BEARER_HEADER_RE, "$1••••••••");
  // 2. Key-value passwords & secrets (EN + ZH labels, account/password pairs, inline backtick secrets)
  out = out.replace(KV_SECRET_RE, "$1••••••••$3");
  out = out.replace(ZH_KV_SECRET_RE, "$1••••••••$3");
  out = out.replace(CREDENTIAL_PAIR_RE, (_m, lead: string, pair: string) => {
    const slashIdx = pair.indexOf("/");
    const rawLeft = pair.slice(0, slashIdx).trim();
    const rawRight = pair.slice(slashIdx + 1).trim();
    const leftMask = rawLeft.startsWith("`") && rawLeft.endsWith("`") ? "`•••`" : "•••";
    const rightMask =
      rawRight.startsWith("`") && rawRight.endsWith("`") ? "`••••••••`" : "••••••••";
    return `${lead}${leftMask} / ${rightMask}`;
  });
  out = out.replace(CREDENTIAL_BACKTICK_RE, "$1••••••••$3");
  // 3. Local user home paths, desktop alias folders & drive top-level directories
  out = out.replace(WIN_HOME_RE, "$1•••");
  out = out.replace(POSIX_HOME_RE, "$1•••");
  out = out.replace(DESKTOP_ALIAS_PATH_RE, "$1•••");
  out = out.replace(WIN_DRIVE_DIR_RE, (_m, lead: string, drive: string, dir: string, sep: string) =>
    dir.toLowerCase() === "users" || dir === "•••" ? `${lead}${drive}${dir}${sep}` : `${lead}${drive}•••${sep}`,
  );
  // 4. Emails
  out = out.replace(EMAIL_RE, (_m, first: string) => `${first}•••@•••`);
  // 5. Public/private IPv4 & IPv6 (preserve loopback 127.0.0.1 / 0.0.0.0 for local debugging)
  out = out.replace(IPV4_RE, (ip) =>
    ip === "127.0.0.1" || ip === "0.0.0.0" ? ip : "•••.•••.•••.•••",
  );
  out = out.replace(IPV6_RE, "••••:••••::••••");
  // 6. Phone numbers
  out = out.replace(PHONE_CN_RE, "•••-••••-••••");
  out = out.replace(PHONE_INTL_RE, "•••-•••-••••");
  return out;
}
