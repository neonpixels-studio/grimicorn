import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, matchesGlob, resolve } from "node:path";
import sharp from "sharp";

import config from "../config";
import {
  OG_WIDTH,
  OG_HEIGHT,
  OG_IMAGE_FILENAME,
} from "../../og-banner-spec.mjs";
import { ASSET_CACHE_BUST } from "../asset-cache-bust";
import { HERO_AVIF_HREF } from "../../hero-image-spec.mjs";
import {
  BRAND_BG_CUSTOM_PROPERTY,
  extractBrandBackgroundColor,
  normalizeHexColor,
  readBrandBackgroundColor,
} from "../../brand-color.mjs";
import {
  extractSingleCapture,
  stripBlockComments,
} from "../../text-extract.mjs";
import {
  resolveHeadForPage,
  buildFixturePageData,
  callTransformPageData,
  type HeadEntry,
} from "./head-test-helpers";
import {
  AGENTS_REPO_URL,
  GITHUB_PROFILE_URL,
  PRIVACY_PAGE_PATH,
} from "../theme/constants";
import {
  NOT_FOUND_TITLE,
  NOT_FOUND_DESCRIPTION,
  SITE_TITLE,
} from "../not-found-meta";

const PUBLIC_DIR = resolve(process.cwd(), "public");

// Pinned from the SITE_URL constant in config.ts. That constant is not exported,
// so the expected value lives here; every on-site URL in the head must match it.
const EXPECTED_SITE_URL = "https://grimicorn.dev";

const JSON_LD_MIME = "application/ld+json";

// The hero <picture> in GrimicornPage.vue is the LCP element; config must preload
// its first (avif) source so the fetch starts during HTML parse. These pin the
// contract: the preload must point at the same avif the picture prefers, gated by
// type, hinted high-priority, and scoped to every page except the 404.
const HERO_COMPONENT = resolve(
  process.cwd(),
  ".vitepress/theme/components/GrimicornPage.vue",
);
const HERO_AVIF_TYPE = "image/avif";
const HERO_PRELOAD_PRIORITY = "high";
// Isolates the hero <picture> by its unique ref before reading the avif source, so
// the test can't silently start asserting against the portrait picture (which has a
// structurally identical avif <source>) if the template is reordered. The inner
// group is tempered — `(?!</picture>)` stops it crossing a closing tag — so a
// picture placed before the hero can't be swallowed into the match.
const HERO_PICTURE_PATTERN =
  /<picture\b[^>]*>((?:(?!<\/picture>)[\s\S])*?ref="imageHeroRef"(?:(?!<\/picture>)[\s\S])*?)<\/picture>/;
const SOURCE_TAG_PATTERN = /<source\b[^>]*>/g;
// The hero avif <source> binds (`:srcset`) its srcset to the shared, composed value
// rather than hardcoding a URL literal, so a static template attribute here fails loud.
const HERO_BOUND_SRCSET_PATTERN = /:srcset="([^"]+)"/;
// The hero avif base path and its cache-bust token are both shared, not inlined:
// config.ts and GrimicornPage.vue import HERO_AVIF_HREF from hero-image-spec.mjs and
// compose it through withAssetCacheBust (ASSET_CACHE_BUST from asset-cache-bust.ts),
// so the preload target and the picture source cannot drift. The component binds its
// avif <source> to the named HERO_AVIF_SRCSET const; the test reconstructs the exact
// URL the component fetches from those two shared modules and asserts it equals
// config's preload href. The import pattern (mirroring the OG generator check)
// asserts the path comes from the shared module, not a re-inlined literal.
const HERO_AVIF_SRCSET_BINDING = "HERO_AVIF_SRCSET";
const HERO_SPEC_IMPORT_PATTERN =
  /import\s*\{([^}]*)\}\s*from\s*["'][^"']*hero-image-spec\.mjs["']/;
// A `media` attribute makes a <source> conditional; the preloaded href is
// unconditional, so the hero's first source must carry none or an avif client on the
// excluded viewport fetches a different file than the preload pulled. The leading
// whitespace requirement avoids matching hyphenated attributes like `data-media`.
const MEDIA_ATTRIBUTE_PATTERN = /\smedia\s*=/;
// srcset separates its candidate images with commas; a single-candidate srcset
// (no comma) is the precondition for preloading via a plain `href`.
const SRCSET_CANDIDATE_SEPARATOR = ",";

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const IHDR_TYPE_OFFSET = 12;
const PNG_CHUNK_TYPE_LENGTH = 4;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;
const PNG_HEADER_MIN_BYTES = 24;

// Base used only to resolve root-relative asset paths; ignored for absolute URLs.
const URL_RESOLUTION_BASE = "https://example.test";
const RESOLUTION_ORIGIN = new URL(URL_RESOLUTION_BASE).origin;

// The site's own origin, so absolute self-hosted hrefs count as local, not remote.
// Computed once; a schemeless or malformed hostname falls back rather than crashing collection.
const SITE_ORIGIN = (() => {
  const hostname = config.sitemap?.hostname;
  if (!hostname) {
    return RESOLUTION_ORIGIN;
  }
  const withScheme = hostname.includes("://")
    ? hostname
    : `https://${hostname}`;
  try {
    return new URL(withScheme).origin;
  } catch {
    return RESOLUTION_ORIGIN;
  }
})();

// rel tokens naming a page URL, not an on-disk asset — skipped when walking link hrefs.
// A denylist so any future asset-bearing rel is verified by default. `alternate` is
// handled separately: it names a page only when it carries hreflang (a feed link does not).
const PAGE_LINK_RELS = new Set(["canonical", "prev", "next"]);

const MIN_IMAGE_ALT_LENGTH = 20;
// X (Twitter) truncates image alt text beyond this many characters.
const MAX_IMAGE_ALT_LENGTH = 420;

// Landscape banner: platforms render summary_large_image at ~1.91:1. These are
// the canonical contract, pinned here (like EXPECTED_SITE_URL above) rather than
// imported, so the shared spec and the shipped asset are checked against a fixed
// external requirement; config is verified separately via its rendered meta tags.
// A drift in the spec, config, or the asset fails loud.
const OG_IMAGE_FILE = "grimicorn-og.png";
const OG_EXPECTED_WIDTH = 1200;
const OG_EXPECTED_HEIGHT = 630;
// Measured directly against the shipped banner: a flat fill this dominant (most of
// the 1200x630 canvas outside the centered hero square) survives PNG palette
// quantization (.png({ palette: true }) in the generator) with zero channel drift,
// so the shipped-banner drift check below requires an exact match.
const BACKGROUND_COLOR_CHANNEL_TOLERANCE = 0;
const BACKGROUND_COLOR_CHANNEL_NAMES = ["red", "green", "blue"];
// Kept distinct from BACKGROUND_COLOR_CHANNEL_NAMES.length: that array exists to
// label assertion failures, not to define how many channels a usable RGB decode
// needs, so a future unrelated addition to it (e.g. "alpha") can't silently change
// this guard's threshold.
const MIN_RGB_CHANNELS = 3;

