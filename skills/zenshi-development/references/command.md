# A command with an offline test

Place this manifest in `zenshi-plugin.json`.

```json
{
  "schemaVersion": 1,
  "id": "example.greeting",
  "name": "Greeting",
  "version": "1.0.0",
  "apiVersion": "1.0",
  "engines": { "zenshi": ">=0.1.0 <1.0.0" },
  "kind": "code",
  "entry": "./index.mjs",
  "capabilities": { "required": ["commands.register"] }
}
```

In `index.mjs`, use the public SDK from the plugin's dependencies.

```js
import { definePlugin } from "@zenshi/plugin-sdk";

export default definePlugin({
  id: "example.greeting",
  apiVersion: "1.0",
  activate(ctx) {
    ctx.registerCommand({
      name: "greet",
      description: "Print a greeting",
      async execute() {
        return { handled: true, output: "Hello from Zenshi" };
      },
    });
  },
});
```

A sibling `check.mjs` can exercise the command without a model or a running desktop session.

```js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMockPluginHost, validatePluginManifest } from "@zenshi/plugin-sdk";
import plugin from "./index.mjs";

const manifest = JSON.parse(readFileSync(new URL("./zenshi-plugin.json", import.meta.url), "utf8"));
assert.equal(validatePluginManifest(manifest).ok, true);
const host = createMockPluginHost({ capabilities: ["commands.register"] });
const mounted = await host.mount(plugin);
try {
  assert.equal((await host.invokeCommand("greet"))?.output, "Hello from Zenshi");
} finally {
  await host.unmount(mounted.pluginId);
}
```

If activation fails, compare the manifest ID and entry with the exported definition, then check the host's API version, trust decision and granted capabilities. A successful mock test covers the command contract. Local discovery and registry verification require separate checks.
