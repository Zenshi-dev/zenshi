import { useEffect, useState } from "react";
import { compareReleaseVersions, releaseVersion } from "./release-notes.js";

const VERSION_KEY = "zenshi.releaseNotes.lastVersion";
const VIEWED = "zenshi:release-notes-viewed";

// Older installations have no version marker. Check before the first chat render writes its greeting.
const returningProfile = (() => {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem("zenshi.homeGreeting.next") !== null;
  } catch {
    return false;
  }
})();

export function claimReleaseHint(
  current: string,
  visible: boolean,
  returning = returningProfile,
): boolean {
  const version = releaseVersion(current);
  if (!version) return false;
  try {
    const stored = window.localStorage.getItem(VERSION_KEY);
    const previous = stored && releaseVersion(stored);
    if (previous && compareReleaseVersions(version, previous) <= 0) return false;
    const upgraded = previous ? true : stored === null && returning;
    if (upgraded && !visible) return false;
    window.localStorage.setItem(VERSION_KEY, version);
    return upgraded;
  } catch {
    return false;
  }
}

export function markReleaseNotesViewed(version: string): void {
  claimReleaseHint(version, true);
  window.dispatchEvent(new CustomEvent(VIEWED, { detail: version }));
}

export function useReleaseHint(version: string | undefined, visible: boolean): boolean {
  const [hintVersion, setHintVersion] = useState<string>();
  useEffect(() => {
    if (!version) return;
    if (claimReleaseHint(version, visible)) setHintVersion(version);
    const onViewed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === version) setHintVersion(undefined);
    };
    window.addEventListener(VIEWED, onViewed);
    return () => window.removeEventListener(VIEWED, onViewed);
  }, [version, visible]);
  return visible && !!version && hintVersion === version;
}
