import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { nextTick } from "vue";
import { mount, enableAutoUnmount } from "@vue/test-utils";
import { MAIN_CONTENT_ID } from "@theme/constants";

// Uses the real controller, so the banner closes through the storage event.

const STORAGE_KEY = "grimicorn:analytics-consent";

class StubResizeObserver {
  observe() {}
  disconnect() {}
}

function addElement(tagName: string, id: string) {
  const element = document.createElement(tagName);
  element.id = id;
  element.tabIndex = -1;
  document.body.appendChild(element);
  return element;
}

async function mountPrompt() {
  const controller = await import("@theme/analytics/consent-controller");
  const ConsentBanner = (await import("@components/ConsentBanner.vue")).default;
  const wrapper = mount(ConsentBanner, { attachTo: document.body });
  controller.initAnalyticsConsent();
  await nextTick();
  return wrapper;
}

async function declineInAnotherTab() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ choice: "denied", expiresAt: Date.now() + 60_000 }),
  );
  window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY }));
  await nextTick();
  await nextTick();
}

describe("ConsentBanner closed by another tab", () => {
  enableAutoUnmount(afterEach);

  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    vi.stubEnv("VITE_GA_MEASUREMENT_ID", "G-OTHERTAB1");
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("moves focus to the main content when it was inside the banner", async () => {
    const main = addElement("main", MAIN_CONTENT_ID);
    const wrapper = await mountPrompt();
    wrapper.get("button").element.focus();
    expect(document.activeElement).toBe(wrapper.get("button").element);

    await declineInAnotherTab();

    expect(wrapper.find("section").exists()).toBe(false);
    expect(document.activeElement).toBe(main);
  });

  it("leaves focus alone when it was outside the banner", async () => {
    addElement("main", MAIN_CONTENT_ID);
    const elsewhere = addElement("div", "elsewhere");
    const wrapper = await mountPrompt();
    elsewhere.focus();

    await declineInAnotherTab();

    expect(wrapper.find("section").exists()).toBe(false);
    expect(document.activeElement).toBe(elsewhere);
  });
});
