import { test, expect, type Page } from "@playwright/test";
import { PAUSE_TOGGLE_NAME } from "./pause-toggle";
import { linkTabKeyFor } from "./link-tab-key";

// `npm run e2e` builds with CONTEXT=production, so the consent flow ships.
// Requests to Google are fulfilled with an empty script, never sent for real.

const GTAG_URL_PATTERN = "**/www.googletagmanager.com/**";
const CONSENT_STORAGE_KEY = "grimicorn:analytics-consent";
const BANNER_NAME = "analytics";
const FOOTER_LINK_NAME = "analytics choice";

function trackGoogleRequests(page: Page) {
  const requested: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("googletagmanager.com")) {
      requested.push(request.url());
    }
  });
  return requested;
}

test.beforeEach(async ({ page }) => {
  await page.route(GTAG_URL_PATTERN, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
});

test("no request to Google before consent, one after accepting", async ({
  page,
}) => {
  const requested = trackGoogleRequests(page);
  await page.goto("/", { waitUntil: "networkidle" });

  const banner = page.getByRole("region", { name: BANNER_NAME });
  await expect(banner).toBeVisible();
  expect(requested).toEqual([]);
  expect(await page.evaluate(() => "dataLayer" in window)).toBe(false);

  await banner.getByRole("button", { name: "accept" }).click();

  await expect.poll(() => requested.length).toBe(1);
  expect(requested[0]).toContain("gtag/js?id=G-");
  await expect(banner).toBeHidden();
});

// The footer link only renders once the theme has mounted and found analytics
// available, so it doubles as the "hydration finished" signal.
async function waitForConsentUi(page: Page) {
  await expect(
    page.getByRole("button", { name: FOOTER_LINK_NAME }),
  ).toBeVisible();
}

test("the stored choice survives a reload and declining loads nothing", async ({
  page,
}) => {
  const requested = trackGoogleRequests(page);
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "decline" }).click();

  const stored = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    CONSENT_STORAGE_KEY,
  );
  expect(stored.choice).toBe("denied");
  expect(stored.expiresAt).toBeGreaterThan(Date.now());

  await page.reload({ waitUntil: "networkidle" });
  await waitForConsentUi(page);
  await expect(page.getByRole("region", { name: BANNER_NAME })).toBeHidden();
  expect(requested).toEqual([]);
});

test("the footer link reopens the choice and focus returns to it", async ({
  page,
}) => {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "decline" }).click();

  const footerLink = page.getByRole("button", { name: FOOTER_LINK_NAME });
  await footerLink.focus();
  await footerLink.press("Enter");
  const banner = page.getByRole("region", { name: BANNER_NAME });
  await expect(banner).toBeVisible();
  await expect(banner).toBeFocused();

  await banner.getByRole("button", { name: "decline" }).press("Enter");
  await expect(banner).toBeHidden();
  await expect(footerLink).toBeFocused();
});

test("Global Privacy Control suppresses the banner and the footer link", async ({
  page,
}) => {
  const requested = trackGoogleRequests(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "globalPrivacyControl", {
      value: true,
    });
  });
  await page.goto("/", { waitUntil: "networkidle" });
  // Hydration is done once the pause toggle responds; only then is "hidden" proof.
  const pauseToggle = page.getByRole("button", { name: PAUSE_TOGGLE_NAME });
  await pauseToggle.click();
  await expect(pauseToggle).toHaveAttribute("aria-pressed", "true");

  await expect(page.getByRole("region", { name: BANNER_NAME })).toBeHidden();
  await expect(
    page.getByRole("button", { name: FOOTER_LINK_NAME }),
  ).toBeHidden();
  expect(requested).toEqual([]);
});

test("a mouse click on the footer link opens the banner and returns focus to the link", async ({
  page,
}) => {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "decline" }).click();

  const footerLink = page.getByRole("button", { name: FOOTER_LINK_NAME });
  await footerLink.click();
  const banner = page.getByRole("region", { name: BANNER_NAME });
  await expect(banner).toBeFocused();

  await banner.getByRole("button", { name: "accept" }).click();
  await expect(banner).toBeHidden();
  await expect(footerLink).toBeFocused();
});

