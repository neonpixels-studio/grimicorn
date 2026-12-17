import { createHash } from "node:crypto";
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

import { assertInlineScriptHashesFound, buildCspDirectives } from "../headers";

const HEADERS_FILENAME = "_headers";
const INLINE_SCRIPT = "console.log(1)";
const NESTED_INLINE_SCRIPT = "console.log(2)";
const INLINE_STYLE = "body{margin:0}";
const GOOGLE_SIGNALS_ORIGIN = "https://www.google.com";
const INGEST_ORIGIN = "https://o0.ingest.us.sentry.io";
const DSN = "https://publickey@o0.ingest.us.sentry.io/1";
const REPORT_ENDPOINT = `${INGEST_ORIGIN}/api/1/security/?sentry_key=publickey&sentry_environment=production`;
const REPORTING_GROUP = "csp-endpoint";
const CSP_HEADER = "Content-Security-Policy";
const REPORT_ONLY_HEADER = "Content-Security-Policy-Report-Only";
const REPORTING_ENDPOINTS_HEADER = "Reporting-Endpoints";
const UNSAFE_INLINE = "'unsafe-inline'";
const UNSAFE_EVAL = "'unsafe-eval'";

// Every header that moved out of netlify.toml, with the value it had there.
const MOVED_HEADER_VALUES = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
};

const createdDirs: string[] = [];

function makeFixtureSite() {
  const dir = mkdtempSync(join(tmpdir(), "grimicorn-security-headers-"));
  createdDirs.push(dir);
  mkdirSync(join(dir, "guide"), { recursive: true });
  writeFileSync(
    join(dir, "index.html"),
    `<style>${INLINE_STYLE}</style><script>${INLINE_SCRIPT}</script>`,
  );
  writeFileSync(
    join(dir, "guide", "page.html"),
    `<script>${NESTED_INLINE_SCRIPT}</script>`,
  );
  return dir;
}

function cspHash(content: string) {
  const digest = createHash("sha256").update(content, "utf8").digest("base64");
  return `'sha256-${digest}'`;
}

function hashesOf(sources: string[] | undefined) {
  return (sources ?? []).filter((source) => source.startsWith("'sha256-"));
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
      return [name, sources] as const;
    }),
  );
}

async function runBuildEnd(
  dir: string,
  environment: { dsn: string; context: string },
) {
  vi.stubEnv("VITE_SENTRY_DSN", environment.dsn);
  vi.stubEnv("CONTEXT", environment.context);
  vi.stubEnv("SENTRY_AUTH_TOKEN", "");
  vi.resetModules();
  const { default: config } = await import("../config");
  await config.buildEnd?.({ outDir: dir } as never);
}

