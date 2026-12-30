import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { createAgentSession } from "../src/sdk.js";

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0);
}

describe("CLI cold-start & session overhead benchmark", () => {
  it("measures built CLI binary cold-start overhead above bare Node.js spawn (--version)", () => {
    const binPath = path.resolve(import.meta.dirname, "../dist/bin.js");
    expect(fs.existsSync(binPath)).toBe(true);

    const runs = 5;
    const baselineSamples: number[] = [];
    const cliSamples: number[] = [];

    // Interleave bare node and zenshi CLI runs to cancel CPU-load bias under parallel Vitest.
    for (let i = 0; i < runs; i += 1) {
      const b0 = performance.now();
      const baseRes = spawnSync(process.execPath, ["-e", ""], {
        encoding: "utf8",
        windowsHide: true,
      });
      baselineSamples.push(performance.now() - b0);
      expect(baseRes.status).toBe(0);

      const t0 = performance.now();
      const res = spawnSync(process.execPath, [binPath, "--version"], {
        encoding: "utf8",
        windowsHide: true,
      });
      cliSamples.push(performance.now() - t0);
      expect(res.status).toBe(0);
      expect(res.stdout.trim()).toBe("zenshi 0.1.0");
    }

    const baseMed = median(baselineSamples);
    const cliMed = median(cliSamples);
    const overheadMs = Math.max(0, cliMed - baseMed);
    const min = Math.min(...cliSamples);
    const max = Math.max(...cliSamples);

    console.log(
      `[benchmark] CLI cold-start (--version, n=${runs}): total_median=${cliMed.toFixed(1)}ms (min=${min.toFixed(1)}ms max=${max.toFixed(1)}ms), node_baseline=${baseMed.toFixed(1)}ms, zenshi_overhead=${overheadMs.toFixed(1)}ms`,
    );

    // Zenshi's own CLI entrypoint overhead above bare Node.js must remain tiny
    expect(overheadMs).toBeLessThan(80);
    expect(cliMed).toBeLessThan(500);
  }, 15_000);

  it("measures full ACP stdio mode cold-start to first initialize response", async () => {
    const binPath = path.resolve(import.meta.dirname, "../dist/bin.js");
    expect(fs.existsSync(binPath)).toBe(true);

    const t0 = performance.now();
    const child = spawn(process.execPath, [binPath, "--mode", "acp"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const firstResponseMs = await new Promise<number>((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("Timed out waiting for ACP initialize response"));
      }, 5000);

      child.stdout.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          const elapsed = performance.now() - t0;
          const line = buf.slice(0, nl).trim();
          const parsed = JSON.parse(line) as { id?: number; result?: { agentInfo?: { name?: string } } };
          clearTimeout(timer);
          if (parsed.id === 1 && parsed.result?.agentInfo?.name === "zenshi") {
            resolve(elapsed);
          } else {
            reject(new Error(`Unexpected ACP response: ${line}`));
          }
        }
      });

      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })}\n`,
      );
    });

    child.stdin.end();
    await new Promise<void>((resolve) => child.once("close", () => resolve()));

    console.log(`[benchmark] Full ACP mode cold-start to initialize response=${firstResponseMs.toFixed(1)}ms`);
    expect(firstResponseMs).toBeLessThan(1500);
  }, 10_000);

  it("measures in-process SDK session initialization and first mock turn overhead", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-bench-"));
    try {
      const t0 = performance.now();
      const session = await createAgentSession({
        cwd,
        model: "bench/mock",
        streamFn: async function* () {
          yield { type: "text_delta", text: "ok" };
          yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 20, output: 2 }) };
        },
      });
      const initMs = performance.now() - t0;

      const t1 = performance.now();
      const summary = await session.prompt("ping");
      const turnMs = performance.now() - t1;
      await session.close();

      expect(summary.finalText).toBe("ok");
      console.log(
        `[benchmark] SDK init=${initMs.toFixed(2)}ms first-mock-turn=${turnMs.toFixed(2)}ms`,
      );
      expect(initMs).toBeLessThan(50);
      expect(turnMs).toBeLessThan(50);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
