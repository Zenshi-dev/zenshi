import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { forkSwarmSnapshot } from "../../../../bundles/swarm/src/snapshot.js";
import type { SessionSummary } from "../shared/contracts.js";

type Owner = Pick<SessionSummary, "id" | "cwd">;

export function swarmScope(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

function directory(owner: Owner, scope?: string): string {
  const parts = [".zenshi", "swarm", ...(scope ? ["sessions", scope] : [])];
  let dir = owner.cwd;
  for (const part of parts) {
    dir = path.join(dir, part);
    const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error("Swarm state requires a regular directory.");
  }
  return dir;
}

function storedOwner(dir: string): string | undefined {
  try {
    const file = path.join(dir, "members.json");
    if (!fs.lstatSync(file).isFile()) return;
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof value?.sessionId === "string" && value.sessionId) return value.sessionId;
  } catch { /* No verified roster. */ }
  return;
}

// Older swarms used the engine's journal ID. Read only the first record, never the conversation body.
function journalOwner(file: string, cwd: string): string | undefined {
  let fd: number | undefined;
  try {
    if (!fs.lstatSync(file).isFile()) return;
    fd = fs.openSync(file, "r");
    const buffer = Buffer.alloc(64 * 1024);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const first = buffer.toString("utf8", 0, length).trimStart().split("\n", 1)[0];
    const header = JSON.parse(first ?? "");
    if (header?.kind === "session_header" && !header.parentSessionId && typeof header.sessionId === "string" &&
        header.sessionId && typeof header.cwd === "string" && !path.relative(header.cwd, cwd)) return header.sessionId;
  } catch { /* A missing or unreadable journal does not establish ownership. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return;
}

export interface StoredSwarm {
  readonly dir: string;
  readonly owner: string;
  readonly scope?: string;
}

export function locateSwarm(owner: Owner, file: string, remoteId?: string): StoredSwarm | undefined {
  const scope = swarmScope(owner.id);
  const dir = directory(owner, scope);
  if (fs.existsSync(dir)) {
    if (storedOwner(dir) !== owner.id) throw new Error("Could not verify the saved swarm owner.");
    return { dir, owner: owner.id, scope };
  }
  const root = directory(owner);
  if (!fs.existsSync(root)) return;
  const previous = remoteId ?? journalOwner(file, owner.cwd);
  if (previous && previous !== owner.id) {
    const oldScope = swarmScope(previous);
    const old = directory(owner, oldScope);
    if (storedOwner(old) === previous) return { dir: old, owner: previous, scope: oldScope };
  }
  const legacy = storedOwner(root);
  if (legacy && (legacy === owner.id || legacy === previous)) return { dir: root, owner: legacy };
  return;
}

export async function copyConversationSwarm(source: StoredSwarm, target: Owner): Promise<void> {
  const copied = await forkSwarmSnapshot({
    sourceDir: source.dir, sourceSessionId: source.owner,
    targetDir: directory(target, swarmScope(target.id)), targetSessionId: target.id, targetCwd: target.cwd,
  });
  if (!copied) throw new Error("The source swarm changed. Try duplicating the conversation again.");
}