const PRODUCTION_BUILD = { dsn: DSN, context: "production" };
const PLAIN_BUILD = { dsn: "", context: "" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("buildEnd on a build with the Sentry DSN", () => {
  async function buildProductionSite() {
    const dir = makeFixtureSite();
    await runBuildEnd(dir, PRODUCTION_BUILD);
    return readHeaderLines(dir);
  }

  it("writes one enforced policy and no report-only policy", async () => {
    const lines = await buildProductionSite();
    expect(headerValues(lines, CSP_HEADER)).toHaveLength(1);
    expect(headerValues(lines, REPORT_ONLY_HEADER)).toEqual([]);
  });

  it("writes each moved security header exactly once with the value netlify.toml used to set", async () => {
    const lines = await buildProductionSite();
    for (const [name, value] of Object.entries(MOVED_HEADER_VALUES)) {
      expect(headerValues(lines, name), name).toEqual([value]);
    }
  });

  it("writes a single /* block", async () => {
    const dir = makeFixtureSite();
    await runBuildEnd(dir, PRODUCTION_BUILD);
    const pathLines = readFileSync(join(dir, HEADERS_FILENAME), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("  "));
    expect(pathLines).toEqual(["/*"]);
  });

  it("carries the exact hash of every inline script, including pages in subdirectories, and no unsafe-inline or unsafe-eval", async () => {
    const lines = await buildProductionSite();
    const policy = headerValues(lines, CSP_HEADER)[0];
    const sources = parsePolicy(policy);
    expect(sources.get("script-src")).toContain("'self'");
    expect(hashesOf(sources.get("script-src")).sort()).toEqual(
      [cspHash(INLINE_SCRIPT), cspHash(NESTED_INLINE_SCRIPT)].sort(),
    );
    expect(policy).not.toContain(UNSAFE_INLINE);
    expect(policy).not.toContain(UNSAFE_EVAL);
  });

  it("hashes inline style elements instead of allowing unsafe-inline", async () => {
    const lines = await buildProductionSite();
    const styleSources = parsePolicy(headerValues(lines, CSP_HEADER)[0]).get(
      "style-src",
    );
    expect(styleSources).toContain("'self'");
    expect(hashesOf(styleSources)).toEqual([cspHash(INLINE_STYLE)]);
  });

  it("reports to the same Sentry endpoint and environment, with one Reporting-Endpoints line", async () => {
    const lines = await buildProductionSite();
    const sources = parsePolicy(headerValues(lines, CSP_HEADER)[0]);
    expect(sources.get("report-uri")).toEqual([REPORT_ENDPOINT]);
    expect(sources.get("report-to")).toEqual([REPORTING_GROUP]);
    expect(headerValues(lines, REPORTING_ENDPOINTS_HEADER)).toEqual([
      `${REPORTING_GROUP}="${REPORT_ENDPOINT}"`,
    ]);
  });

  it("allows analytics and the Sentry ingest origin only where they are needed", async () => {
    const lines = await buildProductionSite();
    const sources = parsePolicy(headerValues(lines, CSP_HEADER)[0]);
    expect(sources.get("connect-src")).toContain(INGEST_ORIGIN);
    expect(sources.get("script-src")).toContain(
      "https://www.googletagmanager.com",
    );
    expect(sources.get("img-src")).toContain("data:");
    expect(sources.get("font-src")).toEqual(["'self'"]);
  });

  it("writes exactly the expected directives with exactly the expected sources", async () => {
    const lines = await buildProductionSite();
    const sources = parsePolicy(headerValues(lines, CSP_HEADER)[0]);
    const withoutHashes = (name: string) =>
      sources.get(name)?.filter((source) => !source.startsWith("'sha256-"));
    expect([...sources.keys()].sort()).toEqual(
      [
        "base-uri",
        "connect-src",
        "default-src",
        "font-src",
        "form-action",
        "frame-ancestors",
        "img-src",
        "object-src",
        "report-to",
        "report-uri",
        "script-src",
        "style-src",
      ].sort(),
    );
    expect(sources.get("default-src")).toEqual(["'self'"]);
    expect(sources.get("object-src")).toEqual(["'none'"]);
    expect(sources.get("base-uri")).toEqual(["'self'"]);
    expect(sources.get("frame-ancestors")).toEqual(["'none'"]);
    expect(sources.get("form-action")).toEqual(["'self'"]);
    expect(withoutHashes("style-src")).toEqual(["'self'"]);
    expect(withoutHashes("script-src")).toEqual([
      "'self'",
      "https://www.googletagmanager.com",
    ]);
    expect(sources.get("img-src")).toEqual([
      "'self'",
      "data:",
      "https://www.googletagmanager.com",
      "https://www.google-analytics.com",
    ]);
    expect(sources.get("connect-src")).toEqual([
      "'self'",
      "https://www.googletagmanager.com",
      "https://www.google-analytics.com",
      "https://region1.google-analytics.com",
      GOOGLE_SIGNALS_ORIGIN,
      INGEST_ORIGIN,
    ]);
  });
});

describe("buildEnd on a build without the Sentry DSN", () => {
  it("reports nothing and writes no Reporting-Endpoints header", async () => {
    const dir = makeFixtureSite();
    await runBuildEnd(dir, PLAIN_BUILD);
    const written = readFileSync(join(dir, HEADERS_FILENAME), "utf8");
    expect(written).toContain(CSP_HEADER);
    expect(written).not.toContain(REPORT_ONLY_HEADER);
    expect(written).not.toContain(REPORTING_ENDPOINTS_HEADER);
    expect(written).not.toContain("report-uri");
    expect(written).not.toContain("report-to");
  });

  it("stays first-party: no analytics and no ingest origin", async () => {
    const dir = makeFixtureSite();
    await runBuildEnd(dir, PLAIN_BUILD);
    const written = readFileSync(join(dir, HEADERS_FILENAME), "utf8");
    expect(written).not.toContain("google");
    expect(written).not.toContain("sentry");
    expect(written).not.toContain(UNSAFE_INLINE);
  });
});

describe("buildEnd failure paths", () => {
  it.each([
    ["public key", "https://o0.ingest.us.sentry.io/1"],
    ["project id", "https://publickey@o0.ingest.us.sentry.io"],
    ["numeric project id", "https://publickey@sentry.example.com/relay"],
  ])("fails the build when the DSN has no %s", async (_missingPart, dsn) => {
    const dir = makeFixtureSite();
    await expect(
      runBuildEnd(dir, { ...PRODUCTION_BUILD, dsn }),
    ).rejects.toThrow(/public key, a numeric project id/);
  });

  it("fails the build on an inline style attribute", async () => {
    const dir = makeFixtureSite();
    writeFileSync(
      join(dir, "guide", "page.html"),
      '<p style="color:red">x</p>',
    );
    await expect(runBuildEnd(dir, PLAIN_BUILD)).rejects.toThrow(/style/);
  });

  it("fails the build when the page has no inline script to hash", async () => {
    const dir = makeFixtureSite();
    writeFileSync(join(dir, "index.html"), "<p>no scripts</p>");
    writeFileSync(join(dir, "guide", "page.html"), "<p>no scripts</p>");
    await expect(runBuildEnd(dir, PLAIN_BUILD)).rejects.toThrow(
      /No inline script hashes/,
    );
  });

  it("refuses to overwrite a _headers file already in the output", async () => {
    const dir = makeFixtureSite();
    writeFileSync(join(dir, HEADERS_FILENAME), "/*\n  X-Test: 1\n");
    await expect(runBuildEnd(dir, PLAIN_BUILD)).rejects.toThrow(
      /already exists/,
    );
    expect(readFileSync(join(dir, HEADERS_FILENAME), "utf8")).toBe(
      "/*\n  X-Test: 1\n",
    );
  });
});

describe("buildCspDirectives", () => {
  it("is first-party only without analytics or an ingest origin", () => {
    expect(buildCspDirectives()).toEqual({
      "script-src": ["'self'"],
      "font-src": ["'self'"],
      "img-src": ["'self'", "data:"],
      "connect-src": ["'self'"],
    });
  });

  it("adds the ingest origin to connect-src only", () => {
    const directives = buildCspDirectives(false, INGEST_ORIGIN);
    expect(directives["connect-src"]).toContain(INGEST_ORIGIN);
    expect(directives["script-src"]).not.toContain(INGEST_ORIGIN);
  });

  it("adds the Google Analytics origins when analytics ships", () => {
    const directives = buildCspDirectives(true);
    expect(directives["script-src"]).toContain(
      "https://www.googletagmanager.com",
    );
    expect(directives["connect-src"]).toContain(
      "https://region1.google-analytics.com",
    );
    expect(directives["connect-src"]).toContain(GOOGLE_SIGNALS_ORIGIN);
    expect(directives["img-src"]).toContain("https://www.google-analytics.com");
  });

  it("keeps www.google.com out of every directive but connect-src", () => {
    const otherDirectives = Object.entries(buildCspDirectives(true)).filter(
      ([directiveName]) => directiveName !== "connect-src",
    );
    expect(otherDirectives.length).toBeGreaterThan(0);
    for (const [, sources] of otherDirectives) {
      expect(sources).not.toContain(GOOGLE_SIGNALS_ORIGIN);
    }
  });

  it("omits www.google.com when analytics does not ship", () => {
    expect(buildCspDirectives(false)["connect-src"]).not.toContain(
      GOOGLE_SIGNALS_ORIGIN,
    );
  });
});

describe("assertInlineScriptHashesFound", () => {
  it("throws when no hash was collected", () => {
    expect(() => assertInlineScriptHashesFound([])).toThrow(
      /No inline script hashes/,
    );
  });

  it("passes when at least one hash was collected", () => {
    expect(() => assertInlineScriptHashesFound(["'sha256-abc'"])).not.toThrow();
  });
});
