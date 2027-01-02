import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { buildReleaseNotes } from "./scripts/release-notes.js";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ["@zenshi/bundle-mcp-client"] })],
    build: {
      outDir: "out/main",
      minify: true,
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, "src/main/index.ts"),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: "out/preload",
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, "src/preload/index.ts"),
          "plugin-view-preload": path.resolve(rootDir, "src/preload/plugin-view-preload.ts"),
          "computer-overlay": path.resolve(rootDir, "src/preload/computer-overlay.ts"),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    root: path.resolve(rootDir, "src/renderer"),
    plugins: [react(), tailwindcss()],
    define: {
      __ZENSHI_RELEASE_NOTES__: JSON.stringify(buildReleaseNotes(
        readFileSync(path.resolve(rootDir, "../../CHANGELOG.md"), "utf8"),
        JSON.parse(readFileSync(path.resolve(rootDir, "package.json"), "utf8")).version,
      )),
    },
    build: {
      outDir: path.resolve(rootDir, "out/renderer"),
      minify: true,
      rollupOptions: {
        input: {
          index: path.resolve(rootDir, "src/renderer/index.html"),
        },
        output: {
          manualChunks(id) {
            if (id.includes("node_modules/react") || id.includes("node_modules/scheduler")) {
              return "vendor-react";
            }
            if (id.includes("node_modules/lucide-react")) {
              return "vendor-icons";
            }
            if (id.includes("components/chat/ChatCanvas")) {
              return "chat-canvas";
            }
            if (id.includes("components/composer/Composer.tsx")) {
              return "composer";
            }
            return undefined;
          },
        },
      },
    },
    resolve: {
      alias: {
        "@shared": path.resolve(rootDir, "src/shared"),
        "@renderer": path.resolve(rootDir, "src/renderer"),
      },
    },
  },
});
