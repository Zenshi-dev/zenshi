import type { DesktopRpcMap, ExtensionSourceSnapshot, PluginCatalogItem, SkillEditTarget } from "./contracts.js";

export type SkillSave = DesktopRpcMap["plugins.saveSkill"]["params"];

export function newSkillSlug(name: string): string {
  if (/[\\/:\0]/.test(name)) throw new Error("Invalid skill name.");
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|-+$/g, "");
  if (!slug) throw new Error("Skill name must contain alphanumeric characters.");
  return slug;
}

export function skillDraft(item: PluginCatalogItem, snap: ExtensionSourceSnapshot) {
  const { skillEdit: edit, skillFields: fields } = snap;
  if (!snap.editable || snap.kind !== "skill" || !edit || !fields || !edit.revision ||
      snap.pluginId !== item.id || edit.id !== item.id || edit.path !== item.path || snap.path !== item.path ||
      fields.sourceLength !== snap.sourceText.length || fields.bodyOffset <= 0 || fields.bodyOffset > fields.sourceLength) {
    throw new Error("Could not load the complete editable skill. Reopen it before saving.");
  }
  return {
    edit, scope: edit.scope, name: item.name, description: fields.description,
    slash: fields.command, body: snap.sourceText.slice(fields.bodyOffset),
  };
}

export function assertSkillEdit(input: SkillSave, target: SkillEditTarget | undefined, name: string): void {
  const edit = input.edit;
  if (!edit || !target || edit.id !== target.id || edit.path !== target.path ||
      edit.scope !== target.scope || input.scope !== target.scope || edit.cwd !== target.cwd ||
      !edit.revision || edit.revision !== target.revision || input.name !== name) {
    throw new Error("Skill or project changed. Reopen the skill before saving.");
  }
}

function scalar(value: string): string {
  return /^\/?[a-zA-Z][a-zA-Z0-9_-]*$/.test(value) && !/^(?:true|false|null)$/.test(value) ? value : JSON.stringify(value);
}

// The parser normalizes whitespace and omits comments and unsupported metadata.
// Patch only the changed top-level field in the original YAML instead of serializing it.
function patchField(header: string, key: string, value: string, eol: string): string {
  const field = new RegExp(`^${key}[ \\t]*:[^\\n]*(?:\\n[ \\t]+[^\\n]*)*(?:\\n|$)`, "m");
  const line = value ? `${key}: ${scalar(value)}${eol}` : "";
  if (field.test(header)) return header.replace(field, () => line);
  return header.replace(/\n[ \t]*(?:---|\.\.\.)[ \t]*(?:\r?\n)?$/, (end) => `\n${line}${end.slice(1)}`);
}

export function skillSourceForSave(input: SkillSave, original?: ExtensionSourceSnapshot): string {
  const command = input.slash?.trim().replace(/^\/+/, "");
  const slash = command ? `/${command}` : "";
  const description = input.description.trim();
  if (!original) {
    if (input.edit || input.format === "source") throw new Error("Reopen the skill before saving.");
    const name = newSkillSlug(input.name);
    if (/^\uFEFF?---\r?\n[\s\S]*?\n(?:---|\.\.\.)(?:\r?\n|$)/.test(input.body)) return input.body;
    return ["---", `name: ${scalar(name)}`, `description: ${scalar(description || `Procedural skill (${name})`)}`,
      "invoke: auto", ...(slash ? [`command: ${scalar(slash)}`] : []), "---", "", input.body || `# ${name}\n`].join("\n");
  }

  const { sourceText, skillFields } = original;
  if (!skillFields) throw new Error("Cannot edit an incomplete skill.");
  const eol = sourceText.match(/\r?\n/)?.[0] ?? "\n";
  let header = sourceText.slice(0, skillFields.bodyOffset);
  const before = sourceText.slice(skillFields.bodyOffset);
  const bodyEol = before.match(/\r?\n/)?.[0] ?? eol;
  const bodyText = (text: string) => text === before ? before : text.replace(/\r?\n/g, bodyEol);
  if (input.format === "source") {
    // A textarea normalizes CRLF on input, including lines the user didn't touch.
    const normalized = header.replace(/\r\n/g, "\n");
    if (input.body.startsWith(normalized)) return header + bodyText(input.body.slice(normalized.length));
    return input.body.replace(/\r?\n/g, eol);
  }
  if (description !== skillFields.description) header = patchField(header, "description", description, eol);
  if (input.slash !== undefined && input.slash.trim() !== skillFields.command) {
    const key = /^slashCommand[ \t]*:/m.test(header) && !/^command[ \t]*:/m.test(header) ? "slashCommand" : "command";
    header = patchField(header, key, slash, eol);
  }
  const body = bodyText(input.body);
  return header + (body && !header.endsWith("\n") ? eol : "") + body;
}
