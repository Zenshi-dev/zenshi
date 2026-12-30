import type { CommandEvaluation, CommandMatcher } from "./types.js";

/**
 * High-risk destructive shell patterns blocked unconditionally when
 * `blockDangerousCommands` is enabled.
 */
const DANGEROUS_COMMAND_PATTERNS: readonly { label: string; regex: RegExp }[] = [
  {
    label: "recursive root or wildcard deletion",
    regex:
      /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+){1,2}(?:\/(?:\s|$|\*)|~(?:\s|$|\/)|\*|\.\.(?:\/|$))/i,
  },
  {
    label: "PowerShell recursive force deletion on root/drive",
    regex:
      /\b(?:Remove-Item|ri|del|rd|rmdir)\b[^;\n]*(?:-Recurse|-r\b|\/s\b)[^;\n]*(?:[A-Za-z]:\\(?:\s|$|\*)|\/(?:\s|$))/i,
  },
  {
    label: "disk formatting or raw block overwrite",
    regex: /\b(?:mkfs(?:\.[a-z0-9]+)?|format\s+[A-Za-z]:|diskpart|dd\s+if=)/i,
  },
  {
    label: "system power/reboot control",
    regex: /\b(?:shutdown|reboot|halt|poweroff|init\s+[06]|Stop-Computer|Restart-Computer)\b/i,
  },
  {
    label: "fork bomb",
    regex: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  },
  {
    label: "remote script piped directly to shell",
    regex:
      /\b(?:curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm)\b[^|\n]*\|\s*(?:sh|bash|zsh|dash|pwsh|powershell|iex|Invoke-Expression)\b/i,
  },
  {
    label: "destructive chmod/chown on filesystem root",
    regex: /\b(?:chmod|chown)\s+(?:-[a-zA-Z]*R[a-zA-Z]*\s+)?(?:777|a\+rwx)\s+\/(?:\s|$)/i,
  },
  {
    label: "Windows registry HKLM deletion",
    regex: /\breg\s+delete\s+HKLM\b/i,
  },
  {
    label: "Windows privilege/ACL escalation on root",
    regex: /\bicacls\s+[A-Za-z]:\\(?:\s|$)[^;\n]*\/grant\b/i,
  },
];

/**
 * Executable names associated with outbound network access.
 */
const NETWORK_EXECUTABLES = new Set([
  "curl",
  "curl.exe",
  "wget",
  "wget.exe",
  "invoke-webrequest",
  "iwr",
  "invoke-restmethod",
  "irm",
  "nc",
  "ncat",
  "netcat",
  "socat",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "ftp",
  "telnet",
  "ping",
  "nslookup",
  "dig",
  "whois",
  "traceroute",
  "tracert",
  "http",
  "httpie",
]);

/**
 * Subcommand patterns that initiate outbound network transfers.
 */
const NETWORK_SUBCOMMAND_PATTERNS: readonly RegExp[] = [
  /\bgit\s+(?:clone|fetch|pull|push|ls-remote)\b/i,
  /\b(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:install|add|publish|login|update|upgrade)\b/i,
  /\bpip3?\s+install\b/i,
  /\bcargo\s+(?:install|publish)\b/i,
  /\bdocker\s+(?:pull|push|login)\b/i,
];

const MAX_SUBSTITUTION_DEPTH = 8;

/**
 * Extract balanced `$(...)` and `` `...` `` command substitution bodies from a shell string.
 */
function extractCommandSubstitutions(command: string): readonly string[] {
  const results: string[] = [];

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;

    // Skip escaped characters
    if (ch === "\\") {
      i += 1;
      continue;
    }

    // Balanced $(...) command substitution
    if (ch === "$" && command[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      let innerSingle = false;
      let innerDouble = false;
      let innerEscaped = false;

      while (j < command.length && depth > 0) {
        const c = command[j]!;
        if (innerEscaped) {
          innerEscaped = false;
        } else if (c === "\\" && !innerSingle) {
          innerEscaped = true;
        } else if (c === "'" && !innerDouble) {
          innerSingle = !innerSingle;
        } else if (c === '"' && !innerSingle) {
          innerDouble = !innerDouble;
        } else if (!innerSingle && !innerDouble) {
          if (c === "(") depth += 1;
          else if (c === ")") depth -= 1;
        }
        j += 1;
      }

      const endIdx = depth === 0 ? j - 1 : command.length;
      const body = command.slice(i + 2, endIdx).trim();
      if (body.length > 0) {
        results.push(body);
      }
      i = endIdx;
      continue;
    }

    // Backtick `...` command substitution
    if (ch === "`") {
      let j = i + 1;
      let innerEscaped = false;
      while (j < command.length) {
        const c = command[j]!;
        if (innerEscaped) {
          innerEscaped = false;
        } else if (c === "\\") {
          innerEscaped = true;
        } else if (c === "`") {
          break;
        }
        j += 1;
      }
      const body = command.slice(i + 1, j).trim();
      if (body.length > 0) {
        results.push(body);
      }
      i = j;
    }
  }

  return results;
}

/**
 * Strip balanced outer subshell/group delimiters like `(cmd)` or `{ cmd; }`
 * so leading executables inside grouped expressions cannot evade inspection.
 */
function stripOuterGrouping(segment: string): string {
  let s = segment.trim();
  while (
    (s.startsWith("(") && s.endsWith(")")) ||
    (s.startsWith("{") && s.endsWith("}"))
  ) {
    const inner = s.slice(1, -1).trim();
    if (!inner) break;
    s = inner;
  }
  return s;
}

