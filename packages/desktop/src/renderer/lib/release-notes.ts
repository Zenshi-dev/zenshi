export type ReleaseKind = "Added" | "Changed" | "Fixed";

export interface ReleaseNotes {
  readonly version: string;
  readonly date: string;
  readonly groups: readonly {
    readonly kind: ReleaseKind;
    readonly items: readonly { readonly en: string; readonly zh?: string }[];
  }[];
}

export function releaseVersion(raw: string): string | undefined {
  return /^v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\+[\w.-]+)?$/.exec(raw.trim())?.[1];
}

// Stable releases follow their prereleases, including when updating from a beta channel.
export function compareReleaseVersions(a: string, b: string): number {
  const [left, ...leftSuffix] = a.split("-");
  const [right, ...rightSuffix] = b.split("-");
  const numeric = { numeric: true };
  return left!.localeCompare(right!, "en", numeric) ||
    Number(!leftSuffix.length) - Number(!rightSuffix.length) ||
    leftSuffix.join("-").localeCompare(rightSuffix.join("-"), "en", numeric);
}

export function notesForVersion(notes: readonly ReleaseNotes[], current: string): ReleaseNotes[] {
  const version = releaseVersion(current);
  if (!version) return [];
  return notes
    .filter((entry) => compareReleaseVersions(entry.version, version) <= 0)
    .sort((a, b) => compareReleaseVersions(b.version, a.version))
    .slice(0, 3);
}
