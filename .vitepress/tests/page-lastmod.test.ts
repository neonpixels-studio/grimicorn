import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import config from "../config";
import { addLastmod, PAGE_LASTMOD } from "../page-lastmod";

const PROJECT_ROOT = resolve(import.meta.dirname, "../..");
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function hashSources(sources: string[]): string {
  const hash = createHash("sha256");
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
      expect(parsed.getTime()).toBeLessThanOrEqual(Date.now());
    },
  );

  it.each(Object.entries(PAGE_LASTMOD))(
    "%s content sources are unchanged since its lastmod was set",
    (path, entry) => {
      expect(
        hashSources(entry.sources),
        `${path}: a content source changed. Bump lastmod if the page's content changed, then set sourceHash to the new value.`,
      ).toBe(entry.sourceHash);
    },
  );

  it("adds lastmod to the homepage and privacy sitemap items only", () => {
    const items = addLastmod([
      { url: "" },
      { url: "privacy" },
      { url: "unknown" },
    ]);
    expect(items).toEqual([
      { url: "", lastmod: PAGE_LASTMOD["/"].lastmod },
      { url: "privacy", lastmod: PAGE_LASTMOD["/privacy"].lastmod },
      { url: "unknown" },
    ]);
  });

  it("is wired into the VitePress sitemap config", () => {
    expect(config.sitemap?.transformItems).toBe(addLastmod);
  });
});
