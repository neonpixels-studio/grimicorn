import {
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
  vi,
  type MockInstance,
} from "vitest";
import { stubPrivacySignal } from "@neon-pixels/consent/testing";

const MEASUREMENT_ID = "G-CTRL123";
const STORAGE_KEY = "grimicorn:analytics-consent";
const ONE_MINUTE_MS = 60_000;

async function loadController(measurementId: string = MEASUREMENT_ID) {
  vi.resetModules();
  vi.stubEnv("VITE_GA_MEASUREMENT_ID", measurementId);
  return import("../../theme/analytics/consent-controller");
}

function analyticsWindow() {
  return window as unknown as Record<string, unknown>;
}

const GA_DISABLE_KEY = `ga-disable-${MEASUREMENT_ID}`;

function gaDisabled() {
  return analyticsWindow()[GA_DISABLE_KEY];
}

function gaScripts() {
  return document.querySelectorAll('script[src*="googletagmanager.com"]');
}

function storeChoice(choice: string, expiresAt = Date.now() + ONE_MINUTE_MS) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ choice, expiresAt }));
}

// happy-dom keeps an expired cookie as an empty `_ga=` entry, so only a cookie
// that still carries a value counts as not cleared.
function hasGaCookie() {
  return /(^|;\s*)_ga=[^;]/.test(document.cookie);
}

function storedChoice() {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
}

// Each test loads a fresh module on a shared window, so its window listeners
// have to be removed or earlier modules keep reacting.
let addEventListenerSpy: MockInstance<Window["addEventListener"]>;

const CONTROLLER_EVENTS = ["storage", "pageshow"];

function removeControllerListeners() {
  addEventListenerSpy.mock.calls
    .filter(([type]) => CONTROLLER_EVENTS.includes(type))
    .forEach(([type, listener]) => window.removeEventListener(type, listener));
}

beforeEach(() => {
  localStorage.clear();
  addEventListenerSpy = vi.spyOn(window, "addEventListener");
});

