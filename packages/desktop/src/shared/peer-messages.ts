import type { ExecutionPolicyMode, ThreadStatus } from "./contracts.js";

export type PeerPolicy = "ask" | "accept" | "refuse";
export type PeerKind = "message" | "task" | "reply";
export type PeerStatus = "held" | "queued" | "sending" | "delivered" | "processing" | "completed" | "failed" | "unconfirmed" | "cancelled" | "declined" | "expired";

export interface PeerMessage {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly fromTitle: string;
  readonly toTitle: string;
  readonly kind: PeerKind;
  readonly text: string;
  readonly replyTo?: string;
  readonly status: PeerStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly readAt?: number;
  readonly reason?: string;
}

export interface PeerContact {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly cwd: string;
  readonly status: ThreadStatus;
  readonly permission: ExecutionPolicyMode;
  readonly online: boolean;
}

export interface PeerSnapshot {
  readonly sessionId: string;
  readonly contacts: readonly PeerContact[];
  readonly messages: readonly PeerMessage[];
  readonly policy: PeerPolicy;
  readonly trusted: readonly string[];
  readonly blocked: readonly string[];
  readonly paused: boolean;
  readonly pendingBySession: Readonly<Record<string, number>>;
}

export type PeerCommand = { readonly sessionId: string } & (
  | { readonly action: "list" }
  | { readonly action: "send"; readonly to: string; readonly message: string; readonly requestId: string; readonly kind?: PeerKind; readonly replyTo?: string }
  | { readonly action: "accept" | "decline" | "cancel" | "read"; readonly id: string }
  | { readonly action: "policy"; readonly policy: PeerPolicy }
  | { readonly action: "trust" | "block" | "reset"; readonly peerId: string }
  | { readonly action: "pause" | "resume" }
);
