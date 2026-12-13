import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const NETLIFY_CONFIG_PATH = resolve(process.cwd(), "netlify.toml");

// The five security headers @neon-pixels/security writes into the generated
// _headers file. netlify.toml must not also set them: Netlify combines a header set
// in both places, so the browser would receive two values.
const MOVED_HEADERS = [
  "X-Frame-Options",
  "X-Content-Type-Options",
  "Referrer-Policy",
  "Permissions-Policy",
  "Strict-Transport-Security",
];

const STATIC_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const GLOBAL_HEADERS_PATH = "/*";
const FONTS_HEADERS_PATH = "/fonts/*";
// Static image assets are served from two public roots: /assets (hero/portrait art,
// OG banner) and /images (favicons). Both are long-cached like the fonts.
const ASSET_HEADERS_PATHS = ["/assets/*", "/images/*"];

// One anchored pattern for both detecting a block's `for` line and reading its
// value, so a stray unanchored match (e.g. a commented `# for = "…"`) can't
// classify a block differently than it was detected.
const FOR_LINE_PATTERN = /^\s*for\s*=\s*"([^"]*)"/m;

// netlify.toml now carries more than one [[headers]] block (a global one and the
// /fonts/* cache block), so header lookups must be scoped to a single block —
// flattening every `Name = "value"` line into one map would let the wrong block's
// value satisfy an assertion. This isolates the block whose `for` matches, and
// fails loud if it is duplicated (Netlify would apply both, changing what ships).
function readHeadersBlockFor(forPath: string) {
  const config = readFileSync(NETLIFY_CONFIG_PATH, "utf8");
  const blocks = config
    .split(/^\[\[headers\]\]/m)
    .map((block) => block.split(/^\[(?!headers\.)/m)[0])
    .filter((block) => FOR_LINE_PATTERN.test(block));
  const matching = blocks.filter(
    (block) => block.match(FOR_LINE_PATTERN)?.[1] === forPath,
  );
  if (matching.length !== 1) {
    throw new Error(
      `netlify.toml must have exactly one [[headers]] block for "${forPath}", found ${matching.length}`,
    );
  }
  return matching[0];
}

function readBlockHeader(block: string, name: string) {
  const match = block.match(new RegExp(`^\\s*${name}\\s*=\\s*"([^"]*)"`, "m"));
  if (!match) {
    throw new Error(`netlify.toml block is missing a "${name}" header`);
  }
  return match[1];
}

// Cache-Control delimits directives with commas (HSTS uses semicolons), so this
// matches a max-age token after any whitespace/comma/semicolon boundary.
function parseCacheMaxAge(headerValue: string) {
  const match = headerValue.match(/(?:^|[\s;,])max-age\s*=\s*(\d+)/i);
  if (!match) {
    throw new Error(`Cache-Control has no max-age directive: "${headerValue}"`);
  }
  return Number(match[1]);
}

// One year is the recommended immutable-asset cache floor; the fonts carry a ?v=
// cache-bust so an immutable one-year cache is safe.
const FONT_CACHE_MIN_MAX_AGE_SECONDS = 31536000;
// Static image assets carry the same ?v= cache-bust as the fonts, so they get the
// same one-year immutable floor.
const ASSET_CACHE_MIN_MAX_AGE_SECONDS = 31536000;

const globalHeadersBlock = readHeadersBlockFor(GLOBAL_HEADERS_PATH);

describe("netlify security headers", () => {
  it.each(Object.entries(STATIC_HEADERS))(
    "serves %s with the expected value",
    (name, expectedValue) => {
      expect(readBlockHeader(globalHeadersBlock, name)).toBe(expectedValue);
    },
  );

  // COEP require-corp would block GA4's no-CORS script and beacons, so the
  // COOP/CORP pair above is only safe while COEP stays unset.
  it("does not set Cross-Origin-Embedder-Policy on any path", () => {
    expect(readFileSync(NETLIFY_CONFIG_PATH, "utf8")).not.toMatch(
      /^\s*Cross-Origin-Embedder-Policy\s*=/im,
    );
  });

  it.each(MOVED_HEADERS)(
    "does not set %s, which the generated _headers file carries",
    (name) => {
      expect(readFileSync(NETLIFY_CONFIG_PATH, "utf8")).not.toMatch(
        new RegExp(`^\\s*${name}\\s*=`, "im"),
      );
    },
  );
});

// The CSP carries per-build 'sha256-...' hashes for VitePress's inline scripts, so
// it is generated into .vitepress/dist/_headers by the buildEnd hook (see
// security-headers.test.ts for the generated file). netlify.toml must not also
// declare one: a static CSP here would reach the browser next to the hashed policy
// and the browser would enforce both, blocking sources the hashed policy allows.
// Match the header only where it is assigned a value (`=`), so the explanatory
// comment in netlify.toml does not trip this guard.
const CSP_HEADER_ASSIGNMENT = /^\s*Content-Security-Policy\s*=/im;

describe("Content-Security-Policy", () => {
  it("is generated into _headers, never declared statically in netlify.toml", () => {
    const config = readFileSync(NETLIFY_CONFIG_PATH, "utf8");
    expect(CSP_HEADER_ASSIGNMENT.test(config)).toBe(false);
  });
});

describe("self-hosted font caching", () => {
  const fontsBlock = readHeadersBlockFor(FONTS_HEADERS_PATH);
  const cacheControl = readBlockHeader(fontsBlock, "Cache-Control");

  it("caches fonts for at least one year", () => {
    const maxAge = parseCacheMaxAge(cacheControl);
    expect(maxAge).toBeGreaterThanOrEqual(FONT_CACHE_MIN_MAX_AGE_SECONDS);
  });

  it("marks the font cache immutable so repeat visits skip revalidation", () => {
    expect(cacheControl.toLowerCase()).toContain("immutable");
  });
});

describe("static image asset caching", () => {
  it.each(ASSET_HEADERS_PATHS)("caches %s for at least one year", (path) => {
    const cacheControl = readBlockHeader(
      readHeadersBlockFor(path),
      "Cache-Control",
    );
    expect(parseCacheMaxAge(cacheControl)).toBeGreaterThanOrEqual(
      ASSET_CACHE_MIN_MAX_AGE_SECONDS,
    );
  });

  it.each(ASSET_HEADERS_PATHS)(
    "marks %s immutable so repeat and social-referral visits skip revalidation",
    (path) => {
      const cacheControl = readBlockHeader(
        readHeadersBlockFor(path),
        "Cache-Control",
      );
      expect(cacheControl.toLowerCase()).toContain("immutable");
    },
  );
});
