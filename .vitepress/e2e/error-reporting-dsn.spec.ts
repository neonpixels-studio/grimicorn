import { test, expect, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseGlobalContentSecurityPolicy } from "./serve-dist.mjs";
import {
  SENTRY_BASE_URL,
  SENTRY_DIST_DIRECTORY,
  SENTRY_INGEST_HOST,
} from "./sentry-server";

// Runs against the build made by `npm run build:e2e-sentry`: the production
// build plus a dummy VITE_SENTRY_DSN, served with its own generated CSP by a
// second static server (see playwright.config.ts). It proves the pieces that
// the no-DSN build cannot: the Sentry ingest origin in connect-src, the lazily
// imported error-reporting chunk, and Sentry init working together. Requests to
// the ingest origin are fulfilled by the test and never leave the machine.

const DIST_DIR = resolve(process.cwd(), ".vitepress", SENTRY_DIST_DIRECTORY);
const CHUNKS_DIR = resolve(DIST_DIR, "assets/chunks");
const ERROR_REPORTING_CHUNK_PREFIX = "error-reporting.";
const INGEST_ORIGIN = `https://${SENTRY_INGEST_HOST}`;
const INGEST_URL_PATTERN = `${INGEST_ORIGIN}/**`;
const THROW_SCRIPT_PATH = "/e2e-throw.js";
const THROWN_MESSAGE = "e2e dummy dsn error";
const FLUSH_SENTINEL = "__flush__";
const REPORTED = "reported";
const VIOLATION_BINDING = "recordSecurityPolicyViolation";

test.skip(
  ({ isMobile }) => isMobile,
  "Layout-independent; the desktop projects cover every engine.",
);

// The same global policy the static server sends, not a second parser.
function readConnectSrc() {
  const headers = readFileSync(resolve(DIST_DIR, "_headers"), "utf8");
  return (
    parseGlobalContentSecurityPolicy(headers).match(
      /connect-src ([^;]*)/,
    )?.[1] ?? ""
  );
}

// Bound with exposeFunction so records survive navigations, unlike a window global.
async function collectViolations(page: Page) {
  const violations: string[] = [];
  await page.exposeFunction(VIOLATION_BINDING, (description: string) => {
    if (description === FLUSH_SENTINEL) {
      return;
    }
    violations.push(description);
  });
  await page.addInitScript((binding) => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as Record<string, (text: string) => void>)[binding](
        `${event.violatedDirective} blocked ${event.blockedURI || "inline"}`,
      );
    });
  }, VIOLATION_BINDING);
  return violations;
}

// Fulfilled with CORS headers so the browser accepts the response; a request
// the CSP blocks never reaches this handler.
async function interceptIngest(page: Page) {
  const bodies: string[] = [];
  await page.route(INGEST_URL_PATTERN, async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      bodies.push(request.postData() ?? "");
    }
    await route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*" },
      contentType: "application/json",
      body: "{}",
    });
  });
  return bodies;
}

// A same-origin script, so the thrown error carries a first-party frame like a
// real page error does.
async function serveThrowScript(page: Page) {
  await page.route(`**${THROW_SCRIPT_PATH}`, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `setTimeout(() => { throw new Error(${JSON.stringify(THROWN_MESSAGE)}); });`,
    }),
  );
}

test("the DSN build emits the error-reporting chunk and allows the ingest origin", () => {
  const chunks = readdirSync(CHUNKS_DIR);
  expect(
    chunks.filter((name) => name.startsWith(ERROR_REPORTING_CHUNK_PREFIX)),
  ).not.toEqual([]);
  expect(readConnectSrc().split(" ")).toContain(INGEST_ORIGIN);
});

test("the chunk loads under the real CSP and a thrown error reaches the ingest origin", async ({
  page,
}) => {
  const violations = await collectViolations(page);
  const ingestBodies = await interceptIngest(page);
  await serveThrowScript(page);

  const [chunkResponse] = await Promise.all([
    page.waitForResponse((response) =>
      response.url().includes(`/${ERROR_REPORTING_CHUNK_PREFIX}`),
    ),
    page.goto(`${SENTRY_BASE_URL}/`, { waitUntil: "networkidle" }),
  ]);
  expect(chunkResponse.ok()).toBe(true);

  await page.evaluate((path) => {
    const script = document.createElement("script");
    script.src = path;
    document.head.appendChild(script);
  }, THROW_SCRIPT_PATH);

  // The poll value carries the violations so a CSP block explains itself on failure.
  await expect
    .poll(() =>
      ingestBodies.some((body) => body.includes(THROWN_MESSAGE))
        ? REPORTED
        : `no ingest POST; violations: ${JSON.stringify(violations)}`,
    )
    .toBe(REPORTED);
  // Calls to an exposed function are handled in order, so once a round trip
  // through the binding returns, every earlier violation has been recorded.
  await page.evaluate(
    ([binding, sentinel]) =>
      (window as unknown as Record<string, (text: string) => Promise<void>>)[
        binding
      ](sentinel),
    [VIOLATION_BINDING, FLUSH_SENTINEL] as const,
  );
  expect(violations).toEqual([]);
});
