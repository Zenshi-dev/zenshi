import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Interactive workflow engine for `/memory` and `/learn`:
 * enforces an explicit user-confirmation diff gate before persisting any
 * cross-session memory entry or repository rule (zero silent mutation).
 */

export type MemoryTargetKind = "project-rule" | "session-memory" | "user-memory";
export type MemoryProposalAction = "add" | "update" | "remove";
export type MemoryProposalStatus = "pending" | "confirmed" | "rejected" | "committed";

export interface MemoryEntryRecord {
  readonly id: string;
  readonly key: string;
  readonly content: string;
  readonly summary: string;
  readonly provenance: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt?: string;
}

export interface MemoryProposalInput {
  readonly targetKind: MemoryTargetKind;
  readonly targetPath: string;
  readonly action: MemoryProposalAction;
  readonly key: string;
  readonly summary: string;
  readonly provenance: string;
  readonly proposedContent: string;
  readonly expiresAt?: string;
}

export interface MemoryProposal {
  readonly id: string;
  readonly targetKind: MemoryTargetKind;
  readonly targetPath: string;
  readonly action: MemoryProposalAction;
  readonly key: string;
  readonly summary: string;
  readonly provenance: string;
  readonly beforeContent: string;
  readonly afterContent: string;
  readonly diffPreview: string;
  readonly status: MemoryProposalStatus;
  readonly createdAt: string;
  readonly expiresAt?: string;
  readonly rejectionReason?: string;
}

export interface UserConfirmationToken {
  readonly proposalId: string;
  readonly confirmedBy: "user";
  readonly confirmedAt: string;
  /** SHA-256 fingerprint of the exact `afterContent` reviewed by the user. */
  readonly contentHash: string;
}

export interface MemoryCommitResult {
  readonly proposalId: string;
  readonly targetPath: string;
  readonly targetKind: MemoryTargetKind;
  readonly bytesWritten: number;
  readonly committedAt: string;
}

export class MemoryConfirmationError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "MemoryConfirmationError";
    this.code = code;
  }
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Produce a readable deterministic unified diff preview between `before` and
 * `after` contents for user review in the confirmation gate.
 */
export function buildUnifiedDiffPreview(
  targetPath: string,
  beforeContent: string,
  afterContent: string,
): string {
  const beforeLines = beforeContent.length === 0 ? [] : beforeContent.replace(/\r\n/g, "\n").split("\n");
  const afterLines = afterContent.length === 0 ? [] : afterContent.replace(/\r\n/g, "\n").split("\n");

  const header = [
    `--- a/${targetPath}`,
    `+++ b/${targetPath}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
  ];

  // Find shared prefix and suffix to keep diffs concise and readable.
  let prefixLen = 0;
  while (
    prefixLen < beforeLines.length &&
    prefixLen < afterLines.length &&
    beforeLines[prefixLen] === afterLines[prefixLen]
  ) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < beforeLines.length - prefixLen &&
    suffixLen < afterLines.length - prefixLen &&
    beforeLines[beforeLines.length - 1 - suffixLen] ===
      afterLines[afterLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const body: string[] = [];
  for (let i = 0; i < prefixLen; i += 1) {
    body.push(` ${beforeLines[i] ?? ""}`);
  }
  for (let i = prefixLen; i < beforeLines.length - suffixLen; i += 1) {
    body.push(`-${beforeLines[i] ?? ""}`);
  }
  for (let i = prefixLen; i < afterLines.length - suffixLen; i += 1) {
    body.push(`+${afterLines[i] ?? ""}`);
  }
  for (let i = beforeLines.length - suffixLen; i < beforeLines.length; i += 1) {
    body.push(` ${beforeLines[i] ?? ""}`);
  }

  return [...header, ...body].join("\n");
}

function atomicWriteFile(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tempPath, content, "utf8");
  fs.renameSync(tempPath, filePath);
}

function readExistingText(filePath: string): string {
  if (!fs.existsSync(filePath)) return "";
  return fs.readFileSync(filePath, "utf8");
}

function applyJsonMemoryMutation(
  existingJsonText: string,
  input: MemoryProposalInput,
  nowIso: string,
): string {
  let records: MemoryEntryRecord[] = [];
  if (existingJsonText.trim().length > 0) {
    const parsed = JSON.parse(existingJsonText) as unknown;
    if (Array.isArray(parsed)) {
      records = parsed as MemoryEntryRecord[];
    }
  }

  const idx = records.findIndex((r) => r.key === input.key);
  if (input.action === "remove") {
    if (idx !== -1) {
      records.splice(idx, 1);
    }
  } else {
    const existing = idx !== -1 ? records[idx] : undefined;
    const updated: MemoryEntryRecord = {
      id: existing?.id ?? `mem_${crypto.randomBytes(6).toString("hex")}`,
      key: input.key,
      content: input.proposedContent,
      summary: input.summary,
      provenance: input.provenance,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    };
    if (idx !== -1) {
      records[idx] = updated;
    } else {
      records.push(updated);
    }
  }

  return `${JSON.stringify(records, null, 2)}\n`;
}

function applyRuleMarkdownMutation(
  existingText: string,
  input: MemoryProposalInput,
): string {
  const normalizedExisting = existingText.replace(/\r\n/g, "\n");
  const markerStart = `<!-- zenshi:rule:${input.key}:start -->`;
  const markerEnd = `<!-- zenshi:rule:${input.key}:end -->`;

  const block = [
    markerStart,
    `### ${input.summary}`,
    `<!-- provenance: ${input.provenance} -->`,
    input.proposedContent.trim(),
    markerEnd,
  ].join("\n");

  const startIdx = normalizedExisting.indexOf(markerStart);
  const endIdx = normalizedExisting.indexOf(markerEnd);

  if (input.action === "remove") {
    if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
      const before = normalizedExisting.slice(0, startIdx).trimEnd();
      const after = normalizedExisting.slice(endIdx + markerEnd.length).trimStart();
      return [before, after].filter((s) => s.length > 0).join("\n\n") + "\n";
    }
    return normalizedExisting;
  }

  if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
    const before = normalizedExisting.slice(0, startIdx);
    const after = normalizedExisting.slice(endIdx + markerEnd.length);
    return `${before}${block}${after}`;
  }

  const trimmed = normalizedExisting.trimEnd();
  return trimmed.length === 0 ? `${block}\n` : `${trimmed}\n\n${block}\n`;
}

