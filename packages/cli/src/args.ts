/**
 * Supported CLI runtime modes exposed by the `zenshi` executable.
 */
export type CliMode = "tui" | "print" | "json" | "rpc" | "acp";

/**
 * Parsed command-line options for `zenshi`.
 */
export interface ParsedCliArgs {
  readonly mode: CliMode;
  readonly prompt?: string;
  readonly cwd: string;
  readonly model?: string;
  readonly group?: string;
  readonly sessionFile?: string;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly protocol?: "openai-chat" | "openai-responses" | "anthropic-messages" | "gemini";
  readonly help: boolean;
  readonly version: boolean;
  readonly noColor: boolean;
  readonly error?: string;
}

const VALID_MODES = new Set<CliMode>(["tui", "print", "json", "rpc", "acp"]);
const VALID_PROTOCOLS = new Set([
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "gemini",
]);

function missingOptionValue(
  option: string,
  mode: CliMode | undefined,
  cwd: string,
  noColor: boolean,
): ParsedCliArgs {
  return {
    mode: mode ?? "tui",
    cwd,
    help: false,
    version: false,
    noColor,
    error: `Missing value for ${option}.`,
  };
}

function readOptionValue(
  argv: readonly string[],
  index: number,
): { readonly value?: string; readonly nextIndex: number; readonly missing: boolean } {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) {
    return { nextIndex: index, missing: true };
  }
  return { value, nextIndex: index + 1, missing: false };
}

/**
 * Parse `process.argv.slice(2)` deterministically with zero external dependencies.
 */
