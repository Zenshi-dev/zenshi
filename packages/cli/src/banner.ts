/**
 * Canonical 16x16 pixel emblem matrix for the Zenshi CLI banner:
 * radial 9-petal Zenshi starflower hair ornament on obsidian tile.
 * Legend:
 *  '.' = transparent
 *  'H' = crisp snow-white petal ink (#F4F6FA)
 *  'C' = soft silver petal contour (#B9C2D0)
 *  'D' = slate squircle hairline border (#2E323C)
 *  'E' = deep obsidian tile (#0D0E12)
 *  'S' = bright starflower tip highlight (#FFFFFF)
 */
export const ZENSHI_PIXEL_GRID: readonly string[] = Object.freeze([
  "..DDDDDDDDDDDD..",
  ".DEEEEEEEEEEEED.",
  ".DE....SH....ED.",
  ".DE..H.HH..S.ED.",
  ".DE..HH..HH..ED.",
  ".DE...H..H...ED.",
  ".DE.HH....HHSED.",
  ".DE..CEEEEC..ED.",
  ".DESHH....HH.ED.",
  ".DE...H..H...ED.",
  ".DE..HH..HH..ED.",
  ".DE.S..HH.H..ED.",
  ".DE....HS....ED.",
  ".DEEEEEEEEEEEED.",
  "..DDDDDDDDDDDD..",
  "................",
]);

/**
 * Palette constants matching Zenshi's monochrome ink & starflower brand identity.
 */
export const ZENSHI_PALETTE = Object.freeze({
  highlight: { hex: "#F4F6FA", r: 244, g: 246, b: 250 },
  body: { hex: "#D6DCE8", r: 214, g: 220, b: 232 },
  shade: { hex: "#2E323C", r: 46, g: 50, b: 60 },
  eye: { hex: "#0D0E12", r: 13, g: 14, b: 18 },
  sparkle: { hex: "#FFFFFF", r: 255, g: 255, b: 255 },
} as const);

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function cellColor(ch: string): Rgb | null {
  switch (ch) {
    case "H":
      return ZENSHI_PALETTE.highlight;
    case "C":
      return ZENSHI_PALETTE.body;
    case "D":
      return ZENSHI_PALETTE.shade;
    case "E":
      return ZENSHI_PALETTE.eye;
    case "S":
      return ZENSHI_PALETTE.sparkle;
    default:
      return null;
  }
}

function fg(c: Rgb): string {
  return `\x1b[38;2;${c.r};${c.g};${c.b}m`;
}

function bg(c: Rgb): string {
  return `\x1b[48;2;${c.r};${c.g};${c.b}m`;
}

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";

/**
 * Render the 16x16 Zenshi sprite into 8 compact half-block terminal rows (ANSI)
 * or 8 clean ASCII lines when color is disabled.
 */
export function renderZenshiSprite(useColor = true): string[] {
  const rows: string[] = [];
  for (let y = 0; y < ZENSHI_PIXEL_GRID.length; y += 2) {
    const topRow = ZENSHI_PIXEL_GRID[y] ?? "................";
    const botRow = ZENSHI_PIXEL_GRID[y + 1] ?? "................";
    let line = "";

    for (let x = 0; x < 16; x += 1) {
      const top = cellColor(topRow[x] ?? ".");
      const bot = cellColor(botRow[x] ?? ".");

      if (!useColor) {
        if (top && bot) line += "#";
        else if (top) line += "^";
        else if (bot) line += "_";
        else line += " ";
        continue;
      }

      if (top && bot) {
        if (top.r === bot.r && top.g === bot.g && top.b === bot.b) {
          line += `${fg(top)}█`;
        } else {
          line += `${fg(top)}${bg(bot)}▀${RESET}`;
        }
      } else if (top) {
        line += `${fg(top)}▀${RESET}`;
      } else if (bot) {
        line += `${fg(bot)}▄${RESET}`;
      } else {
        line += " ";
      }
    }
    rows.push(useColor ? `${line}${RESET}` : line);
  }
  return rows;
}

export interface BannerOptions {
  readonly version?: string;
  readonly model?: string;
  readonly cwd?: string;
  readonly sessionId?: string;
  readonly color?: boolean;
}

/**
 * Render the Zenshi startup banner pairing the 16x16 Zenshi pixel sprite with
 * concise session metadata.
 */
export function renderZenshiBanner(options: BannerOptions = {}): string {
  const useColor = options.color ?? (process.stdout.isTTY && !process.env["NO_COLOR"]);
  const sprite = renderZenshiSprite(useColor);
  const version = options.version ?? "0.1.0";
  const model = options.model ?? "default";
  const cwd = options.cwd ?? process.cwd();
  const sessionId = options.sessionId ?? "new";

  const title = useColor
    ? `${BOLD}${fg(ZENSHI_PALETTE.body)}ZENSHI${RESET} ${DIM}v${version}${RESET}`
    : `ZENSHI v${version}`;
  const infoLines = [
    "",
    title,
    useColor ? `${DIM}model:${RESET}   ${model}` : `model:   ${model}`,
    useColor ? `${DIM}cwd:${RESET}     ${cwd}` : `cwd:     ${cwd}`,
    useColor ? `${DIM}session:${RESET} ${sessionId}` : `session: ${sessionId}`,
    useColor
      ? `${DIM}cmds:${RESET}    /tree  /fork  /compact  /model  /exit`
      : `cmds:    /tree  /fork  /compact  /model  /exit`,
    "",
    "",
  ];

  const combined = sprite.map((row, i) => ` ${row}   ${infoLines[i] ?? ""}`.trimEnd());
  return combined.join("\n");
}
