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
  /(\b(?:password|passwd|pwd|api[_-]?key|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token)\b\s*[:=]\s*["']?)([^\s"',;}\]]{4,})(["']?)/gi;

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
  // 2. Key-value passwords & secrets
  out = out.replace(KV_SECRET_RE, "$1••••••••$3");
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