/**
 * Split a shell command string into individual chained command segments
 * while respecting quotes, unquoted single `&` background separators (excluding
 * `>&` / `<&` / `&>` redirections), and recursively expanding `$(...)` and `` `...` ``
 * command substitutions.
 */
export function splitShellSegments(command: string, depth = 0): readonly string[] {
  const segments: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const pushCurrent = (): void => {
    const trimmed = current.trim();
    current = "";
    if (trimmed.length === 0) return;

    const unwrapped = stripOuterGrouping(trimmed);
    if (unwrapped !== trimmed && depth < MAX_SUBSTITUTION_DEPTH) {
      segments.push(...splitShellSegments(unwrapped, depth + 1));
    } else {
      segments.push(trimmed);
    }
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === ";" || ch === "\n" || ch === "\r") {
        pushCurrent();
        continue;
      }
      if ((ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|")) {
        pushCurrent();
        i += 1;
        continue;
      }
      if (ch === "&") {
        const prev = command[i - 1];
        const next = command[i + 1];
        const isRedirection = prev === ">" || prev === "<" || next === ">";
        if (!isRedirection) {
          pushCurrent();
          continue;
        }
      }
      if (ch === "|") {
        pushCurrent();
        continue;
      }
    }
    current += ch;
  }
  pushCurrent();

  // Recursively split inline command substitutions $(...) and `...`
  const extra: string[] = [];
  if (depth < MAX_SUBSTITUTION_DEPTH) {
    for (const inner of extractCommandSubstitutions(command)) {
      extra.push(...splitShellSegments(inner, depth + 1));
    }
  }

  return [...segments, ...extra];
}

/**
 * Extract the leading executable name from a single shell command segment,
 * skipping leading environment variable assignments (`FOO=bar cmd`).
 */
export function extractExecutable(segment: string): string {
  const tokens = segment.trim().split(/\s+/);
  for (const tok of tokens) {
    if (!tok) continue;
    // Skip inline VAR=value env prefixes
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) continue;
    // Strip quotes and directory prefix
    const unquoted = tok.replace(/^["']|["']$/g, "");
    const base = unquoted.split(/[\\/]/).pop() ?? unquoted;
    return base.toLowerCase();
  }
  return "";
}

function matchesRule(segment: string, executable: string, matcher: CommandMatcher): boolean {
  if (matcher instanceof RegExp) {
    return matcher.test(segment);
  }
  const normalized = matcher.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized.includes(" ")) {
    return segment.toLowerCase() === normalized || segment.toLowerCase().startsWith(`${normalized} `);
  }
  return executable === normalized || executable === `${normalized}.exe` || executable === `${normalized}.cmd`;
}

export interface CommandFilterOptions {
  readonly blockDangerousCommands?: boolean;
  readonly blockNetworkCommands?: boolean;
  readonly allowlist?: readonly CommandMatcher[];
  readonly denylist?: readonly CommandMatcher[];
}

/**
 * Evaluate a shell command against dangerous-command, network-command,
 * denylist, and allowlist rules.
 */
export function evaluateShellCommand(
  command: string,
  options: CommandFilterOptions,
): CommandEvaluation {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return { allowed: true, segments: [] };
  }

  const segments = splitShellSegments(trimmed);

  // 1. Dangerous command blocker (checked against full command and each recursive segment)
  if (options.blockDangerousCommands !== false) {
    for (const pattern of DANGEROUS_COMMAND_PATTERNS) {
      if (pattern.regex.test(trimmed) || segments.some((seg) => pattern.regex.test(seg))) {
        return {
          allowed: false,
          matchedRule: "dangerous",
          reason: `Blocked dangerous command (${pattern.label}).`,
          segments,
        };
      }
    }
  }

  // 2. Network command filter
  if (options.blockNetworkCommands !== false) {
    for (const seg of segments) {
      const exe = extractExecutable(seg);
      if (NETWORK_EXECUTABLES.has(exe)) {
        return {
          allowed: false,
          matchedRule: "network",
          reason: `Blocked outbound network command "${exe}" under strict policy.`,
          segments,
        };
      }
      for (const netRe of NETWORK_SUBCOMMAND_PATTERNS) {
        if (netRe.test(seg)) {
          return {
            allowed: false,
            matchedRule: "network",
            reason: `Blocked outbound network subcommand in "${seg}".`,
            segments,
          };
        }
      }
    }
  }

  // 3. Explicit denylist (checked on every chained segment)
  if (options.denylist && options.denylist.length > 0) {
    for (const seg of segments) {
      const exe = extractExecutable(seg);
      for (const deny of options.denylist) {
        if (matchesRule(seg, exe, deny)) {
          return {
            allowed: false,
            matchedRule: "denylist",
            reason: `Command segment "${seg}" matched denylist rule (${String(deny)}).`,
            segments,
          };
        }
      }
    }
  }

  // 4. Explicit allowlist (EVERY chained segment must match at least one allow rule)
  if (options.allowlist && options.allowlist.length > 0) {
    for (const seg of segments) {
      const exe = extractExecutable(seg);
      const ok = options.allowlist.some((allow) => matchesRule(seg, exe, allow));
      if (!ok) {
        return {
          allowed: false,
          matchedRule: "allowlist",
          reason: `Command segment "${seg}" (executable "${exe}") is not permitted by allowlist.`,
          segments,
        };
      }
    }
  }

  return { allowed: true, segments };
}
