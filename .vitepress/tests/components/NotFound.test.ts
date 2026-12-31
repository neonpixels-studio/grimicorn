import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, shallowMount } from "@vue/test-utils";
import { nextTick } from "vue";
import NotFound from "@components/NotFound.vue";
import {
  GITHUB_PROFILE_URL,
  MAIN_CONTENT_ID,
  MANAGE_CHOICE_LABEL,
  PAUSE_CONTROL_REMOVED_ANNOUNCEMENT,
  PRIVACY_PAGE_PATH,
  REDUCED_MOTION_QUERY,
} from "@theme/constants";
import ConsentManageLink from "@components/ConsentManageLink.vue";
import * as consentController from "@theme/analytics/consent-controller";

// Matches any absolute URL (has a scheme, e.g. "https:", "mailto:") or a
// protocol-relative URL ("//host/..."). Matching by scheme presence rather
// than hardcoding http(s) means a mailto:/tel:/ftp: link is correctly
// treated as external instead of silently falling into "internal".
const EXTERNAL_HREF_PATTERN = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

function isExternalHref(href: string) {
  return EXTERNAL_HREF_PATTERN.test(href);
}

describe("NotFound", () => {
  beforeEach(() => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders correctly", async () => {
    const wrapper = shallowMount(NotFound);
    await wrapper.vm.$nextTick();
    expect(wrapper.html()).toMatchSnapshot();
    wrapper.unmount();
  });

  it("renders the 404 heading", async () => {
    const wrapper = shallowMount(NotFound);
    await wrapper.vm.$nextTick();
    expect(wrapper.find("h1").text()).toBe("404");
    wrapper.unmount();
  });

  it("shows the requested path in the terminal trace", async () => {
    const path = "/does-not-exist";
    window.history.replaceState({}, "", path);

    const wrapper = shallowMount(NotFound);
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain(path);
    wrapper.unmount();
  });

  it("links back to the homepage", async () => {
    const wrapper = shallowMount(NotFound);
    await wrapper.vm.$nextTick();
    const homeLink = wrapper.find('a[href="/"]');
    expect(homeLink.exists()).toBe(true);
    wrapper.unmount();
  });

  it("opens every external link rendered in this template safely in a new tab", async () => {
    const wrapper = shallowMount(NotFound);
    await wrapper.vm.$nextTick();
    const allLinks = wrapper.findAll("a[href]");
    const externalLinks = allLinks.filter((link) =>
      isExternalHref(link.attributes("href") ?? ""),
    );
    const internalLinks = allLinks.filter(
      (link) => !isExternalHref(link.attributes("href") ?? ""),
    );
    // Pinned to the one known external github link so deleting it silently
    // drops out of coverage instead of still passing.
    expect(externalLinks).toHaveLength(1);
    expect(internalLinks.length).toBeGreaterThan(0);
    externalLinks.forEach((externalLink) => {
      expect(externalLink.attributes("href")).toBe(GITHUB_PROFILE_URL);
      expect(externalLink.attributes("target")).toBe("_blank");
      const relTokens = (externalLink.attributes("rel") ?? "").split(/\s+/);
      expect(relTokens).toContain("noopener");
      expect(relTokens).toContain("noreferrer");
    });
    internalLinks.forEach((internalLink) => {
      expect(internalLink.attributes("target")).toBeUndefined();
    });
    wrapper.unmount();
  });

  it("wraps its content in a single focusable <main> landmark carrying the shared id", async () => {
    const wrapper = shallowMount(NotFound);
    await wrapper.vm.$nextTick();

    const mains = wrapper.findAll("main");
    expect(mains).toHaveLength(1);
    expect(mains[0].attributes("id")).toBe(MAIN_CONTENT_ID);
    // tabindex="-1" lets the skip link move focus here without adding the
    // landmark to the tab order.
    expect(mains[0].attributes("tabindex")).toBe("-1");
    // The 404 heading is the primary content, so it must sit inside the
    // landmark rather than beside it.
    expect(mains[0].find("h1").exists()).toBe(true);

    wrapper.unmount();
  });
});

function stubReducedMotion(initiallyReduced: boolean) {
  const listeners = new Set<(_event: { matches: boolean }) => void>();
  const query = {
    matches: initiallyReduced,
    addEventListener: (_type: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) =>
      listeners.delete(listener),
  };
  const matchMedia = vi.fn(() => query);
  vi.stubGlobal("matchMedia", matchMedia);

  function setReducedMotion(matches: boolean) {
    query.matches = matches;
    listeners.forEach((listener) => listener({ matches }));
  }

  return { matchMedia, listeners, setReducedMotion };
}

async function mountNotFound() {
  const wrapper = shallowMount(NotFound, { attachTo: document.body });
  await nextTick();
  return wrapper;
}

