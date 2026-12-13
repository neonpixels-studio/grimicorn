import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  BANNER_HEIGHT_PROPERTY,
  reserveSpaceFor,
} from "../../theme/analytics/reserve-banner-space";

const INITIAL_HEIGHT_PX = 75;
const WRAPPED_HEIGHT_PX = 150;

let resizeCallback: () => void = () => {};
const disconnect = vi.fn();
const observe = vi.fn();

class FakeResizeObserver {
  constructor(callback: () => void) {
    resizeCallback = callback;
  }
  observe = observe;
  disconnect = disconnect;
}

function setHeight(banner: HTMLElement, height: number) {
  banner.getBoundingClientRect = () => ({ height }) as DOMRect;
}

function makeBanner(height: number) {
  const banner = document.createElement("section");
  setHeight(banner, height);
  return banner;
}

function reservedSpace() {
  return document.documentElement.style.getPropertyValue(
    BANNER_HEIGHT_PROPERTY,
  );
}

describe("reserveSpaceFor", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    disconnect.mockClear();
    observe.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty(BANNER_HEIGHT_PROPERTY);
  });

  it("reserves the banner's height straight away", () => {
    reserveSpaceFor(makeBanner(INITIAL_HEIGHT_PX));

    expect(reservedSpace()).toBe(`${INITIAL_HEIGHT_PX}px`);
  });

  it("rounds a fractional height up so no content is left under the banner", () => {
    reserveSpaceFor(makeBanner(INITIAL_HEIGHT_PX + 0.5));

    expect(reservedSpace()).toBe(`${INITIAL_HEIGHT_PX + 1}px`);
  });

  it("follows the banner when it is resized", () => {
    const banner = makeBanner(INITIAL_HEIGHT_PX);
    reserveSpaceFor(banner);
    expect(observe).toHaveBeenCalledWith(banner, { box: "border-box" });

    setHeight(banner, WRAPPED_HEIGHT_PX);
    resizeCallback();

    expect(reservedSpace()).toBe(`${WRAPPED_HEIGHT_PX}px`);
  });

  it("releases the space and stops observing when stopped", () => {
    const stop = reserveSpaceFor(makeBanner(INITIAL_HEIGHT_PX));

    stop();

    expect(reservedSpace()).toBe("");
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
