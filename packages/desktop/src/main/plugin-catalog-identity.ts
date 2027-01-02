import type { PluginCatalogItem } from "../shared/contracts.js";

type InstallSpec = NonNullable<PluginCatalogItem["installSpec"]>;

/** Saved by the installer alongside the actual manifest ID, never read from a manifest. */
export interface InstalledPlugin extends PluginCatalogItem {
  readonly catalogId?: string;
}

export function githubRepository(value?: string): string | undefined {
  const match = /^(?:github:|(?:git\+)?https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/*$/i.exec(value?.trim() ?? "");
  if (!match || /^\.+$/.test(match[1]!) || /^\.+$/.test(match[2]!)) return undefined;
  return `${match[1]}/${match[2]}`.toLowerCase();
}

function specKey(spec: InstallSpec): string | undefined {
  if (spec.sourceKind === "npm") return `npm:${spec.spec.trim().replace(/^npm:/i, "")}`;
  const repo = githubRepository(spec.spec);
  return repo && `github:${repo}`;
}

export function marketplaceListings(curated: readonly PluginCatalogItem[], topics: readonly PluginCatalogItem[]) {
  const listings = new Map<string, PluginCatalogItem>();
  for (const item of curated) listings.set(item.id, { ...item, installSource: "curated" });
  for (const item of topics) {
    if (listings.has(item.id)) continue;
    const spec = githubRepository(item.installSpec?.spec ?? item.repository);
    if (!spec || (item.installSpec && item.installSpec.sourceKind !== "github")) continue;
    listings.set(item.id, {
      ...item, installSource: "github-topic", verifiedSignature: false, shelf: "community",
      installSpec: item.installSpec ?? { sourceKind: "github", spec },
      repository: githubRepository(item.repository) === spec ? item.repository : `https://github.com/${spec}`,
    });
  }
  return listings;
}

function installKind(listing: PluginCatalogItem) {
  return listing.category === "agent" ? "plugin" : listing.category;
}

/** Validate the drawer selection against the host's catalog before doing any installation work. */
export function selectedListing(
  listings: ReadonlyMap<string, PluginCatalogItem>, catalogId: string | undefined,
  spec: InstallSpec, kind?: "plugin" | "skill" | "mcp",
): PluginCatalogItem | undefined {
  if (catalogId === undefined) return undefined;
  const listing = listings.get(catalogId);
  const key = specKey(spec);
  if (!listing?.installSpec || !key || specKey(listing.installSpec) !== key ||
      (kind && kind !== installKind(listing))) {
    throw new Error("Marketplace source changed. Please reopen the listing before installing.");
  }
  return listing;
}

function listingRepo(item: PluginCatalogItem) {
  if (!item.installSpec) return githubRepository(item.repository);
  return item.installSpec.sourceKind === "github" ? githubRepository(item.installSpec.spec) : undefined;
}

function uniqueRepos(items: Iterable<PluginCatalogItem>, getRepo: (item: PluginCatalogItem) => string | undefined) {
  const byRepo = new Map<string, PluginCatalogItem | null>();
  for (const item of items) {
    const repo = getRepo(item);
    if (repo) byRepo.set(repo, byRepo.has(repo) ? null : item);
  }
  return byRepo;
}

/** Only managed copies participate. A workspace manifest cannot claim a listing through its URL. */
export function matchMarketplaceInstalls(
  listings: ReadonlyMap<string, PluginCatalogItem>, installed: readonly InstalledPlugin[],
): Map<string, PluginCatalogItem> {
  const matches = new Map<string, PluginCatalogItem>();
  const byRepo = uniqueRepos(listings.values(), listingRepo);
  const copies = uniqueRepos(installed, (item) => githubRepository(item.repository));
  for (const item of installed) {
    if (item.source !== "local" || !item.installed || item.developmentLink) continue;
    if (item.catalogId) {
      const listing = listings.get(item.catalogId);
      const key = item.installSpec && specKey(item.installSpec);
      if (key && listing?.installSpec && listing.installSource === item.installSource &&
          specKey(listing.installSpec) === key && installKind(listing) === item.category) {
        matches.set(item.id, listing);
      }
      continue;
    }
    // Older GitHub installs have only the saved repository. Do not infer a reviewed origin,
    // or match a new local import, an npm package, a development link, or an ambiguous bundle.
    if (item.category !== "plugin" || item.packageName || (item.installSource && item.installSource !== "github")) continue;
    const repo = githubRepository(item.repository);
    if (!repo || copies.get(repo) !== item || (item.installSpec && specKey(item.installSpec) !== `github:${repo}`)) continue;
    const listing = byRepo.get(repo);
    if (listing?.installSource === "github-topic" && listing.category === item.category) {
      matches.set(item.id, listing);
    }
  }
  return matches;
}

/** Keep runtime identity, permissions and signature status on the installed copy. */
export function withListing(item: InstalledPlugin, listing?: PluginCatalogItem): PluginCatalogItem {
  if (!listing) return item;
  return {
    ...item,
    installSource: listing.installSource,
    installSpec: item.installSpec ?? listing.installSpec,
    shelf: listing.shelf ?? (listing.installSource === "github-topic" ? "community" : "featured"),
    author: item.author && item.author !== "local" ? item.author : listing.author,
    homepage: listing.homepage ?? item.homepage,
    stars: listing.stars,
    likes: listing.likes,
    userCount: listing.userCount,
    weeklyInstalls: listing.weeklyInstalls,
    ...(listing.version !== "0.0.0" ? { publishedVersion: listing.version } : {}),
    ...(!item.iconUrl && !item.iconEmoji ? { iconUrl: listing.iconUrl, iconEmoji: listing.iconEmoji } : {}),
  };
}
