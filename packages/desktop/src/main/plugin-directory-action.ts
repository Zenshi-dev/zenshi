import { stat } from "node:fs/promises";
import path from "node:path";
import type { PluginCatalogItem } from "../shared/contracts.js";

/** Only open the directory of an installed item resolved by the main process. */
export async function openPluginDirectory(
  item: Pick<PluginCatalogItem, "installed" | "source" | "path"> | undefined,
  open: (dir: string) => Promise<string>,
): Promise<boolean> {
  if (!item?.installed || item.source !== "local" || !item.path || !path.isAbsolute(item.path)) return false;
  try {
    const info = await stat(item.path);
    if (!info.isDirectory() && !info.isFile()) return false;
    const directory = info.isDirectory() ? item.path : path.dirname(item.path);
    return (await open(directory)) === "";
  } catch {
    return false;
  }
}
