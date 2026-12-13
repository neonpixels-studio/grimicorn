import { test, expect, type Page } from "@playwright/test";

// The site is served under the enforced, hashed policy, so any blocked script,
// style, image, or connection fires a `securitypolicyviolation` event. Console
// messages (see interactive-smoke.spec.ts) differ per browser; the event does not.
// Requests to Google are fulfilled with an empty script, never sent for real.

const GTAG_URL_PATTERN = "**/www.googletagmanager.com/**";
// Mirrors RAVE_FILTER_PATTERN in interactive-smoke.spec.ts: the rendered rave effect.
const RAVE_FILTER_PATTERN = /saturate\(1\.7\) contrast\(1\.08\)/;
// A reserved TLD that no policy allows and that never resolves.
const SENTINEL_HOST = "csp-sentinel.invalid";
const SENTINEL_URL = `https://${SENTINEL_HOST}/pixel.png`;
const MISSING_PATH = "/this-page-does-not-exist";
const VIOLATION_BINDING = "recordSecurityPolicyViolation";
const KONAMI_SEQUENCE = [
  "ArrowUp",
  "ArrowUp",
  "ArrowDown",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowLeft",
  "ArrowRight",
  "b",
  "a",
];

// Bound with exposeFunction so records survive navigations, unlike a window global.
async function collectViolations(page: Page) {
  const violations: string[] = [];
  await page.exposeFunction(VIOLATION_BINDING, (description: string) => {
    violations.push(description);
  });
  await page.addInitScript((binding) => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as Record<string, (text: string) => void>)[binding](
        `${event.violatedDirective} blocked ${event.blockedURI || "inline"} on ${event.documentURI}`,
      );
    });
  }, VIOLATION_BINDING);
  return violations;
}

// Fires one recognizable violation after the flow under test: a blocked image from a
// reserved hostname. Violation events are delivered in order, so once the sentinel
// is recorded everything before it is too. Waiting for the sentinel itself (not just
// any entry) proves the collector works, and any other entry is a real violation.
async function expectOnlySentinelViolation(page: Page, violations: string[]) {
  await page.evaluate((url) => {
    const image = document.createElement("img");
    image.src = url;
    document.body.appendChild(image);
  }, SENTINEL_URL);
  await expect.poll(() => violations.some(isSentinelViolation)).toBe(true);
  expect(
    violations.filter((violation) => !isSentinelViolation(violation)),
  ).toEqual([]);
}

function isSentinelViolation(violation: string) {
  return violation.includes(SENTINEL_HOST);
}

async function pressKonamiSequence(page: Page) {
  for (const key of KONAMI_SEQUENCE) {
    await page.keyboard.press(key);
  }
}

test.beforeEach(async ({ page }) => {
  await page.route(GTAG_URL_PATTERN, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
});

test("no policy violation on the home page, after accepting analytics or triggering rave mode", async ({
  page,
  isMobile,
}) => {
  const violations = await collectViolations(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(
    page.getByRole("button", { name: "pause live updates" }),
  ).toBeVisible();

  const banner = page.getByRole("region", { name: "analytics" });
  const gtagRequested = page.waitForRequest(GTAG_URL_PATTERN);
  await banner.getByRole("button", { name: "accept" }).click();
  await gtagRequested;
  await expect(banner).toBeHidden();

  // The Konami sequence is keyboard-only, so touch projects skip that step.
  if (!isMobile) {
    await pressKonamiSequence(page);
    await expect(
      page.getByRole("button", { name: "colorful" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        page
          .locator("div.min-h-screen")
          .evaluate((element) => getComputedStyle(element).filter),
      )
      .toMatch(RAVE_FILTER_PATTERN);
  }

  await expectOnlySentinelViolation(page, violations);
});

test("no policy violation on the privacy page", async ({ page }) => {
  const violations = await collectViolations(page);
  await page.goto("/privacy", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expectOnlySentinelViolation(page, violations);
});

test("no policy violation on a missing path", async ({ page }) => {
  const violations = await collectViolations(page);
  const response = await page.goto(MISSING_PATH, { waitUntil: "networkidle" });
  expect(response?.status()).toBe(404);
  await expectOnlySentinelViolation(page, violations);
});
