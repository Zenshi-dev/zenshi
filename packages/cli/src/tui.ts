import readline from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { SessionTreeNode } from "@zenshi/session";
import { renderZenshiBanner } from "./banner.js";
import {
  CLI_VERSION,
  createAgentSession,
  type AgentSessionHandle,
  type CreateAgentSessionOptions,
} from "./sdk.js";

export interface TuiModeOptions extends CreateAgentSessionOptions {
  readonly input?: Readable;
  readonly output?: Writable;
  readonly color?: boolean;
  readonly initialPrompt?: string;
}

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const CORAL = "\x1b[38;2;217;107;67m";
const GREEN = "\x1b[38;2;92;179;118m";
const RED = "\x1b[38;2;224;96;88m";

function formatNodePreview(node: SessionTreeNode): string {
  const e = node.entry;
  if (e.kind === "message") {
    const firstText = e.content.find((p) => p.type === "text");
    const snippet = firstText ? firstText.text.replace(/\s+/g, " ").slice(0, 48) : `(${e.role})`;
    return `${e.role}: ${snippet}`;
  }
  if (e.kind === "compaction") {
    return `compaction v${e.summaryVersion} (${e.tokensBefore} tok)`;
  }
  if (e.kind === "model_change") {
    return `model -> ${e.model}`;
  }
  if (e.kind === "branch_label") {
    return `label(${e.targetId})=${e.label ?? "cleared"}`;
  }
  return `${e.kind}:${e.customType}`;
}

function renderTreeLines(
  nodes: readonly SessionTreeNode[],
  activeLeafId: string | null,
  prefix = "",
): string[] {
  const lines: string[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const isLast = i === nodes.length - 1;
    const connector = isLast ? "`-- " : "|-- ";
    const marker = node.entry.id === activeLeafId ? " * [active]" : "";
    const labelStr = node.label ? ` [${node.label}]` : "";
    lines.push(`${prefix}${connector}${node.entry.id}${labelStr}${marker}  ${formatNodePreview(node)}`);
    if (node.children.length > 0) {
      lines.push(
        ...renderTreeLines(node.children, activeLeafId, `${prefix}${isLast ? "    " : "|   "}`),
      );
    }
  }
  return lines;
}

function summarizeArgs(args: Readonly<Record<string, unknown>>): string {
  const pairs = Object.entries(args).map(([k, v]) => {
    const raw = typeof v === "string" ? v : JSON.stringify(v);
    const short = raw.length > 44 ? `${raw.slice(0, 41)}...` : raw;
    return `${k}=${short}`;
  });
  return pairs.join(" ");
}

function formatStatusFooter(handle: AgentSessionHandle, useColor: boolean): string {
  const stats = handle.getStats();
  const ttft = stats.lastTtftMs !== undefined ? `${stats.lastTtftMs}ms` : "-";
  const cachePct = `${Math.round(stats.cacheHitRatio * 100)}%`;
  const tokens = `${stats.usage.input}in/${stats.usage.output}out (${stats.usage.cacheRead} cached)`;
  const cost = `$${stats.usage.estimatedCostUsd.toFixed(4)}`;
  const raw = `[model=${stats.model} | ttft=${ttft} | kv-cache=${cachePct} | tokens=${tokens} | cost=${cost}]`;
  return useColor ? `${DIM}${raw}${RESET}` : raw;
}

/**
 * Interactive lightweight Zenshi terminal REPL/TUI (`zenshi`).
 *
 * Displays the 16x16 Zenshi banner, streams responses with collapsible tool
 * summaries, supports `/fork`, `/tree`, `/compact`, `/model`, `/verbose`,
 * `/stats`, `/help`, `/exit`, Ctrl+C turn abort, and prints TTFT / KV cache /
 * token / cost status footer after each turn.
 */
