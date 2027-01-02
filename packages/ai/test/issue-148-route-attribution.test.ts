import { describe, expect, it } from "vitest";
import { AccountPool, SmartRouter } from "../src/router/index.js";
import { RouteTelemetryBus } from "../src/telemetry.js";

describe("#148 delegated routing telemetry", () => {
  it.each(["worker", "subagent"] as const)("forwards only the %s identifier on dispatch", async (routingRole) => {
    const telemetry = new RouteTelemetryBus();
    const pool = new AccountPool({
      endpoints: [{ id: "ep", model: "model", dialect: "openai-chat", enabled: true, baseUrl: "https://example.invalid" }],
      groups: [{ id: "group/team", strategy: "sequential", endpointIds: ["ep"] }],
    });
    const router = new SmartRouter({ pool, telemetry });
    const stream = router.stream({ model: "group/team", messages: [], routingRole,
      metadata: { workerId: "w", subagentId: "s", workspace: "private-path" },
    }, { signal: AbortSignal.abort() });
    for await (const _ of stream) { /* Drain the aborted request without network access. */ }
    const events = telemetry.getHistory();
    expect(events[0]).toMatchObject({ type: "route:dispatch", payload: {
      agentKind: routingRole, agentId: routingRole === "worker" ? "w" : "s",
    } });
    expect(JSON.stringify(events)).not.toContain("private-path");
    expect(events.at(-1)?.type).toBe("route:error");
  });
});