test("deciding on the first-visit banner with the keyboard does not drop focus to the page top", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "keyboard flow is desktop only");
  await page.goto("/", { waitUntil: "networkidle" });
  const decline = page.getByRole("button", { name: "decline" });
  await decline.focus();
  await decline.press("Enter");

  await expect(page.getByRole("region", { name: BANNER_NAME })).toBeHidden();
  const focusedTag = await page.evaluate(() => document.activeElement?.id);
  expect(focusedTag).toBe("main-content");
});

function gaDisableFlags(page: Page) {
  return page.evaluate(() =>
    Object.entries(window)
      .filter(([name]) => name.startsWith("ga-disable-"))
      .map(([, value]) => value),
  );
}

async function openSecondTabAfterAccepting(page: Page) {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "accept" }).click();
  const otherTab = await page.context().newPage();
  await otherTab.route(GTAG_URL_PATTERN, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  await otherTab.goto("/", { waitUntil: "networkidle" });
  await waitForConsentUi(otherTab);
  expect(await gaDisableFlags(otherTab)).toEqual([false]);
  return otherTab;
}

async function chooseAgain(page: Page, choice: "accept" | "decline") {
  await page.getByRole("button", { name: FOOTER_LINK_NAME }).click();
  await page.getByRole("button", { name: choice }).click();
}

test("declining in one tab stops Google Analytics in another", async ({
  page,
}) => {
  const otherTab = await openSecondTabAfterAccepting(page);

  await chooseAgain(page, "decline");

  await expect.poll(() => gaDisableFlags(otherTab)).toEqual([true]);
});

test("clearing storage in one tab stops Google Analytics in another", async ({
  page,
}) => {
  const otherTab = await openSecondTabAfterAccepting(page);

  await page.evaluate(() => localStorage.clear());

  await expect.poll(() => gaDisableFlags(otherTab)).toEqual([true]);
});

test("accepting again in one tab leaves Google Analytics on in another", async ({
  page,
}) => {
  const otherTab = await openSecondTabAfterAccepting(page);

  await chooseAgain(page, "accept");
  // A later, unrelated write proves the earlier storage events have arrived.
  await otherTab.evaluate(() => {
    window.addEventListener("storage", (event) => {
      document.body.dataset.lastStorageKey = event.key ?? "";
    });
  });
  await page.evaluate(() => localStorage.setItem("e2e:marker", "1"));
  await expect(otherTab.locator("body")).toHaveAttribute(
    "data-last-storage-key",
    "e2e:marker",
  );

  expect(await gaDisableFlags(otherTab)).toEqual([false]);
});

// The unknown route is served the generated 404.html (see serve-dist.mjs).
const NOT_FOUND_PATH = "/no-such-page";

test("the 404 links are reachable by keyboard and reopen the choice", async ({
  page,
  browserName,
}) => {
  await page.goto(NOT_FOUND_PATH, { waitUntil: "networkidle" });
  const footer = page.getByRole("contentinfo");
  const privacyLink = footer.getByRole("link", { name: "privacy" });
  const choiceLink = footer.getByRole("button", { name: FOOTER_LINK_NAME });
  const banner = page.getByRole("region", { name: BANNER_NAME });
  // Both show while the first-visit banner is still unanswered.
  await expect(banner).toBeVisible();
  await expect(privacyLink).toBeVisible();
  await expect(choiceLink).toBeVisible();

  await banner.getByRole("button", { name: "decline" }).click();
  await expect(banner).toBeHidden();
  await expect(privacyLink).toBeVisible();

  const tabKey = linkTabKeyFor(browserName);
  await page.getByRole("button", { name: PAUSE_TOGGLE_NAME }).focus();
  await page.keyboard.press(tabKey);
  await expect(privacyLink).toBeFocused();
  await page.keyboard.press(tabKey);
  await expect(choiceLink).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(banner).toBeFocused();
  await banner.getByRole("button", { name: "decline" }).press("Enter");
  await expect(banner).toBeHidden();
  await expect(choiceLink).toBeFocused();
});
