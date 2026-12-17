import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SENTRY_INGEST_HOST } from "../e2e/sentry-server";

const PACKAGE_JSON_PATH = resolve(process.cwd(), "package.json");
const DSN_VARIABLE = "VITE_SENTRY_DSN";

function readScripts(): Record<string, string> {
  return JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf8")).scripts;
}

describe("the dummy-DSN e2e build", () => {
  it("sets a dummy DSN only in its own script, never in a deployed build", () => {
    const scriptsWithDsn = Object.entries(readScripts())
      .filter(([, command]) => command.includes(DSN_VARIABLE))
      .map(([name]) => name);
    expect(scriptsWithDsn).toEqual(["build:e2e-sentry"]);
  });

  it("points the dummy DSN at a reserved host that never resolves", () => {
    const command = readScripts()["build:e2e-sentry"];
    expect(command).toContain(`@${SENTRY_INGEST_HOST}/`);
  });

  it("clears the auth token so the dummy build never uploads source maps", () => {
    expect(readScripts()["build:e2e-sentry"]).toContain("SENTRY_AUTH_TOKEN= ");
  });

  it("runs before the plain build, which would otherwise replace its output", () => {
    const steps = readScripts()
      .e2e.split("&&")
      .map((step) => step.trim());
    const sentryStep = steps.indexOf("npm run build:e2e-sentry");
    const plainStep = steps.findIndex((step) =>
      step.endsWith("vitepress build"),
    );
    expect(sentryStep).toBeGreaterThanOrEqual(0);
    expect(plainStep).toBeGreaterThan(sentryStep);
  });
});
