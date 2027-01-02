export type TableAlign = "left" | "center" | "right";

// Consume escapes only in front of a pipe. Elsewhere, preserve paths and inline Markdown.
function splitTableRow(line: string): string[] {
  const text = line.trim();
  const cells: string[] = [];
  let cell = "";
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "|") continue;
    let before = i;
    while (before > start && text[before - 1] === "\\") before -= 1;
    const slashes = i - before;
    cell += text.slice(start, before) + "\\".repeat(Math.floor(slashes / 2));
    start = i + 1;
    if (slashes % 2 === 1) {
      cell += "|";
    } else if (i > 0) {
      cells.push(cell.trim());
      cell = "";
    }
  }
  // A final escaped pipe belongs to the cell, unlike an optional closing border.
  if (cell || start < text.length) cells.push((cell + text.slice(start)).trim());
  return cells;
}

export function parseTableHeader(line: string, separator?: string) {
  if (!line.includes("|") || !separator?.includes("-")) return null;
  const markers = splitTableRow(separator);
  if (!markers.length || !markers.every((marker) => /^:?-+:?$/.test(marker))) return null;
  const headers = splitTableRow(line);
  if (headers.length !== markers.length) return null;
  if (headers.length === 1 && !separator.includes("|") && !line.trimStart().startsWith("|")) return null;
  const alignments = markers.map((marker): TableAlign => {
    if (!marker.endsWith(":")) return "left";
    return marker.startsWith(":") ? "center" : "right";
  });
  return { headers, alignments };
}

export function parseMarkdownTable(lines: readonly string[], index: number) {
  const header = parseTableHeader(lines[index] ?? "", lines[index + 1]);
  if (!header) return null;
  const rows: string[][] = [];
  const width = header.headers.length;
  let next = index + 2;
  while (lines[next]?.includes("|")) {
    const cells = splitTableRow(lines[next]!);
    while (cells.length < width) cells.push("");
    rows.push(cells.slice(0, width));
    next += 1;
  }
  return { ...header, rows, next };
}
