/**
 * Build a zero-external-dependency, standalone ESM sidecar bundle for desktop
 * packaging and hot-sidecar updates.
 *
 * Uses esbuild (already present via vite) to inline `@zenshi/ai`, `@zenshi/core`,
 * `@zenshi/session`, and `@zenshi/plugin-sdk` so packaged installers NEVER fail
 * with ERR_MODULE_NOT_FOUND outside the monorepo.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "../..");
const outRoot = path.join(desktopDir, "build", "sidecar");

const require = createRequire(import.meta.url);
const viteEntry = require.resolve("vite", { paths: [desktopDir, repoRoot] });
const esbuildPath = require.resolve("esbuild", { paths: [viteEntry, desktopDir, repoRoot] });
const esbuild = await import(pathToFileURL(esbuildPath).href);

fs.rmSync(outRoot, { recursive: true, force: true });

const commonOptions = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: false,
  minify: false,
  logLevel: "info",
  // Keep Node builtins external and resolve workspace packages from dist
  alias: {
    "@zenshi/ai": path.join(repoRoot, "packages/ai/dist/index.js"),
    "@zenshi/core": path.join(repoRoot, "packages/core/dist/index.js"),
    "@zenshi/session": path.join(repoRoot, "packages/session/dist/index.js"),
    "@zenshi/plugin-sdk": path.join(repoRoot, "packages/plugin-sdk/dist/index.js"),
  },
  // Bundle all internal packages; leave Node builtins external
  packages: "bundle",
  banner: {
    js: 'import { createRequire as __zenshiCreateRequire } from "node:module"; const require = __zenshiCreateRequire(import.meta.url);',
  },
};

const cliOutDir = path.join(outRoot, "cli", "dist");
fs.mkdirSync(cliOutDir, { recursive: true });
await esbuild.build({
  ...commonOptions,
  entryPoints: {
    index: path.join(repoRoot, "packages/cli/dist/index.js"),
    bin: path.join(repoRoot, "packages/cli/dist/bin.js"),
  },
  outdir: cliOutDir,
  entryNames: "[name]",
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
});
fs.writeFileSync(
  path.join(outRoot, "cli", "package.json"),
  `${JSON.stringify({ name: "@zenshi/cli-runtime", private: true, type: "module" }, null, 2)}\n`,
  "utf8",
);

// Also bundle skills & plugin-host cleanly so they never fail resolving @zenshi/plugin-sdk
for (const pkg of ["skills", "plugin-host"]) {
  const pkgOutDir = path.join(outRoot, pkg, "dist");
  fs.mkdirSync(pkgOutDir, { recursive: true });
  await esbuild.build({
    ...commonOptions,
    entryPoints: [path.join(repoRoot, `packages/${pkg}/dist/index.js`)],
    outfile: path.join(pkgOutDir, "index.js"),
  });
  fs.writeFileSync(
    path.join(outRoot, pkg, "package.json"),
    `${JSON.stringify({ name: `@zenshi/${pkg}-runtime`, private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
}

// Isolated smoke test: copy sidecar to an empty temp directory outside the repo
// and verify startRpcServer + router.configure + session.create + plugin-host Composer Action loading!
const smokeDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-sidecar-smoke-"));
try {
  fs.cpSync(outRoot, smokeDir, { recursive: true });
  const smokePluginDir = path.join(smokeDir, "smoke-plugin");
  fs.mkdirSync(smokePluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(smokePluginDir, "zenshi-plugin.json"),
    `${JSON.stringify({
      schemaVersion: 1,
      id: "zenshi-smoke-composer",
      name: "Smoke Composer",
      version: "1.0.0",
      apiVersion: "1.0",
      engines: { zenshi: "*" },
      kind: "code",
      entry: "./index.mjs",
    })}\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(smokePluginDir, "index.mjs"),
    `export function activate(ctx) {
      ctx.ui?.registerComposerAction({ id: "smoke-a", label: "Smoke A", onTrigger: () => ({ action: "noop" }) });
      ctx.ui?.registerComposerAction({ id: "smoke-b", label: "Smoke B", onTrigger: () => ({ action: "noop" }) });
    }\n`,
    "utf8",
  );
  const { PassThrough } = await import("node:stream");
  const entryUrl = pathToFileURL(path.join(smokeDir, "cli", "dist", "index.js")).href;
  const mod = await import(entryUrl);
  if (typeof mod.startRpcServer !== "function") {
    throw new Error("Bundled sidecar missing startRpcServer export");
  }
  const input = new PassThrough();
  const output = new PassThrough();
  const responses = [];
  let buf = "";
  output.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });
  const srv = mod.startRpcServer({ input, output, defaultSessionOptions: { cwd: smokeDir } });
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "router.configure",
      params: {
        endpoints: [
          {
            id: "ep-smoke",
            label: "Smoke",
            dialect: "openai-chat",
            baseUrl: "http://127.0.0.1:9/v1",
            model: "smoke-model",
            apiKey: "sk-smoke-1234",
            tier: "flagship",
            billing: "payg",
            priority: 1,
            weight: 10,
            enabled: true,
          },
        ],
        groups: [{ id: "group/smart-default", strategy: "smart", endpointIds: ["ep-smoke"] }],
        activeGroupId: "group/smart-default",
      },
    })}\n`,
  );
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "session.create",
      params: { cwd: smokeDir, group: "group/smart-default", localPluginDirs: [smokePluginDir] },
    })}\n`,
  );
  await new Promise((r) => setTimeout(r, 700));
  const r2 = responses.find((r) => r.id === 2);
  let actionCount = 0;
  if (r2?.result?.sessionId) {
    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "plugins.listComposerActions",
        params: { sessionId: r2.result.sessionId },
      })}\n`,
    );
    await new Promise((r) => setTimeout(r, 300));
    const r3 = responses.find((r) => r.id === 3);
    actionCount = Array.isArray(r3?.result?.actions) ? r3.result.actions.length : 0;
  }
  await srv.stop();
  const r1 = responses.find((r) => r.id === 1);
  if (!r1 || r1.error) {
    throw new Error(`Smoke test router.configure failed: ${JSON.stringify(r1)}`);
  }
  if (!r2 || r2.error || !r2.result?.sessionId) {
    throw new Error(`Smoke test session.create failed: ${JSON.stringify(r2)}`);
  }
  if (actionCount !== 2) {
    throw new Error(`Smoke test packaged plugin-host failed to load composer actions: expected 2, got ${actionCount}`);
  }
  console.log("[bundle-sidecar] ISOLATED SMOKE TEST PASS:", {
    sessionId: r2.result.sessionId,
    cliBundleBytes: fs.statSync(path.join(cliOutDir, "index.js")).size,
    composerActionsLoaded: actionCount,
  });
} finally {
  fs.rmSync(smokeDir, { recursive: true, force: true });
}
