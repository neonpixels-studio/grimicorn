import { describe, it, expect } from "vitest";

import {
  buildContentSecurityPolicy,
  buildHeadersFile,
  collectScriptHashes,
  extractInlineScriptHashes,
  hashInlineScript,
  CSP_REPORTING_GROUP,
} from "../headers";

// A real VitePress inline bootstrap script; its CSP hash is pinned so a change to
// the hashing (encoding, algorithm, trimming) fails loud rather than shipping a
// policy no browser will honor. Verified against `openssl dgst -sha256 | base64`.
const CHECK_MAC_OS_SCRIPT =
  'document.documentElement.classList.toggle("mac",/Mac|iPhone|iPod|iPad/i.test(navigator.platform));';
const CHECK_MAC_OS_HASH =
  "'sha256-La1r0VSk0Po4KFI0duEKhmPu+u0I416JW3oONqtdf4M='";

const BOOTSTRAP_SCRIPT = "console.log(1)";
const SITE_DATA_SCRIPT = "window.__VP_SITE_DATA__={};";

// Mirrors the shape VitePress renders: an external module script (covered by
// 'self'), a JSON-LD data block (exempt from script-src), and two executable
// inline scripts that need hashes.
const FIXTURE_HTML = `
<script type="module" src="/assets/app.js"></script>
<script type="application/ld+json">{"@type":"WebSite"}</script>
<script id="bootstrap">${BOOTSTRAP_SCRIPT}</script>
<script>${SITE_DATA_SCRIPT}</script>
`;

function parseDirectives(policy: string) {
  const directives = new Map<string, string[]>();
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name) {
      directives.set(name, sources);
    }
  }
  return directives;
}

// Every directive the generated policy is allowed to carry; a new or removed one
// must be reviewed (a widening directive like script-src-elem would otherwise
// slip past the named checks below).
const EXPECTED_DIRECTIVES = [
  "default-src",
  "script-src",
  "style-src",
  "font-src",
  "img-src",
  "connect-src",
  "object-src",
  "base-uri",
  "frame-ancestors",
  "form-action",
];

describe("hashInlineScript", () => {
  it("produces the browser's sha256 CSP source for a script's exact bytes", () => {
    expect(hashInlineScript(CHECK_MAC_OS_SCRIPT)).toBe(CHECK_MAC_OS_HASH);
  });

  it("hashes UTF-8 content so multi-byte characters change the digest", () => {
    expect(hashInlineScript("x—y")).not.toBe(hashInlineScript("x-y"));
  });
});

describe("extractInlineScriptHashes", () => {
  it("hashes only executable inline scripts, skipping src'd and data blocks", () => {
    expect(extractInlineScriptHashes(FIXTURE_HTML)).toEqual([
      hashInlineScript(BOOTSTRAP_SCRIPT),
      hashInlineScript(SITE_DATA_SCRIPT),
    ]);
  });

  it("returns nothing when every script is external or a data block", () => {
    const html = `<script src="/a.js"></script><script type="application/ld+json">{}</script>`;
    expect(extractInlineScriptHashes(html)).toEqual([]);
  });

  it("treats a JS MIME type with parameters and an import map as executable", () => {
    const parameterized = "globalThis.a = 1;";
    const importMap = '{"imports":{}}';
    const html = `<script type="text/javascript; charset=utf-8">${parameterized}</script><script type="importmap">${importMap}</script>`;
    expect(extractInlineScriptHashes(html)).toEqual([
      hashInlineScript(parameterized),
      hashInlineScript(importMap),
    ]);
  });
});

describe("collectScriptHashes", () => {
  it("dedupes shared bootstrap scripts across pages and sorts the result", () => {
    const pageOne = `<script>${BOOTSTRAP_SCRIPT}</script><script>${SITE_DATA_SCRIPT}</script>`;
    const pageTwo = `<script>${BOOTSTRAP_SCRIPT}</script>`;
    const expected = [
      hashInlineScript(BOOTSTRAP_SCRIPT),
      hashInlineScript(SITE_DATA_SCRIPT),
    ].sort();
    expect(collectScriptHashes([pageOne, pageTwo])).toEqual(expected);
  });
});

describe("buildContentSecurityPolicy", () => {
  const hashes = [hashInlineScript(BOOTSTRAP_SCRIPT)];
  // Default (analytics disabled) is the non-production build: strictly first-party.
  const directives = parseDirectives(buildContentSecurityPolicy(hashes));

  it("declares no directives beyond the reviewed set", () => {
    expect([...directives.keys()].sort()).toEqual(
      [...EXPECTED_DIRECTIVES].sort(),
    );
  });

  it("allow-lists the inline scripts by hash and drops 'unsafe-inline'", () => {
    const scriptSrc = directives.get("script-src");
    expect(scriptSrc).toEqual(["'self'", ...hashes]);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
  });

  it("allows inline style attributes and keeps fonts first-party only", () => {
    expect(directives.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directives.get("font-src")).toEqual(["'self'"]);
  });

  it("keeps images and network requests same-origin when analytics is disabled", () => {
    expect(directives.get("img-src")).toEqual(["'self'", "data:"]);
    expect(directives.get("connect-src")).toEqual(["'self'"]);
    expect(directives.get("default-src")).toEqual(["'self'"]);
  });

  it("locks down framing, plugins, base URI, and form submissions", () => {
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
    expect(directives.get("form-action")).toEqual(["'self'"]);
  });
});

