import { afterEach, describe, it, expect } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "vitepress";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SITE_PAGE_SOURCES = ["index.md", "privacy.md"];
// Stands in for gitignored local notes such as _scratch.md, so the exclusion is
// exercised whether or not any exist on this machine.
const LOCAL_NOTE_PROBE = resolve(PROJECT_ROOT, "_src-exclude-probe.md");
// Stand in for the markdown a failed e2e run leaves behind, nested as Playwright
// writes it.
const PLAYWRIGHT_OUTPUT_PROBES = [
  "playwright-report/data/src-exclude-probe.md",
  "test-results/src-exclude-probe/error-context.md",
].map((path) => resolve(PROJECT_ROOT, path));

// The probes plus whichever directories had to be created to hold them, so a
// real report already on disk survives the cleanup.
const createdPaths: string[] = [];

function writeProbe(path: string) {
  const createdDirectory = mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "# probe\n");
  createdPaths.push(path);
  if (createdDirectory) {
    createdPaths.push(createdDirectory);
  }
}

afterEach(() => {
  createdPaths
    .splice(0)
    .forEach((path) => rmSync(path, { recursive: true, force: true }));
});

describe("VitePress srcExclude", () => {
  it("builds only index.md and privacy.md, so README.md and local _*.md notes never reach the build or sitemap", async () => {
    writeProbe(LOCAL_NOTE_PROBE);
    const siteConfig = await resolveConfig(PROJECT_ROOT, "build", "production");
    expect([...siteConfig.pages].sort()).toEqual(SITE_PAGE_SOURCES);
  });

  it("ignores markdown in the Playwright output folders, so a failed e2e run cannot break the next build", async () => {
    PLAYWRIGHT_OUTPUT_PROBES.forEach(writeProbe);
    const siteConfig = await resolveConfig(PROJECT_ROOT, "build", "production");
    expect([...siteConfig.pages].sort()).toEqual(SITE_PAGE_SOURCES);
  });
});
