import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { resolveNativeEngineBinaryPath } from "@zenshi/core";

const execFileAsync = promisify(execFile);

export interface SandboxRepairReport {
  readonly repaired: boolean;
  readonly workspaceDir: string;
  readonly removedCapabilityAce: boolean;
  readonly removedLowLabel: boolean;
  readonly updatedChildren: number;
}

export async function repairSandboxWorkspace(
  workspaceDir = process.cwd(),
): Promise<SandboxRepairReport> {
  const resolvedDir = path.resolve(workspaceDir);
  if (process.platform !== "win32") {
    return {
      repaired: false,
      workspaceDir: resolvedDir,
      removedCapabilityAce: false,
      removedLowLabel: false,
      updatedChildren: 0,
    };
  }
  const binPath = resolveNativeEngineBinaryPath();
  if (!binPath) {
    throw new Error(
      "Native engine binary (zenshi-native.exe) was not found. Build crates/zenshi-native or set ZENSHI_NATIVE_BIN.",
    );
  }
  const { stdout } = await execFileAsync(binPath, ["sandbox-repair", resolvedDir], {
    timeout: 60_000,
    windowsHide: true,
  });
  return JSON.parse(stdout.trim()) as SandboxRepairReport;
}

export async function runSandboxCliCommand(argv: readonly string[]): Promise<number> {
  const sub = argv[0] ?? "help";
  const rest = argv.slice(1);
  const asJson = rest.includes("--json");
  const positional = rest.filter((a) => !a.startsWith("-"));

  switch (sub) {
    case "repair": {
      const target = positional[0] ?? process.cwd();
      const report = await repairSandboxWorkspace(target);
      if (asJson) {
        process.stdout.write(`${JSON.stringify(report)}\n`);
        return 0;
      }
      if (!report.repaired) {
        process.stdout.write(`Workspace is clean (no leftover sandbox ACL/label): ${report.workspaceDir}\n`);
      } else {
        const actions: string[] = [];
        if (report.removedCapabilityAce) actions.push("removed capability SID ACE");
        if (report.removedLowLabel) actions.push("removed Low Mandatory Level label");
        if (report.updatedChildren > 0) {
          actions.push(`cleared inherited Low label on ${report.updatedChildren} child item(s)`);
        }
        process.stdout.write(`Repaired ${report.workspaceDir}: ${actions.join(", ")}.\n`);
      }
      return 0;
    }

    default: {
      process.stdout.write(
        [
          "Usage:",
          "  zenshi sandbox repair [path] [--json]   Remove leftover sandbox capability ACE and Low Mandatory Level label",
        ].join("\n") + "\n",
      );
      return sub === "help" || sub === "--help" || sub === "-h" ? 0 : 2;
    }
  }
}
