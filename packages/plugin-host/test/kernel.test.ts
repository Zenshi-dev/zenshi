import { describe, expect, it } from "vitest";
import { definePlugin, defineSeam } from "@zenshi/plugin-sdk";
import {
  MicroSeamKernel,
  PluginContextInvalidatedError,
  SeamCycleError,
} from "@zenshi/plugin-host";

describe("MicroSeamKernel LIFO cleanup and A -> B -> C reactive coeffects cascade", () => {
  it("disposes all plugin effects in strict LIFO order with zero leaked listeners, tools, commands, timers, or seams", async () => {
    const kernel = new MicroSeamKernel();
    const order: string[] = [];
    const timerTicks: number[] = [];
    let staleCtx: Parameters<Parameters<typeof definePlugin>[0]>[0] | undefined;

    const demoSeam = defineSeam<{ ping(): string }>("test.lifo.seam", "LIFO test seam");

    await kernel.mountPlugin(
      definePlugin({
        id: "koko.lifo-plugin",
        activate(ctx) {
          staleCtx = ctx;

          ctx.onDispose(() => {
            order.push("1:first-registered");
          });

          const timer = setInterval(() => {
            timerTicks.push(Date.now());
          }, 20);
          ctx.onDispose(() => {
            clearInterval(timer);
            order.push("2:timer-cleared");
          });

          ctx.registerTool({
            name: "lifo_tool",
            description: "LIFO tool",
            inputSchema: { type: "object" },
            execute: () => ({ content: "ok" }),
          });

          ctx.registerCommand({
            name: "lifo-cmd",
            description: "LIFO cmd",
            execute: () => ({ handled: true, output: "cmd-ok" }),
          });

          ctx.registerHook("turn:before", () => ({ patch: { seen: true } }));

          ctx.provide(demoSeam, { ping: () => "pong" });

          ctx.onDispose(() => {
            order.push("3:last-registered");
          });
        },
      }),
    );

    const beforeMetrics = kernel.getMetrics();
    expect(beforeMetrics.activePlugins).toBe(1);
    expect(beforeMetrics.tools).toBe(1);
    expect(beforeMetrics.commands).toBe(1);
    expect(beforeMetrics.hooks).toBe(1);
    expect(beforeMetrics.seams).toBe(1);

    await kernel.unmountPlugin("koko.lifo-plugin");

    // Strict LIFO order verified.
    expect(order).toEqual(["3:last-registered", "2:timer-cleared", "1:first-registered"]);

    // Zero residual state across every registry.
    expect(kernel.getMetrics()).toEqual({
      activePlugins: 0,
      tools: 0,
      commands: 0,
      hooks: 0,
      seams: 0,
      seamConsumers: 0,
      pendingDisposers: 0,
    });

    // Context is invalidated: stale async callbacks cannot mutate host state.
    expect(staleCtx?.invalidated).toBe(true);
    expect(() =>
      staleCtx?.registerTool({
        name: "zombie_tool",
        description: "Should fail",
        inputSchema: { type: "object" },
        execute: () => ({ content: "bad" }),
      }),
    ).toThrow(PluginContextInvalidatedError);

    // Confirm cleared timer produces zero ticks after unmount.
    const ticksAfterUnmount = timerTicks.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(timerTicks.length).toBe(ticksAfterUnmount);
  });

  it("suspends A -> B -> C consumers in strict reverse order (C -> B) and restores in forward order (B -> C) on Provider A hot-swap", async () => {
    const kernel = new MicroSeamKernel();
    const trace: string[] = [];

    const SeamA = defineSeam<{ version: string }>("cascade.seam.a", "Provider A seam");
    const SeamB = defineSeam<{ label: string }>("cascade.seam.b", "Derived B seam");

    const makePluginA = (version: string) =>
      definePlugin({
        id: "plugin-a",
        activate(ctx) {
          trace.push(`A(${version}):activate`);
          ctx.provide(SeamA, { version });
          ctx.onDispose(() => {
            trace.push(`A(${version}):dispose`);
          });
        },
      });

    // Intentionally mount C and B BEFORE A to prove order-independent reactive activation too!
    await kernel.mountPlugin(
      definePlugin({
        id: "plugin-c",
        activate(ctx) {
          ctx.consume(SeamB, (b, scope) => {
            trace.push(`C:activate(${b.label})`);
            scope.onDispose(() => {
              trace.push(`C:suspend(${b.label})`);
            });
          });
        },
      }),
    );

    await kernel.mountPlugin(
      definePlugin({
        id: "plugin-b",
        activate(ctx) {
          ctx.consume(SeamA, (a, scope) => {
            trace.push(`B:activate(${a.version})`);
            // Provide SeamB BEFORE registering B's own onDispose to prove DAG reverse-order
            // suspend runs C:suspend BEFORE B:suspend regardless of registration order!
            const label = `from-${a.version}`;
            ctx.provide(SeamB, { label });
            scope.onDispose(() => {
              trace.push(`B:suspend(${a.version})`);
            });
          });
        },
      }),
    );

    // Mount A v1 -> cascades A -> B -> C.
    await kernel.mountPlugin(makePluginA("v1"));
    expect(trace).toEqual(["A(v1):activate", "B:activate(v1)", "C:activate(from-v1)"]);

    trace.length = 0;

    // Hot-swap Provider A from v1 to v2 -> MUST suspend C -> B -> A(v1), then restore A(v2) -> B -> C!
    await kernel.hotSwapPlugin("plugin-a", makePluginA("v2"));
    expect(trace).toEqual([
      "C:suspend(from-v1)",
      "B:suspend(v1)",
      "A(v1):dispose",
      "A(v2):activate",
      "B:activate(v2)",
      "C:activate(from-v2)",
    ]);

    trace.length = 0;

    // In-place SeamRegistry replaceProvider also preserves exact C -> B suspend and B -> C restore.
    await kernel.seams.replaceProvider(SeamA, { version: "v3" });
    expect(trace).toEqual([
      "C:suspend(from-v2)",
      "B:suspend(v2)",
      "B:activate(v3)",
      "C:activate(from-v3)",
    ]);

    await kernel.dispose();
    expect(kernel.getMetrics().activePlugins).toBe(0);
    expect(kernel.getMetrics().seams).toBe(0);
    expect(kernel.getMetrics().seamConsumers).toBe(0);
  });

  it("supports async consume() chains via AsyncLocalStorage and detects circular seam cycles", async () => {
    const kernel = new MicroSeamKernel();
    const trace: string[] = [];

    const Seam1 = defineSeam<number>("async.seam.1", "Async root seam");
    const Seam2 = defineSeam<number>("async.seam.2", "Async middle seam");

    await kernel.mountPlugin(
      definePlugin({
        id: "async-a",
        activate(ctx) {
          ctx.provide(Seam1, 10);
        },
      }),
    );

    await kernel.mountPlugin(
      definePlugin({
        id: "async-b",
        activate(ctx) {
          ctx.consume(Seam1, async (val, scope) => {
            await Promise.resolve();
            trace.push(`B:up(${val})`);
            ctx.provide(Seam2, val * 2);
            scope.onDispose(() => {
              trace.push(`B:down(${val})`);
            });
          });
        },
      }),
    );

    await kernel.mountPlugin(
      definePlugin({
        id: "async-c",
        activate(ctx) {
          ctx.consume(Seam2, async (val, scope) => {
            await Promise.resolve();
            trace.push(`C:up(${val})`);
            scope.onDispose(() => {
              trace.push(`C:down(${val})`);
            });
          });
        },
      }),
    );

    expect(trace).toEqual(["B:up(10)", "C:up(20)"]);
    trace.length = 0;

    await kernel.unmountPlugin("async-a");
    expect(trace).toEqual(["C:down(20)", "B:down(10)"]);

    // Cycle detection test: consumer of CycleA attempts to provide CycleA.
    const CycleSeam = defineSeam<string>("cycle.seam", "Self-cycle test");
    const cycleErrors: unknown[] = [];
    const cycleKernel = new MicroSeamKernel();
    cycleKernel.provideHostSeam(CycleSeam, "root");

    await cycleKernel.mountPlugin(
      definePlugin({
        id: "cycle-plugin",
        activate(ctx) {
          ctx.consume(CycleSeam, () => {
            try {
              ctx.provide(CycleSeam, "loop");
            } catch (err: unknown) {
              cycleErrors.push(err);
            }
          });
        },
      }),
    );

    expect(cycleErrors).toHaveLength(1);
    expect(cycleErrors[0]).toBeInstanceOf(SeamCycleError);

    await kernel.dispose();
    await cycleKernel.dispose();
  });

  it("rolls back all partially registered tools, hooks, and seams in LIFO order when activate() throws", async () => {
    const kernel = new MicroSeamKernel();
    const rollbackTrace: string[] = [];
    const PartialSeam = defineSeam<string>("partial.seam", "Partial activation seam");

    await expect(
      kernel.mountPlugin(
        definePlugin({
          id: "koko.partial-fail",
          activate(ctx) {
            ctx.onDispose(() => {
              rollbackTrace.push("cleanup-1");
            });
            ctx.provide(PartialSeam, "live");
            ctx.registerTool({
              name: "partial_tool",
              description: "Should be rolled back",
              inputSchema: { type: "object" },
              execute: () => ({ content: "never" }),
            });
            ctx.registerHook("turn:before", () => ({}));
            ctx.onDispose(() => {
              rollbackTrace.push("cleanup-2");
            });
            throw new Error("activation exploded halfway");
          },
        }),
      ),
    ).rejects.toThrow("activation exploded halfway");

    expect(rollbackTrace).toEqual(["cleanup-2", "cleanup-1"]);
    expect(kernel.getMetrics()).toEqual({
      activePlugins: 0,
      tools: 0,
      commands: 0,
      hooks: 0,
      seams: 0,
      seamConsumers: 0,
      pendingDisposers: 0,
    });
  });
});
