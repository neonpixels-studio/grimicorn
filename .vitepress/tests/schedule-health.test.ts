import { describe, it, expect, afterAll } from "vitest";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { readWorkflowJob } from "./helpers/workflow-job";

const WORKFLOWS_DIR = resolve(process.cwd(), ".github/workflows");
const YAML_FILE_PATTERN = /\.ya?ml$/;
// A schedule trigger cannot exist without a cron entry, in block or flow style.
const CRON_PATTERN = /^[^#\n]*\bcron["']?\s*:/m;

function readWorkflow(fileName: string) {
  return readFileSync(join(WORKFLOWS_DIR, fileName), "utf8");
}

const scheduledWorkflows = readdirSync(WORKFLOWS_DIR)
  .filter((fileName) => YAML_FILE_PATTERN.test(fileName))
  .filter((fileName) => CRON_PATTERN.test(readWorkflow(fileName)))
  .sort();

const job = readWorkflowJob(readWorkflow("ci.yml"), "schedule-health");
const listedWorkflows =
  job
    .match(/^\s+SCHEDULED_WORKFLOWS: (.+)$/m)?.[1]
    .trim()
    .split(/\s+/) ?? [];
const script = job.split("run: |\n")[1];

// The gh stub answers each workflow's state from STUB_STATE_<file name>,
// defaulting to active; the value "unreadable" makes the read fail.
const stubDirectory = mkdtempSync(join(tmpdir(), "schedule-health-"));
const ghStubPath = join(stubDirectory, "gh");
writeFileSync(
  ghStubPath,
  [
    "#!/bin/sh",
    'case "$2" in',
    '  "repos/owner/repo/actions/workflows/"*) ;;',
    "  *) exit 2 ;;",
    "esac",
    'key=$(basename "$2" | tr ".-" "__")',
    'eval "state=\\${STUB_STATE_${key}:-active}"',
    '[ "$state" = "unreadable" ] && exit 1',
    'echo "$state"',
  ].join("\n"),
);
chmodSync(ghStubPath, 0o755);

afterAll(() => {
  rmSync(stubDirectory, { recursive: true, force: true });
});

function stubKey(fileName: string) {
  return `STUB_STATE_${fileName.replace(/[.-]/g, "_")}`;
}

function runCheck(states: Record<string, string> = {}) {
  const stubStates = Object.fromEntries(
    Object.entries(states).map(([fileName, state]) => [
      stubKey(fileName),
      state,
    ]),
  );
  return spawnSync("bash", ["-e", "-c", script], {
    env: {
      PATH: `${stubDirectory}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "owner/repo",
      SCHEDULED_WORKFLOWS: listedWorkflows.join(" "),
      ...stubStates,
    },
    encoding: "utf8",
  });
}

function errorLines(output: string) {
  return output.split("\n").filter((line) => line.startsWith("::error"));
}

describe("schedule-health job in ci.yml", () => {
  it("exists and runs on every event except pull requests", () => {
    expect(job).toMatch(/if: github\.event_name != 'pull_request'/);
  });

  it("lists every workflow that has a schedule trigger", () => {
    expect(scheduledWorkflows).toContain("security.yml");
    expect([...listedWorkflows].sort()).toEqual(scheduledWorkflows);
  });

  it("passes when every scheduled workflow is active", () => {
    const result = runCheck();
    expect(result.status).toBe(0);
    expect(errorLines(result.stdout)).toEqual([]);
    scheduledWorkflows.forEach((fileName) => {
      expect(result.stdout).toContain(`${fileName} state: active`);
    });
  });

  it.each(scheduledWorkflows)("fails and names an inactive %s", (fileName) => {
    const result = runCheck({ [fileName]: "disabled_inactivity" });
    const errors = errorLines(result.stdout);
    expect(result.status).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`${fileName} is 'disabled_inactivity'`);
  });

  it("reports every inactive workflow in one run", () => {
    const result = runCheck(
      Object.fromEntries(
        scheduledWorkflows.map((fileName) => [fileName, "disabled_manually"]),
      ),
    );
    const errors = errorLines(result.stdout);
    expect(result.status).toBe(1);
    expect(errors).toHaveLength(scheduledWorkflows.length);
    listedWorkflows.forEach((fileName, index) => {
      expect(errors[index]).toContain(`${fileName} is 'disabled_manually'`);
    });
  });

  it("reports a failed read as unreadable and still checks the rest", () => {
    const [first, second] = listedWorkflows;
    const result = runCheck({
      [first]: "unreadable",
      [second]: "disabled_inactivity",
    });
    const errors = errorLines(result.stdout);
    expect(result.status).toBe(1);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain(`Could not read the state of ${first}`);
    expect(errors[0]).not.toContain("inactive");
    expect(errors[1]).toContain(`${second} is 'disabled_inactivity'`);
  });

  it("only needs read access to actions", () => {
    expect(job).toMatch(/permissions:\r?\n\s+actions: read/);
    expect(job).not.toMatch(/: write/);
  });
});
