import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { nextTick } from "vue";
import { mount, enableAutoUnmount } from "@vue/test-utils";
import { BANNER_HEIGHT_PROPERTY } from "@theme/analytics/reserve-banner-space";

const BANNER_HEIGHT_PX = 90;

vi.mock("@theme/analytics/consent-controller", async () => {
  const { ref } = await import("vue");
  return {
    analyticsAvailable: ref(true),
    bannerOpen: ref(false),
    reopenRequests: ref(0),
    reopenTrigger: null,
    acceptAnalytics: vi.fn(),
    declineAnalytics: vi.fn(),
    clearReopenTrigger: vi.fn(),
  };
});

class StubResizeObserver {
  observe() {}
  disconnect() {}
}

function reservedSpace() {
  return document.documentElement.style.getPropertyValue(
    BANNER_HEIGHT_PROPERTY,
  );
}

describe("ConsentBanner space reservation", () => {
  enableAutoUnmount(afterEach);

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      height: BANNER_HEIGHT_PX,
    } as DOMRect);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty(BANNER_HEIGHT_PROPERTY);
  });

  it("reserves space while open and releases it when the banner closes", async () => {
    const controller = await import("@theme/analytics/consent-controller");
    const ConsentBanner = (await import("@components/ConsentBanner.vue"))
      .default;
    controller.bannerOpen.value = true;
    mount(ConsentBanner);
    await nextTick();

    expect(reservedSpace()).toBe(`${BANNER_HEIGHT_PX}px`);

    controller.bannerOpen.value = false;
    await nextTick();
    await nextTick();

    expect(reservedSpace()).toBe("");
  });

  it("releases the space when unmounted while still open", async () => {
    const controller = await import("@theme/analytics/consent-controller");
    const ConsentBanner = (await import("@components/ConsentBanner.vue"))
      .default;
    controller.bannerOpen.value = true;
    const wrapper = mount(ConsentBanner);
    await nextTick();
    expect(reservedSpace()).toBe(`${BANNER_HEIGHT_PX}px`);

    wrapper.unmount();

    expect(reservedSpace()).toBe("");
  });
});
