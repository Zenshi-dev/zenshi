import type { ResolvedLocale, RouteHopPayload } from "../../shared/contracts.js";

/** Target feedback at the active conversation, never a simulation or background job. */
export function ordinaryReasoningNotice(
  hop: RouteHopPayload,
  activeSessionId: string | null,
  locale: ResolvedLocale,
): { id: string; message: string } | undefined {
  if (
    hop.reason !== "compat_retry:ordinary_reasoning" ||
    !activeSessionId || hop.sessionId !== activeSessionId ||
    hop.reqId.startsWith("sim-") || hop.fromNode !== hop.toNode
  ) return undefined;
  return {
    id: `ordinary-reasoning-${hop.reqId}`,
    message: locale.startsWith("zh")
      ? "当前模型或接口不支持持续推理，本次改用普通推理。"
      : "Persistent reasoning is unsupported here. Using standard reasoning for this request.",
  };
}
