import type { Readable, Writable } from "node:stream";
import { createAgentSession, type CreateAgentSessionOptions } from "./sdk.js";

export interface PrintModeOptions extends CreateAgentSessionOptions {
  readonly prompt?: string;
  readonly input?: Readable;
  readonly output?: Writable;
  readonly errorOutput?: Writable;
  readonly signal?: AbortSignal;
}

async function readStreamText(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

/**
 * Headless single-shot print mode (`zenshi -p "..."`) suitable for scripts and CI.
 * Streams assistant text directly to `stdout` without banners or interactive chrome.
 */
export async function runPrintMode(options: PrintModeOptions): Promise<number> {
  const output = options.output ?? process.stdout;
  const errorOutput = options.errorOutput ?? process.stderr;

  let prompt = options.prompt?.trim() ?? "";
  if (prompt.length === 0) {
    const input = options.input ?? process.stdin;
    if (!(input as NodeJS.ReadStream).isTTY) {
      prompt = await readStreamText(input);
    }
  }

  if (prompt.length === 0) {
    errorOutput.write("Error: print mode requires a prompt via -p \"...\" or piped stdin.\n");
    return 1;
  }

  const handle = await createAgentSession(options);
  let wroteChars = false;
  let lastChar = "";
  let hadError = false;

  try {
    for await (const event of handle.promptStream(prompt, options.signal ? { signal: options.signal } : undefined)) {
      if (event.type === "text_delta") {
        output.write(event.text);
        wroteChars = true;
        lastChar = event.text.slice(-1);
      } else if (event.type === "error") {
        hadError = true;
        errorOutput.write(`Error [${event.error.code}]: ${event.error.message}\n`);
      }
    }

    if (wroteChars && lastChar !== "\n") {
      output.write("\n");
    }
    return hadError ? 1 : 0;
  } finally {
    await handle.close();
  }
}