describe("buildContentSecurityPolicy with analytics enabled", () => {
  const hashes = [hashInlineScript(BOOTSTRAP_SCRIPT)];
  const directives = parseDirectives(buildContentSecurityPolicy(hashes, true));

  it("declares no directives beyond the reviewed set", () => {
    expect([...directives.keys()].sort()).toEqual(
      [...EXPECTED_DIRECTIVES].sort(),
    );
  });

  it("allows the GA loader origin in script-src alongside the hashes", () => {
    expect(directives.get("script-src")).toEqual([
      "'self'",
      "https://www.googletagmanager.com",
      ...hashes,
    ]);
  });

  it("opens img-src and connect-src to the GA endpoints only", () => {
    expect(directives.get("img-src")).toEqual([
      "'self'",
      "data:",
      "https://www.googletagmanager.com",
      "https://www.google-analytics.com",
    ]);
    expect(directives.get("connect-src")).toEqual([
      "'self'",
      "https://www.googletagmanager.com",
      "https://www.google-analytics.com",
      "https://region1.google-analytics.com",
    ]);
  });

  it("leaves style, font, and lockdown directives first-party", () => {
    expect(directives.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directives.get("font-src")).toEqual(["'self'"]);
    expect(directives.get("default-src")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
  });
});

describe("buildContentSecurityPolicy with an error reporting origin", () => {
  const hashes = [hashInlineScript(BOOTSTRAP_SCRIPT)];
  const ingestOrigin = "https://o0.ingest.us.sentry.io";

  it("adds the ingest origin to connect-src only", () => {
    const directives = parseDirectives(
      buildContentSecurityPolicy(hashes, false, ingestOrigin),
    );
    const withoutOrigin = parseDirectives(buildContentSecurityPolicy(hashes));
    expect(directives.get("connect-src")).toEqual(["'self'", ingestOrigin]);
    for (const [name, sources] of withoutOrigin) {
      if (name === "connect-src") {
        continue;
      }
      expect(directives.get(name)).toEqual(sources);
    }
  });

  it("appends the ingest origin after the GA endpoints when both are enabled", () => {
    const directives = parseDirectives(
      buildContentSecurityPolicy(hashes, true, ingestOrigin),
    );
    expect(directives.get("connect-src")).toEqual([
      "'self'",
      "https://www.googletagmanager.com",
      "https://www.google-analytics.com",
      "https://region1.google-analytics.com",
      ingestOrigin,
    ]);
  });
});

const reportEndpoint =
  "https://o0.ingest.us.sentry.io/api/1/security/?sentry_key=abc";

describe("buildContentSecurityPolicy with a violation report endpoint", () => {
  const hashes = [hashInlineScript(BOOTSTRAP_SCRIPT)];

  it("adds report-uri and report-to naming the shared reporting group", () => {
    const directives = parseDirectives(
      buildContentSecurityPolicy(hashes, false, null, reportEndpoint),
    );
    expect(directives.get("report-uri")).toEqual([reportEndpoint]);
    expect(directives.get("report-to")).toEqual([CSP_REPORTING_GROUP]);
  });

  it("emits no reporting directives without an endpoint", () => {
    const policy = buildContentSecurityPolicy(hashes);
    expect(policy).not.toContain("report-uri");
    expect(policy).not.toContain("report-to");
  });

  it("changes nothing else in the policy", () => {
    const withReporting = parseDirectives(
      buildContentSecurityPolicy(hashes, false, null, reportEndpoint),
    );
    const without = parseDirectives(buildContentSecurityPolicy(hashes));
    for (const [name, sources] of without) {
      expect(withReporting.get(name)).toEqual(sources);
    }
    const addedNames = [...withReporting.keys()].filter(
      (name) => !without.has(name),
    );
    expect(addedNames).toEqual(["report-uri", "report-to"]);
  });
});

describe("buildHeadersFile", () => {
  it("emits a Netlify global rule with the policy on an indented line", () => {
    const file = buildHeadersFile("default-src 'self'");
    expect(file).toBe("/*\n  Content-Security-Policy: default-src 'self'\n");
  });

  it("never writes Reporting-Endpoints itself, even with a report endpoint in the policy", () => {
    const file = buildHeadersFile(
      buildContentSecurityPolicy(
        ["'sha256-abc='"],
        false,
        null,
        reportEndpoint,
      ),
    );
    expect(file).not.toContain("Reporting-Endpoints");
    expect(file).toContain(`report-uri ${reportEndpoint}`);
    expect(file).toContain(`report-to ${CSP_REPORTING_GROUP}`);
  });

  it("omits Reporting-Endpoints without an endpoint", () => {
    expect(buildHeadersFile("default-src 'self'")).not.toContain(
      "Reporting-Endpoints",
    );
  });
});
