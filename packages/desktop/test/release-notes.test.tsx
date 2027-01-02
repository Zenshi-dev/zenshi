import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildReleaseNotes } from "../scripts/release-notes.js";
import ReleaseNotesPanel from "../src/renderer/components/settings/ReleaseNotesPanel.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { claimReleaseHint, markReleaseNotesViewed } from "../src/renderer/lib/release-hint.js";

const changelog = readFileSync(resolve(__dirname, "../../../CHANGELOG.md"), "utf8");
const sample = `# Changelog
## [Unreleased]
### Changed
- Draft only
## [0.1.46] - 2027-02-01
### Added
- Future only
## [0.1.45] - 2027-01-02
### Added
- **Release notes** are available in \u0060Settings\u0060 (#138).
### Changed
- [Routing](https://example.invalid) changes (#140, #142).
  More details.
### Fixed
- Copy long selections (#131).
`;

function render(locale: "en-US" | "zh-CN", currentVersion = "0.1.45") {
  const openExternal = vi.fn();
  const html = renderToStaticMarkup(
    <I18nProvider mode={locale}>
      <ReleaseNotesPanel
        currentVersion={currentVersion}
        notes={buildReleaseNotes(sample + changelog.slice(changelog.indexOf("## [0.1.44]")), "0.1.45")}
        openExternal={openExternal}
      />
    </I18nProvider>,
  );
  expect(openExternal).not.toHaveBeenCalled();
  return html;
}

describe("bundled release notes", () => {
  it("injects only the changelog entries selected for the desktop package in the renderer config", async () => {
    const { default: config } = await import("../electron.vite.config.js");
    const { version } = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8"));
    const expected = buildReleaseNotes(changelog, version);
    expect(expected.length).toBeGreaterThan(0);
    expect(config).toMatchObject({
      renderer: { define: { __ZENSHI_RELEASE_NOTES__: JSON.stringify(expected) } },
    });
  });

  it("selects the installed release and two predecessors without drafts, future releases or older history", () => {
    const notes = buildReleaseNotes(sample.replace(/\n/g, "\r\n") + changelog.slice(changelog.indexOf("## [0.1.44]")), "v0.1.45+build.9");
    expect(notes.map((note) => note.version)).toEqual(["0.1.45", "0.1.44", "0.1.43"]);
    expect(notes[0]?.groups.map(({ kind }) => kind)).toEqual(["Added", "Changed", "Fixed"]);
    expect(notes[0]?.groups[1]?.items[0]?.en).toBe("Routing changes (#140, #142). More details.");
    expect(JSON.stringify(notes)).not.toMatch(/Draft only|Future only|example.invalid|\*\*/);
    expect(buildReleaseNotes(sample, "0.1.45-beta.1")).toEqual([]);
  });

  it("includes translations for the repository's existing release groups and preserves missing translations", () => {
    const notes = buildReleaseNotes(changelog, "0.1.44");
    expect(notes.map(({ version }) => version)).toEqual(["0.1.44", "0.1.43", "0.1.42"]);
    for (const { groups } of notes) {
      for (const { items } of groups) {
        for (const { zh } of items) expect(zh).toMatch(/[\u4e00-\u9fff]/);
      }
    }
    const next = buildReleaseNotes(sample, "0.1.46");
    expect(next[0]?.groups[0]?.items[0]).toMatchObject({ en: "Future only" });
    expect(next[0]?.groups[0]?.items[0]?.zh).toBeUndefined();
  });

  it("expands only the installed version and renders localized dates, categories, content and links offline", () => {
    const en = render("en-US");
    expect(en.match(/<details\b/g)).toHaveLength(3);
    expect(en.match(/<details open=""/g)).toHaveLength(1);
    expect(en).toContain("January 2, 2027");
    expect(en).toContain("Release notes are available in Settings (#138).");
    expect(en).toContain("View v0.1.45 on GitHub");
    expect(en).toContain("Installed");
    const zh = render("zh-CN");
    expect(zh).toContain("2027年1月2日");
    expect(zh).toContain("当前版本");
    expect(zh).toContain("修复");
    expect(zh).toContain("离线查看");
    expect(zh).toContain("调整大小");
    expect(zh).toContain("冷却状态");
    expect(zh).toContain("在 GitHub 查看 v0.1.44");
    expect(zh).not.toContain("Copy long selections");
  });

  it("does not present a nearby release as the installed version when the changelog lags or the app rolls back", () => {
    const missing = render("en-US", "0.1.47");
    expect(missing).toContain("No notes are bundled for this version.");
    expect(missing).toContain("All releases");
    expect(missing).not.toContain("Installed");
    expect(render("zh-CN", "0.1.44")).not.toContain("0.1.45");
    expect(render("en-US", "unknown")).not.toContain("<details");
  });
});

describe("sidebar release hint", () => {
  afterEach(() => vi.unstubAllGlobals());

  function useStorage() {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
      dispatchEvent: vi.fn(),
    });
  }

  it("silently records first install and claims each upgrade only once when visible", () => {
    useStorage();
    expect(claimReleaseHint("0.1.9", false, false)).toBe(false);
    expect(claimReleaseHint("0.1.9", true, true)).toBe(false);
    expect(claimReleaseHint("0.1.10", false)).toBe(false);
    expect(claimReleaseHint("0.1.10", true)).toBe(true);
    expect(claimReleaseHint("0.1.10", true)).toBe(false);
    expect(claimReleaseHint("0.1.9", true)).toBe(false);
    expect(claimReleaseHint("0.1.10", true)).toBe(false);
    expect(claimReleaseHint("0.1.11-beta.1", true)).toBe(true);
    expect(claimReleaseHint("0.1.11", true)).toBe(true);
  });

  it("recognizes an existing pre-marker profile and clears the pending hint on a direct visit", () => {
    useStorage();
    expect(claimReleaseHint("0.1.45", false, true)).toBe(false);
    expect(claimReleaseHint("0.1.45", true, true)).toBe(true);
    expect(claimReleaseHint("0.1.45", true, true)).toBe(false);
    markReleaseNotesViewed("0.1.46");
    expect(window.dispatchEvent).toHaveBeenCalledOnce();
    expect(claimReleaseHint("0.1.46", true, true)).toBe(false);
  });

  it("ignores invalid versions and unavailable storage", () => {
    vi.stubGlobal("window", { get localStorage() { throw new Error("unavailable"); } });
    expect(claimReleaseHint("unknown", true)).toBe(false);
    expect(claimReleaseHint("0.1.45", true)).toBe(false);
  });
});
