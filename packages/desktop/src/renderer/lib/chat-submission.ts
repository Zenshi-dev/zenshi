import type { Dispatch, SetStateAction } from "react";
import type { ConversationAttachment, SessionDetail, SessionSummary } from "../../shared/contracts.js";
import type { ComposerSubmissionAction, MidTurnMode } from "../components/composer/Composer.js";
import type { ZenshiDesktopClient } from "./client.js";

interface TurnTarget {
  readonly client: Pick<ZenshiDesktopClient, "invoke">;
  readonly setActiveSession: Dispatch<SetStateAction<SessionDetail | null>>;
}

// Transport is shared with history actions. Only a composer submission owns a draft revision.
export async function sendSessionTurn({ client, setActiveSession, sessionId, action, text, attachments }: TurnTarget & {
  readonly sessionId: string;
  readonly action: Exclude<ComposerSubmissionAction, "noop">;
  readonly text: string;
  readonly attachments: readonly ConversationAttachment[];
}): Promise<void> {
  const payload = { sessionId, ...(attachments.length ? { attachments } : {}) };
  if (action === "prompt") {
    await client.invoke("session.prompt", { ...payload, prompt: text });
    return;
  }
  const { queuedTurns } = await client.invoke(action === "steer" ? "session.steer" : "session.followUp", {
    ...payload, instruction: text,
  });
  setActiveSession((prev) => prev?.summary.id === sessionId ? { ...prev, queuedTurns } : prev);
}

export async function retryHistoryMessage(input: TurnTarget & {
  readonly session: SessionDetail;
  readonly assistantMsgId: string;
  readonly midTurnMode: MidTurnMode;
  readonly holdReason: (summary: SessionSummary, text: string) => string | null;
  readonly onForked: (summary: SessionSummary) => void;
}): Promise<void> {
  const { session, client, setActiveSession, holdReason } = input;
  const { id: sessionId } = session.summary;
  const index = session.messages.findIndex((m) => m.id === input.assistantMsgId && m.role === "assistant");
  if (index < 1) return;
  const previous = session.messages.slice(0, index).findLast((m) => m.role === "user");
  if (!previous) return;

  // Snapshot the original turn before the fork can replace the transcript or the user can switch sessions.
  const text = previous.content;
  const attachments = structuredClone(previous.attachments ?? []);
  if (!text.trim() && !attachments.length) return;
  const blocked = holdReason(session.summary, text);
  if (blocked) throw new Error(blocked);
  const forked = await client.invoke("session.fork", { sessionId, entryId: previous.parentId });
  if (forked.summary.id !== sessionId) return;
  setActiveSession((prev) => prev?.summary.id === sessionId ? forked : prev);
  input.onForked(forked.summary);

  const pending = holdReason(forked.summary, text);
  if (pending) throw new Error(pending);
  await sendSessionTurn({
    client, setActiveSession, sessionId, text, attachments,
    action: forked.summary.status === "working" ? input.midTurnMode : "prompt",
  });
}
