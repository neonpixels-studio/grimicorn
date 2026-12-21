import { PRIVACY_PAGE_PATH } from "./theme/constants";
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
    sources: [
      "index.md",
      ".vitepress/theme/components/GrimicornPage.vue",
      ".vitepress/theme/components/ConsentManageLink.vue",
      ".vitepress/theme/constants.ts",
    ],
    sourceHash:
      "382fe455cd997b3aa5c005bfdd5bb8a369b247e990d636be978bc65c77a65d70",
  },
  [PRIVACY_PAGE_PATH]: {
    lastmod: "2026-12-13",
    sources: [
      "privacy.md",
      ".vitepress/theme/components/PrivacyPage.vue",
      ".vitepress/theme/components/ConsentManageLink.vue",
      ".vitepress/theme/constants.ts",
      ".vitepress/theme/analytics/consent-controller.ts",
    ],
    sourceHash:
      "a2fb3d3579fc87447f2c33f40825e183b20a6296e021742f4867a0eeecc682b7",
  },
};

function pathFromSitemapUrl(url: string): string {
  return new URL(url, "https://sitemap.invalid/").pathname;
}

// Fails loud on a page with no entry: a new page must get an honest date here
// rather than ship without one.
export function addLastmod(items: SitemapItem[]): SitemapItem[] {
  return items.map((item) => {
    const path = pathFromSitemapUrl(item.url);
    const entry = PAGE_LASTMOD[path];
    if (entry === undefined) {
      throw new Error(`addLastmod: no lastmod registered for ${path}`);
    }
    return { ...item, lastmod: entry.lastmod };
  });
}
