import path from "node:path";

const fileQueues = new Map<string, Promise<void>>();

function normalizeLockKey(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Serialize file mutations across one or more candidate canonical paths in
 * deterministic sorted key order (deadlock-free) so concurrent `write`/`edit`
 * tool calls never race even when referencing Unicode or `@`-prefixed aliases.
 */
export async function withMultiFileMutationQueue<T>(
  filePaths: readonly string[],
  operation: () => Promise<T>,
): Promise<T> {
  const uniqueKeys = Array.from(new Set(filePaths.map(normalizeLockKey))).sort();
  if (uniqueKeys.length === 0) {
    return await operation();
  }

  const releases: Array<{ readonly key: string; readonly chained: Promise<void>; readonly release: () => void }> = [];
  const waitPromises: Promise<void>[] = [];

  for (const key of uniqueKeys) {
    const previous = fileQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    fileQueues.set(key, chained);
    releases.push({ key, chained, release });
    waitPromises.push(previous);
  }

  await Promise.all(waitPromises);
  try {
    return await operation();
  } finally {
    for (let i = releases.length - 1; i >= 0; i -= 1) {
      const item = releases[i]!;
      item.release();
      if (fileQueues.get(item.key) === item.chained) {
        fileQueues.delete(item.key);
      }
    }
  }
}

/**
 * Serialize file mutations targeting a single canonical path.
 */
export async function withFileMutationQueue<T>(
  filePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  return await withMultiFileMutationQueue([filePath], operation);
}