/**
 * Filter out expired cross-session memory records relative to `now`.
 */
export function filterActiveMemories(
  records: readonly MemoryEntryRecord[],
  now = new Date(),
): readonly MemoryEntryRecord[] {
  const nowMs = now.getTime();
  return records.filter((rec) => {
    if (!rec.expiresAt) return true;
    const expMs = Date.parse(rec.expiresAt);
    return Number.isNaN(expMs) || expMs > nowMs;
  });
}

/**
 * Memory & Learning curation gate enforcing explicit user diff review before
 * any cross-session memory or repository rule is persisted to disk.
 */
export class MemoryCurationGate {
  private readonly proposals = new Map<string, MemoryProposal>();
  private readonly confirmationTokens = new Map<string, UserConfirmationToken>();

  public listProposals(): readonly MemoryProposal[] {
    return Array.from(this.proposals.values());
  }

  public getProposal(proposalId: string): MemoryProposal | undefined {
    return this.proposals.get(proposalId);
  }

  /**
   * Stage a proposed rule or memory mutation and compute its diff preview.
   * Performs ZERO disk writes.
   */
  public propose(input: MemoryProposalInput): MemoryProposal {
    if (!input.key.trim() || !input.summary.trim() || !input.targetPath.trim()) {
      throw new MemoryConfirmationError(
        "INVALID_PROPOSAL",
        "Memory proposal requires non-empty key, summary, and targetPath.",
      );
    }

    const nowIso = new Date().toISOString();
    const resolvedTarget = path.resolve(input.targetPath);
    const beforeContent = readExistingText(resolvedTarget);
    const afterContent =
      input.targetKind === "project-rule"
        ? applyRuleMarkdownMutation(beforeContent, input)
        : applyJsonMemoryMutation(beforeContent, input, nowIso);

    const id = `prop_${crypto.randomBytes(6).toString("hex")}`;
    const diffPreview = buildUnifiedDiffPreview(
      path.basename(resolvedTarget),
      beforeContent,
      afterContent,
    );

    const proposal: MemoryProposal = {
      id,
      targetKind: input.targetKind,
      targetPath: resolvedTarget,
      action: input.action,
      key: input.key.trim(),
      summary: input.summary.trim(),
      provenance: input.provenance.trim(),
      beforeContent,
      afterContent,
      diffPreview,
      status: "pending",
      createdAt: nowIso,
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    };

    this.proposals.set(id, proposal);
    return proposal;
  }

