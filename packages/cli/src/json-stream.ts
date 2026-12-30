import type { Readable, Writable } from "node:stream";
import { createAgentSession, type CreateAgentSessionOptions } from "./sdk.js";

export interface JsonStreamModeOptions extends CreateAgentSessionOptions {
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
 * Structured NDJSON event stream mode (`zenshi --mode json`).
 * Writes one JSON object per line to `stdout` for every agent event and every
 * `@zenshi/ai` `route:*` telemetry record.
 */
export async function runJsonStreamMode(options: JsonStreamModeOptions): Promise<number> {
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
    errorOutput.write("Error: json mode requires a prompt via -p \"...\" or piped stdin.\n");
    return 1;
  }

  const handle = await createAgentSession(options);
  const emitLine = (record: Readonly<Record<string, unknown>>): void => {
    output.write(`${JSON.stringify(record)}\n`);
  };

  const unsubTelemetry = handle.telemetry?.onAny((record) => {
    emitLine({
      type: record.type,
      sessionId: handle.sessionId,
      timestamp: Date.now(),
      payload: record.payload,
    });
  });

  let hadError = false;
  try {
    for await (const event of handle.promptStream(prompt, options.signal ? { signal: options.signal } : undefined)) {
      if (event.type === "error") hadError = true;
      emitLine({
        ...event,
        sessionId: handle.sessionId,
        timestamp: Date.now(),
      });
    }
    return hadError ? 1 : 0;
  } finally {
    unsubTelemetry?.();
    await handle.close();
  }
}
