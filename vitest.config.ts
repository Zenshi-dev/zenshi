import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@zenshi/ai": path.resolve(rootDir, "packages/ai/src/index.ts"),
      "@zenshi/bundle-mcp-client": path.resolve(rootDir, "bundles/mcp-client/src/index.ts"),
      "@zenshi/session": path.resolve(rootDir, "packages/session/src/index.ts"),
      "@zenshi/core": path.resolve(rootDir, "packages/core/src/index.ts"),
      "@zenshi/cli": path.resolve(rootDir, "packages/cli/src/index.ts"),
      "@zenshi/plugin-sdk": path.resolve(rootDir, "packages/plugin-sdk/src/index.ts"),
      "@zenshi/plugin-host": path.resolve(rootDir, "packages/plugin-host/src/index.ts"),
      "@zenshi/skills": path.resolve(rootDir, "packages/skills/src/index.ts"),
      "@zenshi/desktop": path.resolve(rootDir, "packages/desktop/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    passWithNoTests: true,
    include: [
      "packages/*/test/**/*.test.{ts,tsx}",
      "packages/*/src/**/*.test.{ts,tsx}",
      "bundles/*/test/**/*.test.{ts,tsx}",
      "test/**/*.test.{ts,tsx}",
      "src/**/*.test.{ts,tsx}",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.git/**"],
  },
});
