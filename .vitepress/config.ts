import { defineConfig, type HeadConfig } from "vitepress";
import type { SiteConfig, UserConfig } from "vitepress";
import tailwindcss from "@tailwindcss/vite";
import { sentryReportEndpointFromDsn } from "@neon-pixels/security";
import { OG_WIDTH, OG_HEIGHT, OG_IMAGE_FILENAME } from "../og-banner-spec.mjs";
import { HERO_AVIF_HREF } from "../hero-image-spec.mjs";
import { GITHUB_PROFILE_URL, PRIVACY_PAGE_PATH } from "./theme/constants";
import { writeHeadersFile } from "@neon-pixels/security/netlify";
import { assertInlineScriptHashesFound, buildCspDirectives } from "./headers";
import { addLastmod } from "./page-lastmod";
import { withAssetCacheBust } from "./asset-cache-bust";
import { assertBuildOutputHasNoDisallowedOrigins } from "./scan-origins";
import { assertBuildOutputHasNoSourceMaps } from "./scan-source-maps";
import {
  buildSentryVitePlugins,
  CSP_REPORT_ENVIRONMENT,
  readSentryIngestOrigin,
  shouldUploadSourceMaps,
} from "./sentry-build";
import {
  SITE_TITLE,
  NOT_FOUND_TITLE,
  NOT_FOUND_DESCRIPTION,
} from "./not-found-meta";

const SITE_URL = "https://grimicorn.dev";
// Resolved against the repo root. Must never contain .env* files: see `envDir`.
const VITE_ENV_DIR = ".vitepress";
// Google Analytics (GA4) measurement ID. This is the one deliberate third-party
// integration on an otherwise first-party site: the gtag loader is fetched from
// googletagmanager.com and measurement beacons go to google-analytics.com, which
// is why buildEnd passes `analytics` to writeHeadersFile, which widens
// script-src/connect-src/img-src to those origins.
const GA_MEASUREMENT_ID = "G-0R2LBBYFB7";
// GA loads only on the Netlify production deploy. Netlify sets CONTEXT to
// "production" for the live site and to "deploy-preview"/"branch-deploy"
// otherwise; it is unset in `vitepress dev` and a bare local build. Gating on it
// keeps dev, preview, and branch traffic out of the GA property. When disabled,
// buildEnd turns the package's `analytics` option off too, so every
// non-production build stays strictly first-party.
const ANALYTICS_ENABLED = process.env.CONTEXT === "production";
// Sentry is gated on its own values rather than CONTEXT: they exist only in
// .env.production, which only `npm run build:production` decrypts. Without them
// the CSP gains no ingest origin and no source maps are generated or uploaded.
const SENTRY_INGEST_ORIGIN = readSentryIngestOrigin(
  process.env.VITE_SENTRY_DSN,
);
const CSP_VIOLATION_REPORT_ENDPOINT = sentryReportEndpointFromDsn(
  process.env.VITE_SENTRY_DSN,
  { environment: CSP_REPORT_ENVIRONMENT },
);
const UPLOAD_SOURCE_MAPS = shouldUploadSourceMaps(process.env);
// "hidden" emits maps for the Sentry upload without a sourceMappingURL comment,
// and the plugin deletes them afterwards, so they never deploy.
const UPLOADED_SOURCE_MAP_MODE = "hidden";

const DESCRIPTION =
  "A chaotic AI coding sidekick — builds what you don't have time for, then unleashes gremlins to break it before production does.";
// Shared by og:title and twitter:title, which must stay identical — extracted so
// the two can't drift the way two independent literals could.
const SOCIAL_TITLE = "Grimicorn – AI Coding Sidekick";
// The ?v= cache-bust token is the single source of truth in ./asset-cache-bust,
// shared with the hero <picture> srcsets in GrimicornPage.vue so an avif client
// never fetches a different URL than the preload warmed.
const OG_IMAGE = withAssetCacheBust(`${SITE_URL}/assets/${OG_IMAGE_FILENAME}`);
const OG_IMAGE_WIDTH = String(OG_WIDTH);
const OG_IMAGE_HEIGHT = String(OG_HEIGHT);
const OG_IMAGE_ALT =
  "Grimicorn: a psychedelic, skeletal unicorn with a spiraled horn and flowing rainbow-colored mane, prancing before a rainbow over a surreal landscape.";

