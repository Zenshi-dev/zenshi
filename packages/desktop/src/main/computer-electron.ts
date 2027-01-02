import { createRequire } from "node:module";

type ElectronRuntime = typeof import("electron");
let cachedElectron: ElectronRuntime | null | undefined;

export function getElectronRuntime(): ElectronRuntime | null {
  // In plain Node the npm package returns an executable path and may download it first.
  if (!process.versions.electron) return null;
  if (cachedElectron !== undefined) return cachedElectron;
  try {
    const runtime: unknown = createRequire(import.meta.url)("electron");
    cachedElectron = runtime && typeof runtime === "object" ? runtime as ElectronRuntime : null;
  } catch {
    cachedElectron = null;
  }
  return cachedElectron;
}
