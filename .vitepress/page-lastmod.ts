import type { SiteConfig } from "vitepress";

type SitemapItem = Parameters<
  NonNullable<
    NonNullable<SiteConfig["userConfig"]["sitemap"]>["transformItems"]
  >
>[0][number];

// Sitemap <lastmod> per page, as a committed date. VitePress's `lastUpdated`
// (the git date of the .md file) would not follow the content: index.md and
// privacy.md are tiny stubs, and the real copy lives in the Vue page components.
// Build-time or request-time dates are also wrong, since they change on every
// deploy and teach crawlers to ignore the field.
//
// `sources` lists the files that hold each page's content. page-lastmod.test.ts
// hashes them and fails when `sourceHash` no longer matches, so editing a source
// forces this entry to be revisited: bump `lastmod` when the page's content
// changed, or only refresh `sourceHash` when the edit was a refactor with no
// visible change. Keys are sitemap URL paths.
interface PageLastmod {
  lastmod: string;
  sources: string[];
  sourceHash: string;
}

export const PAGE_LASTMOD: Record<string, PageLastmod> = {
  "/": {
    lastmod: "2026-12-18",
    sources: ["index.md", ".vitepress/theme/components/GrimicornPage.vue"],
    sourceHash:
      "d9ac5b2af9decf84c6a84a3584c56728ccefc1e6f9b2aab465006a6639ee165b",
  },
  "/privacy": {
    lastmod: "2026-12-13",
    sources: ["privacy.md", ".vitepress/theme/components/PrivacyPage.vue"],
    sourceHash:
      "d2b19678b7f890620889953099aa6c81152ea20262740a83ad47a3a0412979bf",
  },
};

function pathFromSitemapUrl(url: string): string {
  return new URL(url, "https://sitemap.invalid/").pathname;
}

// A page missing from PAGE_LASTMOD keeps no <lastmod> rather than a guessed one.
export function addLastmod(items: SitemapItem[]): SitemapItem[] {
  return items.map((item) => {
    const entry = PAGE_LASTMOD[pathFromSitemapUrl(item.url)];
    return entry === undefined ? item : { ...item, lastmod: entry.lastmod };
  });
}