export async function runTuiMode(options: TuiModeOptions = {}): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const useColor =
    options.color ?? Boolean((output as NodeJS.WriteStream).isTTY && !process.env["NO_COLOR"]);

  const handle = await createAgentSession({
    enableSearchTools: true,
    enableWebTools: true,
    enableMcpTools: true,
    enableKnowledgeTools: true,
    enableLocalPlugins: true,
    enableOrchestrationTools: true,
    ...options,
  });
  let verboseTools = false;

  const writeLine = (text = ""): void => {
    output.write(`${text}\n`);
  };

  writeLine(
    renderZenshiBanner({
      version: CLI_VERSION,
      model: handle.agent.model,
      cwd: handle.cwd,
      sessionId: handle.sessionId,
      color: useColor,
    }),
  );
  writeLine();

  const runPrompt = async (promptText: string): Promise<void> => {
    let emittedText = false;
    let lastChar = "";
    let announcedThinking = false;

    for await (const event of handle.promptStream(promptText)) {
      switch (event.type) {
        case "thinking_delta":
          if (!announcedThinking) {
            announcedThinking = true;
            writeLine(useColor ? `${DIM}[reasoning...]${RESET}` : "[reasoning...]");
          }
          break;
        case "text_delta":
          output.write(event.text);
          emittedText = true;
          lastChar = event.text.slice(-1);
          break;
        case "tool_execution_start": {
          if (emittedText && lastChar !== "\n") {
            output.write("\n");
            lastChar = "\n";
          }
          const summary = summarizeArgs(event.args);
          const line = `  > tool:${event.name} ${summary}`;
          writeLine(useColor ? `${DIM}${line}${RESET}` : line);
          break;
        }
        case "tool_execution_end": {
          const status = event.result.isError ? "error" : "ok";
          const lineCount = event.result.content.split("\n").length;
          const badge = useColor
            ? event.result.isError
              ? `${RED}${status}${RESET}`
              : `${GREEN}${status}${RESET}`
            : status;
          writeLine(
            `  < tool:${event.name} [${badge}, ${event.durationMs}ms, ${lineCount} lines${event.result.truncated ? ", truncated" : ""}]`,
          );
          if (verboseTools || event.result.isError) {
            const preview = event.result.content.split("\n").slice(0, 12).join("\n");
            writeLine(useColor ? `${DIM}${preview}${RESET}` : preview);
          }
          break;
        }
        case "tool_skipped":
          writeLine(`  ! tool:${event.name} skipped (${event.reason})`);
          break;
        case "compaction":
          writeLine(
            useColor
              ? `${DIM}[compacted context: ${event.tokensBefore} -> ${event.tokensAfter} tokens]${RESET}`
              : `[compacted context: ${event.tokensBefore} -> ${event.tokensAfter} tokens]`,
          );
          break;
        case "error":
          writeLine(
            useColor
              ? `${RED}Error [${event.error.code}]: ${event.error.message}${RESET}`
              : `Error [${event.error.code}]: ${event.error.message}`,
          );
          break;
        default:
          break;
      }
    }

    if (emittedText && lastChar !== "\n") {
      output.write("\n");
    }
    writeLine(formatStatusFooter(handle, useColor));
    writeLine();
  };

  const handleSlashCommand = async (rawLine: string): Promise<"continue" | "exit"> => {
    const parts = rawLine.trim().split(/\s+/);
    const cmd = parts[0]?.toLowerCase() ?? "";
    const arg = parts.slice(1).join(" ").trim();

    switch (cmd) {
      case "/exit":
      case "/quit":
        return "exit";

      case "/help":
        writeLine("Commands:");
        writeLine("  /goal <obj|status|pause|resume|clear|gate add <cmd>>  Autonomous Ralph loop");
        writeLine("  /subgoal [criterion|remove N|clear]                   Manage mid-loop criteria");
        writeLine("  /moa <prompt> (or /boost <prompt>)                    Parallel multi-model MoA panel");
        writeLine("  /review [focus]      Independent read-only review of workspace git diff");
        writeLine("  /btw <question>      Ask an ephemeral side-question without mutating history");
        writeLine("  /rollback [N|--all]  Restore file checkpoints (preserves manual hand-edits)");
        writeLine("  /undo [N]            Rewind N turns and restore modified files");
        writeLine("  /init [notes]        Scan repository and synthesize/update AGENTS.md");
        writeLine("  /refine [focus]      Distill session lessons into MEMORY.md & custom SKILL.md");
        writeLine("  /loop <intv> <text>  Run a proactive recurring check when idle");
        writeLine("  /verify [on|off]     Toggle turn-end verify-on-stop guard");
        writeLine("  /plan <task>         Enter physical read-only architectural planning mode");
        writeLine("  /swarm [goal|status] Launch or inspect Git-worktree multi-agent swarm");
        writeLine("  /context             Show context window & deferred tool token breakdown");
        writeLine("  /mcp                 Show connected MCP servers, tools, and errors");
        writeLine("  /hooks               Show active lifecycle hook configurations");
        writeLine("  /doctor              Run environment, router, MCP, and prefix diagnostics");
        writeLine("  /tree                Show branchable session tree");
        writeLine("  /fork <entryId|root> Fork active branch to a historical node");
        writeLine("  /compact [focus]     Compact active branch context (optional custom focus)");
        writeLine("  /model [id]          Show or switch active model / routing group");
        writeLine("  /skills              List discovered progressive-disclosure skills");
        writeLine("  /reload              Reload workspace skills, rules, and local plugins");
        writeLine("  /stats               Show session telemetry & prefix cache stats");
        writeLine("  /verbose             Toggle expanded tool output previews");
        writeLine("  /exit                Exit Zenshi");
        return "continue";

      case "/skills": {
        const skills = await handle.listSkills();
        if (skills.length === 0) {
          writeLine("(no skills discovered)");
        } else {
          writeLine(`Discovered skills (${skills.length}):`);
          for (const sk of skills) {
            const slash = sk.slashCommand ? ` (${sk.slashCommand})` : "";
            writeLine(`  - ${sk.name}${slash}: ${sk.description}`);
          }
        }
        return "continue";
      }

      case "/reload": {
        const skills = await handle.reloadSkills();
        writeLine(`Reloaded ${skills.length} skill(s).`);
        return "continue";
      }

      case "/tree": {
        const tree = handle.getTree();
        const leafId = handle.session.getLeafId();
        if (tree.length === 0) {
          writeLine("(empty session tree)");
        } else {
          for (const line of renderTreeLines(tree, leafId)) {
            writeLine(line);
          }
        }
        return "continue";
      }

      case "/fork": {
        if (arg.length === 0) {
          writeLine("Usage: /fork <entryId|root>");
          return "continue";
        }
        try {
          const target = arg === "root" || arg === "null" ? null : arg;
          const nextLeaf = handle.fork(target);
          writeLine(`Forked active leaf to: ${nextLeaf ?? "root"}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          writeLine(`Fork failed: ${msg}`);
        }
        return "continue";
      }

      case "/compact": {
        const entry = await handle.compact({
          useLlm: true,
          ...(arg.length > 0 ? { customInstructions: arg } : {}),
        });
        if (!entry) {
          writeLine("Nothing to compact yet.");
        } else {
          writeLine(
            `Compacted branch (v${entry.summaryVersion}): ${entry.tokensBefore} -> ${entry.tokensAfter ?? 0} tokens${arg.length > 0 ? ` (focus: ${arg})` : ""}.`,
          );
        }
        return "continue";
      }

      case "/model": {
        if (arg.length === 0) {
          writeLine(`Active model: ${handle.agent.model}`);
          const groups = handle.listGroups();
          if (groups.length > 0) {
            writeLine("Routing groups:");
            for (const g of groups) {
              writeLine(`  - ${g.id} (${g.strategy}: ${g.endpointIds.join(", ")})`);
            }
          }
        } else {
          await handle.setModel(arg, { reason: "tui:/model" });
          writeLine(`Switched model to: ${handle.agent.model}`);
        }
        return "continue";
      }

      case "/stats":
        writeLine(formatStatusFooter(handle, useColor));
        writeLine(`prefixHash=${handle.agent.stablePrefix.prefixHash.slice(0, 16)}...`);
        return "continue";

      case "/verbose":
        verboseTools = !verboseTools;
        writeLine(`Verbose tool previews: ${verboseTools ? "ON" : "OFF"}`);
        return "continue";

      default: {
        const runtimeCommands = new Set([
          "/goal",
          "/subgoal",
          "/swarm",
          "/plan",
          "/context",
          "/mcp",
          "/hooks",
          "/doctor",
          "/moa",
          "/boost",
          "/review",
          "/btw",
          "/rollback",
          "/undo",
          "/init",
          "/refine",
          "/loop",
          "/verify",
        ]);
        if (runtimeCommands.has(cmd)) {
          await runPrompt(rawLine);
          return "continue";
        }
        const expanded = await handle.expandSlashSkillPrompt(rawLine);
        if (expanded.matchedSkill) {
          writeLine(
            useColor
              ? `${DIM}[skill:${expanded.matchedSkill} activated]${RESET}`
              : `[skill:${expanded.matchedSkill} activated]`,
          );
          await runPrompt(rawLine);
          return "continue";
        }
        writeLine(`Unknown command: ${cmd}. Type /help for available commands.`);
        return "continue";
      }
    }
  };

  if (options.initialPrompt && options.initialPrompt.trim().length > 0) {
    await runPrompt(options.initialPrompt.trim());
  }

  const rl = readline.createInterface({
    input,
    output,
    terminal: Boolean((input as NodeJS.ReadStream).isTTY),
  });

  const promptPrefix = useColor ? `${CORAL}zenshi>${RESET} ` : "zenshi> ";

  const onSigInt = (): void => {
    if (handle.agent.isRunning) {
      handle.abort();
      writeLine("\n[aborted active turn]");
    } else {
      rl.close();
    }
  };
  rl.on("SIGINT", onSigInt);

  try {
    // Process incoming lines sequentially without dropping buffered piped lines
    const lineQueue: string[] = [];
    let closed = false;
    let notify: (() => void) | null = null;

    rl.on("line", (line) => {
      lineQueue.push(line);
      notify?.();
      notify = null;
    });
    rl.on("close", () => {
      closed = true;
      notify?.();
      notify = null;
    });

    while (true) {
      if (lineQueue.length === 0 && !closed) {
        output.write(promptPrefix);
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
      if (lineQueue.length === 0 && closed) {
        break;
      }

      const raw = lineQueue.shift() ?? "";
      const trimmed = raw.trim();
      if (trimmed.length === 0) continue;

      if (trimmed.startsWith("/")) {
        const action = await handleSlashCommand(trimmed);
        if (action === "exit") {
          rl.close();
          break;
        }
      } else {
        await runPrompt(trimmed);
      }
    }
    return 0;
  } finally {
    rl.off("SIGINT", onSigInt);
    rl.close();
    await handle.close();
  }
}
