import { SessionStore } from "../../../session/src/store.js";
import type { BranchInfo } from "../../../session/src/tree.js";
import type { ChatMessageItem, SessionDetail } from "../shared/contracts.js";

type ForkTarget = { entryId: string | null } | { beforeId: string | null; replyId: string };
export interface ForkResult {
  readonly leafId: string | null;
  readonly branches: readonly Pick<BranchInfo, "leafId" | "label" | "messageCount" | "updatedAt">[];
}

export function forkTarget(
  messages: readonly ChatMessageItem[], leaves: ReadonlyMap<string, string | null> | undefined, id: string | null,
): { target: ForkTarget; projected: ChatMessageItem[] } {
  if (id === null) return { target: { entryId: null }, projected: [] };
  const index = messages.findIndex((message) => message.id === id);
  if (index < 0) throw new Error(`Cannot fork at unknown message "${id}".`);
  const projected = messages.slice(0, index + 1);
  const direct = leaves?.get(id);
  if (direct) return { target: { entryId: direct }, projected };

  // Older snapshots only stored completed reply IDs. Bound the prompt by its
  // immediate neighbours so identical text on another branch cannot match.
  const prompt = messages[index]!;
  const previous = messages[index - 1];
  const reply = messages[index + 1];
  const beforeId = previous ? leaves?.get(previous.id) : null;
  const replyId = reply && leaves?.get(reply.id);
  if (prompt.role === "user" && prompt.parentId === (previous?.id ?? null) &&
      reply?.role === "assistant" && reply.parentId === id && replyId && (!previous || beforeId)) {
    return { target: { beforeId: beforeId ?? null, replyId }, projected };
  }
  throw new Error("Cannot identify this message in the conversation journal.");
}

/** Old desktop forks saved a projected snapshot but never committed the cursor.
 * Only repair those explicit selections, never infer a rewind from a short history. */
export async function legacyForkSelection(
  file: string,
  record: Pick<SessionDetail, "messages" | "branches"> & {
    activeRunToken?: string;
    remoteLeafByMsgId?: ReadonlyMap<string, string | null>;
  },
): Promise<{ id: string | null; entryId: string | null } | undefined> {
  // session.prompt installs two pending bubbles before opening a cold sidecar.
  const { messages, branches, activeRunToken, remoteLeafByMsgId: leaves } = record;
  const length = messages.length - (activeRunToken && messages.at(-1)?.id === activeRunToken ? 2 : 0);
  const selected = messages[length - 1];
  if (!branches.some((b) => b.leafId === (selected?.id ?? "root") && b.messageCount === length &&
      /^branch-\d+$/.test(b.branchId) && /^fork-\d+$/.test(b.label ?? ""))) return;

  const store = await SessionStore.open(file, { readOnly: true });
  try {
    const branch = store.getBranch().filter((entry) => entry.kind === "message");
    let entryId = selected ? leaves?.get(selected.id) : null;
    if (selected && !entryId) {
      // The old projection dropped the reply bubble, but kept its engine ID in the map.
      const previous = messages[length - 2];
      const before = previous ? leaves?.get(previous.id) : null;
      const index = before ? branch.findIndex((entry) => entry.id === before) : -1;
      const prompt = branch[index + 1];
      const reply = branch[index + 2];
      if (selected.role !== "user" || (previous && index < 0) || prompt?.role !== "user" ||
          reply?.role !== "assistant" || !leaves || ![...leaves.values()].includes(reply.id) ||
          !prompt.content.some((part) => part.type === "text" && part.text === selected.content)) {
        throw new Error("Cannot identify the saved fork in the conversation journal.");
      }
      entryId = prompt.id;
    }
    if (entryId === undefined || (branch.at(-1)?.id ?? null) === entryId) return;
    return { id: selected?.id ?? null, entryId };
  } finally {
    await store.close();
  }
}

/** Select directly only while the sidecar has no live writer for this journal. */
export async function forkOffline(file: string, target: ForkTarget, stillOffline: () => boolean): Promise<ForkResult> {
  const store = await SessionStore.open(file, { repairCorruptTail: false });
  try {
    if (!stillOffline()) throw new Error("The conversation engine restarted. Try forking again.");
    const entryId = "entryId" in target ? target.entryId
      : store.getSessionTree().resolveUserEntry(target.beforeId, target.replyId);
    return { leafId: store.forkAt(entryId), branches: store.listBranches() };
  } finally {
    await store.close();
  }
}
