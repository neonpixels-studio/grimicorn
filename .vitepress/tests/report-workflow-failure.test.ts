import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { readWorkflowJob } from "./helpers/workflow-job";
import {
  FAILURE_LABEL,
  WorkflowFailureReportError,
  buildFailureBody,
  buildIssueTitle,
  buildRunUrl,
  createGhAdapter,
  findExistingIssue,
  main,
  readConfig,
  reportFailure,
} from "../../scripts/report-workflow-failure.mjs";

const WORKFLOWS_DIR = resolve(process.cwd(), ".github/workflows");
const NEW_ISSUE_NUMBER = 77;

const ENVIRONMENT = {
  GITHUB_WORKFLOW: "Weekly production deploy",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_REPOSITORY: "owner/repo",
  GITHUB_RUN_ID: "12345",
  GITHUB_EVENT_NAME: "schedule",
  GITHUB_SHA: "abc123",
};

function fakeGh(openIssues: Array<{ number: number; title: string }> = []) {
  return {
    ensureLabel: vi.fn(async () => {}),
    listOpenIssues: vi.fn(async () => openIssues),
    commentOnIssue: vi.fn(async () => {}),
    createIssue: vi.fn(async (_issue: object) => NEW_ISSUE_NUMBER),
  };
}

describe("message builders", () => {
  it("titles the issue after the workflow", () => {
    expect(buildIssueTitle("Security")).toBe("Security workflow failed");
  });

  it("links the failed run", () => {
    expect(
      buildRunUrl({
        serverUrl: "https://github.com",
        repository: "owner/repo",
        runId: "9",
      }),
    ).toBe("https://github.com/owner/repo/actions/runs/9");
  });

  it("names the workflow, event, commit and run in the body", () => {
    const body = buildFailureBody({
      workflowName: "Security",
      runUrl: "https://example.com/run",
      eventName: "schedule",
      sha: "abc123",
    });
    expect(body).toContain("**Security**");
    expect(body).toContain("`schedule`");
    expect(body).toContain("`abc123`");
    expect(body).toContain("https://example.com/run");
  });
});

describe("findExistingIssue", () => {
  it("matches only the exact title", () => {
    const issues = [
      { number: 1, title: "Security workflow failed (old)" },
      { number: 2, title: "Security workflow failed" },
    ];
    expect(findExistingIssue(issues, "Security workflow failed")?.number).toBe(
      2,
    );
    expect(findExistingIssue(issues, "Other workflow failed")).toBeUndefined();
  });
});

describe("reportFailure", () => {
  it("creates a labeled issue when none is open", async () => {
    const gh = fakeGh();
    const result = await reportFailure({ gh, title: "T", body: "B" });
    expect(result).toEqual({ action: "created", number: NEW_ISSUE_NUMBER });
    expect(gh.createIssue).toHaveBeenCalledWith({
      title: "T",
      body: "B",
      label: FAILURE_LABEL,
    });
    expect(gh.commentOnIssue).not.toHaveBeenCalled();
  });

  it("comments on the open issue instead of opening a duplicate", async () => {
    const gh = fakeGh([{ number: 5, title: "T" }]);
    const result = await reportFailure({ gh, title: "T", body: "B" });
    expect(result).toEqual({ action: "commented", number: 5 });
    expect(gh.commentOnIssue).toHaveBeenCalledWith(5, "B");
    expect(gh.createIssue).not.toHaveBeenCalled();
  });

  it("opens a separate issue when only another workflow's issue is open", async () => {
    const gh = fakeGh([{ number: 5, title: "Other workflow failed" }]);
    const result = await reportFailure({ gh, title: "T", body: "B" });
    expect(result.action).toBe("created");
  });

  it("ensures the label exists and searches by it before deciding", async () => {
    const gh = fakeGh();
    await reportFailure({ gh, title: "T", body: "B" });
    expect(gh.ensureLabel).toHaveBeenCalledWith(FAILURE_LABEL);
    expect(gh.listOpenIssues).toHaveBeenCalledWith(FAILURE_LABEL);
  });

  it("propagates a gh failure instead of reporting success", async () => {
    const gh = fakeGh();
    gh.createIssue.mockRejectedValue(new Error("boom"));
    await expect(reportFailure({ gh, title: "T", body: "B" })).rejects.toThrow(
      "boom",
    );
  });
});

describe("createGhAdapter", () => {
  it("lists open labeled issues as parsed JSON", () => {
    const run = vi.fn((_args: string[]) => '[{"number":3,"title":"T"}]');
    const issues = createGhAdapter(run).listOpenIssues(FAILURE_LABEL);
    expect(issues).toEqual([{ number: 3, title: "T" }]);
    const args = run.mock.calls[0][0];
    expect(args.slice(0, 2)).toEqual(["issue", "list"]);
    expect(args).toContain(FAILURE_LABEL);
    expect(args).toContain("open");
  });

  it("creates the issue with the label and parses the number from the URL", () => {
    const run = vi.fn(
      (_args: string[]) => "https://github.com/owner/repo/issues/42\n",
    );
    const number = createGhAdapter(run).createIssue({
      title: "T",
      body: "B",
      label: FAILURE_LABEL,
    });
    expect(number).toBe(42);
    const args = run.mock.calls[0][0];
    expect(args.slice(0, 2)).toEqual(["issue", "create"]);
    expect(args).toContain(FAILURE_LABEL);
  });

  it.each(["unexpected output", "", "   \n", "https://github.com/o/r/issues/"])(
    "fails loudly on gh output %j",
    (output) => {
      const run = vi.fn((_args: string[]) => output);
      expect(() =>
        createGhAdapter(run).createIssue({ title: "T", body: "B", label: "L" }),
      ).toThrow(WorkflowFailureReportError);
    },
  );

  it("comments by issue number", () => {
    const run = vi.fn((_args: string[]) => "");
    createGhAdapter(run).commentOnIssue(5, "B");
    expect(run).toHaveBeenCalledWith(["issue", "comment", "5", "--body", "B"]);
  });

  it("forces label creation so an existing label is not an error", () => {
    const run = vi.fn((_args: string[]) => "");
    createGhAdapter(run).ensureLabel(FAILURE_LABEL);
    const args = run.mock.calls[0][0];
    expect(args.slice(0, 3)).toEqual(["label", "create", FAILURE_LABEL]);
    expect(args).toContain("--force");
  });
});

