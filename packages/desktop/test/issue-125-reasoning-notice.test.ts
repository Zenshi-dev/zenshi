import { describe, expect, it } from "vitest";
import { ordinaryReasoningNotice } from "../src/renderer/lib/reasoning-notice.js";

const hop = {
  reqId: "req-1", sessionId: "active", reason: "compat_retry:ordinary_reasoning",
  fromNode: "endpoint", toNode: "endpoint", timestamp: 0,
};

describe("#125 ordinary reasoning notice", () => {
  it("uses the same toast ID per request and a localized message", () => {
    const zh = ordinaryReasoningNotice(hop, "active", "zh-CN");
    const en = ordinaryReasoningNotice(hop, "active", "en-US");
    expect(zh?.message).toContain("本次改用普通推理");
    expect(en?.message).toContain("standard reasoning for this request");
    expect(en?.id).toBe(zh?.id);
    expect(ordinaryReasoningNotice({ ...hop, reqId: "req-2" }, "active", "en-US")?.id).not.toBe(en?.id);
  });

  it("ignores other conversations, simulations, model changes and working persistent transitions", () => {
    for (const other of [
      { sessionId: "background" }, { sessionId: undefined }, { reqId: "sim-1" }, { toNode: "other" },
      { reason: "compat_retry:omit_background" }, { reason: "compat_retry:client_clock_persistent" },
    ]) {
      expect(ordinaryReasoningNotice({ ...hop, ...other }, "active", "en-US")).toBeUndefined();
    }
  });
});
