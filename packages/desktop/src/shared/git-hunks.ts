/** Preserve Git's quoted filenames, context whitespace and no-newline markers. */
export function gitHunkPatches(diff: string): string[] {
  const [header, ...hunks] = diff.split(/\n(?=@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/);
  if (!header || !hunks.length) return [];
  const lines = header.split("\n");
  const [from, to] = lines.slice(-2);
  if (!lines[0]?.startsWith("diff --git ") || !from?.startsWith("--- ") || !to?.startsWith("+++ ")) {
    return [];
  }
  // A line revert must not also undo a mode change or other file metadata.
  const prefix = `${lines[0]}\n${from}\n${to}\n`;
  return hunks.map((hunk) => prefix + hunk + (hunk.endsWith("\n") ? "" : "\n"));
}
