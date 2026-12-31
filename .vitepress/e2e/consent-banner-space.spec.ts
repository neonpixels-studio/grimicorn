import { test, expect, type Locator, type Page } from "@playwright/test";
import { NOT_FOUND_PATH } from "./not-found-path";

// The consent banner is fixed to the bottom of the viewport and opaque, so
// without reserved page space it hides whatever sits at the end of the page.
// `npm run e2e` builds with CONTEXT=production, so the banner ships and opens
// on a first visit. Runs on every project: the banner is shorter on desktop
// (one row) than below `sm` (text stacked over the buttons), and both must clear.

const BANNER_NAME = "analytics";
const FOOTER_LINK_NAME = "analytics choice";
const GTAG_URL_PATTERN = "**/www.googletagmanager.com/**";
const BANNER_HEIGHT_PROPERTY = "--consent-banner-height";
// Sub-pixel layout rounding between the banner's and the content's rects.
const LAYOUT_TOLERANCE_PX = 1;
const WIDE_VIEWPORT_PX = 1280;
const NARROW_VIEWPORT_PX = 320;

test.beforeEach(async ({ page }) => {
  await page.route(GTAG_URL_PATTERN, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
});

async function openPageWithBanner(page: Page, path: string) {
  await page.goto(path, { waitUntil: "networkidle" });
  const banner = page.getByRole("region", { name: BANNER_NAME });
  await expect(banner).toBeVisible();
  return banner;
}

async function scrollToEnd(page: Page) {
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Math.ceil(window.scrollY + window.innerHeight) >=
          document.documentElement.scrollHeight - 1,
      ),
    )
    .toBe(true);
}

// How far the content's bottom edge reaches below the banner's top edge:
// positive means the banner covers part of the content.
async function measureOverlap(content: Locator, banner: Locator) {
  const contentBox = await content.boundingBox();
  const bannerBox = await banner.boundingBox();
  if (!contentBox || !bannerBox) {
    throw new Error("Expected both the content and the banner to be laid out");
  }
  return contentBox.y + contentBox.height - bannerBox.y;
}

async function expectAboveBanner(content: Locator, banner: Locator) {
  expect(await measureOverlap(content, banner)).toBeLessThanOrEqual(
    LAYOUT_TOLERANCE_PX,
  );
}

// The reserved value is the banner's fractional height rounded up.
async function expectReservedSpaceToMatch(
  readReservedSpace: () => Promise<string>,
  bannerHeight: number,
) {
  await expect
    .poll(async () => {
      const reserved = Number.parseFloat(await readReservedSpace());
      return reserved - bannerHeight;
    })
    .toBeGreaterThanOrEqual(0);
  const reserved = Number.parseFloat(await readReservedSpace());
  expect(reserved - bannerHeight).toBeLessThan(LAYOUT_TOLERANCE_PX);
}

// On screen, not scrolled out of view, yet hidden behind the banner.
async function expectHiddenBehindBanner(content: Locator, banner: Locator) {
  const overlap = await measureOverlap(content, banner);
  const bannerHeight = (await banner.boundingBox())?.height ?? 0;
  expect(overlap).toBeGreaterThan(0);
  expect(overlap).toBeLessThanOrEqual(bannerHeight);
}

test("the home footer controls clear the open banner at the end of the page", async ({
  page,
}) => {
  const banner = await openPageWithBanner(page, "/");
  await scrollToEnd(page);

  const footer = page.getByRole("contentinfo");
  await expectAboveBanner(
    footer.getByRole("link", { name: "privacy" }),
    banner,
  );
  await expectAboveBanner(
    footer.getByRole("button", { name: FOOTER_LINK_NAME }),
    banner,
  );
  await expectAboveBanner(
    footer.getByRole("button", { name: "colorful" }),
    banner,
  );
});

test("the 404 footer controls clear the open banner at the end of the page", async ({
  page,
}) => {
  const banner = await openPageWithBanner(page, NOT_FOUND_PATH);
  await scrollToEnd(page);

  const footer = page.getByRole("contentinfo");
  await expectAboveBanner(
    footer.getByRole("link", { name: "privacy" }),
    banner,
  );
  await expectAboveBanner(
    footer.getByRole("button", { name: FOOTER_LINK_NAME }),
    banner,
  );
});

// Polls: the toast slides up into place after rave mode starts.
test("the rave toast clears the open banner", async ({ page }) => {
  const banner = await openPageWithBanner(page, "/");

  await page.getByRole("button", { name: "colorful" }).click();

  const toast = page.locator(".rave-toast");
  await expect(toast).toHaveClass(/opacity-100/);
  await expect
    .poll(() => measureOverlap(toast, banner))
    .toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
});

test("the last privacy paragraph clears the open banner at the end of the page", async ({
  page,
}) => {
  const banner = await openPageWithBanner(page, "/privacy");
  await scrollToEnd(page);

  const lastParagraph = page.locator("main p").last();
  await expectAboveBanner(lastParagraph, banner);
});

test("the reserved space tracks the banner height and is released on close", async ({
  page,
}) => {
  // Start wide so the text sits on one line and narrowing is guaranteed to grow it.
  await page.setViewportSize({ width: WIDE_VIEWPORT_PX, height: 800 });
  const banner = await openPageWithBanner(page, "/");
  const readReservedSpace = () =>
    page.evaluate(
      (property) => document.documentElement.style.getPropertyValue(property),
      BANNER_HEIGHT_PROPERTY,
    );

  const bannerHeight = (await banner.boundingBox())?.height ?? 0;
  expect(bannerHeight).toBeGreaterThan(0);
  await expectReservedSpaceToMatch(readReservedSpace, bannerHeight);

  // Narrowing the viewport rewraps the text, so the banner grows.
  await page.setViewportSize({ width: NARROW_VIEWPORT_PX, height: 800 });
  await expect
    .poll(async () => (await banner.boundingBox())?.height ?? 0)
    .toBeGreaterThan(bannerHeight);
  const resizedHeight = (await banner.boundingBox())?.height ?? 0;
  await expectReservedSpaceToMatch(readReservedSpace, resizedHeight);

  await banner.getByRole("button", { name: "decline" }).click();
  await expect(banner).toBeHidden();
  await expect.poll(readReservedSpace).toBe("");

  // Reopening builds a new banner element, which must reserve space again.
  await page.getByRole("button", { name: FOOTER_LINK_NAME }).click();
  await expect(banner).toBeVisible();
  const reopenedHeight = (await banner.boundingBox())?.height ?? 0;
  await expectReservedSpaceToMatch(readReservedSpace, reopenedHeight);
});

test("a focused footer control is scrolled clear of the open banner", async ({
  page,
}) => {
  const banner = await openPageWithBanner(page, "/");
  const privacyLink = page
    .getByRole("contentinfo")
    .getByRole("link", { name: "privacy" });

  // Park the link inside the viewport but behind the banner, the case only
  // scroll-padding fixes: focusing a link that is fully off-screen would
  // scroll it to the page end, where the body padding alone clears the banner.
  await privacyLink.evaluate((link) => {
    const { bottom } = link.getBoundingClientRect();
    window.scrollBy(0, bottom - window.innerHeight + 1);
  });
  await expectHiddenBehindBanner(privacyLink, banner);

  await privacyLink.focus();
  await expect
    .poll(() => measureOverlap(privacyLink, banner))
    .toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
});
