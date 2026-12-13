import { test, expect, type Page } from "@playwright/test";

// `npm run e2e` builds with CONTEXT=production, so the consent flow ships.
// Requests to Google are fulfilled with an empty script, never sent for real.

const GTAG_URL_PATTERN = "**/www.googletagmanager.com/**";
const BANNER_NAME = "analytics";
const CHOICE_BUTTON_NAME = "analytics choice";
const PRIVACY_HEADING_NAME = "privacy";
const PRIVACY_PATH = "/privacy";

test.beforeEach(async ({ page }) => {
  await page.route(GTAG_URL_PATTERN, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
});

function privacyHeading(page: Page) {
  return page.getByRole("heading", {
    level: 1,
    name: PRIVACY_HEADING_NAME,
    exact: true,
  });
}

test("the banner's privacy link opens the privacy page", async ({ page }) => {
  await page.goto("/", { waitUntil: "networkidle" });

  const banner = page.getByRole("region", { name: BANNER_NAME });
  await banner.getByRole("link", { name: PRIVACY_HEADING_NAME }).click();

  await expect(page).toHaveURL(new RegExp(`${PRIVACY_PATH}$`));
  await expect(privacyHeading(page)).toBeVisible();
});

test("/privacy loads directly without an .html extension", async ({ page }) => {
  const response = await page.goto(PRIVACY_PATH, { waitUntil: "networkidle" });

  expect(response?.status()).toBe(200);
  expect(new URL(page.url()).pathname).toBe(PRIVACY_PATH);
  await expect(privacyHeading(page)).toBeVisible();
});

// The button renders only after hydration, so finding it also proves the page hydrated.
test("the on-page analytics choice button reopens the banner and focus returns to it", async ({
  page,
}) => {
  await page.goto(PRIVACY_PATH, { waitUntil: "networkidle" });
  const banner = page.getByRole("region", { name: BANNER_NAME });
  await banner.getByRole("button", { name: "decline" }).click();
  await expect(banner).toBeHidden();

  const choiceButton = page.getByRole("button", { name: CHOICE_BUTTON_NAME });
  await choiceButton.click();
  await expect(banner).toBeVisible();
  await expect(banner).toBeFocused();

  await banner.getByRole("button", { name: "decline" }).click();
  await expect(banner).toBeHidden();
  await expect(choiceButton).toBeFocused();
});
