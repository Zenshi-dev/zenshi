import { randomUUID } from "node:crypto";
import fs from "node:fs";

// SessionStore opens the first non-empty UTF-8 record as the session header.
// Keep the remainder byte-for-byte, including branch IDs and incomplete tail data.
export function duplicateSessionTranscript(source: string, destination: string, cwd?: string): void {
  const data = fs.readFileSync(source);
  let offset = 0;
  while (offset < data.length) {
    const newline = data.indexOf(0x0a, offset);
    const end = newline === -1 ? data.length : newline;
    const line = data.subarray(offset, end).toString("utf8").trim();
    offset = end + 1;
    if (!line) continue;
    const header = JSON.parse(line) as Record<string, unknown> | null;
    if (header?.kind !== "session_header" || header.schemaVersion !== 1 ||
        typeof header.sessionId !== "string" || !header.sessionId.trim() ||
        typeof header.cwd !== "string" || typeof header.createdAt !== "string" || !header.createdAt.trim()) {
      throw new Error("Cannot duplicate a transcript with an invalid session header.");
    }
    const fork = { ...header, sessionId: `ses_${randomUUID()}`, cwd: cwd ?? header.cwd };
    const file = fs.openSync(destination, "wx", 0o600);
    try {
      fs.writeFileSync(file, `${JSON.stringify(fork)}\n`);
      fs.writeFileSync(file, data.subarray(offset));
      fs.fsyncSync(file);
    } catch (error) {
      fs.closeSync(file);
      fs.rmSync(destination, { force: true });
      throw error;
    }
    fs.closeSync(file);
    return;
  }
  throw new Error("Cannot duplicate a transcript without a session header.");
}
