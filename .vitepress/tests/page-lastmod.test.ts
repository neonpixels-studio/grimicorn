import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CONSENT_LIFETIME_DAYS, consentStorageKey } from "@neon-pixels/consent";
import { CONSENT_APP_NAME } from "../theme/analytics/consent-controller";
import { PRIVACY_PAGE_PATH } from "../theme/constants";
import {
  buildFixturePageData,
  callTransformPageData,
} from "./head-test-helpers";
import config from "../config";
import { addLastmod, PAGE_LASTMOD } from "../page-lastmod";

const PROJECT_ROOT = resolve(import.meta.dirname, "../..");
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Content that reaches a page without living in its own source files: the
// page-specific head (JSON-LD, social tags, the og:image cache-bust token) and,
// for /privacy, the values @neon-pixels/consent supplies. Hashing them means a
// dependency bump or a config.ts edit that changes visible content trips the
// guard too.
const PAGE_RELATIVE_PATHS: Record<string, string> = {
  "/": "index.md",
  [PRIVACY_PAGE_PATH]: "privacy.md",
};
const PRIVACY_CONSENT_VALUES = `${CONSENT_LIFETIME_DAYS}:${consentStorageKey(CONSENT_APP_NAME)}`;

async function resolveRenderedValues(path: string): Promise<string> {
  const relativePath = PAGE_RELATIVE_PATHS[path];
  if (relativePath === undefined) {
    throw new Error(`no source page registered for ${path}`);
  }
  const pageData = await callTransformPageData(
    buildFixturePageData({ relativePath }),
  );
  const consentValues =
    path === PRIVACY_PAGE_PATH ? PRIVACY_CONSENT_VALUES : "";
  return JSON.stringify(pageData.frontmatter.head) + consentValues;
}

async function hashPage(path: string, sources: string[]): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await resolveRenderedValues(path));
  for (const source of sources) {
    hash.update(source);
    hash.update(readFileSync(resolve(PROJECT_ROOT, source)));
  }
  return hash.digest("hex");
}

describe("sitemap lastmod", () => {
  it.each(Object.entries(PAGE_LASTMOD))(
    "%s has a valid date that is not in the future",
    (_path, entry) => {
      expect(entry.lastmod).toMatch(ISO_DATE);
      const parsed = new Date(`${entry.lastmod}T00:00:00Z`);
      expect(Number.isNaN(parsed.getTime())).toBe(false);
      expect(parsed.toISOString().slice(0, 10)).toBe(entry.lastmod);
      expect(parsed.getTime()).toBeLessThanOrEqual(Date.now());
    },
  );

  it.each(Object.entries(PAGE_LASTMOD))(
    "%s content sources are unchanged since its lastmod was set",
    async (path, entry) => {
      const actualHash = await hashPage(path, entry.sources);
      expect(
        actualHash,
        `${path}: a content source changed. Bump lastmod if the page's content changed, then set sourceHash to ${actualHash}`,
      ).toBe(entry.sourceHash);
    },
  );

  it("adds lastmod to the homepage and privacy sitemap items", () => {
    const items = addLastmod([{ url: "" }, { url: "privacy" }]);
    expect(items).toEqual([
      { url: "", lastmod: PAGE_LASTMOD["/"].lastmod },
      { url: "privacy", lastmod: PAGE_LASTMOD["/privacy"].lastmod },
    ]);
  });

  it("throws for a sitemap page with no registered lastmod", () => {
    expect(() => addLastmod([{ url: "unknown" }])).toThrow(
      "no lastmod registered for /unknown",
    );
  });

  it("is wired into the VitePress sitemap config", () => {
    expect(config.sitemap?.transformItems).toBe(addLastmod);
  });
});
