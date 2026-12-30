import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";

const pathQueues = new Map<string, Promise<void>>();

function normalizeQueueKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Serialize asynchronous mutations targeting the same canonical file path.
 */
export async function withPathQueue<T>(
  filePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = normalizeQueueKey(filePath);
  const previous = pathQueues.get(key) ?? Promise.resolve();

  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });

  const chained = previous.then(() => current);
  pathQueues.set(key, chained);

  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (pathQueues.get(key) === chained) {
      pathQueues.delete(key);
    }
  }
}

/**
 * Atomically write UTF-8 content via temporary sibling file and rename,
 * falling back cleanly on Windows handle contention.
 */
export async function atomicWriteUtf8(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });

  const suffix = crypto.randomBytes(6).toString("hex");
  const tempPath = path.join(dir, `.zenshi-sched-${process.pid}-${suffix}.tmp`);
  try {
    await fsp.writeFile(tempPath, content, "utf8");
    try {
      await fsp.rename(tempPath, filePath);
    } catch {
      await fsp.writeFile(filePath, content, "utf8");
      await fsp.unlink(tempPath).catch(() => undefined);
    }
  } catch (err) {
    await fsp.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}
