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

// Runs the ci.yml step scripts that choose what `fallow audit` compares against,
// with the external tools stubbed.
const workflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/ci.yml"),
  "utf8",
);
const job = readWorkflowJob(workflow, "ci");

function readStep(name: string) {
  const step = job
    .split(/^ {6}- /m)
    .find((block) => block.startsWith(`name: ${name}\n`));
  expect(step).toBeDefined();
  return step!;
}

function readScript(name: string) {
  return readStep(name).split("run: |\n")[1];
}

const stubDirectory = mkdtempSync(join(tmpdir(), "ci-audit-base-"));
// The gh stub only answers the query for main's last successful push run.
const STUBS = {
  npm: "exit 0",
  npx: 'echo "$*"',
  git: 'exit "${STUB_GIT_STATUS:-0}"',
  gh: [
    'case "$2" in',
    '  *"workflows/ci.yml/runs?branch=main&event=push&status=success&"*) ;;',
    "  *) exit 2 ;;",
    "esac",
    'echo "$STUB_GREEN_SHA"',
    'exit "${STUB_GH_STATUS:-0}"',
  ].join("\n"),
};
Object.entries(STUBS).forEach(([name, body]) => {
  const path = join(stubDirectory, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
});

afterAll(() => {
  rmSync(stubDirectory, { recursive: true, force: true });
});

function runScript(name: string, env: Record<string, string>) {
  return spawnSync("bash", ["-eo", "pipefail", "-c", readScript(name)], {
    env: { PATH: `${stubDirectory}:${process.env.PATH}`, ...env },
    encoding: "utf8",
  });
}

describe("ci.yml fallow audit base", () => {
  it.each([
    ["pull_request", "pull-request-base"],
    ["push", "push-before"],
    ["workflow_dispatch", "last-green-push"],
  ])("audits a %s run from %s", (event, base) => {
    const result = runScript("Lint", {
      EVENT_NAME: event,
      PR_BASE_SHA: "pull-request-base",
      PUSH_BEFORE_SHA: "push-before",
      GREEN_PUSH_SHA: "last-green-push",
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(`fallow audit --base ${base}`);
  });

  it("feeds Lint from the lookup, which only runs on manual runs", () => {
    const lookup = readStep("Find the last green push run");
    expect(lookup).toContain("id: green-push");
    expect(lookup).toContain("if: github.event_name == 'workflow_dispatch'");
    expect(readStep("Lint")).toContain(
      "GREEN_PUSH_SHA: ${{ steps.green-push.outputs.sha }}",
    );
  });

  function runLookup(env: Record<string, string>) {
    const output = join(stubDirectory, "github-output");
    writeFileSync(output, "");
    const result = runScript("Find the last green push run", {
      STUB_GREEN_SHA: "last-green-push",
      GITHUB_OUTPUT: output,
      ...env,
    });
    return { status: result.status, output: readFileSync(output, "utf8") };
  }

  it("outputs the last green push commit", () => {
    expect(runLookup({})).toEqual({
      status: 0,
      output: "sha=last-green-push\n",
    });
  });

  it.each([
    ["there is no green push run", { STUB_GREEN_SHA: "" }],
    ["the commit is not in the checkout", { STUB_GIT_STATUS: "1" }],
    ["the API call fails", { STUB_GH_STATUS: "1" }],
  ])("fails when %s", (_reason, env) => {
    const result = runLookup(env);
    expect(result.status).not.toBe(0);
    expect(result.output).toBe("");
  });
});
