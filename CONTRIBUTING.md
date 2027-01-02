# Contributing to Zenshi

Thank you for contributing to Zenshi. Every change in this repository is held to strict determinism, token-budget, licensing, and UI craft standards.

---

## Prerequisites

- **Node.js:** `>= 22.12.0` (Node 24 LTS recommended)
- **pnpm:** `>= 9.0.0`
- **Git:** `>= 2.40`

---

## Local Development Setup

### POSIX (Linux / macOS / Git Bash)

```bash
pnpm install
pnpm build
pnpm test
pnpm check:all
pnpm check:licenses
```

### Windows PowerShell 5.1

Windows PowerShell 5.1 does not support `&&` or `||` command chaining and resolves pnpm via `pnpm.cmd`. Use `;` and check `$LASTEXITCODE`:

```powershell
pnpm.cmd install; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm.cmd build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm.cmd check:all; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm.cmd check:licenses
```

### Targeted Package Iteration

Typecheck or test a single package or bundle quickly:

```bash
node scripts/run-workspace-tsc.mjs --mode typecheck --pkg packages/core
pnpm exec vitest run packages/core
```

```powershell
node scripts/run-workspace-tsc.mjs --mode typecheck --pkg bundles/ui-playwright-audit
pnpm.cmd exec vitest run bundles/ui-playwright-audit
```

---

## Mandatory Pull Request Gates

Every PR must pass all of the following checks with zero errors before merging:

1. **Workspace Full Check (`pnpm check:all`)**
   - `node scripts/check-brand-hygiene.mjs` — verifies `Apache-2.0` license, author attribution, and repository hygiene across all tracked text files and `package.json` manifests.
   - `node scripts/check-token-budget.mjs` — proves `@zenshi/core` exports strictly 4 core primitive tools (`read`, `write`, `edit`, `bash`), stays below the `< 1,000` base prompt token ceiling, and produces byte-identical stable prefixes across repeated calls.
   - `node scripts/run-workspace-tsc.mjs --mode typecheck` — runs composite TypeScript builds and `--noEmit` verification across every package and bundle.
   - `vitest run` — runs the entire workspace unit and integration test suite.
2. **Apache-2.0 Dependency License Gate (`pnpm check:licenses`)**
   - Runs `node scripts/check-licenses.mjs` across all installed dependencies in `node_modules`.
   - Any strong copyleft, source-available, or non-commercial dependency (`GPL`, `AGPL`, `SSPL`, `BUSL`, `EUPL`, `CPL`, `CC-BY-NC`, `UNLICENSED`) fails the build with exit code `1`.
   - Whenever dependencies are added, removed, or upgraded, regenerate `THIRD-PARTY-NOTICES.md`:
     ```bash
     node scripts/check-licenses.mjs --write-notices
     ```
3. **UI Craft Static Linter (required for any renderer/UI change)**
   - Run the 20-rule anti-slop linter and verify `0 BLOCK` (and `0 WARN` in `packages/desktop/src/renderer`):
     ```bash
     node bundles/ui-slop-linter/dist/cli.js packages/desktop/src/renderer
     ```
   - For major layout or visual changes, optionally run the 3-viewport (`320`, `768`, `1440`) runtime audit from `@zenshi/bundle-ui-playwright-audit`. Playwright is an optional peer dependency (`pnpm add -D playwright`) and must never become a required root dependency.
4. **Desktop Bundle Verification (required for desktop changes)**
   - `pnpm --filter @zenshi/desktop build:electron` must succeed cleanly.

---

## Coding Standards & Architectural Rules

### TypeScript Strictness

- Every package extends `tsconfig.base.json` with `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, and `isolatedModules: true`.
- **Zero `any` in public declarations:** Exported `dist/**/*.d.ts` files must never leak `any` types. Prefer `unknown`, narrow discriminated unions, and `readonly` interfaces.
- Use explicit `.js` extensions on relative ESM imports (`import { foo } from "./foo.js"`).

### Package & ABI Boundaries

- **Keep `@zenshi/core` minimal:** Do not add tools beyond the 4 core primitives (`read`, `write`, `edit`, `bash`) or inflate the base system prompt beyond the `< 1,000` token budget. Optional capabilities belong in `bundles/*`, `skills/*`, or plugins.
- **Respect the Frozen Plugin ABI:** Plugins and extensions may import **only** `@zenshi/plugin-sdk`. Never couple plugins directly to `@zenshi/core`, `@zenshi/ai`, `@zenshi/session`, `@zenshi/cli`, `@zenshi/desktop`, or `@zenshi/plugin-host`.
- **Zero-dependency core discipline:** Avoid adding runtime dependencies when Node 22+ built-ins (`node:crypto`, `node:fs`, `node:http`, `node:child_process`) cleanly solve the problem.

### Testing Requirements

- Write deterministic unit tests in `<package>/test/**/*.test.ts` that run offline without live network calls or external API keys.
- Clean up temporary directories in `afterEach` hooks.
- When fixing a bug, include a regression test that fails without the fix and passes with it.

### Licensing & Attribution

- All contributions are licensed under the [Apache License, Version 2.0](./LICENSE).
- New workspace `package.json` manifests must declare `"license": "Apache-2.0"` and `"author": "koko <kokozenshii0308@gmail.com>"`.
- Never copy code or assets from incompatible licenses.
