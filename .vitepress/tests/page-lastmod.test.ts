import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CONSENT_LIFETIME_DAYS, consentStorageKey } from "@neon-pixels/consent";
import { CONSENT_APP_NAME } from "../theme/analytics/consent-controller";
import config from "../config";
import { addLastmod, PAGE_LASTMOD } from "../page-lastmod";

const PROJECT_ROOT = resolve(import.meta.dirname, "../..");
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Values /privacy prints that come from @neon-pixels/consent, so no repo source
// file changes when a dependency bump alters them.
const PRIVACY_PATH = "/privacy";
const RESOLVED_PACKAGE_VALUES: Record<string, string> = {
  [PRIVACY_PATH]: `${CONSENT_LIFETIME_DAYS}:${consentStorageKey(CONSENT_APP_NAME)}`,
};

function hashSources(path: string, sources: string[]): string {
  const hash = createHash("sha256");
  hash.update(RESOLVED_PACKAGE_VALUES[path] ?? "");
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
    (path, entry) => {
      expect(
        hashSources(path, entry.sources),
        `${path}: a content source changed. Bump lastmod if the page's content changed, then set sourceHash to the new value.`,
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