// The hero <picture> in GrimicornPage.vue is the LCP element on every content page.
// avif is its first (preferred) source, so preloading only the avif — gated by type
// so non-avif browsers skip it and fall back to the normal picture resolution —
// matches what an avif-capable client actually fetches with no wasted bytes. A second
// type-differentiated preload (webp) would double-download in browsers that support
// both formats, so we intentionally omit it.
//
// Added per-page via transformPageData (see below), not the static `head` list,
// for the same reason as INDEXABLE_HEAD_ENTRIES below: VitePress's mergeHead can
// only add or override a `meta` tag, never remove a `link` tag once it's in the
// static site-wide `head` array, and this must be omitted on the 404 (which
// renders no hero) rather than merely duplicated or overridden.
const HERO_IMAGE_HREF = withAssetCacheBust(HERO_AVIF_HREF);
const HERO_IMAGE_TYPE = "image/avif";
const HERO_PRELOAD_HEAD_ENTRY: HeadConfig = [
  "link",
  {
    rel: "preload",
    as: "image",
    href: HERO_IMAGE_HREF,
    type: HERO_IMAGE_TYPE,
    fetchpriority: "high",
  },
];

// Grimicorn is free, so the schema.org Offer carries a real price of 0 — the
// offers field the SoftwareApplication markup was missing. There is no real review
// data, so aggregateRating and review stay omitted rather than fabricated; the
// Offer is valid schema.org on its own.
const OFFER_PRICE = "0";
const OFFER_CURRENCY = "USD";

const PUBLISHER = {
  "@type": "Organization",
  name: "Grimicorn",
  url: SITE_URL,
  sameAs: [GITHUB_PROFILE_URL],
};

const JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "Grimicorn",
  description: DESCRIPTION,
  url: SITE_URL,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "All",
  image: OG_IMAGE,
  sameAs: [GITHUB_PROFILE_URL],
  author: PUBLISHER,
  publisher: PUBLISHER,
  offers: {
    "@type": "Offer",
    price: OFFER_PRICE,
    priceCurrency: OFFER_CURRENCY,
  },
});

// These tags all assert "this URL is the real, indexable Grimicorn homepage" —
// wrong on the 404, which is neither canonical nor the SoftwareApplication the
// JSON-LD describes, nor the page whose title/image the Twitter Card should
// preview. VitePress's head merge (mergeHead) can only add or override a `meta`
// tag that shares its first attribute key/value with a later entry; it can't
// remove a `link` or `script` tag once it's in the static site-wide `head` array.
// So these live here, added per-page via transformPageData (see below), instead
// of in the static `head` list — the only way to omit them on the 404 rather than
// merely duplicate or override them. Twitter Card tags are included alongside
// Open Graph: X, Slack, and Discord all fall back to `twitter:*` when `og:*` is
// absent, so leaving them static would still preview the 404 as the homepage.
// This covers the tags in the issue's acceptance criteria (canonical, OG,
// Twitter, JSON-LD). The page `<title>`/meta description are a separate concern
// (see NOT_FOUND_TITLE/NOT_FOUND_DESCRIPTION below and transformHtml).
const INDEXABLE_HEAD_ENTRIES: HeadConfig[] = [
  ["link", { rel: "canonical", href: SITE_URL }],
  ["meta", { property: "og:type", content: "website" }],
  ["meta", { property: "og:locale", content: "en_US" }],
  ["meta", { property: "og:url", content: SITE_URL }],
  ["meta", { property: "og:site_name", content: SITE_TITLE }],
  ["meta", { property: "og:title", content: SOCIAL_TITLE }],
  ["meta", { property: "og:description", content: DESCRIPTION }],
  ["meta", { property: "og:image", content: OG_IMAGE }],
  ["meta", { property: "og:image:width", content: OG_IMAGE_WIDTH }],
  ["meta", { property: "og:image:height", content: OG_IMAGE_HEIGHT }],
  ["meta", { property: "og:image:alt", content: OG_IMAGE_ALT }],
  ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ["meta", { name: "twitter:title", content: SOCIAL_TITLE }],
  ["meta", { name: "twitter:description", content: DESCRIPTION }],
  ["meta", { name: "twitter:image", content: OG_IMAGE }],
  ["meta", { name: "twitter:image:alt", content: OG_IMAGE_ALT }],
  ["script", { type: "application/ld+json" }, JSON_LD],
];