  /**
   * Explicit user confirmation step. Optionally accepts user-edited content and
   * returns a content-bound {@link UserConfirmationToken} required by `commit()`.
   */
  public confirm(
    proposalId: string,
    options: { readonly confirmedBy: "user"; readonly editedAfterContent?: string },
  ): UserConfirmationToken {
    const existing = this.proposals.get(proposalId);
    if (!existing) {
      throw new MemoryConfirmationError("PROPOSAL_NOT_FOUND", `Unknown proposal '${proposalId}'.`);
    }
    if (existing.status !== "pending") {
      throw new MemoryConfirmationError(
        "INVALID_PROPOSAL_STATE",
        `Cannot confirm proposal '${proposalId}' in state '${existing.status}'.`,
      );
    }
    if (options.confirmedBy !== "user") {
      throw new MemoryConfirmationError(
        "USER_CONFIRMATION_REQUIRED",
        "Only explicit user confirmation can approve memory persistence.",
      );
    }

    const finalAfter = options.editedAfterContent ?? existing.afterContent;
    const updated: MemoryProposal = {
      ...existing,
      afterContent: finalAfter,
      diffPreview: buildUnifiedDiffPreview(
        path.basename(existing.targetPath),
        existing.beforeContent,
        finalAfter,
      ),
      status: "confirmed",
    };
    this.proposals.set(proposalId, updated);

    const token: UserConfirmationToken = {
      proposalId,
      confirmedBy: "user",
      confirmedAt: new Date().toISOString(),
      contentHash: sha256Hex(finalAfter),
    };
    this.confirmationTokens.set(proposalId, token);
    return token;
  }

  /**
   * Reject a staged proposal so it can never be committed to disk.
   */
  public reject(proposalId: string, reason = "Rejected by user"): MemoryProposal {
    const existing = this.proposals.get(proposalId);
    if (!existing) {
      throw new MemoryConfirmationError("PROPOSAL_NOT_FOUND", `Unknown proposal '${proposalId}'.`);
    }
    if (existing.status === "committed") {
      throw new MemoryConfirmationError(
        "ALREADY_COMMITTED",
        `Proposal '${proposalId}' has already been committed.`,
      );
    }

    const rejected: MemoryProposal = {
      ...existing,
      status: "rejected",
      rejectionReason: reason,
    };
    this.proposals.set(proposalId, rejected);
    this.confirmationTokens.delete(proposalId);
    return rejected;
  }

  /**
   * Persist a confirmed proposal atomically to disk.
   * Refuses any commit lacking a valid, content-matched {@link UserConfirmationToken}.
   */
  public commit(proposalId: string, token: UserConfirmationToken | undefined): MemoryCommitResult {
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new MemoryConfirmationError("PROPOSAL_NOT_FOUND", `Unknown proposal '${proposalId}'.`);
    }
    if (proposal.status === "rejected") {
      throw new MemoryConfirmationError(
        "PROPOSAL_REJECTED",
        `Cannot commit rejected proposal '${proposalId}'.`,
      );
    }
    if (proposal.status === "committed") {
      throw new MemoryConfirmationError(
        "ALREADY_COMMITTED",
        `Proposal '${proposalId}' was already committed.`,
      );
    }
    if (proposal.status !== "confirmed" || !token) {
      throw new MemoryConfirmationError(
        "CONFIRMATION_REQUIRED",
        `Refusing silent write for proposal '${proposalId}': explicit user confirmation token is required.`,
      );
    }

    const expectedToken = this.confirmationTokens.get(proposalId);
    const currentHash = sha256Hex(proposal.afterContent);
    if (
      !expectedToken ||
      token.proposalId !== proposalId ||
      token.confirmedBy !== "user" ||
      token.contentHash !== expectedToken.contentHash ||
      token.contentHash !== currentHash
    ) {
      throw new MemoryConfirmationError(
        "INVALID_CONFIRMATION_TOKEN",
        `Confirmation token mismatch for proposal '${proposalId}'.`,
      );
    }

    atomicWriteFile(proposal.targetPath, proposal.afterContent);

    const committedAt = new Date().toISOString();
    this.proposals.set(proposalId, { ...proposal, status: "committed" });
    this.confirmationTokens.delete(proposalId);

    return {
      proposalId,
      targetPath: proposal.targetPath,
      targetKind: proposal.targetKind,
      bytesWritten: Buffer.byteLength(proposal.afterContent, "utf8"),
      committedAt,
    };
  }
}
