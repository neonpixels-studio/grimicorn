import { test, expect, type Page } from "@playwright/test";
import {
  HERO_REST_TRANSFORM,
  HERO_SELECTOR,
  readTransform,
} from "./hero-image";
import { PAUSE_TOGGLE_NAME } from "./pause-toggle";

// Real-browser proof that the pause control stops the looping CSS animations
// (WCAG 2.2.2). happy-dom never applies style.css, so only a computed-style read
// can show the motion-still variant compiled and won the cascade.

const ANIMATED_SELECTORS = [
  ".animate-rainbow-pan",
  ".animate-glow-pulse",
  ".animate-blink",
  ".animate-dot",
];

function countCssAnimations(page: Page) {
  return page.evaluate(
    () =>
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSAnimation).length,
  );
}

// Every element carrying each class, so one instance left looping can't hide
// behind the first match.
function readAnimatedStyles(page: Page) {
  return page.evaluate((selectors) => {
    return selectors.flatMap((selector) =>
      Array.from(document.querySelectorAll(selector), (element) => {
        const style = getComputedStyle(element);
        return {
          selector,
          animationName: style.animationName,
          opacity: style.opacity,
          boxShadow: style.boxShadow,
        };
      }),
    );
  }, ANIMATED_SELECTORS);
}

test("the pause control stops the looping animations and resuming restarts them", async ({
  page,
}) => {
  await page.goto("/");
  const pauseToggle = page.getByRole("button", { name: PAUSE_TOGGLE_NAME });
  await expect(pauseToggle).toBeVisible();
  await expect.poll(() => countCssAnimations(page)).toBeGreaterThan(0);

  await pauseToggle.click();
  await expect(pauseToggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => countCssAnimations(page)).toBe(0);

  // .colorful-btn:hover starts its own infinite pan.
  await page.getByRole("button", { name: "colorful" }).hover();
  await expect.poll(() => countCssAnimations(page)).toBe(0);

  await pauseToggle.click();
  await expect(pauseToggle).toHaveAttribute("aria-pressed", "false");
  const resumed = await readAnimatedStyles(page);
  expect(resumed.length).toBeGreaterThanOrEqual(ANIMATED_SELECTORS.length);
  expect(resumed.map((style) => style.animationName)).not.toContain("none");
});

test("the paused page holds the same static state reduced motion shows", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: PAUSE_TOGGLE_NAME }).click();
  await expect.poll(() => countCssAnimations(page)).toBe(0);
  const paused = await readAnimatedStyles(page);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect.poll(() => countCssAnimations(page)).toBe(0);

  expect(paused.length).toBeGreaterThanOrEqual(ANIMATED_SELECTORS.length);
  expect(await readAnimatedStyles(page)).toEqual(paused);
});

test("the pause control also rests the cursor parallax", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "the parallax loop is gated to fine hover pointers");
  await page.goto("/");
  const pauseToggle = page.getByRole("button", { name: PAUSE_TOGGLE_NAME });
  const hero = page.locator(HERO_SELECTOR);
  await expect(pauseToggle).toBeVisible();

  await pauseToggle.click();
  await page.mouse.move(0, 0);
  await expect.poll(() => readTransform(hero)).toBe(HERO_REST_TRANSFORM);

  await pauseToggle.click();
  await expect(hero).toHaveAttribute("style", /translate\(/);
});

// The unknown route is served the generated 404.html (see serve-dist.mjs).
const NOT_FOUND_PATH = "/no-such-page";

test("the 404 page pause control stops its looping animations from the keyboard", async ({
  page,
}) => {
  await page.goto(NOT_FOUND_PATH);
  const pauseToggle = page.getByRole("button", { name: PAUSE_TOGGLE_NAME });
  await expect(pauseToggle).toBeVisible();
  await expect.poll(() => countCssAnimations(page)).toBeGreaterThan(0);

  await pauseToggle.press("Enter");
  await expect(pauseToggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => countCssAnimations(page)).toBe(0);

  await pauseToggle.press("Space");
  await expect(pauseToggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => countCssAnimations(page)).toBeGreaterThan(0);
});

test("the 404 page is still under reduced motion, with no pause control", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(NOT_FOUND_PATH);
  // The terminal trace shows the requested path only after hydration.
  await expect(page.getByText(NOT_FOUND_PATH).first()).toBeVisible();

  await expect.poll(() => countCssAnimations(page)).toBe(0);
  await expect(
    page.getByRole("button", { name: PAUSE_TOGGLE_NAME }),
  ).toHaveCount(0);
});
