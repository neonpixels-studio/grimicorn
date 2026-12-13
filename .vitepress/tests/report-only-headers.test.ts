import { afterEach, describe, it, expect, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  REPORT_ONLY_SKIPPED_MESSAGE,
  reportOnlyWrittenMessage,
  writeCspHeaders,
  writeSecurityHeaders,
} from "../write-headers";
import { CSP_REPORTING_GROUP } from "../headers";

const HEADERS_FILENAME = "_headers";
const INLINE_SCRIPT = "console.log(1)";
const INLINE_STYLE = "body{margin:0}";
const INGEST_ORIGIN = "https://o0.ingest.us.sentry.io";
const REPORT_ENDPOINT = `${INGEST_ORIGIN}/api/1/security/?sentry_key=abc`;
const ENFORCED_HEADER = "Content-Security-Policy";
const REPORT_ONLY_HEADER = "Content-Security-Policy-Report-Only";
const REPORTING_ENDPOINTS_HEADER = "Reporting-Endpoints";
const UNSAFE_INLINE = "'unsafe-inline'";

const createdDirs: string[] = [];

function makeFixtureSite(extraHtml = "") {
  const dir = mkdtempSync(join(tmpdir(), "grimicorn-report-only-"));
  createdDirs.push(dir);
  mkdirSync(join(dir, "guide"), { recursive: true });
  writeFileSync(
    join(dir, "index.html"),
    `<style>${INLINE_STYLE}</style><script>${INLINE_SCRIPT}</script>${extraHtml}`,
  );
  return dir;
}

function readHeaderLines(dir: string) {
  return readFileSync(join(dir, HEADERS_FILENAME), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function headerValues(lines: string[], name: string) {
  const prefix = `${name}: `;
  return lines
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length));
}

function parsePolicy(policy: string) {
  return new Map(
    policy.split(";").map((directive) => {
      const [name, ...sources] = directive.trim().split(/\s+/);
      return [name, new Set(sources)] as const;
    }),
  );
}

async function buildSite(
  dir: string,
  endpoint: string | null,
  includeAnalytics = true,
) {
  const log = vi.fn();
  await writeSecurityHeaders(
    dir,
    includeAnalytics,
    INGEST_ORIGIN,
    endpoint,
    log,
  );
  return log;
}