// The generator must import the shared spec, not re-inline the dimensions, or the
// producer can drift from config even though config tracks the spec.
const OG_GENERATOR_SCRIPT = resolve(
  process.cwd(),
  "scripts/generate-og-banner.mjs",
);
// Captures the binding list so we assert the real symbols are imported (robust)
// rather than banning bare numerals (which miss `1200x630` and hit stray values).
const SHARED_SPEC_IMPORT_PATTERN =
  /import\s*\{([^}]*)\}\s*from\s*["']\.\.\/og-banner-spec\.mjs["']/;
const REQUIRED_SPEC_BINDINGS = ["OG_WIDTH", "OG_HEIGHT", "OG_IMAGE_FILENAME"];
// The generator must import the brand background color from the shared CSS parser
// (brand-color.mjs), not re-inline a hex literal, or the padding can drift from the
// theme stylesheet even though every other consumer (manifest, theme-color) tracks it.
// Anchored to the exact relative specifier (mirroring SHARED_SPEC_IMPORT_PATTERN
// above) so an unrelated module merely ending in "brand-color.mjs" can't satisfy it.
const BRAND_COLOR_IMPORT_PATTERN =
  /import\s*\{([^}]*)\}\s*from\s*["']\.\.\/brand-color\.mjs["']/;
const REQUIRED_BRAND_COLOR_BINDING = "readBrandBackgroundColor";
// A quoted color literal in the generator would be a re-inlined copy of the theme
// background; the shared parser is the only place that literal should live. Requires
// surrounding quotes (a real string literal, which is how sharp's `background`
// option is always written) rather than a bare `#` run, so it can't be tripped by
// an unrelated `#` elsewhere in the source. Covers every hex shorthand (3/4/6/8
// digits, with or without alpha) and the rgb()/hsl() functional notations, since
// any of these — not just a 6-digit hex — would satisfy sharp's `background` option.
const HEX_LITERAL_PATTERN = /["'`]#[0-9a-fA-F]{3,8}\b/;
const COLOR_FUNCTION_PATTERN = /["'`](?:rgba?|hsla?)\(/i;
const NO_HEX_LITERAL_MESSAGE =
  "the generator must derive its background from brand-color.mjs, not carry a hex literal";
const NO_COLOR_FUNCTION_MESSAGE =
  "the generator must derive its background from brand-color.mjs, not carry an rgb()/hsl() literal";

// JS/TS sources (the generator-import scan) also carry `//` line comments; a
// commented-out import must not satisfy the drift assertion.
function stripComments(source: string) {
  return stripBlockComments(source).replace(/^\s*\/\/.*$/gm, "");
}

// Every "does this file import the shared module, not re-inline it" drift guard
// (spec import, brand-color import, hero-spec import) needs the same "strip
// comments, match the import pattern, split the binding list" sequence, so it
// lives once here rather than forked per guard.
function importedBindings(source: string, pattern: RegExp) {
  const [, bindingList = ""] = stripComments(source).match(pattern) ?? [];
  return bindingList.split(",").map((binding) => binding.trim());
}

// robots.txt and llms.txt carry literal site URLs and marketing copy with no
// framework binding, so a domain move or copy change strands them silently. These
// guards recouple them to the config source of truth (the canonical URL and
// config.description).
const ROBOTS_TXT = resolve(PUBLIC_DIR, "robots.txt");
const LLMS_TXT = resolve(PUBLIC_DIR, "llms.txt");
const SITEMAP_PATHNAME = "/sitemap.xml";
const ROBOTS_SITEMAP_PATTERN = /^Sitemap:[ \t]*(\S+)[ \t]*$/gm;
const LLMS_DESCRIPTION_PATTERN = /^>[ \t]*(.+)$/gm;

function readPngDimensions(filePath: string) {
  const buffer = readFileSync(filePath);
  if (buffer.length < PNG_HEADER_MIN_BYTES) {
    throw new Error(`${filePath} is truncated (${buffer.length} bytes)`);
  }
  const hasSignature = buffer
    .subarray(0, PNG_SIGNATURE.length)
    .equals(PNG_SIGNATURE);
  if (!hasSignature) {
    throw new Error(`${filePath} is not a PNG (bad signature)`);
  }
  const chunkType = buffer.toString(
    "ascii",
    IHDR_TYPE_OFFSET,
    IHDR_TYPE_OFFSET + PNG_CHUNK_TYPE_LENGTH,
  );
  if (chunkType !== "IHDR") {
    throw new Error(`${filePath} has no leading IHDR chunk`);
  }
  return {
    width: buffer.readUInt32BE(PNG_WIDTH_OFFSET),
    height: buffer.readUInt32BE(PNG_HEIGHT_OFFSET),
  };
}

// Splits a 6-digit hex color into its red/green/blue byte values, so a decoded
// PNG pixel's raw channels can be compared against it directly.
function hexColorChannels(hexColor: string) {
  const digits = hexColor.replace(/^#/, "");
  return [0, 2, 4].map((offset) =>
    parseInt(digits.slice(offset, offset + 2), 16),
  );
}

// Reads the raw RGB channels of a PNG's top-left pixel. The OG banner pads to a
// flat background color, so this corner is always background, never hero art.
// Fails loud on a non-RGB decode (e.g. a grayscale PNG) instead of silently
// comparing against `undefined` channels, which would surface as a confusing NaN.
async function readCornerPixelChannels(filePath: string) {
  const { data, info } = await sharp(filePath)
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels < MIN_RGB_CHANNELS) {
    throw new Error(
      `${filePath} decoded to ${info.channels} channel(s), expected at least ${MIN_RGB_CHANNELS} (RGB)`,
    );
  }
  return [data[0], data[1], data[2]];
}

// The subset of config.head that never varies by page (favicons, theme-color,
// fonts, manifest). Canonical, Open Graph, Twitter Card, and JSON-LD moved out of
// this static array into INDEXABLE_HEAD_ENTRIES in config.ts, added per-page via
// transformPageData, so callers checking those must resolve a page's head instead
// (see indexableHead/notFoundHead below).
const STATIC_HEAD = (config.head ?? []) as HeadEntry[];

// Single source of truth for "what identifies this tag", shared by the find*
// (assert-exactly-one, used for indexable-page content) and has* (presence-only,
// used for the 404's negative assertions) helpers below, so a future change to how
// a tag is matched can't update one family and silently desync the other.
const metaTagPredicate =
  (identifier: string) =>
  ([tag, attributes]: HeadEntry) =>
    tag === "meta" && (attributes?.property ?? attributes?.name) === identifier;
const linkRelPredicate =
  (rel: string) =>
  ([tag, attributes]: HeadEntry) =>
    tag === "link" && attributes?.rel === rel;
const jsonLdScriptPredicate = ([tag, attributes]: HeadEntry) =>
  tag === "script" && attributes?.type === JSON_LD_MIME;

// Duplicate tags (two canonicals, two JSON-LD blocks) are exactly the defect this
// suite guards against, so every lookup insists on exactly one match. Callers pass
// the specific head array they mean to check (STATIC_HEAD for tags that never vary
// by page, or a resolved per-page head for ones that do).
function findHeadEntry(
  head: HeadEntry[],
  predicate: (_entry: HeadEntry) => boolean,
  description: string,
) {
  const entries = head.filter(predicate);
  if (entries.length !== 1) {
    throw new Error(
      `Expected exactly one ${description} in the given head array, found ${entries.length}`,
    );
  }
  return entries[0];
}

function findMetaContent(head: HeadEntry[], identifier: string) {
  const entry = findHeadEntry(
    head,
    metaTagPredicate(identifier),
    `meta tag "${identifier}"`,
  );
  const content = entry[1].content;
  if (content === undefined) {
    throw new Error(`Meta tag "${identifier}" has no content attribute`);
  }
  return content;
}

function findLinkHref(head: HeadEntry[], rel: string) {
  const entry = findHeadEntry(
    head,
    linkRelPredicate(rel),
    `link tag for rel="${rel}"`,
  );
  const href = entry[1].href;
  if (href === undefined) {
    throw new Error(`Link tag rel="${rel}" has no href attribute`);
  }
  return href;
}

function hasMetaTag(head: HeadEntry[], identifier: string) {
  return head.some(metaTagPredicate(identifier));
}

function hasLinkRel(head: HeadEntry[], rel: string) {
  return head.some(linkRelPredicate(rel));
}

function hasJsonLdScript(head: HeadEntry[]) {
  return head.some(jsonLdScriptPredicate);
}

// Prefix, not an enumerated list: the 404 must carry no og:* or twitter:* meta tag
// at all, not merely the specific ones config.ts happens to declare today. A
// future og:site_name (or any other og:*/twitter:* tag) added to the static head
// by mistake, instead of INDEXABLE_HEAD_ENTRIES, still fails this even though no
// enumerated list named it.
function metaIdentifiersWithPrefix(head: HeadEntry[], prefix: string) {
  return head
    .filter(([tag]) => tag === "meta")
    .map(([, attributes]) => attributes?.property ?? attributes?.name)
    .filter(
      (identifier): identifier is string =>
        typeof identifier === "string" && identifier.startsWith(prefix),
    );
}

// The resolved head for a normal (indexable) page and for the 404, computed once
// for the whole suite via top-level await (matching the module-scope computation
// this file already uses for SITE_ORIGIN, localHrefs, etc.). config's
// transformPageData and transformHead are both synchronous, so resolveHeadForPage's
// await resolves immediately; module-scope (rather than beforeAll) lets it.each
// and other describe-level consumers read it directly. Canonical, Open Graph,
// Twitter Card, and JSON-LD only exist on the indexable head (see
// INDEXABLE_HEAD_ENTRIES in config.ts) — they are exactly what the 404 must omit
// in favor of a noindex signal.
const indexableHead = await resolveHeadForPage({ isNotFound: false });
const notFoundHead = await resolveHeadForPage({ isNotFound: true });
const privacyHead = await resolveHeadForPage({ relativePath: "privacy.md" });

function filterPreloadImageEntries(head: HeadEntry[]) {
  return head.filter(
    ([tag, attributes]) =>
      tag === "link" &&
      attributes?.rel === "preload" &&
      attributes?.as === "image",
  );
}

function findPreloadImageAttributes(head: HeadEntry[]) {
  const entries = filterPreloadImageEntries(head);
  if (entries.length !== 1) {
    throw new Error(
      `Expected exactly one preload link for the hero image, found ${entries.length}`,
    );
  }
  const attributes = entries[0][1];
  if (!attributes) {
    throw new Error("Hero preload link entry has no attributes");
  }
  return attributes;
}

function findPreloadImageHref(head: HeadEntry[]) {
  const href = findPreloadImageAttributes(head).href;
  if (href === undefined) {
    throw new Error("Preload link has no href attribute");
  }
  return href;
}

function readHeroPictureMarkup() {
  const markup = readFileSync(HERO_COMPONENT, "utf8");
  const pictureMatch = markup.match(HERO_PICTURE_PATTERN);
  if (!pictureMatch) {
    throw new Error(
      `Could not find the hero <picture> (ref="imageHeroRef") in ${HERO_COMPONENT}`,
    );
  }
  return pictureMatch[1];
}

function readHeroFirstSourceTag() {
  const sources = [...readHeroPictureMarkup().matchAll(SOURCE_TAG_PATTERN)].map(
    ([tag]) => tag,
  );
  if (sources.length === 0) {
    throw new Error(
      `The hero <picture> in ${HERO_COMPONENT} has no <source> tags`,
    );
  }
  return sources[0];
}

function readHeroComponentSource() {
  return readFileSync(HERO_COMPONENT, "utf8");
}

// The avif srcset the hero <picture> actually renders: the shared base path
// (HERO_AVIF_HREF from hero-image-spec.mjs) composed with the shared cache-bust token
// (ASSET_CACHE_BUST from asset-cache-bust.ts) — the exact two sources of truth the
// component's `withAssetCacheBust(HERO_AVIF_HREF)` srcset resolves to. Reconstructed
// from the shared modules rather than read off the bound attribute (which holds a JS
// identifier, not the URL) so the single-candidate guard and the preload-match check
// operate on the real fetched value.
function readHeroAvifSrcset() {
  return `${HERO_AVIF_HREF}${ASSET_CACHE_BUST}`;
}

// The first candidate URL of the avif srcset — the target a plain `href` preload
// must equal while the srcset stays single-candidate.
function readHeroAvifUrl() {
  return readHeroAvifSrcset().trim().split(/\s+/)[0];
}

function readStructuredData(head: HeadEntry[]) {
  const entry = findHeadEntry(
    head,
    jsonLdScriptPredicate,
    `${JSON_LD_MIME} script tag`,
  );
  const [, , rawJson] = entry;
  if (rawJson === undefined) {
    throw new Error(`${JSON_LD_MIME} script tag has no JSON body`);
  }
  const parsed = JSON.parse(rawJson);
  if (typeof parsed.url !== "string" || typeof parsed.image !== "string") {
    throw new Error(`${JSON_LD_MIME} payload is missing a string url/image`);
  }
  return parsed as { url: string; image: string };
}

// Missing/typo'd manifest color keys are exactly the desync this suite guards
// against; normalizeHexColor fails loud on the missing value with a keyed
// message, so a dropped color surfaces as a readable failure, not a crash.
function readManifestColor(manifest: Record<string, unknown>, key: string) {
  return normalizeHexColor(manifest[key], `manifest ${key}`);
}

function extractMarkdownLinkUrl(source: string, label: string) {
  const pattern = new RegExp(`\\[${label}\\]\\(([^)\\s]+)\\)`, "g");
  return extractSingleCapture(source, pattern, `"${label}" link`);
}

// Root-level markdown not excluded by config.srcExclude is a page source and lands
// in the sitemap. Subdirectory pages are not scanned; none exist (no srcDir).
function isSitemapPageSource(fileName: string) {
  const excludedPatterns = config.srcExclude ?? [];
  return (
    fileName.endsWith(".md") &&
    !excludedPatterns.some((pattern) => matchesGlob(fileName, pattern))
  );
}

function decodePathname(pathname: string) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function publicPathForUrl(assetUrl: string) {
  const pathname = decodePathname(
    new URL(assetUrl, URL_RESOLUTION_BASE).pathname,
  ).replace(/^\//, "");
  return resolve(PUBLIC_DIR, pathname);
}

function resolveMetaImagePath(head: HeadEntry[], identifier: string) {
  return publicPathForUrl(findMetaContent(head, identifier));
}

function readRawWebManifest() {
  return readFileSync(
    publicPathForUrl(findLinkHref(STATIC_HEAD, "manifest")),
    "utf8",
  );
}

function readWebManifest() {
  return JSON.parse(readRawWebManifest());
}

// Confirms the path is a real file AND that its case matches disk, since macOS (APFS)
// is case-insensitive but the deployed Linux host is not — a case mismatch 404s in prod.
function isRealFileWithExactCase(filePath: string) {
  const stats = statSync(filePath, { throwIfNoEntry: false });
  if (!stats?.isFile()) {
    return false;
  }
  return readdirSync(dirname(filePath)).includes(basename(filePath));
}

function isLocalHref(href: string) {
  try {
    const { origin } = new URL(href, URL_RESOLUTION_BASE);
    return origin === RESOLUTION_ORIGIN || origin === SITE_ORIGIN;
  } catch {
    return false;
  }
}

function isPageLinkRel(attributes: Record<string, string> | undefined) {
  const tokens = (attributes?.rel ?? "").toLowerCase().trim().split(/\s+/);
  if (tokens.includes("alternate")) {
    return Boolean(attributes?.hreflang);
  }
  return tokens.some((token) => PAGE_LINK_RELS.has(token));
}

function collectLocalAssetHrefs() {
  const hrefs = STATIC_HEAD.filter(
    ([tag, attributes]) => tag === "link" && !isPageLinkRel(attributes),
  )
    .map(([, attributes]) => attributes?.href)
    .filter((href): href is string => typeof href === "string")
    .filter(isLocalHref);
  return [...new Set(hrefs)];
}

describe("Hex color normalization", () => {
  it("rejects shorthand hex so #fff cannot masquerade as #ffffff", () => {
    expect(() => normalizeHexColor("#fff", "test color")).toThrow(
      /test color is not a 6-digit hex literal/,
    );
  });

  it("reports a missing manifest color key with the key in the message", () => {
    expect(() => readManifestColor({}, "theme_color")).toThrow(
      /manifest theme_color is not a string color/,
    );
  });

  it("lowercases and trims so casing and whitespace cannot cause a false mismatch", () => {
    expect(normalizeHexColor("  #1A1A1A ", "test color")).toBe("#1a1a1a");
  });
});

describe("Web app manifest colors", () => {
  it("pins the manifest colors to the site background so the PWA splash does not flash white", () => {
    // Source of truth is `--color-bg` in the theme stylesheet, read at test time,
    // so a CSS change that desyncs the PWA splash color fails this suite loudly.
    // The `theme-color` meta tag is asserted separately in describe("theme-color").
    const brandBackground = normalizeHexColor(
      readBrandBackgroundColor(),
      BRAND_BG_CUSTOM_PROPERTY,
    );
    const manifest = readWebManifest();
    expect(readManifestColor(manifest, "theme_color")).toBe(brandBackground);
    expect(readManifestColor(manifest, "background_color")).toBe(
      brandBackground,
    );
  });
});

describe("Web app manifest icons", () => {
  const manifestIconSources: string[] = (readWebManifest().icons ?? []).map(
    (icon: { src: string }) => icon.src,
  );

  it("declares at least one manifest icon to verify", () => {
    expect(manifestIconSources.length).toBeGreaterThan(0);
  });

  it.each(manifestIconSources)(
    "resolves icon src %s to a real file under public",
    (src) => {
      expect(isRealFileWithExactCase(publicPathForUrl(src)), src).toBe(true);
    },
  );
});

describe("Web app manifest installability", () => {
  // Chromium only offers the install prompt when the manifest is valid JSON and
  // declares these fields; start_url/id are the ones the standalone manifest was
  // missing (issue #114). The site is served from the domain root, so both the
  // launch target and the stable app identity are "/".
  const REQUIRED_INSTALL_FIELDS = [
    "name",
    "short_name",
    "start_url",
    "id",
    "icons",
    "display",
  ];
  const EXPECTED_START_URL = "/";
  const EXPECTED_ID = "/";
  const EXPECTED_DISPLAY = "standalone";
  // Chromium ignores an icon for the install prompt unless its purpose includes
  // `any` (a maskable-only icon does not satisfy the criteria), so an installable
  // icon set must offer both documented sizes with an `any`-capable purpose.
  const INSTALL_ICON_PURPOSE = "any";
  // These PNGs are pre-rounded squircles with transparent corners and content that
  // runs to the top edge, so they lack the opaque bleed and 20% safe zone a
  // maskable icon needs; declaring `maskable` would double-round them and clip the
  // horn. They ship as `any` only, and this guard stops a silent flip back.
  const MASKABLE_ICON_PURPOSE = "maskable";
  const REQUIRED_ICON_SIZES = ["192x192", "512x512"];

  function iconPurposeTokens(purpose: unknown) {
    // Per spec an omitted purpose defaults to `any`; a present one is a
    // space-separated token list user agents ASCII-lowercase before matching.
    if (typeof purpose !== "string") {
      return [INSTALL_ICON_PURPOSE];
    }
    return purpose.trim().toLowerCase().split(/\s+/);
  }

  function manifestFieldLength(value: unknown, field: string) {
    if (typeof value === "string") {
      return value.trim().length;
    }
    if (Array.isArray(value)) {
      return value.length;
    }
    throw new Error(`manifest ${field} is not a string or array: ${value}`);
  }

  it("parses as valid JSON", () => {
    expect(() => JSON.parse(readRawWebManifest())).not.toThrow();
  });

  it.each(REQUIRED_INSTALL_FIELDS)(
    "declares a non-empty %s field required for installability",
    (field) => {
      const value = readWebManifest()[field];
      expect(manifestFieldLength(value, field), field).toBeGreaterThan(0);
    },
  );

  it("launches from and identifies against the site root", () => {
    const manifest = readWebManifest();
    expect(manifest.start_url).toBe(EXPECTED_START_URL);
    expect(manifest.id).toBe(EXPECTED_ID);
  });

  it("requests a standalone display mode", () => {
    expect(readWebManifest().display).toBe(EXPECTED_DISPLAY);
  });

  it.each(REQUIRED_ICON_SIZES)(
    "offers a %s icon the browser can use for the install prompt",
    (size) => {
      const icons: { src: string; sizes?: string; purpose?: string }[] =
        readWebManifest().icons ?? [];
      const usableIcons = icons.filter(
        (icon) =>
          icon.sizes === size &&
          iconPurposeTokens(icon.purpose).includes(INSTALL_ICON_PURPOSE),
      );
      expect(usableIcons, size).not.toHaveLength(0);
      // Chromium reads the decoded PNG, not the declared sizes attribute, so pin
      // the file's real dimensions rather than trusting the manifest string.
      const [expectedWidth, expectedHeight] = size.split("x").map(Number);
      for (const icon of usableIcons) {
        const dimensions = readPngDimensions(publicPathForUrl(icon.src));
        expect(dimensions, icon.src).toEqual({
          width: expectedWidth,
          height: expectedHeight,
        });
      }
    },
  );

  it("keeps the manifest description in sync with the config description", () => {
    // Same recoupling the theme_color and llms.txt guards use: the description is
    // duplicated from config, so pin it to the source of truth rather than a
    // second literal that can drift silently.
    expect(readWebManifest().description).toBe(config.description);
  });

  it("does not claim maskable on icons that lack a maskable safe zone", () => {
    const icons: { purpose?: string }[] = readWebManifest().icons ?? [];
    for (const icon of icons) {
      expect(
        iconPurposeTokens(icon.purpose),
        `${MASKABLE_ICON_PURPOSE} requires dedicated safe-zone art`,
      ).not.toContain(MASKABLE_ICON_PURPOSE);
    }
  });
});

describe("Open Graph site name", () => {
  it("emits og:site_name with the site title on the indexable head", () => {
    expect(findMetaContent(indexableHead, "og:site_name")).toBe(SITE_TITLE);
  });
});

describe("Open Graph image metadata", () => {
  it("points twitter:image at the same asset as og:image", () => {
    expect(findMetaContent(indexableHead, "twitter:image")).toBe(
      findMetaContent(indexableHead, "og:image"),
    );
  });

  it("serves a dedicated landscape banner asset", () => {
    expect(resolveMetaImagePath(indexableHead, "og:image")).toBe(
      resolve(PUBLIC_DIR, "assets", OG_IMAGE_FILE),
    );
  });

  it("declares the 1200x630 landscape dimensions", () => {
    expect(findMetaContent(indexableHead, "og:image:width")).toBe(
      String(OG_EXPECTED_WIDTH),
    );
    expect(findMetaContent(indexableHead, "og:image:height")).toBe(
      String(OG_EXPECTED_HEIGHT),
    );
  });

  it("ships a landscape banner file matching the declared dimensions", () => {
    const { width, height } = readPngDimensions(
      resolveMetaImagePath(indexableHead, "og:image"),
    );
    expect(width).toBe(OG_EXPECTED_WIDTH);
    expect(height).toBe(OG_EXPECTED_HEIGHT);
  });

  it("pins the shared spec to the canonical landscape contract", () => {
    expect(OG_WIDTH).toBe(OG_EXPECTED_WIDTH);
    expect(OG_HEIGHT).toBe(OG_EXPECTED_HEIGHT);
    expect(OG_IMAGE_FILENAME).toBe(OG_IMAGE_FILE);
  });

  it("has the generator import the shared spec instead of re-inlining it", () => {
    const code = stripComments(readFileSync(OG_GENERATOR_SCRIPT, "utf8"));
    const imported = importedBindings(code, SHARED_SPEC_IMPORT_PATTERN);
    for (const binding of REQUIRED_SPEC_BINDINGS) {
      expect(imported, binding).toContain(binding);
    }
  });

  it("has the generator source its padding background from the theme stylesheet, not a hardcoded literal", () => {
    // Same drift guard as the spec-import check above, but for the theme
    // background: the generator must derive its background from style.css via
    // the shared brand-color parser rather than carrying its own copy of the hex
    // literal, or the banner padding can silently go stale after a rebrand.
    const code = stripComments(readFileSync(OG_GENERATOR_SCRIPT, "utf8"));
    const imported = importedBindings(code, BRAND_COLOR_IMPORT_PATTERN);
    expect(imported, REQUIRED_BRAND_COLOR_BINDING).toContain(
      REQUIRED_BRAND_COLOR_BINDING,
    );
    expect(code, NO_HEX_LITERAL_MESSAGE).not.toMatch(HEX_LITERAL_PATTERN);
    expect(code, NO_COLOR_FUNCTION_MESSAGE).not.toMatch(COLOR_FUNCTION_PATTERN);
  });

  it("bakes the exact theme background into the shipped banner's padding", async () => {
    // Reads the real pixel the committed PNG was padded with (rather than
    // re-deriving the same value the generator would, which would trivially
    // always match itself) and compares it against the live stylesheet, so a
    // --color-bg change shipped without regenerating the banner — or a
    // generator regression that pads with the wrong color — fails here.
    const bannerPath = resolveMetaImagePath(indexableHead, "og:image");
    const actualChannels = await readCornerPixelChannels(bannerPath);
    const brandBackground = readBrandBackgroundColor();
    const expectedChannels = hexColorChannels(brandBackground);
    const remediation =
      "run `npm run generate:og`, bump the asset-version token, then `npm run lock:assets`";
    BACKGROUND_COLOR_CHANNEL_NAMES.forEach((channelName, index) => {
      expect(
        Math.abs(actualChannels[index] - expectedChannels[index]),
        `${channelName} channel: banner corner is rgb(${actualChannels}) but ${BRAND_BG_CUSTOM_PROPERTY} (${brandBackground}) is rgb(${expectedChannels}) — ${remediation}`,
      ).toBeLessThanOrEqual(BACKGROUND_COLOR_CHANNEL_TOLERANCE);
    });
  });

  it("declares usable alt text for og:image and twitter:image", () => {
    const altText = findMetaContent(indexableHead, "og:image:alt");
    expect(altText.trim().length).toBeGreaterThanOrEqual(MIN_IMAGE_ALT_LENGTH);
    expect(altText.trim().length).toBeLessThanOrEqual(MAX_IMAGE_ALT_LENGTH);
    expect(altText).not.toBe(findMetaContent(indexableHead, "og:title"));
    expect(altText).not.toBe(findMetaContent(indexableHead, "og:description"));
    expect(findMetaContent(indexableHead, "twitter:image:alt")).toBe(altText);
  });
});

describe("Local head asset hrefs", () => {
  const localHrefs = collectLocalAssetHrefs();

  it("declares at least one local head href to verify", () => {
    expect(localHrefs.length).toBeGreaterThan(0);
  });

  it.each(localHrefs)("resolves %s to a real file under public", (href) => {
    expect(isRealFileWithExactCase(publicPathForUrl(href)), href).toBe(true);
  });
});

describe("Hero image preload", () => {
  it("preloads the hero picture's avif source on content pages to improve LCP", async () => {
    const head = await resolveHeadForPage({ isNotFound: false });
    const attributes = findPreloadImageAttributes(head);
    expect(attributes.href).toBe(readHeroAvifUrl());
    expect(attributes.type).toBe(HERO_AVIF_TYPE);
    expect(attributes.fetchpriority).toBe(HERO_PRELOAD_PRIORITY);
  });

  it("keeps avif as the hero picture's first, unconditional source so the preload matches what avif clients fetch", () => {
    const firstSource = readHeroFirstSourceTag();
    expect(firstSource).toContain(`type="${HERO_AVIF_TYPE}"`);
    expect(firstSource).not.toMatch(MEDIA_ATTRIBUTE_PATTERN);
  });

  it("preloads via href only while the hero avif source stays a single bare candidate", () => {
    // A responsive srcset (multiple candidates OR a width/density descriptor) needs
    // imagesrcset/imagesizes on the preload, not href, or an avif client can
    // double-download. Reject a comma (extra candidate) and any whitespace (a
    // descriptor), so either addition fails loud and forces the imagesrcset change.
    const srcset = readHeroAvifSrcset().trim();
    expect(srcset).not.toContain(SRCSET_CANDIDATE_SEPARATOR);
    expect(srcset.split(/\s+/)).toHaveLength(1);
  });

  it("resolves the preloaded avif to a real file under public", async () => {
    const head = await resolveHeadForPage({ isNotFound: false });
    const href = findPreloadImageHref(head);
    expect(isRealFileWithExactCase(publicPathForUrl(href)), href).toBe(true);
  });

  it("does not preload the hero on the 404 page, which renders no hero", async () => {
    const head = await resolveHeadForPage({ isNotFound: true });
    expect(filterPreloadImageEntries(head)).toHaveLength(0);
  });
});

describe("Hero avif path shared source of truth", () => {
  const CONFIG_SOURCE_FILE = resolve(process.cwd(), ".vitepress/config.ts");
  const HERO_SPEC_BINDING = "HERO_AVIF_HREF";

  function importsHeroSpec(source: string) {
    return importedBindings(source, HERO_SPEC_IMPORT_PATTERN);
  }

  it("exports a single hero avif base path under /assets", () => {
    expect(HERO_AVIF_HREF).toMatch(/^\/assets\/.+\.avif$/);
  });

  it("imports the hero avif path from the shared spec in config.ts", () => {
    const source = readFileSync(CONFIG_SOURCE_FILE, "utf8");
    expect(importsHeroSpec(source)).toContain(HERO_SPEC_BINDING);
  });

  it("imports the hero avif path from the shared spec in the component", () => {
    expect(importsHeroSpec(readHeroComponentSource())).toContain(
      HERO_SPEC_BINDING,
    );
  });

  it("does not re-inline the hero avif path literal in either consumer", () => {
    expect(readFileSync(CONFIG_SOURCE_FILE, "utf8")).not.toContain(
      HERO_AVIF_HREF,
    );
    expect(readHeroComponentSource()).not.toContain(HERO_AVIF_HREF);
  });

  it("binds the hero <source> srcset to the shared composed value, not a literal", () => {
    const [, boundValue] =
      readHeroFirstSourceTag().match(HERO_BOUND_SRCSET_PATTERN) ?? [];
    expect(boundValue).toBe(HERO_AVIF_SRCSET_BINDING);
  });

  it("keeps config's preload target on the shared hero avif path", async () => {
    const head = await resolveHeadForPage({ isNotFound: false });
    const href = findPreloadImageHref(head);
    expect(href.startsWith(HERO_AVIF_HREF)).toBe(true);
    expect(href.slice(0, HERO_AVIF_HREF.length)).toBe(HERO_AVIF_HREF);
  });

  it("resolves the preload target to the exact url the component fetches", async () => {
    const head = await resolveHeadForPage({ isNotFound: false });
    expect(findPreloadImageHref(head)).toBe(readHeroAvifUrl());
  });
});

describe("Canonical URL", () => {
  it("points the canonical link at the site URL", () => {
    expect(findLinkHref(indexableHead, "canonical")).toBe(EXPECTED_SITE_URL);
  });
});

describe("theme-color", () => {
  it("matches the brand dark background from the theme stylesheet", () => {
    expect(
      normalizeHexColor(
        findMetaContent(STATIC_HEAD, "theme-color"),
        "theme-color meta",
      ),
    ).toBe(
      normalizeHexColor(readBrandBackgroundColor(), BRAND_BG_CUSTOM_PROPERTY),
    );
  });
});

describe("color-scheme", () => {
  it("declares the site dark-only in a meta tag so the first paint is dark", () => {
    expect(findMetaContent(STATIC_HEAD, "color-scheme")).toBe("dark");
  });

  it("still ships the color-scheme meta on the 404", () => {
    expect(hasMetaTag(notFoundHead, "color-scheme")).toBe(true);
  });

  // With appearance on, vueuse injects a runtime <style> element that no
  // build-time CSP hash can cover, and the site has no light theme to toggle to.
  it("turns VitePress appearance off so no runtime color-mode <style> is injected", () => {
    expect(config.appearance).toBe(false);
  });
});

describe("brand background color parsing", () => {
  const FIXTURE_LABEL = "<fixture>";

  it("ignores a commented-out --color-bg declaration when counting the literal", () => {
    const stylesheetWithCommentedDuplicate = [
      "/* legacy: --color-bg: #123456; */",
      ":root {",
      "  --color-bg: #0a0a0b;",
      "  /* --color-bg: #ffffff; */",
      "}",
    ].join("\n");
    expect(
      extractBrandBackgroundColor(
        stylesheetWithCommentedDuplicate,
        FIXTURE_LABEL,
      ),
    ).toBe("#0a0a0b");
  });

  it("fails loud, naming the source, on two real --color-bg declarations", () => {
    const stylesheetWithRealDuplicate = [
      ":root {",
      "  --color-bg: #0a0a0b;",
      "  --color-bg: #ffffff;",
      "}",
    ].join("\n");
    expect(() =>
      extractBrandBackgroundColor(stylesheetWithRealDuplicate, FIXTURE_LABEL),
    ).toThrow(/<fixture>[\s\S]*found 2/);
  });

  it("fails loud, naming the source, when every --color-bg declaration is commented out", () => {
    const stylesheetWithOnlyComments = [
      ":root {",
      "  /* --color-bg: #0a0a0b; */",
      "}",
    ].join("\n");
    expect(() =>
      extractBrandBackgroundColor(stylesheetWithOnlyComments, FIXTURE_LABEL),
    ).toThrow(/<fixture>[\s\S]*found 0/);
  });

  it("fails loud, naming the source, when --color-bg is not a hex literal", () => {
    const stylesheetWithNonHex = [
      ":root {",
      "  --color-bg: var(--brand-ink);",
      "}",
    ].join("\n");
    expect(() =>
      extractBrandBackgroundColor(stylesheetWithNonHex, FIXTURE_LABEL),
    ).toThrow(/<fixture>[\s\S]*var\(--brand-ink\)/);
  });

  it("does not treat a protocol-relative url() line as a comment when scanning CSS", () => {
    const stylesheetWithProtocolRelativeUrl = [
      ":root {",
      "  --color-bg: #0a0a0b;",
      "  background: url(",
      "    //cdn.example.com/bg.png",
      "  );",
      "}",
    ].join("\n");
    expect(
      extractBrandBackgroundColor(
        stylesheetWithProtocolRelativeUrl,
        FIXTURE_LABEL,
      ),
    ).toBe("#0a0a0b");
  });

  it("does not match a sibling custom property that ends with --color-bg", () => {
    const stylesheetWithSibling = [
      ":root {",
      "  --panel-color-bg: #ffffff;",
      "  --accent--color-bg: #eeeeee;",
      "  background: var(--color-bg);",
      "  --color-bg: #0a0a0b;",
      "}",
    ].join("\n");
    expect(
      extractBrandBackgroundColor(stylesheetWithSibling, FIXTURE_LABEL),
    ).toBe("#0a0a0b");
  });

  it("fails loud when only a sibling ending in --color-bg is present", () => {
    const stylesheetWithOnlySibling = [
      ":root {",
      "  --accent--color-bg: #eeeeee;",
      "}",
    ].join("\n");
    expect(() =>
      extractBrandBackgroundColor(stylesheetWithOnlySibling, FIXTURE_LABEL),
    ).toThrow(/<fixture>[\s\S]*found 0/);
  });

  it("does not match a sibling custom property that starts with --color-bg", () => {
    const stylesheetWithSuffixSibling = [
      ":root {",
      "  --color-bg-hover: #ffffff;",
      "  --color-bg: #0a0a0b;",
      "}",
    ].join("\n");
    expect(
      extractBrandBackgroundColor(stylesheetWithSuffixSibling, FIXTURE_LABEL),
    ).toBe("#0a0a0b");
  });

  it("matches a final --color-bg declaration that omits its trailing semicolon", () => {
    const stylesheetWithoutTrailingSemicolon = [
      ":root {",
      "  --color-bg: #0a0a0b",
      "}",
    ].join("\n");
    expect(
      extractBrandBackgroundColor(
        stylesheetWithoutTrailingSemicolon,
        FIXTURE_LABEL,
      ),
    ).toBe("#0a0a0b");
  });

  it("matches a --color-bg declaration terminated by end of input", () => {
    expect(
      extractBrandBackgroundColor("--color-bg: #0a0a0b", FIXTURE_LABEL),
    ).toBe("#0a0a0b");
  });

  it("still matches a normal semicolon-terminated --color-bg declaration", () => {
    const stylesheetWithSemicolon = [
      ":root {",
      "  --color-bg: #0a0a0b;",
      "}",
    ].join("\n");
    expect(
      extractBrandBackgroundColor(stylesheetWithSemicolon, FIXTURE_LABEL),
    ).toBe("#0a0a0b");
  });
});

describe("extractSingleCapture pattern guards", () => {
  const FIXTURE_LABEL = "<fixture>";

  it("rejects a non-global pattern, which matchAll would otherwise reject with a less specific error", () => {
    expect(() => extractSingleCapture("a", /(a)/, FIXTURE_LABEL)).toThrow(
      `Pattern for ${FIXTURE_LABEL} must use the global flag`,
    );
  });

  it("rejects a pattern with no capture group instead of returning an undefined value", () => {
    expect(() => extractSingleCapture("a", /a/g, FIXTURE_LABEL)).toThrow(
      `Pattern for ${FIXTURE_LABEL} has no capture group`,
    );
  });
});

describe("Sitemap", () => {
  it("uses the site URL as its hostname", () => {
    expect(config.sitemap?.hostname).toBe(EXPECTED_SITE_URL);
  });
});

describe("Site URL consistency", () => {
  it("keeps every on-site URL in sync with the canonical link", () => {
    const canonical = findLinkHref(indexableHead, "canonical");
    const ogImage = findMetaContent(indexableHead, "og:image");
    const structuredData = readStructuredData(indexableHead);
    expect(findMetaContent(indexableHead, "og:url")).toBe(canonical);
    expect(structuredData.url).toBe(canonical);
    expect(structuredData.image).toBe(ogImage);
    expect(ogImage.slice(0, canonical.length + 1)).toBe(`${canonical}/`);
  });
});

describe("Structured data identity", () => {
  const readIdentity = () =>
    readStructuredData(indexableHead) as Record<string, unknown>;

  it("declares the GitHub profile as the same entity via sameAs", () => {
    expect(readIdentity().sameAs).toEqual([GITHUB_PROFILE_URL]);
  });

  it("names Grimicorn as author and publisher, linked to the site and GitHub", () => {
    const identity = readIdentity();
    const expected = {
      "@type": "Organization",
      name: "Grimicorn",
      url: EXPECTED_SITE_URL,
      sameAs: [GITHUB_PROFILE_URL],
    };
    expect(identity.author).toEqual(expected);
    expect(identity.publisher).toEqual(expected);
  });

  it("uses the same GitHub profile URL that llms.txt links to", () => {
    expect(readFileSync(LLMS_TXT, "utf8")).toContain(`(${GITHUB_PROFILE_URL})`);
  });
});

describe("Structured data offers", () => {
  it("exposes a truthful free-tier Offer on the SoftwareApplication markup", () => {
    const structuredData = readStructuredData(indexableHead) as Record<
      string,
      unknown
    >;
    expect(structuredData.offers).toEqual({
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    });
  });

  it("omits any fabricated aggregateRating or review", () => {
    const structuredData = readStructuredData(indexableHead) as Record<
      string,
      unknown
    >;
    expect("aggregateRating" in structuredData).toBe(false);
    expect("review" in structuredData).toBe(false);
  });
});

describe("robots.txt", () => {
  it("points its Sitemap directive at the config site URL", () => {
    const siteUrl = findLinkHref(indexableHead, "canonical");
    const robots = readFileSync(ROBOTS_TXT, "utf8");
    const sitemapUrl = extractSingleCapture(
      robots,
      ROBOTS_SITEMAP_PATTERN,
      "Sitemap directive",
    );
    expect(sitemapUrl).toBe(`${siteUrl}${SITEMAP_PATHNAME}`);
  });
});

describe("llms.txt", () => {
  it("keeps its marketing description in sync with the config description", () => {
    const llms = readFileSync(LLMS_TXT, "utf8");
    const description = extractSingleCapture(
      llms,
      LLMS_DESCRIPTION_PATTERN,
      "description blockquote",
    );
    expect(description).toBe(config.description);
  });

  it("links to the same agents repo the home page's build-your-own section does", () => {
    const llms = readFileSync(LLMS_TXT, "utf8");
    expect(extractMarkdownLinkUrl(llms, "Agents")).toBe(AGENTS_REPO_URL);
  });

  it("points its on-site links at the config site URL", () => {
    const siteUrl = findLinkHref(indexableHead, "canonical");
    const llms = readFileSync(LLMS_TXT, "utf8");
    expect(extractMarkdownLinkUrl(llms, "Home")).toBe(`${siteUrl}/`);
    expect(extractMarkdownLinkUrl(llms, "Sitemap")).toBe(
      `${siteUrl}${SITEMAP_PATHNAME}`,
    );
  });

  it("links the privacy page", () => {
    const llms = readFileSync(LLMS_TXT, "utf8");
    expect(extractMarkdownLinkUrl(llms, "Privacy")).toBe(
      `${EXPECTED_SITE_URL}${PRIVACY_PAGE_PATH}`,
    );
  });

  it("links every root-level page in the sitemap", async () => {
    const llms = readFileSync(LLMS_TXT, "utf8");
    const pageSources = readdirSync(process.cwd()).filter(isSitemapPageSource);
    expect(pageSources.length).toBeGreaterThan(0);
    for (const relativePath of pageSources) {
      const head = await resolveHeadForPage({ relativePath });
      const pageUrl = new URL(findLinkHref(head, "canonical")).href;
      expect(llms, `llms.txt must link ${relativePath}`).toContain(
        `(${pageUrl})`,
      );
    }
  });
});

describe("404 page noindex", () => {
  // The 404 must actively say "don't index this" and must not ship the homepage's
  // canonical URL, Open Graph tags, Twitter Card tags, or SoftwareApplication
  // JSON-LD — a crawler or link-preview scraper hitting a broken URL should see a
  // missing-content signal, not a page that claims to be the real, indexable
  // homepage.
  it("declares a noindex robots meta tag", () => {
    // findMetaContent already asserts exactly one match and throws if the tag is
    // missing, so its return value covers both presence and content.
    expect(findMetaContent(notFoundHead, "robots")).toBe("noindex, follow");
  });

  it("omits the canonical link", () => {
    expect(hasLinkRel(notFoundHead, "canonical")).toBe(false);
  });

  it("omits every Open Graph tag", () => {
    expect(metaIdentifiersWithPrefix(notFoundHead, "og:")).toEqual([]);
  });

  it("omits every Twitter Card tag", () => {
    // X, Slack, and Discord fall back to twitter:* when og:* is absent, so a
    // link-preview scraper hitting the 404 would still render it as the homepage
    // unless these are also omitted.
    expect(metaIdentifiersWithPrefix(notFoundHead, "twitter:")).toEqual([]);
  });

  it("omits the SoftwareApplication JSON-LD script", () => {
    expect(hasJsonLdScript(notFoundHead)).toBe(false);
  });

  it("still ships page-independent tags like theme-color on the 404", () => {
    expect(hasMetaTag(notFoundHead, "theme-color")).toBe(true);
  });

  it("does not carry a robots meta tag on indexable pages", () => {
    expect(hasMetaTag(indexableHead, "robots")).toBe(false);
  });
});

// The privacy page is a real, indexable page, but the homepage-specific tags
// (homepage canonical, social preview, SoftwareApplication JSON-LD, hero
// preload) would mislabel it as the homepage, so it carries only its own
// canonical.
describe("Privacy page head", () => {
  it("points the canonical link at the privacy page URL", () => {
    expect(findLinkHref(privacyHead, "canonical")).toBe(
      `${EXPECTED_SITE_URL}${PRIVACY_PAGE_PATH}`,
    );
  });

  it("omits the homepage Open Graph and Twitter Card tags", () => {
    expect(metaIdentifiersWithPrefix(privacyHead, "og:")).toEqual([]);
    expect(metaIdentifiersWithPrefix(privacyHead, "twitter:")).toEqual([]);
  });

  it("omits the SoftwareApplication JSON-LD script", () => {
    expect(hasJsonLdScript(privacyHead)).toBe(false);
  });

  it("omits the hero image preload, since it renders no hero", () => {
    expect(filterPreloadImageEntries(privacyHead)).toHaveLength(0);
  });

  it("is indexable", () => {
    expect(hasMetaTag(privacyHead, "robots")).toBe(false);
  });
});

describe("Unregistered page head", () => {
  it("fails loud instead of shipping a page with no canonical link", async () => {
    await expect(
      callTransformPageData(
        buildFixturePageData({ relativePath: "unregistered.md" }),
      ),
    ).rejects.toThrow(/no canonical path registered for unregistered\.md/);
  });
});

describe("404 page title and meta description", () => {
  // VitePress has no 404.md in this repo, so every 404 render falls back to
  // VitePress's own internal notFoundPageData object (title "404 | <site>",
  // description "Not Found") — see config.ts and not-found-meta.ts for the
  // full explanation. NOT_FOUND_TITLE/NOT_FOUND_DESCRIPTION are imported from
  // the same shared module config.ts and AppLayout.vue import, so these
  // tests can't silently pass against a stale copy.
  const SAMPLE_VITEPRESS_FALLBACK_TITLE_HTML = `<title>404 | ${config.title}</title>`;
  // Named distinctly from config.ts's own TITLE_TAG_PATTERN ([\s\S], not .)
  // so a reader can't assume the two are the same pattern.
  const TITLE_CONTENT_PATTERN = /<title>(.*?)<\/title>/;
  // A realistic multi-tag <head>, not just a bare title tag, so the rewrite
  // test proves the replace targets only the <title> tag inside a real
  // document rather than happening to match a single-tag string.
  const SAMPLE_FULL_DOCUMENT_HTML = [
    "<!DOCTYPE html>",
    '<html lang="en-US">',
    "  <head>",
    '    <meta charset="utf-8">',
    `    ${SAMPLE_VITEPRESS_FALLBACK_TITLE_HTML}`,
    '    <meta name="description" content="Not Found">',
    '    <meta name="generator" content="VitePress">',
    "  </head>",
    "  <body></body>",
    "</html>",
  ].join("\n");
  const NO_TITLE_TAG_HTML = '<head><meta charset="utf-8"></head>';

  function resolveTransformHtml() {
    const transformHtml = config.transformHtml;
    if (typeof transformHtml !== "function") {
      // Fail loud rather than letting these tests silently check nothing if
      // the hook is ever removed from config.ts.
      throw new Error(
        "config.transformHtml is not a function — the 404 <title> override would silently go unchecked",
      );
    }
    return transformHtml;
  }

  // pageData.isNotFound, not a page-id string match: the same signal
  // transformHead and AppLayout.vue's client-side override key off, so a
  // context built any other way (e.g. matching "404.md") could silently
  // disagree with the other two about what counts as the 404 page.
  const NOT_FOUND_PAGE_DATA = { isNotFound: true, relativePath: "404.md" };
  const FOUND_PAGE_DATA = { isNotFound: false, relativePath: "index.md" };

  it("rewrites VitePress's generic fallback <title> to the owned 404 title", async () => {
    const transformHtml = resolveTransformHtml();
    const context = { pageData: NOT_FOUND_PAGE_DATA } as Parameters<
      typeof transformHtml
    >[2];
    const html = await transformHtml(
      SAMPLE_VITEPRESS_FALLBACK_TITLE_HTML,
      "404.html",
      context,
    );
    const [, title] = (html ?? "").match(TITLE_CONTENT_PATTERN) ?? [];
    expect(title).toBe(NOT_FOUND_TITLE);
    expect(title).not.toBe(config.title);
  });

  it("rewrites the <title> inside a realistic multi-tag document, leaving everything else untouched", async () => {
    const transformHtml = resolveTransformHtml();
    const context = { pageData: NOT_FOUND_PAGE_DATA } as Parameters<
      typeof transformHtml
    >[2];
    const html = await transformHtml(
      SAMPLE_FULL_DOCUMENT_HTML,
      "404.html",
      context,
    );
    // Built via a plain string replace (independent of transformHtml's own
    // regex/replacer), so this can't pass just because both sides share the
    // same matching logic.
    expect(html).toBe(
      SAMPLE_FULL_DOCUMENT_HTML.replace(
        SAMPLE_VITEPRESS_FALLBACK_TITLE_HTML,
        `<title>${NOT_FOUND_TITLE}</title>`,
      ),
    );
  });

  it("fails loud instead of silently shipping the fallback title when the 404 HTML has no <title> tag", () => {
    const transformHtml = resolveTransformHtml();
    const context = { pageData: NOT_FOUND_PAGE_DATA } as Parameters<
      typeof transformHtml
    >[2];
    expect(() => transformHtml(NO_TITLE_TAG_HTML, "404.html", context)).toThrow(
      /no <title> tag found/,
    );
  });

  it("only rewrites the <title> for the 404 page, leaving every other page untouched", async () => {
    const transformHtml = resolveTransformHtml();
    const context = { pageData: FOUND_PAGE_DATA } as Parameters<
      typeof transformHtml
    >[2];
    const html = await transformHtml(
      SAMPLE_VITEPRESS_FALLBACK_TITLE_HTML,
      "index.html",
      context,
    );
    expect(html).toBe(SAMPLE_VITEPRESS_FALLBACK_TITLE_HTML);
  });

  it("gives the 404 its own meta description, distinct from the homepage and VitePress's generic fallback", () => {
    expect(findMetaContent(notFoundHead, "description")).toBe(
      NOT_FOUND_DESCRIPTION,
    );
    expect(NOT_FOUND_DESCRIPTION).not.toBe(config.description);
    expect(NOT_FOUND_DESCRIPTION).not.toBe("Not Found");
  });
});

// resolveHeadForPage above proves the fully-merged head is correct, but it merges
// transformPageData's and transformHead's output together — it would still pass
// even if the indexable tags or the hero preload leaked back into transformHead
// (build-only) instead of transformPageData (dev + build). These assertions call
// each hook in isolation, pinning the exact hook the issues this guards against
// require: https://github.com/neonpixels-studio/grimicorn/issues/190 (canonical,
// OG, Twitter, JSON-LD) and https://github.com/neonpixels-studio/grimicorn/issues/211
// (hero preload) must all render identically under `vitepress dev` (which never
// runs transformHead) and `vitepress build`.
describe("Dev/build head parity", () => {
  it("adds the indexable tags and the hero preload via transformPageData, the hook that also runs under `vitepress dev`", async () => {
    const resolvedPageData = await callTransformPageData(
      buildFixturePageData({ isNotFound: false }),
    );
    const frontmatterHead = (resolvedPageData.frontmatter.head ??
      []) as HeadEntry[];
    expect(hasLinkRel(frontmatterHead, "canonical")).toBe(true);
    expect(hasMetaTag(frontmatterHead, "og:title")).toBe(true);
    expect(hasMetaTag(frontmatterHead, "twitter:card")).toBe(true);
    expect(hasJsonLdScript(frontmatterHead)).toBe(true);
    expect(filterPreloadImageEntries(frontmatterHead)).toHaveLength(1);
  });

  // VitePress never actually calls transformPageData with isNotFound: true today
  // (see the comment above the guard in config.ts) — the 404 omits the indexable
  // tags and the hero preload because it never reaches this hook at all, not
  // because of this branch. This pins the guard's intent as a defensive no-op so
  // a future refactor can't silently drop it, not a claim that this input occurs
  // in the real pipeline.
  it("short-circuits without adding the indexable tags or the hero preload if isNotFound is ever true, though VitePress does not call this hook for today's 404", async () => {
    const resolvedPageData = await callTransformPageData(
      buildFixturePageData({ isNotFound: true }),
    );
    expect(resolvedPageData.frontmatter.head ?? []).toEqual([]);
  });

  it("preserves the page's existing frontmatter, including its own head entries, instead of replacing it", async () => {
    const sentinelHeadEntry: HeadEntry = [
      "meta",
      { name: "x-sentinel", content: "1" },
    ];
    const resolvedPageData = await callTransformPageData(
      buildFixturePageData({
        isNotFound: false,
        frontmatter: { layout: "home", head: [sentinelHeadEntry] },
      }),
    );
    expect(resolvedPageData.frontmatter.layout).toBe("home");
    const frontmatterHead = (resolvedPageData.frontmatter.head ??
      []) as HeadEntry[];
    expect(frontmatterHead).toContainEqual(sentinelHeadEntry);
    expect(hasLinkRel(frontmatterHead, "canonical")).toBe(true);
  });

  it("does not add the indexable tags or the hero preload via transformHead, which is build-only", () => {
    if (typeof config.transformHead !== "function") {
      throw new Error("config.transformHead is not a function");
    }
    const transformHeadResult = config.transformHead({
      pageData: buildFixturePageData({ isNotFound: false }),
    } as unknown as Parameters<typeof config.transformHead>[0]);
    const headEntries = (transformHeadResult ?? []) as HeadEntry[];
    expect(hasLinkRel(headEntries, "canonical")).toBe(false);
    expect(hasMetaTag(headEntries, "og:title")).toBe(false);
    expect(hasMetaTag(headEntries, "twitter:card")).toBe(false);
    expect(hasJsonLdScript(headEntries)).toBe(false);
    expect(filterPreloadImageEntries(headEntries)).toHaveLength(0);
  });
});
