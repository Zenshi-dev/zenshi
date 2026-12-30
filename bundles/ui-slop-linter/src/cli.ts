#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatHumanReport, formatJsonReport } from "./formatter.js";
import { lintDirectory } from "./linter.js";
import { SLOP_RULES } from "./rules.js";

export interface CliResult {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Execute `zenshi-ui-lint` CLI with deterministic exit codes:
 * - `0` = pass (0 BLOCK violations)
 * - `1` = BLOCK violations found
 * - `2` = invalid config / arguments / unreadable input
 */
export function runCli(argv: readonly string[]): CliResult {
  let targetPath: string | undefined;
  let format: "human" | "json" = "human";
  let tokensPath: string | undefined;
  let designPath: string | undefined;
  let allowVioletBrand: boolean | undefined;
  let monoStrict: boolean | undefined;
  let listRules = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--list-rules") {
      listRules = true;
    } else if (arg === "--format") {
      const next = argv[i + 1];
      if (next !== "human" && next !== "json") {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Invalid --format "${String(next)}". Expected "human" or "json".`,
        };
      }
      format = next;
      i += 1;
    } else if (arg === "--tokens") {
      const next = argv[i + 1];
      if (!next) {
        return { exitCode: 2, stdout: "", stderr: "Missing path argument after --tokens." };
      }
      tokensPath = next;
      i += 1;
    } else if (arg === "--design") {
      const next = argv[i + 1];
      if (!next) {
        return { exitCode: 2, stdout: "", stderr: "Missing path argument after --design." };
      }
      designPath = next;
      i += 1;
    } else if (arg === "--allow-violet-brand") {
      allowVioletBrand = true;
    } else if (arg === "--mono-strict") {
      monoStrict = true;
    } else if (arg.startsWith("-")) {
      return { exitCode: 2, stdout: "", stderr: `Unknown option: ${arg}` };
    } else if (targetPath === undefined) {
      targetPath = arg;
    } else {
      return { exitCode: 2, stdout: "", stderr: `Unexpected extra positional argument: ${arg}` };
    }
  }

  if (listRules) {
    const output =
      format === "json"
        ? JSON.stringify(SLOP_RULES, null, 2)
        : SLOP_RULES.map(
            (r) => `${r.id.padEnd(10)} [${r.severity.padEnd(5)}] (${r.taxonomy}) ${r.title}`,
          ).join("\n");
    return { exitCode: 0, stdout: output, stderr: "" };
  }

  if (!targetPath) {
    return {
      exitCode: 2,
      stdout: "",
      stderr:
        "Usage: zenshi-ui-lint <target-path> [--format human|json] [--tokens <path>] [--design <path>] [--allow-violet-brand] [--mono-strict] [--list-rules]",
    };
  }

  try {
    const report = lintDirectory(targetPath, {
      tokensPath,
      designPath,
      allowVioletBrand,
      monoStrict,
    });
    const stdout = format === "json" ? formatJsonReport(report) : formatHumanReport(report);
    return {
      exitCode: report.exitCode,
      stdout,
      stderr: "",
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      exitCode: 2,
      stdout: "",
      stderr: `[zenshi-ui-lint] ERROR: ${msg}`,
    };
  }
}

const isDirectExecution =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const result = runCli(process.argv.slice(2));
  if (result.stdout) process.stdout.write(`${result.stdout}\n`);
  if (result.stderr) process.stderr.write(`${result.stderr}\n`);
  process.exit(result.exitCode);
}
