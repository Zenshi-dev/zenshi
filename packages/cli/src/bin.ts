#!/usr/bin/env node
import { CLI_HELP_TEXT, parseCliArgs } from "./args.js";

const CLI_VERSION = "0.1.0";

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] === "plugin") {
    const { runPluginCliCommand } = await import("./plugin-cmd.js");
    const code = await runPluginCliCommand(rawArgs.slice(1));
    process.exit(code);
  }
  if (rawArgs[0] === "sandbox") {
    const { runSandboxCliCommand } = await import("./sandbox-cmd.js");
    const code = await runSandboxCliCommand(rawArgs.slice(1));
    process.exit(code);
  }

  const parsed = parseCliArgs(rawArgs);

  if (parsed.error) {
    process.stderr.write(`Error: ${parsed.error}\n`);
    process.exit(2);
  }
  if (parsed.help) {
    process.stdout.write(`${CLI_HELP_TEXT}\n`);
    process.exit(0);
  }
  if (parsed.version) {
    process.stdout.write(`zenshi ${CLI_VERSION}\n`);
    process.exit(0);
  }

  const baseSessionOpts = {
    cwd: parsed.cwd,
    ...(parsed.model !== undefined ? { model: parsed.model } : {}),
    ...(parsed.group !== undefined ? { group: parsed.group } : {}),
    ...(parsed.sessionFile !== undefined ? { sessionFile: parsed.sessionFile } : {}),
    ...(parsed.baseUrl !== undefined ? { baseUrl: parsed.baseUrl } : {}),
    ...(parsed.apiKey !== undefined ? { apiKey: parsed.apiKey } : {}),
    ...(parsed.protocol !== undefined ? { protocol: parsed.protocol } : {}),
  };

  switch (parsed.mode) {
    case "print": {
      const { runPrintMode } = await import("./print.js");
      const code = await runPrintMode({
        ...baseSessionOpts,
        ...(parsed.prompt !== undefined ? { prompt: parsed.prompt } : {}),
      });
      process.exit(code);
    }

    case "json": {
      const { runJsonStreamMode } = await import("./json-stream.js");
      const code = await runJsonStreamMode({
        ...baseSessionOpts,
        ...(parsed.prompt !== undefined ? { prompt: parsed.prompt } : {}),
      });
      process.exit(code);
    }

    case "rpc": {
      const { startRpcServer } = await import("./rpc-server.js");
      const server = startRpcServer({ defaultSessionOptions: baseSessionOpts });
      await server.closed;
      process.exit(0);
    }

    case "acp": {
      const { startAcpServer } = await import("./acp-server.js");
      const server = startAcpServer({ defaultSessionOptions: baseSessionOpts });
      await server.closed;
      process.exit(0);
    }

    case "tui": {
      const { runTuiMode } = await import("./tui.js");
      const code = await runTuiMode({
        ...baseSessionOpts,
        color: !parsed.noColor,
        ...(parsed.prompt !== undefined ? { initialPrompt: parsed.prompt } : {}),
      });
      process.exit(code);
    }
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Fatal error: ${msg}\n`);
  process.exit(1);
});
