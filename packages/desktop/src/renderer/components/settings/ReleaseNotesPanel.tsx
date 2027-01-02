import React, { useEffect } from "react";
import { ChevronRight, ExternalLink } from "lucide-react";
import { useI18n } from "../../lib/i18n.js";
import { markReleaseNotesViewed } from "../../lib/release-hint.js";
import { notesForVersion, releaseVersion, type ReleaseNotes } from "../../lib/release-notes.js";

declare const __ZENSHI_RELEASE_NOTES__: readonly ReleaseNotes[];
const bundledNotes = typeof __ZENSHI_RELEASE_NOTES__ === "undefined" ? [] : __ZENSHI_RELEASE_NOTES__;
const releasesUrl = "https://github.com/Zenshi-dev/zenshi/releases";
const linkClass = "inline-flex items-center gap-1 rounded-md text-xs text-zenshi-muted outline-none hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]";

interface Props {
  readonly currentVersion: string;
  readonly openExternal: (url: string) => void;
  readonly notes?: readonly ReleaseNotes[];
}

export default function ReleaseNotesPanel({ currentVersion, openExternal, notes = bundledNotes }: Props) {
  const { isZh, locale } = useI18n();
  const current = releaseVersion(currentVersion);
  const releases = notesForVersion(notes, currentVersion);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" });
  const labels = isZh ? { Added: "新增", Changed: "改进", Fixed: "修复" } : null;
  useEffect(() => {
    if (current) markReleaseNotesViewed(current);
  }, [current]);

  return (
    <section data-testid="release-notes" className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-zenshi-fg">{isZh ? "更新日志" : "Release notes"}</h3>
        <button type="button" className={linkClass} onClick={() => openExternal(releasesUrl)}>
          {isZh ? "全部版本" : "All releases"}
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
        {!current || releases[0]?.version !== current ? (
          <p className="px-5 py-3 text-xs text-zenshi-muted">
            {isZh ? "此版本未附带更新日志。" : "No notes are bundled for this version."}
          </p>
        ) : null}
        {releases.map(({ version, date, groups }) => (
          <details key={version} open={version === current} className="group/release px-5">
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 rounded-md py-3 text-xs outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]">
              <ChevronRight className="h-3.5 w-3.5 text-zenshi-muted group-open/release:rotate-90" aria-hidden="true" />
              <span className="font-mono font-medium tabular-nums text-zenshi-fg">v{version}</span>
              {version === current ? (
                <span className="rounded-md bg-[var(--zenshi-accent-soft)] px-1.5 py-0.5 text-[11px] text-zenshi-primary">
                  {isZh ? "当前版本" : "Installed"}
                </span>
              ) : null}
              <time dateTime={date} className="ml-auto text-zenshi-muted">
                {dateFormat.format(new Date(`${date}T00:00:00Z`))}
              </time>
            </summary>
            <div className="space-y-3 pb-4 pl-5">
              {groups.map(({ kind, items }) => (
                <div key={kind} className="space-y-1.5">
                  <h4 className="text-xs font-medium text-zenshi-fg">{labels?.[kind] ?? kind}</h4>
                  <ul className="list-disc space-y-1.5 pl-4 text-[13px] leading-relaxed text-zenshi-fg-secondary marker:text-zenshi-muted [overflow-wrap:anywhere]">
                    {items.map(({ en, zh }, index) => <li key={index}>{isZh && zh ? zh : en}</li>)}
                  </ul>
                </div>
              ))}
              <button type="button" className={linkClass} onClick={() => openExternal(`${releasesUrl}/tag/v${version}`)}>
                {isZh ? `在 GitHub 查看 v${version}` : `View v${version} on GitHub`}
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
