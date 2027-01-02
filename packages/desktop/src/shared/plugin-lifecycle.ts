import type { DesktopRpcMap } from "./contracts.js";

type Snapshot = DesktopRpcMap["plugins.listComposerActions"]["result"];

export function pluginDisabled(disabled: ReadonlySet<string>, pluginId: string): boolean {
  const id = pluginId.replace(/^(?:local\.(?:plugin|pkg)\.|dev\.plugin\.)/, "");
  return disabled.has(pluginId) || disabled.has(id) || disabled.has(`local.${id}`) ||
    disabled.has(`local.plugin.${id}`) || disabled.has(`local.pkg.${id}`) ||
    disabled.has(`dev.plugin.${id}`) || (id.startsWith("ext.") && disabled.has(`local.extension.${id.slice(4)}`));
}

export function enabledPluginUi(snapshot: Snapshot, disabled: ReadonlySet<string>): Snapshot {
  const enabled = (entry: { readonly pluginId: string }) => !pluginDisabled(disabled, entry.pluginId);
  return {
    ...(snapshot.revision !== undefined ? { revision: snapshot.revision } : {}),
    actions: snapshot.actions.filter(enabled),
    slots: (snapshot.slots ?? []).filter(enabled),
    mascots: (snapshot.mascots ?? []).filter(enabled),
  };
}