afterEach(() => {
  removeControllerListeners();
  gaScripts().forEach((script) => script.remove());
  document.cookie = "_ga=; max-age=0; path=/";
  document.cookie = "_ga_ABC123=; max-age=0; path=/";
  document.cookie = "keep=; max-age=0; path=/";
  delete analyticsWindow()[GA_DISABLE_KEY];
  delete analyticsWindow().dataLayer;
  delete analyticsWindow().gtag;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("initAnalyticsConsent", () => {
  it("prompts and loads nothing when there is no choice", async () => {
    const controller = await loadController();
    controller.initAnalyticsConsent();

    expect(controller.analyticsAvailable.value).toBe(true);
    expect(controller.bannerOpen.value).toBe(true);
    expect(gaScripts()).toHaveLength(0);
    expect(analyticsWindow().dataLayer).toBe(undefined);
  });

  it("clears a lingering GA cookie after a stored decline", async () => {
    storeChoice("declined");
    document.cookie = "_ga=1; path=/";
    const controller = await loadController();
    controller.initAnalyticsConsent();

    expect(hasGaCookie()).toBe(false);
    expect(controller.bannerOpen.value).toBe(false);
    expect(gaScripts()).toHaveLength(0);
    expect(storedChoice().choice).toBe("denied");
  });

  it("clears a lingering GA cookie and prompts again after an expired accept", async () => {
    storeChoice("accepted", Date.now() - ONE_MINUTE_MS);
    document.cookie = "_ga=1; path=/";
    const controller = await loadController();
    controller.initAnalyticsConsent();

    expect(hasGaCookie()).toBe(false);
    expect(controller.bannerOpen.value).toBe(true);
    expect(gaScripts()).toHaveLength(0);
  });

  it("loads GA without prompting after a legacy accepted value and rewrites it to granted", async () => {
    storeChoice("accepted");
    const controller = await loadController();
    controller.initAnalyticsConsent();

    expect(controller.bannerOpen.value).toBe(false);
    expect(gaScripts()).toHaveLength(1);
    expect(storedChoice().choice).toBe("granted");
  });

  it("loads nothing and shows no banner or link under a privacy signal", async () => {
    storeChoice("accepted");
    vi.stubGlobal(
      "navigator",
      stubPrivacySignal({ globalPrivacyControl: true }),
    );
    const controller = await loadController();
    controller.initAnalyticsConsent();

    expect(controller.analyticsAvailable.value).toBe(false);
    expect(controller.bannerOpen.value).toBe(false);
    expect(gaScripts()).toHaveLength(0);
  });

  it("clears leftover GA cookies under a privacy signal", async () => {
    document.cookie = "_ga=1; path=/";
    expect(hasGaCookie()).toBe(true);
    vi.stubGlobal("navigator", stubPrivacySignal({ doNotTrack: "1" }));
    const controller = await loadController();
    controller.initAnalyticsConsent();

    expect(hasGaCookie()).toBe(false);
  });

  it("clears leftover GA cookies under a privacy signal on builds without a measurement ID", async () => {
    document.cookie = "_ga=1; path=/";
    vi.stubGlobal("navigator", stubPrivacySignal({ doNotTrack: "1" }));
    const controller = await loadController("");
    controller.initAnalyticsConsent();

    expect(hasGaCookie()).toBe(false);
    expect(controller.analyticsAvailable.value).toBe(false);
  });

  it("does nothing on builds without a measurement ID, even after a stored accept", async () => {
    storeChoice("accepted");
    const controller = await loadController("");
    controller.initAnalyticsConsent();

    expect(controller.analyticsAvailable.value).toBe(false);
    expect(controller.bannerOpen.value).toBe(false);
    expect(gaScripts()).toHaveLength(0);
  });
});

describe("unavailable storage", () => {
  it("fails closed: prompts, loads nothing, and does not throw on accept", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const controller = await loadController();

    expect(() => controller.initAnalyticsConsent()).not.toThrow();
    expect(controller.bannerOpen.value).toBe(true);
    expect(gaScripts()).toHaveLength(0);
    expect(() => controller.acceptAnalytics()).not.toThrow();
    expect(gaScripts()).toHaveLength(1);
    expect(controller.bannerOpen.value).toBe(false);

    controller.declineAnalytics();
    expect(gaDisabled()).toBe(true);
  });
});

describe("accept, withdraw, and reopen", () => {
  it("accept loads GA once and closes the banner; decline withdraws it", async () => {
    const controller = await loadController();
    controller.initAnalyticsConsent();

    controller.acceptAnalytics();
    controller.acceptAnalytics();
    expect(gaScripts()).toHaveLength(1);
    expect(controller.bannerOpen.value).toBe(false);

    controller.reopenAnalyticsChoice(null);
    expect(controller.bannerOpen.value).toBe(true);
    expect(controller.reopenRequests.value).toBe(1);

    controller.declineAnalytics();
    expect(gaDisabled()).toBe(true);
    expect(storedChoice().choice).toBe("denied");
    expect(controller.bannerOpen.value).toBe(false);
  });

  it("accepting again after a decline re-enables hits without a second script", async () => {
    const controller = await loadController();
    controller.initAnalyticsConsent();

    controller.acceptAnalytics();
    controller.declineAnalytics();
    controller.acceptAnalytics();

    expect(gaDisabled()).toBe(false);
    expect(gaScripts()).toHaveLength(1);
  });

  it("decline sets the GA disable flag after a grant stored on an earlier visit", async () => {
    storeChoice("granted");
    const controller = await loadController();
    controller.initAnalyticsConsent();

    controller.declineAnalytics();

    expect(gaDisabled()).toBe(true);
  });

  it("decline expires every GA property cookie and leaves other cookies alone", async () => {
    const controller = await loadController();
    controller.initAnalyticsConsent();
    document.cookie = "_ga=1; path=/";
    document.cookie = "_ga_ABC123=2; path=/";
    document.cookie = "keep=3; path=/";

    controller.declineAnalytics();

    expect(hasGaCookie()).toBe(false);
    expect(document.cookie).not.toMatch(/_ga_ABC123=[^;]/);
    expect(document.cookie).toContain("keep=3");
  });

  it("decline clears GA cookies even when no grant was ever recorded", async () => {
    const controller = await loadController();
    controller.initAnalyticsConsent();
    document.cookie = "_ga=1; path=/";

    controller.declineAnalytics();

    expect(hasGaCookie()).toBe(false);
    expect(storedChoice().choice).toBe("denied");
  });

  it("remembers and clears the element that reopened the choice", async () => {
    const controller = await loadController();
    const trigger = document.createElement("button");

    controller.reopenAnalyticsChoice(trigger);
    expect(controller.reopenTrigger).toBe(trigger);

    controller.clearReopenTrigger();
    expect(controller.reopenTrigger).toBeNull();
  });

  it("accept does nothing on builds without a measurement ID", async () => {
    const controller = await loadController("");
    controller.initAnalyticsConsent();

    controller.acceptAnalytics();

    expect(gaScripts()).toHaveLength(0);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

// What the browser fires in this tab after another tab changes storage.
function announceStorageChange(key: string | null) {
  window.dispatchEvent(new StorageEvent("storage", { key }));
}

async function loadGrantedTab() {
  storeChoice("granted");
  const controller = await loadController();
  controller.initAnalyticsConsent();
  return controller;
}

describe("a choice changed in another tab", () => {
  it("stops GA after a withdrawal and records nothing new", async () => {
    await loadGrantedTab();
    storeChoice("denied");
    const stored = localStorage.getItem(STORAGE_KEY);

    announceStorageChange(STORAGE_KEY);

    expect(gaDisabled()).toBe(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(stored);
  });

  it("clears GA cookies written again after a withdrawal", async () => {
    await loadGrantedTab();
    storeChoice("denied");
    document.cookie = "_ga=1; path=/";

    announceStorageChange(STORAGE_KEY);

    expect(hasGaCookie()).toBe(false);
  });

  it("keeps GA cookies when the choice is only removed", async () => {
    await loadGrantedTab();
    localStorage.removeItem(STORAGE_KEY);
    document.cookie = "_ga=1; path=/";

    announceStorageChange(STORAGE_KEY);

    expect(hasGaCookie()).toBe(true);
  });

  it("stops GA when the stored choice is removed", async () => {
    await loadGrantedTab();
    localStorage.removeItem(STORAGE_KEY);

    announceStorageChange(STORAGE_KEY);

    expect(gaDisabled()).toBe(true);
  });

  it("stops GA when storage is cleared", async () => {
    await loadGrantedTab();
    localStorage.clear();

    announceStorageChange(null);

    expect(gaDisabled()).toBe(true);
  });

  it("ignores an unrelated key", async () => {
    await loadGrantedTab();
    localStorage.removeItem(STORAGE_KEY);

    announceStorageChange("grimicorn:unrelated");

    expect(gaDisabled()).toBe(false);
  });

  it("keeps GA running while the stored choice is still granted", async () => {
    await loadGrantedTab();

    announceStorageChange(STORAGE_KEY);

    expect(gaDisabled()).toBe(false);
  });

  it("resumes the loaded tag when the choice is granted again", async () => {
    await loadGrantedTab();
    localStorage.removeItem(STORAGE_KEY);
    announceStorageChange(STORAGE_KEY);
    storeChoice("granted");

    announceStorageChange(STORAGE_KEY);

    expect(gaDisabled()).toBe(false);
    expect(gaScripts()).toHaveLength(1);
  });

  it("loads nothing in a tab that never loaded analytics", async () => {
    const controller = await loadController();
    controller.initAnalyticsConsent();
    storeChoice("denied");

    announceStorageChange(STORAGE_KEY);

    expect(gaScripts()).toHaveLength(0);
    expect(analyticsWindow().dataLayer).toBeUndefined();
  });

  it("does not load analytics after a grant in another tab", async () => {
    const controller = await loadController();
    controller.initAnalyticsConsent();
    localStorage.removeItem(STORAGE_KEY);
    announceStorageChange(STORAGE_KEY);
    storeChoice("granted");

    announceStorageChange(STORAGE_KEY);

    expect(gaScripts()).toHaveLength(0);
    expect(analyticsWindow().dataLayer).toBeUndefined();
  });
});

async function loadPromptingTab() {
  const controller = await loadController();
  controller.initAnalyticsConsent();
  return controller;
}

describe("the banner when another tab records a choice", () => {
  it.each(["granted", "denied"])(
    "closes the first-visit prompt after a %s choice",
    async (choice) => {
      const controller = await loadPromptingTab();
      storeChoice(choice);

      announceStorageChange(STORAGE_KEY);

      expect(controller.bannerOpen.value).toBe(false);
    },
  );

  it("keeps the prompt open while the choice is unset", async () => {
    const controller = await loadPromptingTab();

    announceStorageChange(STORAGE_KEY);

    expect(controller.bannerOpen.value).toBe(true);
  });

  it("does not reopen a closed banner while the choice is unset", async () => {
    const controller = await loadGrantedTab();
    localStorage.removeItem(STORAGE_KEY);

    announceStorageChange(STORAGE_KEY);

    expect(controller.bannerOpen.value).toBe(false);
  });

  it("keeps the prompt open after an unrelated key changes", async () => {
    const controller = await loadPromptingTab();
    storeChoice("denied");

    announceStorageChange("grimicorn:unrelated");

    expect(controller.bannerOpen.value).toBe(true);
  });

  it("keeps a reopened banner open", async () => {
    const controller = await loadGrantedTab();
    controller.reopenAnalyticsChoice(null);
    storeChoice("denied");

    announceStorageChange(STORAGE_KEY);

    expect(controller.bannerOpen.value).toBe(true);
    expect(gaDisabled()).toBe(true);
  });

  it("keeps the prompt open once the visitor reopens it from the link", async () => {
    const controller = await loadPromptingTab();
    controller.reopenAnalyticsChoice(null);
    storeChoice("granted");

    announceStorageChange(STORAGE_KEY);

    expect(controller.bannerOpen.value).toBe(true);
  });

  it("closes the prompt on a restore from the back/forward cache", async () => {
    const controller = await loadPromptingTab();
    storeChoice("denied");

    showPage(true);

    expect(controller.bannerOpen.value).toBe(false);
  });
});

function showPage(persisted: boolean) {
  window.dispatchEvent(
    Object.assign(new Event("pageshow"), { persisted }) as PageTransitionEvent,
  );
}

describe("a page shown again", () => {
  it("stops GA when restored from the back/forward cache after a withdrawal", async () => {
    await loadGrantedTab();
    storeChoice("denied");

    showPage(true);

    expect(gaDisabled()).toBe(true);
  });

  it("stops GA and clears its cookies when a privacy signal appeared", async () => {
    const privacyNavigator = stubPrivacySignal({});
    vi.stubGlobal("navigator", privacyNavigator);
    await loadGrantedTab();
    Object.assign(privacyNavigator, { globalPrivacyControl: true });
    document.cookie = "_ga=1; path=/";

    showPage(true);

    expect(gaDisabled()).toBe(true);
    expect(hasGaCookie()).toBe(false);
  });

  it("does not start GA on accept once a privacy signal appeared", async () => {
    const privacyNavigator = stubPrivacySignal({});
    vi.stubGlobal("navigator", privacyNavigator);
    const controller = await loadController();
    controller.initAnalyticsConsent();
    Object.assign(privacyNavigator, { globalPrivacyControl: true });

    controller.acceptAnalytics();

    expect(gaScripts()).toHaveLength(0);
    expect(controller.analyticsAvailable.value).toBe(false);
    expect(controller.bannerOpen.value).toBe(false);
  });

  it("ignores a pageshow that is not a restore", async () => {
    await loadGrantedTab();
    storeChoice("denied");

    showPage(false);

    expect(gaDisabled()).toBe(false);
  });
});