// INDEXABLE_HEAD_ENTRIES and HERO_PRELOAD_HEAD_ENTRY describe the homepage
// specifically (its canonical URL, its SoftwareApplication JSON-LD, its social
// preview, its hero art), so only index.md gets them. Every other content page
// gets just its own canonical link.
const HOME_PAGE_SOURCE = "index.md";
const PRIVACY_PAGE_SOURCE = "privacy.md";
const PAGE_CANONICAL_PATHS: Record<string, string> = {
  [PRIVACY_PAGE_SOURCE]: PRIVACY_PAGE_PATH,
};

function buildPageHeadEntries(relativePath: string): HeadConfig[] {
  if (relativePath === HOME_PAGE_SOURCE) {
    return [...INDEXABLE_HEAD_ENTRIES, HERO_PRELOAD_HEAD_ENTRY];
  }
  const canonicalPath = PAGE_CANONICAL_PATHS[relativePath];
  if (canonicalPath === undefined) {
    // Fail loud: a new page without a canonical path would otherwise ship with
    // no canonical link and no signal that it was missed.
    throw new Error(
      `transformPageData: no canonical path registered for ${relativePath}`,
    );
  }
  return [["link", { rel: "canonical", href: `${SITE_URL}${canonicalPath}` }]];
}

// Tells crawlers the 404 itself isn't a real destination while leaving "follow"
// so the real links it renders (home, GitHub) still pass link equity.
const NOT_FOUND_ROBOTS_HEAD_ENTRY: HeadConfig = [
  "meta",
  { name: "robots", content: "noindex, follow" },
];

// VitePress has no 404.md in this repo (AppLayout.vue renders NotFound.vue
// purely off `page.isNotFound`, the current non-deprecated pattern — see
// vitepress's own `Theme.NotFound` deprecation notice), so every 404 render
// — static build and client-side soft-404 alike — falls back to VitePress's
// internal `notFoundPageData` object, which hardcodes title "404" and
// description "Not Found". Those two values happen to already differ from
// the homepage's, but they're an accident of VitePress internals, not a
// deliberate, owned page description — and "Not Found" gives a scraper or
// search result no real information. NOT_FOUND_TITLE/NOT_FOUND_DESCRIPTION
// (imported from ./not-found-meta, shared with AppLayout.vue's client-side
// override) are this page's actual, owned copy.
//
// Added via transformHead below. VitePress's own HTML template skips its
// auto-generated `<meta name="description">` whenever the merged head already
// carries one (see `isDescriptionOverridden` in vitepress's renderPage), so
// this replaces, rather than duplicates, the generic "Not Found" fallback.
const NOT_FOUND_DESCRIPTION_HEAD_ENTRY: HeadConfig = [
  "meta",
  { name: "description", content: NOT_FOUND_DESCRIPTION },
];

// [\s\S] (not `.`) so a <title> VitePress ever wraps across a newline still
// matches. Used by transformHtml below.
const TITLE_TAG_PATTERN = /<title>[\s\S]*?<\/title>/;

