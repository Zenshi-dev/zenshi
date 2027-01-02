import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findGitRoot } from "../../../skills/src/discovery.js";
import { parseSkillDocument } from "../../../skills/src/frontmatter.js";
import type { ExtensionSourceSnapshot, PluginCatalogItem } from "../shared/contracts.js";
import { assertSkillEdit, skillSourceForSave, type SkillSave } from "../shared/skill-editor.js";
import { fileRevision } from "./workspace-file-text.js";

function checkSkillPath(file: string) {
  const dir = path.dirname(file);
  const skills = path.dirname(dir);
  for (const entry of [path.dirname(skills), skills, dir, file]) {
    const stat = fs.lstatSync(entry, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || (entry === file ? !stat.isFile() || stat.nlink > 1 : !stat.isDirectory()))) {
      throw new Error("Linked or shared skills are read-only.");
    }
  }
}

// Only catalog paths are candidates. Never resolve a renderer-supplied path or a display name.
function skillScope(item: PluginCatalogItem, file: string, cwd: string, extensionsDir: string) {
  const dir = path.dirname(file);
  const slug = path.basename(dir);
  const skills = path.dirname(dir);
  if (item.source !== "local" || item.category !== "skill" || item.skillReadOnly || item.skillOrigin ||
      !path.isAbsolute(file) || path.basename(file) !== "SKILL.md") throw new Error("This skill is read-only.");
  if (item.id === `local.skill.${slug}` && !path.relative(path.join(extensionsDir, "skills"), skills)) return "global";
  if (item.id === `local.skill.user.${slug}` &&
      !path.relative(path.join(fs.realpathSync.native(os.homedir()), ".zenshi", "skills"), skills)) return "global";
  if (item.id === `local.skill.workspace.${slug}`) {
    // Discovery also exposes skills from ancestors up to the repository root.
    // Match discovery's native root, including 8.3 aliases. The skill directories
    // themselves must still pass the separate link and regular-file checks.
    let current = fs.realpathSync.native(cwd);
    const boundary = findGitRoot(current) ?? current;
    for (;;) {
      if (!path.relative(path.join(current, ".zenshi", "skills"), skills)) return "workspace";
      if (!path.relative(current, boundary) || path.dirname(current) === current) break;
      current = path.dirname(current);
    }
  }
  throw new Error("Skill is outside the selected project or skill directory.");
}

function readSkillBytes(file: string) {
  checkSkillPath(file);
  const stat = fs.lstatSync(file);
  const bytes = fs.readFileSync(file);
  if (bytes.length !== stat.size) throw new Error("Skill changed while loading. Reopen it before saving.");
  return { bytes, revision: fileRevision(stat, bytes) };
}

export function readEditableSkill(item: PluginCatalogItem, cwd: string, extensionsDir: string): ExtensionSourceSnapshot {
  const file = item.path;
  if (!file) throw new Error("Skill file is missing. Reopen the skill before saving.");
  const scope = skillScope(item, file, cwd, extensionsDir);
  const { bytes, revision } = readSkillBytes(file);
  const sourceText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const { frontmatter, bodyStartLine } = parseSkillDocument(sourceText, { allowUnknownKeys: true });
  // The parsed body drops blank lines and normalizes EOL. Retain the exact source instead.
  let bodyOffset = 0;
  for (let line = 1; line < bodyStartLine; line++) {
    const end = sourceText.indexOf("\n", bodyOffset);
    bodyOffset = end === -1 ? sourceText.length : end + 1;
  }
  return {
    pluginId: item.id, kind: "skill", path: file, editable: true, sourceText,
    skillEdit: { id: item.id, path: file, scope, revision,
      ...(scope === "workspace" ? { cwd: fs.realpathSync.native(cwd) } : {}) },
    skillFields: { description: frontmatter.description, command: frontmatter.command ?? "", bodyOffset, sourceLength: sourceText.length },
  };
}

export function writeSkillSource(input: SkillSave, item: PluginCatalogItem, original?: ExtensionSourceSnapshot): PluginCatalogItem {
  const file = item.path;
  if (!file) throw new Error("Missing skill file path.");
  if (original) assertSkillEdit(input, original.skillEdit, item.name);
  const doc = skillSourceForSave(input, original);
  if (doc.includes("\0") || /[\uD800-\uDFFF]/u.test(doc)) throw new Error("Invalid skill text.");
  const managed = item.id === `local.skill.${path.basename(path.dirname(file))}`;
  const { frontmatter } = parseSkillDocument(doc, { allowUnknownKeys: managed && Boolean(original) });
  if (frontmatter.name !== item.name) throw new Error("The skill name cannot be changed while saving.");
  checkSkillPath(file);
  const dir = path.dirname(file);
  if (!original) {
    fs.mkdirSync(dir, { recursive: true });
    checkSkillPath(file);
    try {
      fs.writeFileSync(file, doc, { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error("A skill already exists at this location.");
      throw err;
    }
  } else {
    fs.accessSync(file, fs.constants.W_OK);
    const temp = path.join(dir, `.skill-${randomUUID()}.tmp`);
    const fd = fs.openSync(temp, "wx", fs.lstatSync(file).mode);
    try {
      try {
        fs.writeFileSync(fd, doc);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      if (readSkillBytes(file).revision !== input.edit?.revision) throw new Error("Skill changed. Reopen it before saving.");
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  const command = frontmatter.command || frontmatter.metadata?.command || frontmatter.name;
  return { ...item, description: frontmatter.description, skillSlash: frontmatter.slash ? `/${command.replace(/^\/+/, "")}` : null };
}
