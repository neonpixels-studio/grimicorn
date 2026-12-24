import type { Locator } from "@playwright/test";

export const HERO_SELECTOR = 'img[alt="Grimicorn — skeletal rainbow unicorn"]';
// Matches HERO_PARALLAX.scale in GrimicornPage.vue.
export const HERO_REST_TRANSFORM = "scale(1.06)";

export function readTransform(image: Locator) {
  return image.evaluate((element) => (element as HTMLElement).style.transform);
}