export default defineConfig({
  title: SITE_TITLE,
  description: DESCRIPTION,
  lang: "en-US",
  // Dark-only site: the color-mode composable would inject a runtime <style> element
  // that no build-time CSP hash can cover.
  appearance: false,
  // Repo-root markdown is contributor documentation, not site content. Without
  // this, VitePress renders README.md to /README with the homepage canonical and
  // JSON-LD and lists it in the sitemap. index.md and privacy.md are the only
  // page sources.
  // `_*.md` covers gitignored local notes (_scratch.md, _claude-*.md). A failed
  // e2e run leaves markdown in the Playwright output folders, which would
  // otherwise fail the next build for lacking a canonical path.
  srcExclude: ["README.md", "_*.md", "playwright-report/**", "test-results/**"],
  // Netlify (and .vitepress/e2e/serve-dist.mjs) serve /privacy from
  // privacy.html, so links, canonicals, and the sitemap all use the
  // extensionless path.
  cleanUrls: true,
  sitemap: {
    hostname: SITE_URL,
    transformItems: addLastmod,
  },
  head: [
    // Fonts are self-hosted via @font-face in .vitepress/theme/fonts.css
    // (served from /public/fonts), so no Google Fonts preconnect or stylesheet
    // is needed here and the CSP stays first-party-only for fonts. Preload only
    // the two latin (default) subsets — they'd otherwise be discovered late, after
    // the CSS bundle parses. crossorigin is required even same-origin: font fetches
    // are always CORS-mode, so a bare preload would download the file twice. The
    // ?v= must match fonts.css or the preload misses the cache and double-fetches.
    [
      "link",
      {
        rel: "preload",
        as: "font",
        type: "font/woff2",
        href: "/fonts/space-grotesk-latin.woff2?v=20260813",
        crossorigin: "",
      },
    ],
    [
      "link",
      {
        rel: "preload",
        as: "font",
        type: "font/woff2",
        href: "/fonts/jetbrains-mono-latin.woff2?v=20260813",
        crossorigin: "",
      },
    ],
    // Theme color. Canonical, Open Graph, Twitter Card, and structured data are
    // page-conditional — see INDEXABLE_HEAD_ENTRIES above — omitted on the 404.
    ["meta", { name: "theme-color", content: "#0a0a0b" }],
    // The site is dark-only, so tell the browser before CSS loads to render
    // scrollbars, overscroll, and form controls dark and avoid a white flash.
    // style.css repeats this on :root.
    ["meta", { name: "color-scheme", content: "dark" }],
    // Favicon
    [
      "link",
      {
        rel: "icon",
        type: "image/png",
        href: "/images/favicon-96x96.png?v=20260618",
        sizes: "96x96",
      },
    ],
    [
      "link",
      {
        rel: "icon",
        type: "image/svg+xml",
        href: "/images/favicon.svg?v=20260618",
      },
    ],
    ["link", { rel: "shortcut icon", href: "/images/favicon.ico?v=20260618" }],
    [
      "link",
      {
        rel: "apple-touch-icon",
        sizes: "180x180",
        href: "/images/apple-touch-icon.png?v=20260618",
      },
    ],
    [
      "meta",
      { name: "apple-mobile-web-app-title", content: "Grimicorn Agent" },
    ],
    // The manifest lives under /images and is now long-cached immutable, so its ?v=
    // must bump whenever its body changes (it just gained versioned icon srcs) or
    // returning visitors keep a stale copy for a year.
    [
      "link",
      { rel: "manifest", href: withAssetCacheBust("/images/site.webmanifest") },
    ],
  ],
  // Scope INDEXABLE_HEAD_ENTRIES and HERO_PRELOAD_HEAD_ENTRY (see rationale
  // above) to the homepage, and give every other content page only its own
  // canonical (see buildPageHeadEntries). Neither the 404 nor the privacy page
  // renders the hero, and preloading it there would burn a high-priority
  // request and trip Chrome's "preloaded but not used" warning.
  //
  // transformPageData runs through the same markdown-render pipeline VitePress
  // uses for both `vitepress dev` and `vitepress build`: it sets
  // pageData.frontmatter.head, which VitePress merges into the rendered head both
  // server-side (static HTML) and client-side, via the per-route watchEffect that
  // re-applies `frontmatter.head` on every navigation (dist/client/app/composables/head.js).
  // That's what gives canonical/OG/Twitter/JSON-LD/hero-preload dev/build parity —
  // unlike transformHead below, which only ever runs at build time. Don't move
  // these entries back into transformHead or the static `head` array; either
  // reintroduces the dev/build mismatch (transformHead) or the inability to omit
  // them on the 404 (static `head`, see rationale above).
  //
  // The isNotFound guard below is defensive, not what actually keeps the
  // indexable tags and hero preload off today's 404: this repo has no 404.md, so
  // VitePress never runs transformPageData for the 404 at all — client-side it
  // uses a hardcoded not-found pageData, and at build time a notFoundPageData
  // stand-in, neither of which goes through this hook. (Confirmed by
  // instrumenting this function and running `npm run build`: it fires only
  // for index.md and privacy.md, since README.md is excluded via srcExclude.) The 404 omits
  // these entries simply because its frontmatter never gets them added. The guard
  // mirrors transformHead's identical `pageData.isNotFound` check below so the two hooks agree on intent,
  // and stops this hook from doing the wrong thing on the day a custom 404.md
  // starts flowing through it — but on that day, a normally-rendered page's
  // pageData won't carry isNotFound either (VitePress only sets it on the
  // fallback objects above), so the guard would still need a
  // `pageData.relativePath === "404.md"` check to actually catch it. That's the
  // same gap transformHead already has for a hypothetical custom 404.md, tracked
  // separately (see the in-flight 404-detection rework in PR #194) rather than
  // fixed here.
  transformPageData(pageData) {
    if (pageData.isNotFound) {
      return;
    }
    return {
      frontmatter: {
        ...pageData.frontmatter,
        head: [
          ...(pageData.frontmatter.head ?? []),
          ...buildPageHeadEntries(pageData.relativePath),
        ],
      },
    };
  },
  // The one effect that remains build-only: the 404's `noindex` meta tag. Baked
  // into the static HTML under `vitepress build`/`preview` only — verify against
  // a production build, not `vitepress dev`. transformHead is also SSR-only in
  // both directions: a client-side route change never re-runs it (VitePress's
  // client-side head updater applies `pageData.frontmatter.head`, not
  // transformHead's return value — see transformPageData above). Moving
  // INDEXABLE_HEAD_ENTRIES and HERO_PRELOAD_HEAD_ENTRY into frontmatter.head
  // fixes one side of this for those entries: a client-side nav onto the 404 no
  // longer leaves stale canonical/OG/Twitter/JSON-LD/hero-preload tags behind,
  // since frontmatter.head is part of what the client head updater diffs and
  // reconciles on every navigation. The `noindex` meta tag isn't so lucky — it
  // stays transformHead-only, so it isn't tracked by that same diffing, and a
  // client-side nav off the 404 leaves it in the DOM for the rest of that SPA
  // session. Crawlers and scrapers fetch each URL directly and get the correct
  // baked-in head, which is the case this guards against, so the practical risk
  // is low.
  transformHead: ({ pageData }) => {
    if (pageData.isNotFound) {
      return [NOT_FOUND_ROBOTS_HEAD_ENTRY, NOT_FOUND_DESCRIPTION_HEAD_ENTRY];
    }
    return [];
  },
  // The <title> tag has no equivalent override seam: it's written directly by
  // VitePress's renderPage from `createTitle(siteData, pageData)`, and unlike
  // the description meta tag, nothing skips or overrides it based on the head
  // array. transformHtml — the one hook that sees the fully-assembled HTML
  // string before it's written to disk — is therefore the only supported way
  // to give the 404 its own title. Checks `pageData.isNotFound`, the same
  // signal transformHead and AppLayout.vue's client-side override use
  // (rather than matching the page id string), so all three can't disagree
  // about what counts as the 404.
  transformHtml: (code, _id, { pageData }) => {
    if (!pageData.isNotFound) {
      return code;
    }
    if (!TITLE_TAG_PATTERN.test(code)) {
      // Fail loud: a silent no-op here would ship the generic VitePress
      // fallback title with no signal that the override stopped applying.
      throw new Error(
        `404 transformHtml: no <title> tag found to override in ${pageData.relativePath}`,
      );
    }
    // A replacer function, not a template-string second argument, so a
    // literal "$" in NOT_FOUND_TITLE can never be read as a replacement
    // pattern token (e.g. "$&", "$1") by String.prototype.replace.
    return code.replace(
      TITLE_TAG_PATTERN,
      () => `<title>${NOT_FOUND_TITLE}</title>`,
    );
  },
  vite: {
    // The committed root .env* files hold dotenvx ciphertext. Read directly, Vite
    // would bake `encrypted:...` strings into import.meta.env on any build without
    // the private key (CI, Deploy Previews). Pointing envDir at a directory with
    // no .env files stops that; `dotenvx run` puts the decrypted values in
    // process.env, which Vite still reads for VITE_* keys. VitePress bundles
    // Vite 5, which treats `envDir: false` as the root, so it can't be used here.
    envDir: VITE_ENV_DIR,
    // The measurement ID reaches the client only on the production deploy. GA
    // itself is never in the page head: the theme injects gtag.js after the
    // visitor accepts the consent banner (see theme/analytics), so no inline
    // script is involved and the CSP needs no extra script hash for it.
    define: {
      // Lets the footer hydrate with the year the HTML was prerendered with.
      "import.meta.env.VITE_BUILD_YEAR": JSON.stringify(
        String(new Date().getFullYear()),
      ),
      "import.meta.env.VITE_GA_MEASUREMENT_ID": JSON.stringify(
        ANALYTICS_ENABLED ? GA_MEASUREMENT_ID : "",
      ),
    },
    // tailwindcss() is typed against the top-level `vite` package, which npm
    // hoists to v8 to satisfy vitest 5's peer range. vitepress bundles its own
    // vite@5 internally and types `vite.plugins` against that copy, so the two
    // Plugin types are structurally different even though they're both valid
    // Vite plugin objects at runtime. Cast to the vitepress-side plugin type to
    // bridge the two physical vite installations rather than fighting npm's
    // dependency graph.
    plugins: [
      tailwindcss(),
      ...buildSentryVitePlugins(process.env),
    ] as unknown as NonNullable<UserConfig["vite"]>["plugins"],
    build: {
      sourcemap: UPLOAD_SOURCE_MAPS ? UPLOADED_SOURCE_MAP_MODE : false,
    },
  },
  async buildEnd(siteConfig: SiteConfig) {
    const { scriptHashes } = await writeHeadersFile(siteConfig.outDir, {
      directives: buildCspDirectives(SENTRY_INGEST_ORIGIN),
      analytics: ANALYTICS_ENABLED,
      // Only the Sentry DSN builds (production) carry an endpoint; the rest report nothing.
      ...(CSP_VIOLATION_REPORT_ENDPOINT
        ? { reportEndpoint: CSP_VIOLATION_REPORT_ENDPOINT }
        : {}),
      production: true,
      // The preload directive only takes effect once the domain is submitted at
      // hstspreload.org (manual, one-time, human follow-up, not automated here);
      // until then it is inert (HSTS itself is still fully enforced after a
      // browser's first successful HTTPS response). Removal from the browser-baked
      // preload list is slow, and includeSubDomains means every current and future
      // subdomain of the apex must serve valid HTTPS before submitting, or it
      // becomes unreachable with no server-side override. Submission also requires
      // Netlify's "Force HTTPS" domain setting (not configurable from this repo).
      hstsPreload: true,
      // Deny powerful features the site never uses (no payments or WebUSB).
      extraDeniedFeatures: ["payment", "usb"],
    });
    assertInlineScriptHashesFound(scriptHashes);
    // Guard the rendered output too: the source-level scan can't see an origin a
    // dependency or plugin injects into the built HTML/CSS/JS (see scan-origins.ts).
    assertBuildOutputHasNoDisallowedOrigins(siteConfig.outDir);
    // The Sentry plugin deletes uploaded maps; fail if any survive (see scan-source-maps.ts).
    assertBuildOutputHasNoSourceMaps(siteConfig.outDir);
  },
});