describe("readConfig", () => {
  it("derives the title and body from the Actions environment", () => {
    const { title, body } = readConfig(ENVIRONMENT);
    expect(title).toBe("Weekly production deploy workflow failed");
    expect(body).toContain("https://github.com/owner/repo/actions/runs/12345");
  });

  it.each(Object.keys(ENVIRONMENT))("requires %s", (name) => {
    expect(() => readConfig({ ...ENVIRONMENT, [name]: "" })).toThrow(
      WorkflowFailureReportError,
    );
  });
});

describe("main", () => {
  it("reports through the injected adapter and logs the outcome", async () => {
    const gh = fakeGh();
    const log = vi.fn();
    const result = await main(ENVIRONMENT, gh as never, log);
    expect(result.action).toBe("created");
    expect(log).toHaveBeenCalledWith(`created issue #${NEW_ISSUE_NUMBER}`);
  });
});

// Other jobs that may also hold issues: write: the reusable deploy call files its
// own failure issue, so it needs the scope the reusable workflow requests, and
// the security.txt remind job manages its reminder issue.
const OTHER_JOB_ISSUES_WRITE_COUNT: Record<string, number> = {
  "weekly-production-deploy.yml": 1,
  "security.yml": 0,
  "security-txt-expiry.yml": 1,
};

describe.each(Object.keys(OTHER_JOB_ISSUES_WRITE_COUNT))(
  "%s failure notification job",
  (fileName) => {
    const workflow = readFileSync(resolve(WORKFLOWS_DIR, fileName), "utf8");
    const afterHeader = workflow.split("\n  notify-failure:")[1] ?? "";
    const job = afterHeader.split(/\n {2}[\w-]+:/)[0];
    const otherJobs = workflow.replace(`\n  notify-failure:${job}`, "");

    it("exists and runs only when a needed job failed", () => {
      expect(job).not.toBe("");
      expect(job).toMatch(/^ {4}needs: \[[^\]]+\]/m);
      expect(job).toMatch(
        /^ {4}if: .*(failure\(\)|always\(\) && .*result == 'failure')/m,
      );
    });

    it("never fires for pull requests and only on main", () => {
      expect(job).toContain("github.event_name != 'pull_request'");
      expect(job).toContain("github.ref == 'refs/heads/main'");
    });

    it("grants issues: write on this job only", () => {
      expect(job).toMatch(/^ {6}issues: write$/m);
      expect(otherJobs.match(/issues: write/g) ?? []).toHaveLength(
        OTHER_JOB_ISSUES_WRITE_COUNT[fileName],
      );
    });

    it("runs the reporting script with the workflow token", () => {
      expect(job).toContain("run: node scripts/report-workflow-failure.mjs");
      expect(job).toContain("GH_TOKEN: ${{ github.token }}");
    });
  },
);

describe("security-txt-expiry.yml notify-failure wiring", () => {
  const workflow = readFileSync(
    resolve(WORKFLOWS_DIR, "security-txt-expiry.yml"),
    "utf8",
  );
  const job = readWorkflowJob(workflow, "notify-failure");

  it("watches the remind job, the only other job", () => {
    const jobsSection = workflow.split(/^jobs:\r?\n/m)[1] ?? "";
    const jobNames = [...jobsSection.matchAll(/^ {2}([\w-]+):/gm)].map(
      (match) => match[1],
    );
    expect(jobNames).toEqual(["remind", "notify-failure"]);
    expect(job).toMatch(/^ {4}needs: \[remind\]$/m);
  });

  // A hung step has to end as a failure, not as a cancelled job.
  it("times out every remind step before the job itself", () => {
    const remind = readWorkflowJob(workflow, "remind");
    const steps = (remind.split(/^ {4}steps:\r?\n/m)[1] ?? "").split(
      /^ {6}- /m,
    );
    const stepLimits = steps
      .slice(1)
      .map((step) =>
        Number(step.match(/^ {8}timeout-minutes: (\d+)$/m)?.[1] ?? NaN),
      );
    const jobLimit = Number(remind.match(/^ {4}timeout-minutes: (\d+)$/m)?.[1]);

    expect(stepLimits.length).toBeGreaterThan(0);
    expect(stepLimits.reduce((total, limit) => total + limit, 0)).toBeLessThan(
      jobLimit,
    );
  });

  // failure() is false after a successful or skipped run, so nothing is opened.
  // always() or !cancelled() would break that.
  it("is gated on failure() alone", () => {
    expect(job).toMatch(
      /^ {4}if: \$\{\{ failure\(\) && github\.event_name != 'pull_request' && github\.ref == 'refs\/heads\/main' \}\}$/m,
    );
  });

  it("asks for no permission beyond reading contents and writing issues", () => {
    const permissions = job.match(/^ {4}permissions:\n((?: {6}.+\n)+)/m)?.[1];
    expect(permissions?.trim().split(/\n\s*/)).toEqual([
      "contents: read",
      "issues: write",
    ]);
  });
});
