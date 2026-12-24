import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { PACKAGES_WORKFLOWS, readWorkflowJob } from "./helpers/workflow-job";

const NETLIFY_CONFIG_PATH = resolve(process.cwd(), "netlify.toml");
const DEPLOY_WORKFLOW_PATH = resolve(
  process.cwd(),
  ".github/workflows/weekly-production-deploy.yml",
);

const PRODUCTION_CONTEXT_PATTERN =
  /^\[context\.production\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m;
const IGNORE_LINE_PATTERN = /^\s*ignore\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/m;
const CRON_PATTERN = /^\s*-\s*cron:\s*"([^"]+)"/m;

function readProductionContext() {
  const config = readFileSync(NETLIFY_CONFIG_PATH, "utf8");
  const match = config.match(PRODUCTION_CONTEXT_PATTERN);
  if (!match) {
    throw new Error("netlify.toml has no [context.production] table");
  }
  return match[1];
}

describe("netlify.toml production gate", () => {
  it("never declares ignore at build level", () => {
    const config = readFileSync(NETLIFY_CONFIG_PATH, "utf8");
    const buildSection = config.match(/^\[build\]\s*$([\s\S]*?)(?=^\[)/m)?.[1];
    expect(buildSection).toBeDefined();
    expect(buildSection).not.toMatch(/^\s*ignore\s*=/m);
  });

  function runIgnoreCommand(hookTitle: string | undefined) {
    const rawCommand = readProductionContext().match(IGNORE_LINE_PATTERN)?.[1];
    expect(rawCommand).toBeDefined();
    const command = rawCommand!.replace(/\\"/g, '"');
    const env: Record<string, string> = { PATH: process.env.PATH ?? "" };
    if (hookTitle !== undefined) {
      env.INCOMING_HOOK_TITLE = hookTitle;
    }
    return spawnSync("sh", ["-c", command], { env }).status;
  }

  it("builds (exit 1) when triggered by a build hook", () => {
    expect(runIgnoreCommand("Weekly production deploy")).toBe(1);
  });

  it("cancels the build (exit 0) when no hook triggered it", () => {
    expect(runIgnoreCommand(undefined)).toBe(0);
    expect(runIgnoreCommand("")).toBe(0);
  });
});

const NETLIFY_SECRETS = [
  "NETLIFY_BUILD_HOOK_URL",
  "NETLIFY_AUTH_TOKEN",
  "NETLIFY_SITE_ID",
];

describe("weekly-production-deploy workflow", () => {
  const workflow = readFileSync(DEPLOY_WORKFLOW_PATH, "utf8");

  it("runs on Mondays 14:00 UTC and on manual dispatch", () => {
    expect(workflow.match(CRON_PATTERN)?.[1]).toBe("0 14 * * 1");
    expect(workflow).toMatch(/^ {2}workflow_dispatch:/m);
  });

  it("never inherits secrets", () => {
    expect(workflow).not.toContain("secrets: inherit");
  });

  it("only ever reads a secret through a named secret or env line", () => {
    const secretLines = workflow
      .split("\n")
      .filter((line) => line.includes("${{ secrets."));
    expect(secretLines.length).toBeGreaterThan(0);
    secretLines.forEach((line) => {
      expect(line).toMatch(/^\s+[A-Z_]+: \$\{\{ secrets\.[A-Z_]+ \}\}\s*$/);
    });
  });
});

function readPermissions(job: string) {
  const permissions = job.match(/permissions:\r?\n((?: {6}\S.*\r?\n)+)/)?.[1];
  return permissions
    ?.split("\n")
    .filter(Boolean)
    .map((line) => line.trim());
}

describe("weekly-production-deploy decide job", () => {
  const workflow = readFileSync(DEPLOY_WORKFLOW_PATH, "utf8");
  const job = readWorkflowJob(workflow, "decide");

  it("calls the shared decide workflow", () => {
    expect(job).toContain(
      `uses: ${PACKAGES_WORKFLOWS}/production-deploy-decide.yml@`,
    );
    expect(job).toMatch(/^ {6}scripts-version: \S+$/m);
  });

  it("requires a successful ci.yml run for the commit", () => {
    expect(job).toMatch(/^ {6}require-ci-workflow: ci\.yml$/m);
  });

  it("names a CI workflow that exists and can be dispatched", () => {
    const ciWorkflow = readFileSync(
      resolve(process.cwd(), ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(ciWorkflow).toMatch(/^ {2}workflow_dispatch:/m);
  });

  it("is skipped when only verifying an existing deploy", () => {
    expect(job).toContain("if: ${{ inputs.verify_deploy_id == '' }}");
  });

  it("grants exactly the permissions the shared workflow needs", () => {
    expect(readPermissions(job)).toEqual(["contents: read", "actions: read"]);
  });

  it.each(["NETLIFY_AUTH_TOKEN", "NETLIFY_SITE_ID"])(
    "passes %s by name",
    (secret) => {
      expect(job).toContain(`${secret}: \${{ secrets.${secret} }}`);
    },
  );
});

describe("weekly-production-deploy deploy job", () => {
  const workflow = readFileSync(DEPLOY_WORKFLOW_PATH, "utf8");
  const job = readWorkflowJob(workflow, "deploy");

  function shouldDeploy({
    result = "success",
    skip = "false",
    verifyDeployId = "",
    runCancelled = false,
    ref = "refs/heads/main",
  }) {
    const expression = job.match(/^ {4}if: \$\{\{ (.+) \}\}\s*$/m)?.[1];
    expect(expression).toBeDefined();
    const evaluate = new Function(
      "cancelled",
      "needs",
      "inputs",
      "github",
      `return ${expression};`,
    );
    return evaluate(
      () => runCancelled,
      { decide: { result, outputs: { skip } } },
      { verify_deploy_id: verifyDeployId },
      { ref },
    );
  }

  it("calls the shared trigger workflow after the decision", () => {
    expect(job).toContain(
      `uses: ${PACKAGES_WORKFLOWS}/production-deploy-trigger.yml@`,
    );
    expect(job).toMatch(/^ {4}needs: decide$/m);
    expect(job).toMatch(/^ {6}scripts-version: \S+$/m);
  });

  it("hands the decided commit and result to the trigger workflow", () => {
    expect(job).toContain("expected-sha: ${{ needs.decide.outputs.sha }}");
    expect(job).toContain("pre-deploy-result: ${{ needs.decide.result }}");
  });

  it("deploys a commit the decision did not skip", () => {
    expect(shouldDeploy({})).toBe(true);
  });

  it("skips a commit that is already live", () => {
    expect(shouldDeploy({ skip: "true" })).toBe(false);
  });

  it.each(["failure", "cancelled"])(
    "still runs after a %s decision so the failure issue is filed",
    (result) => {
      expect(shouldDeploy({ result, skip: "" })).toBe(true);
    },
  );

  it("stays off refs other than main", () => {
    expect(
      shouldDeploy({ result: "skipped", skip: "", ref: "refs/heads/other" }),
    ).toBe(false);
  });

  it("stays out of verify-only and cancelled runs", () => {
    expect(
      shouldDeploy({
        result: "skipped",
        skip: "",
        verifyDeployId: "0123456789abcdef01234567",
      }),
    ).toBe(false);
    expect(shouldDeploy({ runCancelled: true })).toBe(false);
  });

  it("grants exactly the permissions the shared workflow needs", () => {
    expect(readPermissions(job)).toEqual(["contents: read", "issues: write"]);
  });

  it.each(NETLIFY_SECRETS)("passes %s by name", (secret) => {
    expect(job).toContain(`${secret}: \${{ secrets.${secret} }}`);
  });
});

describe("weekly-production-deploy verify-only job", () => {
  const workflow = readFileSync(DEPLOY_WORKFLOW_PATH, "utf8");
  const job = readWorkflowJob(workflow, "verify");

  it("declares an optional verify_deploy_id dispatch input", () => {
    const dispatch = workflow
      .split("workflow_dispatch:")[1]
      .split("\nconcurrency:")[0];
    expect(dispatch).toMatch(/^ {6}verify_deploy_id:/m);
    expect(dispatch).toMatch(/required: false/);
  });

  it("only runs on main when verify_deploy_id is set", () => {
    expect(job).toContain(
      "if: github.ref == 'refs/heads/main' && inputs.verify_deploy_id != ''",
    );
  });

  it("allows enough time for the Netlify build to be polled", () => {
    const minutes = Number(job.match(/^ {4}timeout-minutes:\s*(\d+)/m)?.[1]);
    expect(minutes).toBeGreaterThanOrEqual(25);
  });

  it("checks out and sets up Node so the bin is installed", () => {
    expect(job).toContain("actions/checkout@");
    expect(job).toContain("uses: ./.github/actions/setup-node-project");
  });

  it("runs the shared verify bin with the input on an env line", () => {
    expect(job).toContain("run: npx --no-install np-verify-netlify-deploy");
    expect(job).toContain(
      "NETLIFY_VERIFY_DEPLOY_ID: ${{ inputs.verify_deploy_id }}",
    );
    expect(job).toContain(
      "NETLIFY_AUTH_TOKEN: ${{ secrets.NETLIFY_AUTH_TOKEN }}",
    );
    expect(job).toContain("NETLIFY_SITE_ID: ${{ secrets.NETLIFY_SITE_ID }}");
  });

  it("triggers nothing: no build hook secret reaches this job", () => {
    expect(job).not.toContain("NETLIFY_BUILD_HOOK_URL");
  });

  it("only references the input on env lines, never in a run script", () => {
    const inputLines = workflow
      .split("\n")
      .filter((line) => line.includes("${{ inputs."));
    expect(inputLines.length).toBeGreaterThan(0);
    inputLines.forEach((line) => {
      expect(line).toMatch(
        /^\s+(if: .*|[A-Z_]+: \$\{\{ inputs\.[a-z_]+ \}\})\s*$/,
      );
    });
  });
});

describe("weekly-production-deploy notify-failure condition", () => {
  const workflow = readFileSync(DEPLOY_WORKFLOW_PATH, "utf8");
  const NOTIFY_IF_PATTERN =
    /^ {2}notify-failure:[\s\S]*?^ {4}if: \$\{\{ (.+) \}\}\s*$/m;

  function shouldNotify(
    verifyResult: string,
    eventName = "workflow_dispatch",
    ref = "refs/heads/main",
  ) {
    const expression = workflow.match(NOTIFY_IF_PATTERN)?.[1];
    expect(expression).toBeDefined();
    const evaluate = new Function(
      "always",
      "needs",
      "github",
      `return ${expression};`,
    );
    return evaluate(
      () => true,
      { verify: { result: verifyResult } },
      { event_name: eventName, ref },
    );
  }

  it("needs only the verify job, since the shared deploy files its own issue", () => {
    expect(workflow).toMatch(/^ {2}notify-failure:\r?\n {4}needs: \[verify\]/m);
  });

  it("overrides the implicit success() gate so it can run after a bad verify", () => {
    expect(workflow.match(NOTIFY_IF_PATTERN)?.[1]).toMatch(/\balways\(\)/);
  });

  it("notifies when the verify job fails, times out, or is cancelled", () => {
    expect(shouldNotify("failure")).toBe(true);
    expect(shouldNotify("cancelled")).toBe(true);
  });

  it("stays quiet on success and skipped verifies", () => {
    expect(shouldNotify("success")).toBe(false);
    expect(shouldNotify("skipped")).toBe(false);
  });

  it("stays quiet off main and on pull requests", () => {
    expect(
      shouldNotify("failure", "workflow_dispatch", "refs/heads/other"),
    ).toBe(false);
    expect(shouldNotify("cancelled", "pull_request")).toBe(false);
  });
});
