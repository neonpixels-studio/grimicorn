// The sources the site's Content-Security-Policy allows beyond the base policy of
// @neon-pixels/security. The package hashes the inline scripts and styles, writes
// the security headers, and writes the `_headers` file (see buildEnd in
// config.ts); this module only names the origins the site needs.

const SELF = "'self'";
const DATA_SCHEME = "data:";

// Google Analytics (GA4) is the one deliberate third-party exception to the
// otherwise first-party CSP (see the GA head entries in config.ts): the gtag
// loader is fetched from googletagmanager.com and measurement beacons are sent to
// google-analytics.com, with region1.google-analytics.com covering the regional
// (e.g. EU) collection endpoints. googletagmanager.com also appears in
// connect-src/img-src because gtag can fetch config from and beacon to it.
const GOOGLE_TAG_MANAGER_ORIGIN = "https://www.googletagmanager.com";
const GOOGLE_ANALYTICS_ORIGIN = "https://www.google-analytics.com";
const GOOGLE_ANALYTICS_REGION_ORIGIN = "https://region1.google-analytics.com";
// GA4 also sends hits to www.google.com/g/collect (Google signals / ad personalization).
const GOOGLE_SIGNALS_ORIGIN = "https://www.google.com";

// Google Analytics is production-only (see ANALYTICS_ENABLED in config.ts), so its origins are added
// only when analytics ships. Every non-production build then stays strictly
// first-party rather than advertising origins nothing loads from. The Sentry
// ingest origin follows the same rule: it is passed only when the build carries a
// DSN (see sentry-build.ts).
function buildSourceLists(
  includeAnalytics: boolean,
  errorReportingOrigin: string | null,
) {
  const analyticsScriptOrigins = includeAnalytics
    ? [GOOGLE_TAG_MANAGER_ORIGIN]
    : [];
  const analyticsImageOrigins = includeAnalytics
    ? [GOOGLE_TAG_MANAGER_ORIGIN, GOOGLE_ANALYTICS_ORIGIN]
    : [];
  const analyticsConnectOrigins = includeAnalytics
    ? [
        GOOGLE_TAG_MANAGER_ORIGIN,
        GOOGLE_ANALYTICS_ORIGIN,
        GOOGLE_ANALYTICS_REGION_ORIGIN,
        GOOGLE_SIGNALS_ORIGIN,
      ]
    : [];
  const errorReportingConnectOrigins = errorReportingOrigin
    ? [errorReportingOrigin]
    : [];
  return {
    script: [SELF, ...analyticsScriptOrigins],
    // Fonts are self-hosted from /public/fonts (see .vitepress/theme/fonts.css), so
    // style-src and font-src stay first-party-only: no Google Fonts origins.
    font: [SELF],
    image: [SELF, DATA_SCHEME, ...analyticsImageOrigins],
    connect: [
      SELF,
      ...analyticsConnectOrigins,
      ...errorReportingConnectOrigins,
    ],
  };
}

// What the policy allows beyond the base policy of @neon-pixels/security (which
// already carries 'self' for default, script, style, base-uri and form-action, and
// 'none' for object-src and frame-ancestors). Passed as the package's `directives`.
export function buildCspDirectives(
  includeAnalytics = false,
  errorReportingOrigin: string | null = null,
): Record<string, string[]> {
  const sources = buildSourceLists(includeAnalytics, errorReportingOrigin);
  return {
    "script-src": sources.script,
    "font-src": sources.font,
    "img-src": sources.image,
    "connect-src": sources.connect,
  };
}

// VitePress always emits inline bootstrap scripts, so zero hashes means the
// extraction broke (e.g. VitePress changed its output). Fail the build rather
// than ship a CSP that blocks those scripts and breaks the site in the browser.
export function assertInlineScriptHashesFound(scriptHashes: string[]) {
  if (scriptHashes.length === 0) {
    throw new Error(
      "No inline script hashes collected; the generated CSP would block VitePress's bootstrap scripts",
    );
  }
}