afterEach(() => {
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("writeSecurityHeaders with a report endpoint", () => {
  it("writes one enforced policy, one report-only policy and one Reporting-Endpoints line", async () => {
    const dir = makeFixtureSite();
    await buildSite(dir, REPORT_ENDPOINT);
    const lines = readHeaderLines(dir);
    expect(headerValues(lines, ENFORCED_HEADER)).toHaveLength(1);
    expect(headerValues(lines, REPORT_ONLY_HEADER)).toHaveLength(1);
    expect(headerValues(lines, REPORTING_ENDPOINTS_HEADER)).toEqual([
      `${CSP_REPORTING_GROUP}="${REPORT_ENDPOINT}"`,
    ]);
  });

  it("writes exactly two /* blocks (enforced, then report-only) with every header indented", async () => {
    const dir = makeFixtureSite();
    await buildSite(dir, REPORT_ENDPOINT);
    const rawLines = readFileSync(join(dir, HEADERS_FILENAME), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "");
    const pathLines = rawLines.filter((line) => !line.startsWith("  "));
    expect(pathLines).toEqual(["/*", "/*"]);
    expect(rawLines[0]).toBe("/*");
  });

  it("leaves the enforced policy exactly as writeCspHeaders wrote it", async () => {
    const enforcedOnly = makeFixtureSite();
    writeCspHeaders(enforcedOnly, true, INGEST_ORIGIN, REPORT_ENDPOINT);
    const before = headerValues(readHeaderLines(enforcedOnly), ENFORCED_HEADER);
    const both = makeFixtureSite();
    await buildSite(both, REPORT_ENDPOINT);
    expect(headerValues(readHeaderLines(both), ENFORCED_HEADER)).toEqual(
      before,
    );
  });

  it("gives every directive the enforced sources, except style-src which carries hashes instead of 'unsafe-inline'", async () => {
    const dir = makeFixtureSite();
    await buildSite(dir, REPORT_ENDPOINT);
    const lines = readHeaderLines(dir);
    const enforced = parsePolicy(headerValues(lines, ENFORCED_HEADER)[0]);
    const reportOnly = parsePolicy(headerValues(lines, REPORT_ONLY_HEADER)[0]);
    expect([...reportOnly.keys()].sort()).toEqual([...enforced.keys()].sort());
    for (const [name, sources] of enforced) {
      if (name === "style-src") {
        continue;
      }
      expect(reportOnly.get(name), name).toEqual(sources);
    }
    const styleSources = [...(reportOnly.get("style-src") ?? [])];
    expect(styleSources).toContain("'self'");
    expect(styleSources.some((source) => source.startsWith("'sha256-"))).toBe(
      true,
    );
    expect(styleSources).not.toContain(UNSAFE_INLINE);
    expect([...(enforced.get("style-src") ?? [])]).toContain(UNSAFE_INLINE);
  });

  it("adds no 'unsafe-inline' and no source the enforced policy lacks", async () => {
    const dir = makeFixtureSite();
    await buildSite(dir, REPORT_ENDPOINT, false);
    const lines = readHeaderLines(dir);
    const enforced = parsePolicy(headerValues(lines, ENFORCED_HEADER)[0]);
    const reportOnly = parsePolicy(headerValues(lines, REPORT_ONLY_HEADER)[0]);
    for (const [name, sources] of reportOnly) {
      const allowed = enforced.get(name) ?? new Set<string>();
      const extra = [...sources].filter(
        (source) =>
          !allowed.has(source) &&
          !(name === "style-src" && source.startsWith("'sha256-")),
      );
      expect(extra, name).toEqual([]);
    }
    expect(headerValues(lines, REPORT_ONLY_HEADER)[0]).not.toContain(
      UNSAFE_INLINE,
    );
    expect(headerValues(lines, REPORT_ONLY_HEADER)[0]).not.toContain("google");
  });

  it("reports to the same endpoint and group as the enforced policy", async () => {
    const dir = makeFixtureSite();
    await buildSite(dir, REPORT_ENDPOINT);
    const reportOnly = parsePolicy(
      headerValues(readHeaderLines(dir), REPORT_ONLY_HEADER)[0],
    );
    expect([...(reportOnly.get("report-uri") ?? [])]).toEqual([
      REPORT_ENDPOINT,
    ]);
    expect([...(reportOnly.get("report-to") ?? [])]).toEqual([
      CSP_REPORTING_GROUP,
    ]);
  });

  it("lists unhashable inline markup one line per file and does not fail", async () => {
    const dir = makeFixtureSite();
    writeFileSync(
      join(dir, "guide", "page.html"),
      '<p style="color:red">x</p>',
    );
    const log = await buildSite(dir, REPORT_ENDPOINT);
    const messages = log.mock.calls.map(([message]) => message as string);
    expect(messages).toContain("[csp] unhashable guide/page.html: <p style>");
    expect(
      messages.filter((message) => message.includes("unhashable ")),
    ).toHaveLength(1);
  });

  it("reports zero files when the site has no unhashable markup", async () => {
    const dir = makeFixtureSite();
    const log = await buildSite(dir, REPORT_ENDPOINT);
    expect(log).toHaveBeenCalledWith(reportOnlyWrittenMessage(0));
  });
});

describe("writeSecurityHeaders failure path", () => {
  it("fails the build when the package refuses the report endpoint, instead of shipping a dangling report-to", async () => {
    const dir = makeFixtureSite();
    await expect(
      writeSecurityHeaders(
        dir,
        false,
        null,
        "http://collector.example.test/report",
        vi.fn(),
      ),
    ).rejects.toThrow(/reportEndpoint/);
  });
});

describe("writeSecurityHeaders without a report endpoint", () => {
  it("writes no report-only policy and logs why", async () => {
    const dir = makeFixtureSite();
    const log = await buildSite(dir, null);
    const written = readFileSync(join(dir, HEADERS_FILENAME), "utf8");
    expect(written).not.toContain(REPORT_ONLY_HEADER);
    expect(written).not.toContain(REPORTING_ENDPOINTS_HEADER);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(REPORT_ONLY_SKIPPED_MESSAGE);
  });
});

describe("buildEnd in config.ts", () => {
  const DSN = "https://publickey@o0.ingest.us.sentry.io/1";

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function runBuildEnd(dir: string) {
    vi.resetModules();
    const { default: config } = await import("../config");
    await config.buildEnd?.({ outDir: dir } as never);
  }

  it("publishes the report-only policy when the build carries the Sentry DSN", async () => {
    vi.stubEnv("VITE_SENTRY_DSN", DSN);
    vi.stubEnv("CONTEXT", "production");
    vi.stubEnv("SENTRY_AUTH_TOKEN", "");
    const dir = makeFixtureSite();
    await runBuildEnd(dir);
    const lines = readHeaderLines(dir);
    expect(headerValues(lines, ENFORCED_HEADER)).toHaveLength(1);
    expect(headerValues(lines, REPORT_ONLY_HEADER)).toHaveLength(1);
    const [reportingEndpoints] = headerValues(
      lines,
      REPORTING_ENDPOINTS_HEADER,
    );
    expect(headerValues(lines, REPORTING_ENDPOINTS_HEADER)).toHaveLength(1);
    expect(reportingEndpoints).toContain(
      "https://o0.ingest.us.sentry.io/api/1/security/?sentry_key=publickey&sentry_environment=production",
    );
  });

  it.each([
    ["public key", "https://o0.ingest.us.sentry.io/1"],
    ["project id", "https://publickey@o0.ingest.us.sentry.io"],
    ["numeric project id", "https://publickey@sentry.example.com/relay"],
  ])("fails the build when the DSN has no %s", async (_missingPart, dsn) => {
    vi.stubEnv("VITE_SENTRY_DSN", dsn);
    vi.stubEnv("SENTRY_AUTH_TOKEN", "");
    await expect(runBuildEnd(makeFixtureSite())).rejects.toThrow(
      /public key, a numeric project id/,
    );
  });

  it("writes only the enforced policy on a build without the DSN", async () => {
    vi.stubEnv("VITE_SENTRY_DSN", "");
    vi.stubEnv("CONTEXT", "");
    vi.stubEnv("SENTRY_AUTH_TOKEN", "");
    const dir = makeFixtureSite();
    await runBuildEnd(dir);
    const written = readFileSync(join(dir, HEADERS_FILENAME), "utf8");
    expect(written).toContain(ENFORCED_HEADER);
    expect(written).not.toContain(REPORT_ONLY_HEADER);
    expect(written).not.toContain(REPORTING_ENDPOINTS_HEADER);
  });
});