describe("NotFound pause control (WCAG 2.2.2)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("toggles gx-paused on the page root from a pressed button", async () => {
    const { matchMedia } = stubReducedMotion(false);
    const wrapper = await mountNotFound();
    const button = wrapper.find("button.pause-toggle");

    expect(matchMedia).toHaveBeenCalledWith(REDUCED_MOTION_QUERY);
    expect(button.text()).toBe("pause animations");
    expect(button.classes()).toContain("colorful-btn");
    expect(button.attributes("aria-pressed")).toBe("false");
    expect(wrapper.classes()).not.toContain("gx-paused");

    await button.trigger("click");
    expect(button.attributes("aria-pressed")).toBe("true");
    expect(wrapper.classes()).toContain("gx-paused");

    await button.trigger("click");
    expect(button.attributes("aria-pressed")).toBe("false");
    expect(wrapper.classes()).not.toContain("gx-paused");
    wrapper.unmount();
  });

  it("offers no control while the OS prefers reduced motion", async () => {
    stubReducedMotion(true);
    const wrapper = await mountNotFound();
    expect(wrapper.find("button.pause-toggle").exists()).toBe(false);
    wrapper.unmount();
  });

  it("offers no control when matchMedia is unavailable", async () => {
    vi.stubGlobal("matchMedia", undefined);
    const wrapper = await mountNotFound();
    expect(wrapper.find("button.pause-toggle").exists()).toBe(false);
    wrapper.unmount();
  });

  it("moves focus to the window title and announces why when the focused control is removed", async () => {
    const { setReducedMotion } = stubReducedMotion(false);
    const wrapper = await mountNotFound();
    wrapper.find<HTMLButtonElement>("button.pause-toggle").element.focus();

    setReducedMotion(true);
    await nextTick();

    expect(wrapper.find("button.pause-toggle").exists()).toBe(false);
    expect(document.activeElement).toBe(
      wrapper.find(".window-chrome-title").element,
    );
    expect(wrapper.find(".pause-focus-announcement").text()).toBe(
      PAUSE_CONTROL_REMOVED_ANNOUNCEMENT,
    );
    wrapper.unmount();
  });

  it("clears the announcement when the control returns, so a later removal is announced again", async () => {
    const { setReducedMotion } = stubReducedMotion(false);
    const wrapper = await mountNotFound();
    const announcement = wrapper.find(".pause-focus-announcement");
    wrapper.find<HTMLButtonElement>("button.pause-toggle").element.focus();
    setReducedMotion(true);
    await nextTick();

    setReducedMotion(false);
    await nextTick();
    expect(announcement.text()).toBe("");

    wrapper.find<HTMLButtonElement>("button.pause-toggle").element.focus();
    setReducedMotion(true);
    await nextTick();
    expect(announcement.text()).toBe(PAUSE_CONTROL_REMOVED_ANNOUNCEMENT);
    wrapper.unmount();
  });

  it("leaves focus alone when the removed control did not hold it", async () => {
    const { setReducedMotion } = stubReducedMotion(false);
    const wrapper = await mountNotFound();
    const homeLink = wrapper.find<HTMLAnchorElement>('a[href="/"]').element;
    homeLink.focus();

    setReducedMotion(true);
    await nextTick();

    expect(document.activeElement).toBe(homeLink);
    expect(wrapper.find(".pause-focus-announcement").text()).toBe("");
    wrapper.unmount();
  });

  it("stops listening for preference changes once unmounted", async () => {
    const { listeners } = stubReducedMotion(false);
    const wrapper = await mountNotFound();
    expect(listeners.size).toBe(1);

    wrapper.unmount();
    expect(listeners.size).toBe(0);
  });
});

describe("NotFound privacy and analytics choice links", () => {
  afterEach(() => {
    consentController.analyticsAvailable.value = false;
    consentController.bannerOpen.value = false;
    consentController.clearReopenTrigger();
  });

  function findChoiceButton(wrapper: ReturnType<typeof mount>) {
    return wrapper
      .findAll("footer button")
      .find((button) => button.text() === MANAGE_CHOICE_LABEL);
  }

  it.each([
    ["before the visitor answers the banner", true],
    ["after the visitor has answered", false],
  ])("shows both links %s", async (_case, bannerOpen) => {
    consentController.analyticsAvailable.value = true;
    consentController.bannerOpen.value = bannerOpen;
    const wrapper = mount(NotFound);
    await nextTick();

    const privacyLink = wrapper.find(`footer a[href="${PRIVACY_PAGE_PATH}"]`);
    expect(privacyLink.text()).toBe("privacy");
    expect(wrapper.findComponent(ConsentManageLink).exists()).toBe(true);
    expect(findChoiceButton(wrapper)).toBeDefined();
    wrapper.unmount();
  });

  it("reopens the consent banner from the analytics choice link", async () => {
    consentController.analyticsAvailable.value = true;
    const wrapper = mount(NotFound);
    await nextTick();

    await findChoiceButton(wrapper)?.trigger("click");

    expect(consentController.bannerOpen.value).toBe(true);
    expect(consentController.reopenTrigger).toBe(
      findChoiceButton(wrapper)?.element,
    );
    wrapper.unmount();
  });

  it("keeps the privacy link when analytics is unavailable", async () => {
    const wrapper = mount(NotFound);
    await nextTick();

    expect(wrapper.find(`footer a[href="${PRIVACY_PAGE_PATH}"]`).exists()).toBe(
      true,
    );
    expect(findChoiceButton(wrapper)).toBeUndefined();
    wrapper.unmount();
  });
});
