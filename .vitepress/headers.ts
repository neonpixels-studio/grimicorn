// The sources the site's Content-Security-Policy allows beyond the base policy of
// @neon-pixels/security. The package hashes the inline scripts and styles, writes
// the security headers, and writes the `_headers` file (see buildEnd in
// config.ts); this module only names the origins the site needs.

const SELF = "'self'";
const DATA_SCHEME = "data:";

// What the policy allows beyond the base policy of @neon-pixels/security (which
// already carries 'self' for default, script, style, base-uri and form-action, and
// 'none' for object-src and frame-ancestors). Passed as the package's `directives`.
// The Google Analytics origins are not listed here: the package adds them when
// config.ts passes `analytics`. The Sentry ingest origin is passed only when the
// build carries a DSN (see sentry-build.ts).
export function buildCspDirectives(
  errorReportingOrigin: string | null = null,
): Record<string, string[]> {
  const errorReportingConnectOrigins = errorReportingOrigin
    ? [errorReportingOrigin]
    : [];
  return {
    "script-src": [SELF],
    // Fonts are self-hosted from /public/fonts (see .vitepress/theme/fonts.css), so
    // style-src and font-src stay first-party-only: no Google Fonts origins.
    "font-src": [SELF],
    "img-src": [SELF, DATA_SCHEME],
    "connect-src": [SELF, ...errorReportingConnectOrigins],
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
