import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PACKAGES_WORKFLOWS, readWorkflowJob } from "./helpers/workflow-job";

// Every call into the shared neonpixels-studio/packages workflows must run the
// same reviewed commit and the same @neon-pixels/scripts release this repo has
// installed, so the workflows and the local bins cannot drift apart.
const ROOT = process.cwd();
const WORKFLOWS_DIR = resolve(ROOT, ".github/workflows");
const YAML_FILE_PATTERN = /\.ya?ml$/;
const PACKAGES_USES_PATTERN = new RegExp(
  `^\\s*uses:\\s*${escapeRegExp(PACKAGES_WORKFLOWS)}/(\\S+?)@(\\S+)(.*)$`,
  "gm",
);
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;
const TRAILING_COMMENT_PATTERN = /^\s+#\s*\S/;
const SCRIPTS_VERSION_PATTERN =
  /^\s*scripts-version:\s*["']?([^\s"']+)["']?\s*$/gm;
const SCRIPTS_PACKAGE = "@neon-pixels/scripts";
const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readWorkflows() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((file) => YAML_FILE_PATTERN.test(file))
    .map((file) => ({
      file,
      source: readFileSync(resolve(WORKFLOWS_DIR, file), "utf8"),
    }));
}

function sharedCalls() {
  return readWorkflows().flatMap(({ file, source }) =>
    [...source.matchAll(PACKAGES_USES_PATTERN)].map((match) => ({
      file,
      workflow: match[1],
      ref: match[2],
      trailing: match[3],
    })),
  );
}

function scriptsVersionInputs() {
  return readWorkflows().flatMap(({ file, source }) =>
    [...source.matchAll(SCRIPTS_VERSION_PATTERN)].map((match) => ({
      file,
      version: match[1],
    })),
  );
}

function installedScriptsVersion() {
  const manifest = JSON.parse(
    readFileSync(resolve(ROOT, "package.json"), "utf8"),
  );
  return manifest.devDependencies[SCRIPTS_PACKAGE] as string;
}

describe("shared workflow pins", () => {
  it("calls the shared workflows this repo adopted", () => {
    const names = sharedCalls().map((call) => call.workflow);
    expect(names).toEqual(
      expect.arrayContaining([
        "gitleaks.yml",
        "dependency-audit.yml",
        "lighthouse.yml",
        "production-deploy-decide.yml",
        "production-deploy-trigger.yml",
      ]),
    );
  });

  it("gates the deploy decision on a successful ci.yml run", () => {
    const source = readFileSync(
      resolve(WORKFLOWS_DIR, "weekly-production-deploy.yml"),
      "utf8",
    );
    const job = readWorkflowJob(source, "decide");
    expect(job).toContain("/production-deploy-decide.yml@");
    expect(job).toMatch(/^ {6}require-ci-workflow: ci\.yml$/m);
  });

  it.each(
    sharedCalls().map((call) => [call.file, call.workflow, call] as const),
  )(
    "%s pins %s to a full commit SHA with a trailing comment",
    (_file, _workflow, call) => {
      expect(call.ref).toMatch(FULL_SHA_PATTERN);
      expect(call.trailing).toMatch(TRAILING_COMMENT_PATTERN);
    },
  );

  it("pins every call to the same commit", () => {
    const commits = new Set(sharedCalls().map((call) => call.ref));
    expect([...commits]).toHaveLength(1);
  });
});

describe("scripts-version inputs", () => {
  it("installs @neon-pixels/scripts at an exact version", () => {
    expect(installedScriptsVersion()).toMatch(EXACT_VERSION_PATTERN);
  });

  it("has at least one scripts-version input to check", () => {
    expect(scriptsVersionInputs().length).toBeGreaterThan(0);
  });

  it("runs every scripts-version input at the installed version", () => {
    const installed = installedScriptsVersion();
    const mismatched = scriptsVersionInputs().filter(
      (input) => input.version !== installed,
    );
    expect(mismatched).toEqual([]);
  });
});