export function parseCliArgs(argv: readonly string[], defaultCwd = process.cwd()): ParsedCliArgs {
  let mode: CliMode | undefined;
  let prompt: string | undefined;
  let cwd = defaultCwd;
  let model: string | undefined;
  let group: string | undefined;
  let sessionFile: string | undefined;
  let baseUrl: string | undefined;
  let apiKey: string | undefined;
  let protocol: ParsedCliArgs["protocol"];
  let help = false;
  let version = false;
  let noColor = Boolean(process.env["NO_COLOR"]);
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "-v" || arg === "--version") {
      version = true;
    } else if (arg === "--no-color") {
      noColor = true;
    } else if (arg === "-p" || arg === "--print") {
      const parsedValue = readOptionValue(argv, i);
      if (parsedValue.missing) return missingOptionValue(arg, mode, cwd, noColor);
      prompt = parsedValue.value;
      i = parsedValue.nextIndex;
      if (!mode) mode = "print";
    } else if (arg === "--mode" || arg === "-m") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        return missingOptionValue(arg, mode, cwd, noColor);
      }
      if (!VALID_MODES.has(next as CliMode)) {
        return {
          mode: "tui",
          cwd,
          help: false,
          version: false,
          noColor,
          error: `Invalid --mode value "${next ?? ""}". Expected one of: tui, print, json, rpc, acp.`,
        };
      }
      mode = next as CliMode;
      i += 1;
    } else if (arg.startsWith("--mode=")) {
      const val = arg.slice("--mode=".length);
      if (!VALID_MODES.has(val as CliMode)) {
        return {
          mode: "tui",
          cwd,
          help: false,
          version: false,
          noColor,
          error: `Invalid --mode value "${val}". Expected one of: tui, print, json, rpc, acp.`,
        };
      }
      mode = val as CliMode;
    } else if (arg === "--cwd") {
      const parsedValue = readOptionValue(argv, i);
      if (parsedValue.missing) return missingOptionValue(arg, mode, cwd, noColor);
      cwd = parsedValue.value!;
      i = parsedValue.nextIndex;
    } else if (arg === "--model") {
      const parsedValue = readOptionValue(argv, i);
      if (parsedValue.missing) return missingOptionValue(arg, mode, cwd, noColor);
      model = parsedValue.value!;
      i = parsedValue.nextIndex;
    } else if (arg === "--group") {
      const parsedValue = readOptionValue(argv, i);
      if (parsedValue.missing) return missingOptionValue(arg, mode, cwd, noColor);
      group = parsedValue.value!;
      i = parsedValue.nextIndex;
    } else if (arg === "--session") {
      const parsedValue = readOptionValue(argv, i);
      if (parsedValue.missing) return missingOptionValue(arg, mode, cwd, noColor);
      sessionFile = parsedValue.value!;
      i = parsedValue.nextIndex;
    } else if (arg === "--base-url") {
      const parsedValue = readOptionValue(argv, i);
      if (parsedValue.missing) return missingOptionValue(arg, mode, cwd, noColor);
      baseUrl = parsedValue.value!;
      i = parsedValue.nextIndex;
    } else if (arg === "--api-key") {
      const parsedValue = readOptionValue(argv, i);
      if (parsedValue.missing) return missingOptionValue(arg, mode, cwd, noColor);
      apiKey = parsedValue.value!;
      i = parsedValue.nextIndex;
    } else if (arg === "--protocol") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        return missingOptionValue(arg, mode, cwd, noColor);
      }
      if (!VALID_PROTOCOLS.has(next)) {
        return {
          mode: mode ?? "tui",
          cwd,
          help: false,
          version: false,
          noColor,
          error: `Invalid --protocol value "${next ?? ""}". Expected: openai-chat, openai-responses, anthropic-messages, gemini.`,
        };
      }
      protocol = next as ParsedCliArgs["protocol"];
      i += 1;
    } else if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith("-")) {
      return {
        mode: mode ?? "tui",
        cwd,
        help: false,
        version: false,
        noColor,
        error: `Unknown flag: ${arg}`,
      };
    } else {
      positional.push(arg);
    }
  }

  // Support `zenshi app-server` subcommand alias for bidirectional JSON-RPC 2.0 server mode
  if (mode === undefined && prompt === undefined && positional.length === 1 && positional[0] === "app-server") {
    mode = "rpc";
    positional.length = 0;
  }

  if (prompt === undefined && positional.length > 0) {
    prompt = positional.join(" ");
  }

  const resolvedMode: CliMode = mode ?? "tui";

  return {
    mode: resolvedMode,
    ...(prompt !== undefined ? { prompt } : {}),
    cwd,
    ...(model !== undefined ? { model } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(sessionFile !== undefined ? { sessionFile } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    help,
    version,
    noColor,
  };
}

export const CLI_HELP_TEXT = [
  "Zenshi — Ultra-lean, low-token open-source coding agent",
  "",
  "Usage:",
  "  zenshi                              Start interactive TUI session",
  '  zenshi -p "<prompt>"                Headless single-shot print mode',
  '  zenshi --mode json -p "<prompt>"    NDJSON structured event stream',
  "  zenshi app-server                   Bidirectional JSON-RPC 2.0 App-Server over stdio",
  "  zenshi --mode rpc                   Alias for bidirectional JSON-RPC 2.0 over stdio",
  "  zenshi --mode acp                   Agent Client Protocol (ACP) stdio adapter",
  "  zenshi plugin <cmd>                 Manage plugins/skills (list | discover | add | import | remove)",
  "  zenshi sandbox repair [path]        Remove leftover Windows sandbox ACE and Low Mandatory Level label",
  "",
  "Options:",
  "  -p, --print <prompt>     Run a single prompt non-interactively",
  "  -m, --mode <mode>        Runtime mode: tui | print | json | rpc | acp",
  "  --cwd <path>             Working directory (default: current directory)",
  "  --model <id>             Target model identifier",
  "  --group <name>           Routing group name",
  "  --session <path>         JSONL session file path",
  "  --base-url <url>         Upstream API base URL",
  "  --api-key <key>          Upstream API key (or env ZENSHI_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY)",
  "  --protocol <dialect>     openai-chat | openai-responses | anthropic-messages | gemini",
  "  --no-color               Disable ANSI color output",
  "  -v, --version            Show version",
  "  -h, --help               Show help",
].join("\n");
