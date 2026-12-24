import { describe, it, expect, afterAll } from "vitest";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { readWorkflowJob } from "./helpers/workflow-job";

// Runs ci.yml's Lint step script with stubbed tools to see which commit
// `fallow audit` compares against on each event.
const workflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/ci.yml"),
  "utf8",
);
const LINT_SCRIPT_PATTERN =
  /- name: Lint\r?\n[\s\S]*?run: \|\r?\n([\s\S]*?)(?=\r?\n\r?\n {6}- name:)/;
const lintScript = readWorkflowJob(workflow, "ci").match(
  LINT_SCRIPT_PATTERN,
)?.[1];

const stubDirectory = mkdtempSync(join(tmpdir(), "ci-audit-base-"));
const STUBS = {
  npm: "exit 0",
  git: "exit 0",
  npx: 'echo "$*"',
  gh: 'echo "$STUB_GREEN_SHA"',
};
Object.entries(STUBS).forEach(([name, body]) => {
  const path = join(stubDirectory, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
});

afterAll(() => {
  rmSync(stubDirectory, { recursive: true, force: true });
});

function runLint(env: Record<string, string>) {
  expect(lintScript).toBeDefined();
  return spawnSync("bash", ["-eo", "pipefail", "-c", lintScript!], {
    env: { PATH: `${stubDirectory}:${process.env.PATH}`, ...env },
    encoding: "utf8",
  });
}

const SHAS = {
  PR_BASE_SHA: "pull-request-base",
  PUSH_BEFORE_SHA: "push-before",
  STUB_GREEN_SHA: "last-green-push",
};

describe("ci.yml fallow audit base", () => {
  it.each([
    ["pull_request", "pull-request-base"],
    ["push", "push-before"],
    ["workflow_dispatch", "last-green-push"],
  ])("audits a %s run from %s", (event, base) => {
    const result = runLint({ ...SHAS, EVENT_NAME: event });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(`fallow audit --base ${base}`);
  });

  it("fails a manual run when there is no green push run to audit from", () => {
    const result = runLint({
      ...SHAS,
      STUB_GREEN_SHA: "",
      EVENT_NAME: "workflow_dispatch",
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("fallow audit");
  });
});
