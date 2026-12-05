import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const readRepoFile = (relativePath: string) =>
  readFileSync(resolve(process.cwd(), relativePath), "utf8");

const SYNC_SECTION =
  /# np-sync:begin repo-specific\r?\n([\s\S]*?)# np-sync:end repo-specific/;

const repoSpecificSection = (hookPath: string) => {
  const match = readRepoFile(hookPath).match(SYNC_SECTION);
  if (!match) {
    throw new Error(`No repo-specific np-sync section in ${hookPath}`);
  }
  return match[1];
};

describe("synced templates from @neon-pixels/scripts", () => {
  it("runs the drift check as a step of the ci job", () => {
    const workflow = readRepoFile(".github/workflows/ci.yml");
    const ciJob = workflow.match(/^ {2}ci:\r?\n([\s\S]*?)(?=^ {2}e2e:)/m)?.[1];
    expect(ciJob).toMatch(
      /^\s+run: npx --no-install np-sync-templates --stack vitepress --check$/m,
    );
  });

  it("keeps the dotenvx check and the fail-closed gitleaks check in pre-commit", () => {
    const section = repoSpecificSection(".husky/pre-commit");
    expect(section).toContain("npx dotenvx ext precommit");
    expect(section).toMatch(/command -v gitleaks[\s\S]*exit 1/);
  });

  it("keeps the pinning and asset-version checks in pre-push", () => {
    const section = repoSpecificSection(".husky/pre-push");
    expect(section).toContain("np-check-action-pinning");
    expect(section).toContain("npm run check:asset-version-bump -- --local");
  });

  it("assigns grimicorn on both Dependabot ecosystems", () => {
    const ecosystemBlocks = readRepoFile(".github/dependabot.yml")
      .split(/^\s*- package-ecosystem:/m)
      .slice(1);
    expect(ecosystemBlocks).toHaveLength(2);
    ecosystemBlocks.forEach((block) => {
      expect(block).toMatch(/^\s+- grimicorn$/m);
    });
  });

  it("declares the synced engines range", () => {
    const manifest = JSON.parse(readRepoFile("package.json"));
    expect(manifest.engines.node).toBe("^22.18.0 || ^24.0.0 || >=26.0.0");
  });
});
