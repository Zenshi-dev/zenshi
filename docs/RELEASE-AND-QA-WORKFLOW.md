# Enterprise Release, Hot-Sidecar & QA Delivery Workflow

In a mature engineering team, rebuilding a 150 MB native desktop installer and asking QA testers to manually uninstall and reinstall an EXE on every bug fix does not scale. Zenshi solves this at the architecture level with a **4-Layer Delivery Pipeline** that separates rapid agent/router fixes from infrequent native Electron shell releases.

---

## 4-Layer Delivery Architecture

```mermaid
flowchart LR
    L1["Layer 1: Local HMR & CI Gates (electron-vite dev + check:all + check:licenses + ui-slop-linter)"] --> L2["Layer 2: Unpacked Portable QA Build (pnpm --filter @zenshi/desktop pack:dir)"]
    L2 --> L3["Layer 3: Atomic Hot-Sidecar Runtime Delta (~1-2 MB SHA-256 + Ed25519 + Auto-Rollback)"]
    L3 --> L4["Layer 4: Multi-Channel Differential Auto-Update (canary / beta / stable + .blockmap + SHA-512)"]
```

---

## Layer 1: Rapid Local Iteration & Automated Quality Gates

Engineers iterate against live Hot Module Replacement (`electron-vite dev`) and fast workspace tests before any binary is packaged:

- **Full CI Gate (`.github/workflows/ci.yml`):** Runs on every push and pull request:
  - `pnpm check:all` (brand hygiene, `< 1K` token budget, strict TypeScript build/typecheck, all Vitest suites)
  - `node scripts/check-licenses.mjs` (Apache-2.0 dependency compliance)
  - `node bundles/ui-slop-linter/dist/cli.js packages/desktop/src/renderer` (`0 BLOCK, 0 WARN`)
  - `pnpm --filter @zenshi/desktop build:electron`
- **Optional Runtime Visual Audit:** For responsive layout changes, run `@zenshi/bundle-ui-playwright-audit` across `320×720`, `768×1024`, and `1440×900` viewports and export a Blind Two-Pass Critique package.

---

## Layer 2: Unpacked Portable QA Builds

When QA needs a fresh native Electron binary for exploratory testing without running a full installer wizard:

```powershell
pnpm.cmd --filter @zenshi/desktop pack:dir
```

Configured in `packages/desktop/electron-builder.yml` (`appId: dev.zenshi.desktop`, `productName: Zenshi`), `electron-builder` produces:
- `dir` unpacked Windows executable (`packages/desktop/release/win-unpacked/Zenshi.exe`) for instant side-by-side QA smoke runs
- `portable` single-file portable build (`Zenshi-<version>-portable-x64.exe`)
- `nsis` Windows installer with `differentialPackage: true` (`.blockmap` generation enabled)
- macOS (`dmg`, `zip` for `arm64` / `x64`) and Linux (`AppImage`, `deb` for `x64`)

---

## Layer 3: Atomic Hot-Sidecar Runtime Delta Updates

Because `@zenshi/desktop` runs `@zenshi/core`, `@zenshi/ai`, `@zenshi/session`, `@zenshi/skills`, and `@zenshi/plugin-host` inside the decoupled `@zenshi/cli` Sidecar bundle (`extraResources: sidecar/cli/dist`), **~90% of day-to-day agent, router, and skill fixes require ZERO Electron rebuild or reinstall**.

`HotSidecarRuntimeManager` (`packages/desktop/src/main/updater.ts`) delivers ~1–2 MB runtime updates safely:

1. **Isolated Staging:** Downloads and extracts the new sidecar bundle into `<userData>/runtimes/<version>/` (blocking path traversal via `UpdaterSecurityError("PATH_TRAVERSAL")`).
2. **Cryptographic Verification:** Verifies the exact SHA-256 digest (`SHA256_MISMATCH`) and optional Ed25519 signature (`SIGNATURE_INVALID` / `SIGNATURE_REQUIRED`) using Node `node:crypto` before touching the active runtime.
3. **Atomic Pointer Flip:** Atomically updates `active-runtime.json` while preserving `lastKnownGood`.
4. **Boot Health Probe & Automatic Rollback:** Launches the new Sidecar and runs a startup health check. If the new runtime crashes or fails health verification, `HotSidecarRuntimeManager` **automatically rolls back to `lastKnownGood`** so QA and end users are never stranded on a broken build.
5. **Manual Recovery:** QA can also trigger instant rollback anytime via **Settings -> About** (Updates & Release Channel card, calling `updater.rollbackRuntime`).

---

## Layer 4: Multi-Channel Differential Auto-Updates

When native Electron shell, preload, or renderer assets change, `.github/workflows/release.yml` routes Git tags automatically to three release channels managed by `AppUpdaterService`:

| Git Tag Pattern | Channel | Manifest Feed | Audience |
| --- | --- | --- | --- |
| `v*-canary.*` | `canary` | `canary.yml` | Internal engineering & nightly QA validation |
| `v*-beta.*` | `beta` | `beta.yml` | Pre-release stabilization & opt-in early adopters |
| `v*` (stable SemVer) | `stable` | `latest.yml` | Production general availability |

### Security & Differential Mechanics

- **Manifest & SHA-512 Integrity:** `AppUpdaterService` resolves the channel feed (`latest.yml`, `beta.yml`, `canary.yml`), compares SemVer precedence, and verifies SHA-512 digests (`SHA512_MISMATCH`) before permitting install.
- **`.blockmap` Binary Deltas:** Windows NSIS builds ship `.blockmap` metadata so only changed binary blocks are downloaded instead of re-fetching the entire installer.
- **Safe Dev & Offline Mode:** In unpackaged development or offline environments, `AppUpdaterService` degrades cleanly without crashing startup.

---

## QA Day-to-Day Runbook

### 1. Switching Channels Without Reinstalling

1. Open **Settings -> About** in Zenshi Desktop and locate the **Updates & Release Channel** card.
2. Select **`canary`** (for active bugfix verification) or **`beta`** (for release-candidate sign-off).
3. Click **Check for Updates** (`updater.check`), then **Download** (`updater.download`) and **Apply & Restart** (`updater.install`).
4. For runtime-only fixes, the Hot-Sidecar delta activates in seconds with zero native installer prompt.

### 2. Exporting Redacted Diagnostics for Bug Reports

When filing a bug report, click **Export Diagnostics** (`updater.exportDiagnostics`) inside **Settings -> About**:

- Captures app version, active Sidecar runtime version, active update channel, OS/Electron versions, Sidecar health state, and recent error ring buffer.
- **Strict Secret Redaction:** Automatically strips API keys, Bearer tokens, environment secrets, and conversation contents before writing the JSON snapshot so QA bundles are safe to attach to issue trackers.
