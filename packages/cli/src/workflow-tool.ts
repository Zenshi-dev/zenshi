import vm from "node:vm";
import {
  readTool,
  truncateToolOutput,
  type CoreTool,
  type ToolExecutionContext,
  type ToolResult,
} from "@zenshi/core";

const DEFAULT_WORKFLOW_TIMEOUT_MS = 30_000;
const MAX_SCRIPT_TOOL_CALLS = 64;

export interface CreateWorkflowToolOptions {
  readonly cwd: string;
  readonly getCallableTools: () => ReadonlyMap<string, CoreTool>;
}

/**
 * Create `execute_workflow`: a programmatic tool-orchestration sandbox enabling
 * the model to execute multi-step loops, fan-out `parallel([...])` reads/searches,
 * filter/aggregate outputs in JavaScript, and return one distilled result without
 * spending dozens of serial LLM round-trips.
 */
export function createWorkflowExecutionTool(options: CreateWorkflowToolOptions): CoreTool {
  return {
    schema: {
      name: "execute_workflow",
      description:
        "Execute an async JavaScript orchestration script inside an isolated VM that can call read/search/web tools programmatically (`await tools.call(name, args)`, `await parallel(fns)`, `log(...)`) and return aggregated results in one turn.",
      parameters: {
        type: "object",
        properties: {
          script: {
            type: "string",
            description:
              "Async JavaScript body (e.g. `const files = await tools.glob({ pattern: 'src/**/*.ts' }); return files;`).",
          },
          description: {
            type: "string",
            description: "Brief summary of what this programmatic workflow computes.",
          },
        },
        required: ["script"],
        additionalProperties: false,
      },
    },
    concurrency: "sequential",
    async execute(args, ctx: ToolExecutionContext): Promise<ToolResult> {
      const scriptBody = typeof args["script"] === "string" ? args["script"].trim() : "";
      if (!scriptBody) {
        return { content: "Parameter 'script' must be a non-empty JavaScript string.", isError: true };
      }

      const callable = options.getCallableTools();
      let callCount = 0;
      const logs: string[] = [];

      const invokeTool = async (
        toolName: string,
        toolArgs: Record<string, unknown> = {},
      ): Promise<string> => {
        if (toolName === "execute_workflow") {
          throw new Error("Recursive execute_workflow calls are not permitted.");
        }
        callCount += 1;
        if (callCount > MAX_SCRIPT_TOOL_CALLS) {
          throw new Error(`Exceeded maximum workflow tool calls (${MAX_SCRIPT_TOOL_CALLS}).`);
        }
        const target =
          callable.get(toolName) ?? (toolName === "read" ? (readTool as unknown as CoreTool) : undefined);
        if (!target) {
          throw new Error(
            `Tool "${toolName}" is not callable inside execute_workflow. Available: ${[...callable.keys()].join(", ")}`,
          );
        }
        const res = await target.execute(toolArgs, {
          cwd: ctx.cwd || options.cwd,
          ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
        });
        if (res.isError) {
          throw new Error(`Tool "${toolName}" returned error: ${res.content}`);
        }
        return res.content;
      };

      const toolsProxy: Record<string, unknown> = {
        call: invokeTool,
      };
      for (const name of callable.keys()) {
        if (name === "execute_workflow") continue;
        toolsProxy[name] = (a: Record<string, unknown> = {}) => invokeTool(name, a);
      }
      if (!("read" in toolsProxy)) {
        toolsProxy["read"] = (a: Record<string, unknown> = {}) => invokeTool("read", a);
      }

      const parallel = async <T>(tasks: readonly (() => Promise<T> | T)[]): Promise<T[]> => {
        if (!Array.isArray(tasks)) {
          throw new Error("parallel(tasks) expects an array of functions.");
        }
        return await Promise.all(tasks.map((fn) => Promise.resolve().then(() => fn())));
      };

      const logFn = (...items: unknown[]): void => {
        const line = items
          .map((x) => (typeof x === "string" ? x : JSON.stringify(x)))
          .join(" ");
        if (logs.length < 200) logs.push(line);
      };

      const sandbox = Object.create(null) as Record<string, unknown>;
      Object.assign(sandbox, {
        tools: Object.freeze(toolsProxy),
        parallel,
        log: logFn,
        console: Object.freeze({ log: logFn, info: logFn, warn: logFn, error: logFn }),
        JSON,
        Math,
        Date,
        RegExp,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Map,
        Set,
        Promise,
        URL,
        URLSearchParams,
      });

      const vmContext = vm.createContext(sandbox, {
        codeGeneration: { strings: false, wasm: false },
      });

      const wrappedSource = `(async () => {\n${scriptBody}\n})()`;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const compiled = new vm.Script(wrappedSource, {
          filename: "zenshi-workflow.vm.js",
        });
        const execPromise = Promise.resolve(
          compiled.runInContext(vmContext, { timeout: 5_000 }),
        );
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Workflow timed out after ${DEFAULT_WORKFLOW_TIMEOUT_MS}ms.`)),
            DEFAULT_WORKFLOW_TIMEOUT_MS,
          );
          timer.unref();
        });

        const returnVal = await Promise.race([execPromise, timeoutPromise]);
        const formattedReturn =
          returnVal === undefined
            ? ""
            : typeof returnVal === "string"
              ? returnVal
              : JSON.stringify(returnVal, null, 2);

        const sections: string[] = [];
        if (logs.length > 0) {
          sections.push(`Logs:\n${logs.join("\n")}`);
        }
        if (formattedReturn) {
          sections.push(`Result:\n${formattedReturn}`);
        }
        const combined =
          sections.join("\n\n") || `(workflow completed cleanly with ${callCount} tool call(s))`;
        const budgeted = truncateToolOutput(combined, {
          ...ctx.outputBudget,
          spillPrefix: "workflow-exec",
        });
        return {
          content: budgeted.text,
          isError: false,
          truncated: budgeted.truncated,
          ...(budgeted.spillPath ? { spillPath: budgeted.spillPath } : {}),
          metadata: { toolCallsExecuted: callCount },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const logPrefix = logs.length > 0 ? `Logs before error:\n${logs.join("\n")}\n\n` : "";
        return {
          content: `${logPrefix}Workflow execution error: ${msg}`,
          isError: true,
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
