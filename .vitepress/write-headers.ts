import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { writeHeadersFile } from "@neon-pixels/security/netlify";

import {
  buildContentSecurityPolicy,
  buildReportOnlyDirectives,
  buildHeadersFile,
  collectScriptHashes,
} from "./headers";

// Build-time filesystem seam for the generated Netlify `_headers` file: read every
// rendered page from the VitePress output directory and write the CSP carrying the
// per-build inline-script hashes. Kept out of config.ts so the config stays
// declarative and this I/O is unit-testable against a temp directory.

const HTML_EXTENSION = ".html";
const HEADERS_FILENAME = "_headers";

// `parentPath` names the directory of a recursive Dirent (Node 20.12+); the
// `engines.node` floor in package.json (enforced by engine-strict) guarantees it.
export function readRenderedPages(outDir: string) {
  return readdirSync(outDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(HTML_EXTENSION))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));
}

// Netlify gives netlify.toml precedence over `_headers` for a shared header name,
// so the CSP lives here alone (the other security headers stay static in
// netlify.toml).
export function writeCspHeaders(
  outDir: string,
  includeAnalytics = false,
  errorReportingOrigin: string | null = null,
  violationReportEndpoint: string | null = null,
) {
  const scriptHashes = collectScriptHashes(readRenderedPages(outDir));
  // VitePress always emits inline bootstrap scripts, so zero hashes means the
  // extraction broke (e.g. VitePress changed its output). Fail the build rather
  // than ship a CSP that blocks those scripts and breaks the site in the browser.
  if (scriptHashes.length === 0) {
    throw new Error(
      "No inline script hashes collected; the generated CSP would block VitePress's bootstrap scripts",
    );
  }
  const headersPath = join(outDir, HEADERS_FILENAME);
  // VitePress copies public/ into outDir before buildEnd, so a public/_headers
  // would already be here. Fail loud rather than silently drop its rules.
  if (existsSync(headersPath)) {
    throw new Error(
      `${HEADERS_FILENAME} already exists in ${outDir}; refusing to overwrite it with the generated CSP`,
    );
  }
  writeFileSync(
    headersPath,
    buildHeadersFile(
      buildContentSecurityPolicy(
        scriptHashes,
        includeAnalytics,
        errorReportingOrigin,
        violationReportEndpoint,
      ),
    ),
  );
}

export const REPORT_ONLY_SKIPPED_MESSAGE =
  "[csp] report-only policy not written: it is written only on builds that carry the Sentry DSN (production)";

export function reportOnlyWrittenMessage(unhashableCount: number) {
  return `[csp] report-only policy written; ${unhashableCount} file(s) with inline markup a hash cannot cover`;
}

// Publishes the hashed script and style policy next to the enforced one as
// Content-Security-Policy-Report-Only, so real traffic can show what the build
// cannot see before the policy is enforced. The package also writes the one
// Reporting-Endpoints header. Inline markup no hash can cover is listed, never
// fatal: a failure here would only surface on the weekly production build. A
// refused report endpoint does throw, so the enforced `report-to` never ships
// without its Reporting-Endpoints group.
async function writeReportOnlyHeaders(
  outDir: string,
  includeAnalytics = false,
  errorReportingOrigin: string | null = null,
  violationReportEndpoint: string | null = null,
  log: (message: string) => void = console.log,
) {
  if (!violationReportEndpoint) {
    log(REPORT_ONLY_SKIPPED_MESSAGE);
    return null;
  }
  const result = await writeHeadersFile(outDir, {
    reportOnly: true,
    append: true,
    reportEndpoint: violationReportEndpoint,
    directives: buildReportOnlyDirectives(
      includeAnalytics,
      errorReportingOrigin,
    ),
  });
  log(reportOnlyWrittenMessage(result.unhashable.length));
  for (const { file, attributes } of result.unhashable) {
    log(`[csp] unhashable ${file}: ${attributes.join(", ")}`);
  }
  return result;
}

// The one entry point for buildEnd. The enforced policy's `report-to` names a
// group that only the Reporting-Endpoints header from the report-only step
// defines, so the two always run together, in this order.
export async function writeSecurityHeaders(
  outDir: string,
  includeAnalytics = false,
  errorReportingOrigin: string | null = null,
  violationReportEndpoint: string | null = null,
  log: (message: string) => void = console.log,
) {
  writeCspHeaders(
    outDir,
    includeAnalytics,
    errorReportingOrigin,
    violationReportEndpoint,
  );
  return writeReportOnlyHeaders(
    outDir,
    includeAnalytics,
    errorReportingOrigin,
    violationReportEndpoint,
    log,
  );
}
