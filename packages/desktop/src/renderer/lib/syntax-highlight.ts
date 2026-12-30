/**
 * Line-cached multi-language syntax highlighter backed strictly by
 * `--zenshi-syntax-*` CSS tokens (`design-tokens.css`).
 */

export interface SyntaxToken {
  readonly text: string;
  readonly colorVar?: string;
}

const CODE_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "crate",
  "default",
  "def",
  "delete",
  "do",
  "elif",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "fn",
  "for",
  "from",
  "func",
  "function",
  "go",
  "if",
  "impl",
  "implements",
  "import",
  "in",
  "interface",
  "let",
  "loop",
  "match",
  "mod",
  "mut",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "pub",
  "public",
  "readonly",
  "return",
  "select",
  "self",
  "static",
  "struct",
  "super",
  "switch",
  "this",
  "throw",
  "trait",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "use",
  "var",
  "void",
  "where",
  "while",
  "yield",
]);

const MAX_LINE_TOKEN_CACHE = 4096;
const tokenizedLineCache = new Map<string, readonly SyntaxToken[]>();

export function tokenizeCodeLine(line: string): readonly SyntaxToken[] {
  if (line.length <= 240) {
    const cached = tokenizedLineCache.get(line);
    if (cached) return cached;
  }

  const tokens: SyntaxToken[] = [];
  const tokenRe =
    /(\/\/.*$|\/\*.*?\*\/|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|@[A-Za-z_][A-Za-z0-9_]*|\b0x[0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        text: line.slice(lastIndex, match.index),
        colorVar: "var(--zenshi-syntax-punctuation)",
      });
    }
    const lexeme = match[0];
    if (lexeme.startsWith("//") || lexeme.startsWith("/*") || lexeme.startsWith("#")) {
      tokens.push({ text: lexeme, colorVar: "var(--zenshi-syntax-comment)" });
    } else if (
      lexeme.startsWith('"') ||
      lexeme.startsWith("'") ||
      lexeme.startsWith("`")
    ) {
      tokens.push({ text: lexeme, colorVar: "var(--zenshi-syntax-string)" });
    } else if (lexeme.startsWith("@")) {
      tokens.push({ text: lexeme, colorVar: "var(--zenshi-syntax-attr-name)" });
    } else if (/^\d/.test(lexeme)) {
      tokens.push({ text: lexeme, colorVar: "var(--zenshi-syntax-number)" });
    } else if (CODE_KEYWORDS.has(lexeme)) {
      tokens.push({ text: lexeme, colorVar: "var(--zenshi-syntax-keyword)" });
    } else if (/^[A-Z]/.test(lexeme)) {
      tokens.push({ text: lexeme, colorVar: "var(--zenshi-syntax-class-name)" });
    } else {
      const nextChar = line[match.index + lexeme.length];
      tokens.push({
        text: lexeme,
        colorVar:
          nextChar === "("
            ? "var(--zenshi-syntax-function)"
            : nextChar === ":"
              ? "var(--zenshi-syntax-property)"
              : "var(--zenshi-syntax-default-fg)",
      });
    }
    lastIndex = match.index + lexeme.length;
  }

  if (lastIndex < line.length) {
    tokens.push({
      text: line.slice(lastIndex),
      colorVar: "var(--zenshi-syntax-punctuation)",
    });
  }

  if (line.length <= 240) {
    if (tokenizedLineCache.size >= MAX_LINE_TOKEN_CACHE) {
      tokenizedLineCache.clear();
    }
    tokenizedLineCache.set(line, tokens);
  }
  return tokens;
}

export function inferLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  const ext = lower.includes(".") ? (lower.split(".").pop() ?? "") : "";
  const map: Readonly<Record<string, string>> = {
    ts: "TypeScript",
    tsx: "TSX",
    js: "JavaScript",
    jsx: "JSX",
    mjs: "ESM",
    cjs: "CommonJS",
    json: "JSON",
    md: "Markdown",
    css: "CSS",
    html: "HTML",
    yml: "YAML",
    yaml: "YAML",
    toml: "TOML",
    py: "Python",
    rs: "Rust",
    go: "Go",
    sh: "Shell",
    ps1: "PowerShell",
    sql: "SQL",
  };
  return map[ext] ?? (ext ? ext.toUpperCase() : "Text");
}
