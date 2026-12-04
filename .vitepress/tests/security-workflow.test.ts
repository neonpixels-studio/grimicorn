import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SECURITY_WORKFLOW_PATH = resolve(
  process.cwd(),
  ".github/workflows/security.yml",
);
const CRON_PATTERN = /^ {2}schedule:\r?\n {4}- cron: "([^"]+)"/m;
const SECURITY_CRON = "0 12 * * 1";
const GITLEAKS_JOB_PATTERN =
  /^ {2}gitleaks:\r?\n([\s\S]*?)(?=^ {2}\S|(?![\s\S]))/m;
const AUDIT_JOB_PATTERN =
  /^ {2}dependency-audit:\r?\n([\s\S]*?)(?=^ {2}\S|(?![\s\S]))/m;
const NOTIFY_NEEDS_PATTERN =
  /^ {2}notify-failure:\r?\n {4}needs: (\[[^\]]+\])/m;
const PACKAGES_WORKFLOWS = "neonpixels-studio/packages/.github/workflows";

describe("security workflow triggers", () => {
  const workflow = readFileSync(SECURITY_WORKFLOW_PATH, "utf8");

  it("keeps the push and pull_request triggers on main", () => {
    expect(workflow).toMatch(/^ {2}push:\r?\n {4}branches: \[main\]/m);
    expect(workflow).toMatch(/^ {2}pull_request:\r?\n {4}branches: \[main\]/m);
  });

  it("runs weekly on Mondays 12:00 UTC, ahead of the 14:00 deploy", () => {
    expect(workflow.match(CRON_PATTERN)?.[1]).toBe(SECURITY_CRON);
  });

  it("can be dispatched manually", () => {
    expect(workflow).toMatch(/^ {2}workflow_dispatch:/m);
  });

  it("calls the shared gitleaks workflow with read-only contents and no inputs", () => {
    const job = workflow.match(GITLEAKS_JOB_PATTERN)?.[1];
    expect(job).toBeDefined();
    expect(job).toContain(`uses: ${PACKAGES_WORKFLOWS}/gitleaks.yml@`);
    expect(job).toMatch(/permissions:\r?\n {6}contents: read/);
    expect(job).not.toMatch(/^ {4}with:/m);
  });

  it("no longer downloads or runs gitleaks itself", () => {
    expect(workflow).not.toContain("GITLEAKS_VERSION");
    expect(workflow).not.toMatch(/curl|sha256sum|\.\/gitleaks/);
  });

  it("audits production dependencies through the shared workflow", () => {
    const job = workflow.match(AUDIT_JOB_PATTERN)?.[1];
    expect(job).toBeDefined();
    expect(job).toContain(`uses: ${PACKAGES_WORKFLOWS}/dependency-audit.yml@`);
    expect(job).toMatch(/^ {6}package-manager: npm$/m);
    expect(job).toMatch(/^ {6}scripts-version: \S+$/m);
    expect(job).toMatch(/permissions:\r?\n {6}contents: read/);
  });

  it("keeps the audit production-only, on purpose", () => {
    expect(workflow).not.toContain("include-dev");
  });

  it("files the failure issue when either shared job fails", () => {
    expect(workflow.match(NOTIFY_NEEDS_PATTERN)?.[1]).toBe(
      "[gitleaks, dependency-audit]",
    );
  });
});
