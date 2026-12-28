import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSSRApp, nextTick, type App } from "vue";
import { renderToString } from "vue/server-renderer";
import { shallowMount, type VueWrapper } from "@vue/test-utils";
import GrimicornPage from "@components/GrimicornPage.vue";
import {
  AGENTS_REPO_URL,
  GITHUB_PROFILE_URL,
  MAIN_CONTENT_ID,
  PRIVACY_PAGE_PATH,
} from "@theme/constants";

// Matches any absolute URL (has a scheme, e.g. "https:", "mailto:") or a
// protocol-relative URL ("//host/..."). Matching by scheme presence rather
// than hardcoding http(s) means a mailto:/tel:/ftp: link is correctly
// treated as external instead of silently falling into "internal".
const EXTERNAL_HREF_PATTERN = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

function isExternalHref(href: string) {
  return EXTERNAL_HREF_PATTERN.test(href);
}

const FIXED_TIME = new Date("2026-01-01T00:00:00.000Z");

type GrimicornWrapper = VueWrapper<InstanceType<typeof GrimicornPage>>;

const KONAMI_SEQUENCE = [
  "ArrowUp",
  "ArrowUp",
  "ArrowDown",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowLeft",
  "ArrowRight",
  "b",
  "a",
];

const RAVE_FILTER = "saturate(1.7) contrast(1.08)";
const RAVE_RAINBOW_DURATION = "1.8s";
const RAVE_GLOW_DURATION = "1s";
const DEFAULT_FILTER = "none";
const DEFAULT_RAINBOW_DURATION = "7s";
const DEFAULT_GLOW_DURATION = "3.5s";
const RAVE_ON_TOAST_MESSAGE = "🦄 RAVE MODE — dark, dead, AND lively";
const RAVE_OFF_TOAST_MESSAGE = "rave mode off — back to merely dark";

function pressKey(key: string) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key }));
}

async function pressSequence(wrapper: GrimicornWrapper, keys: string[]) {
  keys.forEach(pressKey);
  await wrapper.vm.$nextTick();
}

// The component renders two roots (the filtered page and the toast beside it),
// so wrapper.element is not the page itself.
function getPageRoot(wrapper: GrimicornWrapper) {
  return wrapper.get<HTMLElement>(".gx-page");
}

function getPageFilter(wrapper: GrimicornWrapper) {
  return getPageRoot(wrapper).element.style.filter;
}

function getRainbowDuration(wrapper: GrimicornWrapper) {
  return getPageRoot(wrapper).element.style.getPropertyValue(
    "--gx-rainbow-dur",
  );
}

function getGlowDuration(wrapper: GrimicornWrapper) {
  return getPageRoot(wrapper).element.style.getPropertyValue("--gx-glow-dur");
}

function findToast(wrapper: GrimicornWrapper) {
  return wrapper
    .findAll(".fixed")
    .find((element) =>
      element.classes().some((className) => className.includes("rounded-full")),
    );
}

// Two `.colorful-btn` toggles now share the page (rave + content pause), so
// each lookup targets its button explicitly rather than relying on document
// order: the rave toggle by its "colorful" label, the pause toggle by its
// distinguishing class. Throwing on a miss (matching findHeadingByText below)
// keeps a broken selector failing loudly at the call site instead of silently
// no-opping through `?.`.
function findRaveButton(wrapper: GrimicornWrapper) {
  const button = wrapper
    .findAll(".colorful-btn")
    .find((candidate) => candidate.text() === "colorful");
  if (!button) {
    throw new Error('No .colorful-btn with text "colorful" was found');
  }
  return button;
}

function findPauseButton(wrapper: GrimicornWrapper) {
  return wrapper.find(".pause-toggle");
}

function getWindowChromeTitle(wrapper: GrimicornWrapper) {
  return wrapper.get(".window-chrome-title").element;
}

function findFocusAnnouncement(wrapper: GrimicornWrapper) {
  return wrapper.find(".pause-focus-announcement");
}

function findToastAnnouncement(wrapper: GrimicornWrapper) {
  return wrapper.find(".toast-announcement");
}

function getTagline(wrapper: GrimicornWrapper) {
  return wrapper.find(".text-fg-muted span:last-child").text();
}

function getLogCount(wrapper: GrimicornWrapper) {
  return wrapper.findAll(".border-l-2 div").length;
}

// Mirrors PAUSE_CONTROL_REMOVED_ANNOUNCEMENT in the component: the message the
// live region must carry once focus is redirected off the removed control.
const PAUSE_CONTROL_REMOVED_ANNOUNCEMENT =
  "Animations stopped, so the pause control was removed. Focus moved to the terminal window title.";

const REDUCED_MOTION_MEDIA_QUERY = "(prefers-reduced-motion: reduce)";
// Mirrors FINE_POINTER_QUERY in the component: gates the parallax loop on
// pointer capability.
const FINE_POINTER_MEDIA_QUERY = "(hover: hover) and (pointer: fine)";
const TAGLINE_ROTATION_INTERVAL_MS = 2800;
const LOG_APPEND_INTERVAL_MS = 2000;
const INITIAL_LOG_COUNT = 6;
const MAX_LOG_COUNT = 8;
// Mirrors TOAST_VISIBLE_DURATION_MS in the component: how long showToast()
// keeps the toast visible before auto-hiding it.
const TOAST_VISIBLE_DURATION_MS = 2600;
// Mirrors TOAST_ANNOUNCEMENT_CLEAR_DELAY_MS in the component: how long the
// sr-only live-region text survives after the visual toast has hidden.
const TOAST_ANNOUNCEMENT_CLEAR_DELAY_MS = TOAST_VISIBLE_DURATION_MS + 8000;

type ReducedMotionChangeListener = (_event: { matches: boolean }) => void;
type AnimationFrameCallback = (_time: number) => void;

// Drives the component's requestAnimationFrame loop by hand instead of
// relying on vitest's fake-timer rAF shim: this repo's other tests combine
// vi.useFakeTimers() with vi.setSystemTime() across multiple `it` blocks,
// and that combination is known to stop the shimmed rAF from ever firing on
// the second and later tests in a file. Replacing requestAnimationFrame /
// cancelAnimationFrame with a manual queue sidesteps that entirely and lets
// each test step the loop exactly one frame at a time.
function mockAnimationFrame() {
  let nextFrameId = 0;
  const queuedCallbacks = new Map<number, AnimationFrameCallback>();

  const requestAnimationFrameSpy = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((callback) => {
      nextFrameId += 1;
      queuedCallbacks.set(nextFrameId, callback);
      return nextFrameId;
    });

  const cancelAnimationFrameSpy = vi
    .spyOn(window, "cancelAnimationFrame")
    .mockImplementation((frameId) => {
      queuedCallbacks.delete(frameId);
    });

  function runNextFrame() {
    const [frameId] = queuedCallbacks.keys();
    if (frameId === undefined) {
      return;
    }
    const callback = queuedCallbacks.get(frameId);
    queuedCallbacks.delete(frameId);
    callback?.(0);
  }

  return { runNextFrame, requestAnimationFrameSpy, cancelAnimationFrameSpy };
}

// Spies on window.addEventListener/removeEventListener without replacing
// their implementation, so real listener registration (and dispatchMouseMove
// delivery) keeps working while tests assert on it by identity. Asserting
// via observed transforms or the rAF spy alone isn't enough: those signals
// are driven by the rAF loop, not the mousemove listener itself, so a bug
// that wires mousemove up in the wrong place could still leave those
// assertions green.
function mockWindowEventListeners() {
  const addEventListenerSpy = vi.spyOn(window, "addEventListener");
  const removeEventListenerSpy = vi.spyOn(window, "removeEventListener");

  function findRegisteredListener(eventName: string) {
    const matchingCall = addEventListenerSpy.mock.calls.find(
      ([registeredEventName]) => registeredEventName === eventName,
    );
    return matchingCall?.[1];
  }

  return {
    findRegisteredListener,
    addEventListenerSpy,
    removeEventListenerSpy,
  };
}

// A minimal MediaQueryList stand-in for a single media query: set its initial
// value, then flip it at runtime via setMatches() to simulate the visitor's
// OS/pointer environment changing while the page is open.
function createMediaQueryListMock(initialMatches: boolean, media: string) {
  const changeListeners = new Set<ReducedMotionChangeListener>();
  const mediaQueryList = {
    matches: initialMatches,
    media,
    addEventListener: vi.fn(
      (eventName: string, listener: ReducedMotionChangeListener) => {
        if (eventName === "change") {
          changeListeners.add(listener);
        }
      },
    ),
    removeEventListener: vi.fn(
      (eventName: string, listener: ReducedMotionChangeListener) => {
        if (eventName === "change") {
          changeListeners.delete(listener);
        }
      },
    ),
  };

  function setMatches(matches: boolean) {
    mediaQueryList.matches = matches;
    changeListeners.forEach((listener) => listener({ matches }));
  }

  return { mediaQueryList, setMatches };
}

// Stubs window.matchMedia to serve both media queries the component reads on
// mount: prefers-reduced-motion and the fine-pointer capability gate. Fine
// pointer defaults to available (matches: true) so every existing
// reduced-motion-focused test keeps exercising a device the parallax loop is
// allowed to run on, unless a test opts into a coarse pointer explicitly.
// Throws on any other query so a typo'd or inverted query in the component
// fails loudly here instead of silently returning the wrong mock.
function mockMatchMedia({
  reducedMotion = false,
  finePointer = true,
}: { reducedMotion?: boolean; finePointer?: boolean } = {}) {
  const reducedMotionQuery = createMediaQueryListMock(
    reducedMotion,
    REDUCED_MOTION_MEDIA_QUERY,
  );
  const finePointerQuery = createMediaQueryListMock(
    finePointer,
    FINE_POINTER_MEDIA_QUERY,
  );

  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    if (query === REDUCED_MOTION_MEDIA_QUERY) {
      return reducedMotionQuery.mediaQueryList as unknown as MediaQueryList;
    }
    if (query === FINE_POINTER_MEDIA_QUERY) {
      return finePointerQuery.mediaQueryList as unknown as MediaQueryList;
    }
    throw new Error(`Unexpected matchMedia query: ${query}`);
  });

  return { reducedMotionQuery, finePointerQuery };
}

// Drives `prefers-reduced-motion` deterministically while leaving the
// fine-pointer query at its default (available), for the many existing tests
// that only care about the reduced-motion axis.
function mockPrefersReducedMotion(initialMatches: boolean) {
  const { reducedMotionQuery } = mockMatchMedia({
    reducedMotion: initialMatches,
  });
  return {
    mediaQueryList: reducedMotionQuery.mediaQueryList,
    setMatches: reducedMotionQuery.setMatches,
  };
}

function dispatchMouseMove(clientX: number, clientY: number) {
  window.dispatchEvent(new MouseEvent("mousemove", { clientX, clientY }));
}

function getHeroTransform(wrapper: GrimicornWrapper) {
  return wrapper.get<HTMLImageElement>(
    'img[alt="Grimicorn — skeletal rainbow unicorn"]',
  ).element.style.transform;
}

function getPortraitTransform(wrapper: GrimicornWrapper) {
  return wrapper.get<HTMLImageElement>('img[alt="Grimicorn portrait"]').element
    .style.transform;
}

function parseTranslateXPixels(transform: string) {
  const match = transform.match(/translate\(([-\d.]+)px/);
  return match ? Number(match[1]) : NaN;
}

// The constant overzoom scale (see HERO_PARALLAX/PORTRAIT_PARALLAX in the
// component) that both images should rest at whenever no cursor-linked
// translate/rotate is being applied — whether that's because reduced motion
// is preferred, or because the pointer sits dead center.
const HERO_REST_TRANSFORM = "scale(1.06)";
const PORTRAIT_REST_TRANSFORM = "scale(1.08)";

// Locates the heading at `tag` whose text includes `text`, throwing (rather
// than returning undefined) if none matches so callers can use the result
// directly and a missing heading fails loudly at the call site.
function findHeadingByText(
  wrapper: GrimicornWrapper,
  tag: string,
  text: string,
) {
  const heading = wrapper
    .findAll(tag)
    .find((candidate) => candidate.text().includes(text));
  if (!heading) {
    throw new Error(`No <${tag}> containing "${text}" was found`);
  }
  return heading;
}

// The accessible name of a heading: the concatenated text of its direct child
// nodes, skipping any element marked aria-hidden (so decorative ornaments like
// "—" or "~ %" are excluded, matching how assistive tech computes the name).
function accessibleName(element: Element) {
  return Array.from(element.childNodes)
    .filter(
      (node) =>
        node.nodeType !== Node.ELEMENT_NODE ||
        (node as Element).getAttribute("aria-hidden") !== "true",
    )
    .map((node) => node.textContent ?? "")
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

describe("GrimicornPage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders correctly", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();
    expect(wrapper.html()).toMatchSnapshot();
    wrapper.unmount();
  });

  it("shows the first tagline on initial render", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();
    const taglineEl = wrapper.find(".text-fg-muted span:last-child");
    expect(taglineEl.exists()).toBe(true);
    expect(taglineEl.text()).toBeTruthy();
    wrapper.unmount();
  });

  it("cycles to a different tagline after 2800ms", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();
    const initial = wrapper.find(".text-fg-muted span:last-child").text();

    await vi.advanceTimersByTimeAsync(TAGLINE_ROTATION_INTERVAL_MS);
    await wrapper.vm.$nextTick();

    const updated = wrapper.find(".text-fg-muted span:last-child").text();
    expect(updated).not.toBe(initial);
    wrapper.unmount();
  });

  it("populates the log stream on mount", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();
    const entries = wrapper.findAll(".border-l-2 div");
    expect(entries.length).toBe(INITIAL_LOG_COUNT);
    wrapper.unmount();
  });

  it("appends a log entry after 2000ms", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();
    const countBefore = wrapper.findAll(".border-l-2 div").length;

    await vi.advanceTimersByTimeAsync(LOG_APPEND_INTERVAL_MS);
    await wrapper.vm.$nextTick();

    expect(wrapper.findAll(".border-l-2 div").length).toBe(countBefore + 1);
    wrapper.unmount();
  });

  it("toast is hidden on initial render", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();
    const toast = wrapper
      .findAll(".fixed")
      .find((el) => el.classes().some((c) => c.includes("rounded-full")));
    expect(toast?.classes()).toContain("opacity-0");
    wrapper.unmount();
  });

  it("hides the visual toast from assistive tech and mirrors it through a polite status live region instead", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    // The visual toast fades via opacity rather than leaving the DOM, so it
    // must be aria-hidden rather than carrying its own live-region role — see
    // the toastAnnouncement declaration in the component for the full
    // rationale for the sr-only mirror below.
    expect(findToast(wrapper)?.attributes("aria-hidden")).toBe("true");

    const announcement = findToastAnnouncement(wrapper);
    expect(announcement.attributes("role")).toBe("status");
    expect(announcement.attributes("aria-live")).toBe("polite");
    expect(announcement.classes()).toContain("sr-only");
    expect(announcement.text()).toBe("");

    wrapper.unmount();
  });

  it("keeps announcing the toast message in the live region after the visual toast auto-hides, only clearing it after the longer announcement-clear delay", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    await findRaveButton(wrapper).trigger("click");

    const announcement = findToastAnnouncement(wrapper);
    expect(announcement.text()).toBe(RAVE_ON_TOAST_MESSAGE);

    await vi.advanceTimersByTimeAsync(TOAST_VISIBLE_DURATION_MS);
    await wrapper.vm.$nextTick();

    // The visual toast has faded, but the announcement text must survive past
    // that point: aria-live="polite" queues speech until the screen reader is
    // idle, so clearing on the same short timer as the visual hide risks
    // emptying the region before a busy visitor's screen reader ever gets to
    // read the queued announcement.
    expect(findToast(wrapper)?.classes()).toContain("opacity-0");
    expect(announcement.text()).toBe(RAVE_ON_TOAST_MESSAGE);

    // Straddle the clear-delay boundary (one tick before, then the tick that
    // crosses it) rather than jumping straight to the full delay, so a
    // regression that shortens TOAST_ANNOUNCEMENT_CLEAR_DELAY_MS back toward
    // TOAST_VISIBLE_DURATION_MS fails here instead of passing vacuously.
    await vi.advanceTimersByTimeAsync(
      TOAST_ANNOUNCEMENT_CLEAR_DELAY_MS - TOAST_VISIBLE_DURATION_MS - 1,
    );
    await wrapper.vm.$nextTick();
    expect(announcement.text()).toBe(RAVE_ON_TOAST_MESSAGE);

    await vi.advanceTimersByTimeAsync(1);
    await wrapper.vm.$nextTick();

    // Cleared once the full announcement-clear delay has elapsed, so a
    // screen-reader user who navigates to this region much later never hears
    // a stale announcement.
    expect(announcement.text()).toBe("");

    wrapper.unmount();
  });

  it("announces the rave-off message through the live region when toggled off before the prior toast auto-hides", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    const raveButton = findRaveButton(wrapper);
    const announcement = findToastAnnouncement(wrapper);

    await raveButton.trigger("click");
    expect(announcement.text()).toBe(RAVE_ON_TOAST_MESSAGE);

    await raveButton.trigger("click");
    expect(announcement.text()).toBe(RAVE_OFF_TOAST_MESSAGE);

    wrapper.unmount();
  });

  it("announces a fresh toast in the live region even after a prior announcement has fully cleared", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    const raveButton = findRaveButton(wrapper);
    const announcement = findToastAnnouncement(wrapper);

    await raveButton.trigger("click");
    expect(announcement.text()).toBe(RAVE_ON_TOAST_MESSAGE);

    await vi.advanceTimersByTimeAsync(TOAST_ANNOUNCEMENT_CLEAR_DELAY_MS);
    await wrapper.vm.$nextTick();
    expect(announcement.text()).toBe("");

    await raveButton.trigger("click");
    expect(announcement.text()).toBe(RAVE_OFF_TOAST_MESSAGE);

    wrapper.unmount();
  });

  it("clears both the toast-hide and announcement-clear timers on unmount", async () => {
    mockPrefersReducedMotion(true);
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    await findRaveButton(wrapper).trigger("click");

    // Reduced motion suppresses the tagline/log intervals, so the only two
    // pending timers here are showToast()'s own toastTimer and
    // toastAnnouncementClearTimer — leaving either uncleared on unmount would
    // write to a ref after teardown once it eventually fires.
    expect(vi.getTimerCount()).toBe(2);

    wrapper.unmount();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("opens every external link rendered in this template safely in a new tab", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();
    const allLinks = wrapper.findAll("a[href]");
    const externalLinks = allLinks.filter((link) =>
      isExternalHref(link.attributes("href") ?? ""),
    );
    const internalLinks = allLinks.filter(
      (link) => !isExternalHref(link.attributes("href") ?? ""),
    );
    // Pinned to the known external links (hero CTA + sidebar profile link,
    // and the build-your-own agents repo CTA) so deleting one silently drops
    // out of coverage instead of still passing.
    expect(
      externalLinks.map((externalLink) => externalLink.attributes("href")),
    ).toEqual([GITHUB_PROFILE_URL, GITHUB_PROFILE_URL, AGENTS_REPO_URL]);
    expect(internalLinks.length).toBeGreaterThan(0);
    externalLinks.forEach((externalLink) => {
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

  it("toggles rave mode and applies its CSS-variable and toast side effects when the full Konami sequence is entered", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    await pressSequence(wrapper, KONAMI_SEQUENCE);

    expect(getPageFilter(wrapper)).toBe(RAVE_FILTER);
    expect(getRainbowDuration(wrapper)).toBe(RAVE_RAINBOW_DURATION);
    expect(getGlowDuration(wrapper)).toBe(RAVE_GLOW_DURATION);

    const toast = findToast(wrapper);
    expect(toast?.classes()).toContain("opacity-100");
    expect(toast?.text()).toBe(RAVE_ON_TOAST_MESSAGE);
    expect(findRaveButton(wrapper).attributes("aria-pressed")).toBe("true");

    wrapper.unmount();
  });

  it("completes the sequence when the b/a keys arrive uppercase", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    const uppercaseTail = [...KONAMI_SEQUENCE.slice(0, -2), "B", "A"];
    await pressSequence(wrapper, uppercaseTail);

    expect(getPageFilter(wrapper)).toBe(RAVE_FILTER);

    wrapper.unmount();
  });

  it("does not toggle rave mode on a partial Konami sequence", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    await pressSequence(wrapper, KONAMI_SEQUENCE.slice(0, -1));

    expect(getPageFilter(wrapper)).toBe(DEFAULT_FILTER);
    expect(findToast(wrapper)?.classes()).toContain("opacity-0");

    wrapper.unmount();
  });

  it("does not toggle rave mode when the sequence contains a wrong key", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    const wrongSequence = [...KONAMI_SEQUENCE.slice(0, -1), "z"];
    await pressSequence(wrapper, wrongSequence);

    expect(getPageFilter(wrapper)).toBe(DEFAULT_FILTER);
    expect(findToast(wrapper)?.classes()).toContain("opacity-0");

    wrapper.unmount();
  });

  it("resets the match position on a wrong key, requiring the full sequence again", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    await pressSequence(wrapper, [...KONAMI_SEQUENCE.slice(0, 4), "x"]);
    expect(getPageFilter(wrapper)).toBe(DEFAULT_FILTER);

    await pressSequence(wrapper, KONAMI_SEQUENCE.slice(4));
    expect(getPageFilter(wrapper)).toBe(DEFAULT_FILTER);

    await pressSequence(wrapper, KONAMI_SEQUENCE);
    expect(getPageFilter(wrapper)).toBe(RAVE_FILTER);

    wrapper.unmount();
  });

  it("restarts the match at position 1 when the wrong key matches the sequence's first key", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    // "ArrowUp", "ArrowUp", "ArrowUp" — the third press is wrong (position 2
    // expects "ArrowDown"), but since it equals KONAMI_SEQUENCE[0] the match
    // position should restart at 1, not 0.
    await pressSequence(wrapper, ["ArrowUp", "ArrowUp", "ArrowUp"]);
    expect(getPageFilter(wrapper)).toBe(DEFAULT_FILTER);

    await pressSequence(wrapper, KONAMI_SEQUENCE.slice(1));
    expect(getPageFilter(wrapper)).toBe(RAVE_FILTER);

    wrapper.unmount();
  });

  it("keeps the toast outside the filtered page root while giving it the same filter", async () => {
    const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
    await wrapper.vm.$nextTick();
    const toast = wrapper.get<HTMLElement>(".rave-toast").element;
    const raveButton = findRaveButton(wrapper);

    expect(getPageRoot(wrapper).element.contains(toast)).toBe(false);

    await raveButton.trigger("click");
    expect(toast.style.filter).toBe(RAVE_FILTER);

    await raveButton.trigger("click");
    expect(toast.style.filter).toBe(DEFAULT_FILTER);

    wrapper.unmount();
  });

  it("toggleRave applies rave CSS variables and toast, and reverts them on a second toggle", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    const colorfulButton = findRaveButton(wrapper);
    expect(colorfulButton.exists()).toBe(true);

    await colorfulButton.trigger("click");

    expect(getPageFilter(wrapper)).toBe(RAVE_FILTER);
    expect(getRainbowDuration(wrapper)).toBe(RAVE_RAINBOW_DURATION);
    expect(getGlowDuration(wrapper)).toBe(RAVE_GLOW_DURATION);
    expect(findToast(wrapper)?.text()).toBe(RAVE_ON_TOAST_MESSAGE);

    await colorfulButton.trigger("click");

    expect(getPageFilter(wrapper)).toBe(DEFAULT_FILTER);
    expect(getRainbowDuration(wrapper)).toBe(DEFAULT_RAINBOW_DURATION);
    expect(getGlowDuration(wrapper)).toBe(DEFAULT_GLOW_DURATION);
    expect(findToast(wrapper)?.text()).toBe(RAVE_OFF_TOAST_MESSAGE);

    wrapper.unmount();
  });

  it("exposes aria-pressed on the colorful button reflecting rave mode state", async () => {
    const wrapper = shallowMount(GrimicornPage);
    await wrapper.vm.$nextTick();

    const colorfulButton = findRaveButton(wrapper);
    expect(colorfulButton.attributes("aria-pressed")).toBe("false");

    await colorfulButton.trigger("click");
    expect(colorfulButton.attributes("aria-pressed")).toBe("true");

    await colorfulButton.trigger("click");
    expect(colorfulButton.attributes("aria-pressed")).toBe("false");

    wrapper.unmount();
  });

  describe("semantic heading structure", () => {
    // The section label / wordmark text that must be exposed as a real heading
    // at the given level, so a regression back to a styled <div> fails here.
    const SECTION_HEADINGS = [
      { tag: "h2", text: "what it's doing right now" },
      { tag: "h3", text: "grimicorn links --all" },
      { tag: "h2", text: "want your own agent?" },
      { tag: "h3", text: "what you'll need" },
    ];

    it("exposes exactly one h1 carrying the whole wordmark as a single readable name", async () => {
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const level1Headings = wrapper.findAll("h1");
      expect(level1Headings).toHaveLength(1);

      // Both wordmark lines live as distinct spans inside the single h1 (not
      // split across separate heading levels).
      const wordmarkLines = level1Headings[0]
        .findAll("span")
        .map((line) => line.text());
      expect(wordmarkLines).toEqual(["GRIMICORN", "AGENT"]);

      // A real separator keeps the two lines from reading as one run-together
      // token for find-in-page, copy, and assistive tech.
      expect(level1Headings[0].text().replace(/\s+/g, " ")).toBe(
        "GRIMICORN AGENT",
      );

      wrapper.unmount();
    });

    it.each(SECTION_HEADINGS)(
      "renders the $text label as a semantic $tag, not a styled div",
      async ({ tag, text }) => {
        const wrapper = shallowMount(GrimicornPage);
        await wrapper.vm.$nextTick();

        expect(() => findHeadingByText(wrapper, tag, text)).not.toThrow();

        wrapper.unmount();
      },
    );

    it.each(SECTION_HEADINGS)(
      'marks the decorative prefix aria-hidden so only "$text" forms the $tag accessible name',
      async ({ tag, text }) => {
        const wrapper = shallowMount(GrimicornPage);
        await wrapper.vm.$nextTick();

        const heading = findHeadingByText(wrapper, tag, text);
        // The ornament (e.g. "—", "~ %") must exist and be hidden — dropping
        // aria-hidden would fold it into the announced heading name.
        expect(heading.findAll('[aria-hidden="true"]').length).toBeGreaterThan(
          0,
        );
        expect(accessibleName(heading.element)).toBe(text);

        wrapper.unmount();
      },
    );

    it("emits headings in document order starting at h1 with no skipped levels", async () => {
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      // shallowMount only renders this component's own markup, so this covers
      // the headings owned by GrimicornPage — enough, since none are delegated
      // to child components.
      const headingLevels = wrapper
        .findAll("h1, h2, h3, h4, h5, h6")
        .map((heading) => Number(heading.element.tagName[1]));

      // Guard against a vacuous pass: the h1 plus every labelled section
      // heading must actually be present before the ordering walk runs.
      expect(headingLevels.length).toBeGreaterThanOrEqual(
        SECTION_HEADINGS.length + 1,
      );
      expect(headingLevels[0]).toBe(1);
      headingLevels.slice(1).forEach((level, previousIndex) => {
        expect(level).toBeLessThanOrEqual(headingLevels[previousIndex] + 1);
      });

      wrapper.unmount();
    });
  });

  describe("in-page navigation targets", () => {
    // Every in-page fragment the page advertises; each must resolve to a
    // top-level <section>. The named set (rather than a bare length check) is
    // the "pin, don't count" convention this file uses elsewhere, and the
    // obvious place to add "links" back if that panel is ever promoted to a
    // real section.
    const ADVERTISED_FRAGMENT_TARGETS = ["about", "build-your-own", "status"];

    // Pulls the fragment id out of an in-page anchor href ("/#status" or
    // "#status" -> "status"), returning null for anything that isn't a
    // same-page fragment: external URLs (matched only if they start with the
    // in-page prefixes, so "https://…#readme" is excluded) and a bare "#" with
    // no id. Deliberately not reused from isExternalHref: the prefix allowlist
    // must also exclude cross-page hrefs like "/about#status", which a scheme
    // check would wrongly admit as same-page.
    function fragmentId(href: string) {
      if (!href.startsWith("#") && !href.startsWith("/#")) {
        return null;
      }
      const id = href.slice(href.indexOf("#") + 1);
      return id.length > 0 ? id : null;
    }

    it("points every in-page nav anchor at a real top-level <section> peer", async () => {
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const fragmentIds = wrapper
        .findAll("a[href]")
        .map((link) => fragmentId(link.attributes("href") ?? ""))
        .filter((id): id is string => id !== null);

      // Pin the exact set of advertised in-page targets (deduped — the hero
      // CTA repeats "#status"), matching this file's "pin, don't count"
      // convention so dropping #about, or re-adding #links, fails here instead
      // of silently changing coverage.
      const advertisedTargets = [...new Set(fragmentIds)].sort();
      expect(advertisedTargets).toEqual(ADVERTISED_FRAGMENT_TARGETS);

      // The reconciliation invariant: each advertised fragment must resolve to
      // a <section> carrying that id AND sitting at the top level (no ancestor
      // <section>) — a genuine peer, not an h3 panel wrapped in a nested
      // <section id="links"> inside section#status. Matching by id attribute
      // (rather than a `section#${id}` selector) keeps ids that are legal HTML
      // but illegal CSS from throwing.
      const sections = wrapper.findAll("section[id]");
      advertisedTargets.forEach((id) => {
        const target = sections.find(
          (section) => section.attributes("id") === id,
        );
        expect(
          target,
          `no <section id="${id}"> for nav anchor #${id}`,
        ).toBeDefined();
        const ancestorSection =
          target?.element.parentElement?.closest("section") ?? null;
        expect(
          ancestorSection,
          `<section id="${id}"> for nav anchor #${id} is nested inside another <section>`,
        ).toBeNull();
      });

      wrapper.unmount();
    });
  });

  describe("main landmark", () => {
    it("wraps the hero and terminal content in a single focusable <main> landmark carrying the shared id", async () => {
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const mains = wrapper.findAll("main");
      expect(mains).toHaveLength(1);

      const main = mains[0];
      expect(main.attributes("id")).toBe(MAIN_CONTENT_ID);
      // tabindex="-1" lets the skip link move focus here without adding the
      // landmark to the tab order.
      expect(main.attributes("tabindex")).toBe("-1");

      // The primary content lives inside the landmark...
      expect(main.find("#about").exists()).toBe(true);
      expect(main.find("#status").exists()).toBe(true);
      expect(main.find("#build-your-own").exists()).toBe(true);

      // ...while the nav and footer stay out of it, so the landmark marks only
      // the primary content and the skip link genuinely bypasses the nav.
      const nav = wrapper.find("nav");
      const footer = wrapper.find("footer");
      expect(nav.exists()).toBe(true);
      expect(footer.exists()).toBe(true);
      expect(nav.element.closest("main")).toBeNull();
      expect(footer.element.closest("main")).toBeNull();

      wrapper.unmount();
    });
  });

  describe("privacy link", () => {
    // The privacy page is the site's only disclosure that GA4 and Sentry
    // receive visitor data, so the footer must link to it on every render.
    it("links to the privacy page from the footer", async () => {
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const privacyLink = wrapper.find(`footer a[href="${PRIVACY_PAGE_PATH}"]`);
      expect(privacyLink.exists()).toBe(true);
      expect(privacyLink.text()).toBe("privacy");

      wrapper.unmount();
    });
  });

  describe("cursor-linked parallax and prefers-reduced-motion", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("applies a cursor-linked transform to the hero and portrait images when reduced motion is not preferred", async () => {
      mockPrefersReducedMotion(false);
      const { runNextFrame } = mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      dispatchMouseMove(900, 700);
      runNextFrame();

      expect(parseTranslateXPixels(getHeroTransform(wrapper))).toBeGreaterThan(
        0,
      );
      expect(
        parseTranslateXPixels(getPortraitTransform(wrapper)),
      ).toBeGreaterThan(0);

      wrapper.unmount();
    });

    it("never starts the requestAnimationFrame loop or listens for mousemove when reduced motion is preferred at mount, and rests at the constant overzoom scale", async () => {
      mockPrefersReducedMotion(true);
      const { requestAnimationFrameSpy } = mockAnimationFrame();
      const { findRegisteredListener } = mockWindowEventListeners();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      expect(requestAnimationFrameSpy).not.toHaveBeenCalled();
      expect(findRegisteredListener("mousemove")).toBeUndefined();

      // Reduced motion at mount must land on the same rest pose as a
      // runtime stop, not on no transform at all — otherwise a visitor who
      // already prefers reduced motion (the common case) sees a different,
      // un-cropped image size than one who toggles it on mid-session.
      expect(getHeroTransform(wrapper)).toBe(HERO_REST_TRANSFORM);
      expect(getPortraitTransform(wrapper)).toBe(PORTRAIT_REST_TRANSFORM);

      wrapper.unmount();
    });

    it("stops the loop and clears any applied transform when the preference switches to reduced motion at runtime", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      const {
        runNextFrame,
        requestAnimationFrameSpy,
        cancelAnimationFrameSpy,
      } = mockAnimationFrame();
      const { findRegisteredListener, removeEventListenerSpy } =
        mockWindowEventListeners();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const registeredMouseMoveListener = findRegisteredListener("mousemove");
      expect(registeredMouseMoveListener).toBeDefined();

      dispatchMouseMove(900, 700);
      runNextFrame();
      expect(parseTranslateXPixels(getHeroTransform(wrapper))).toBeGreaterThan(
        0,
      );

      setMatches(true);
      await wrapper.vm.$nextTick();

      expect(cancelAnimationFrameSpy).toHaveBeenCalled();
      expect(removeEventListenerSpy).toHaveBeenCalledWith(
        "mousemove",
        registeredMouseMoveListener,
      );
      // Stopping lands on the constant overzoom rest pose, not on no
      // transform at all, so the image doesn't visibly change size the
      // instant reduced motion is turned on.
      expect(getHeroTransform(wrapper)).toBe(HERO_REST_TRANSFORM);
      expect(getPortraitTransform(wrapper)).toBe(PORTRAIT_REST_TRANSFORM);

      // Confirms cancelAnimationFrame actually cancelled the frame that was
      // pending, not a stale/wrong id: if it hadn't, the queued tick()
      // callback would still be sitting in the queue, re-schedule itself,
      // and clobber the rest pose the instant it's run.
      const framesRequestedAfterStop =
        requestAnimationFrameSpy.mock.calls.length;
      runNextFrame();
      expect(requestAnimationFrameSpy.mock.calls.length).toBe(
        framesRequestedAfterStop,
      );
      expect(getHeroTransform(wrapper)).toBe(HERO_REST_TRANSFORM);

      wrapper.unmount();
    });

    it("resets the eased cursor offset on stop, so resuming eases in from rest instead of snapping back to the pre-stop position", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      const { runNextFrame } = mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      // Move to a far corner and let several frames build up real eased
      // momentum, so there is something to (incorrectly) snap back to.
      dispatchMouseMove(1024, 768);
      for (let frame = 0; frame < 20; frame += 1) {
        runNextFrame();
      }
      expect(parseTranslateXPixels(getHeroTransform(wrapper))).toBeGreaterThan(
        1,
      );

      setMatches(true);
      await wrapper.vm.$nextTick();
      expect(getHeroTransform(wrapper)).toBe(HERO_REST_TRANSFORM);

      setMatches(false);
      await wrapper.vm.$nextTick();
      runNextFrame();

      // If the eased offset weren't reset alongside the transform, this
      // first frame after resuming would immediately reproduce the pre-stop
      // offset in one jump instead of easing in from zero.
      expect(getHeroTransform(wrapper)).toBe(
        "translate(0.00px,0.00px) rotate(0.00deg) scale(1.06)",
      );

      wrapper.unmount();
    });

    it("resumes the parallax loop when the preference switches away from reduced motion at runtime", async () => {
      const { setMatches } = mockPrefersReducedMotion(true);
      const { runNextFrame } = mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      setMatches(false);
      await wrapper.vm.$nextTick();

      dispatchMouseMove(900, 700);
      runNextFrame();

      expect(parseTranslateXPixels(getHeroTransform(wrapper))).toBeGreaterThan(
        0,
      );
      expect(
        parseTranslateXPixels(getPortraitTransform(wrapper)),
      ).toBeGreaterThan(0);

      wrapper.unmount();
    });

    it("never stacks a duplicate mousemove listener when a redundant change event fires while already running", async () => {
      const { setMatches } = mockPrefersReducedMotion(true);
      mockAnimationFrame();
      const { addEventListenerSpy } = mockWindowEventListeners();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      setMatches(false);
      await wrapper.vm.$nextTick();
      // Fires "not reduced" again without an intervening "reduced" event —
      // this is the only case where startParallax()'s
      // `if (parallaxActive) return;` guard is the sole thing preventing a
      // second listener (and a second concurrent rAF loop) from stacking up.
      setMatches(false);
      await wrapper.vm.$nextTick();

      const mouseMoveRegistrationsWhileRunning =
        addEventListenerSpy.mock.calls.filter(
          ([eventName]) => eventName === "mousemove",
        );
      expect(mouseMoveRegistrationsWhileRunning).toHaveLength(1);

      // The content timers share the same re-entrancy guard: the redundant
      // "not reduced" event must not overwrite tagTimer/logTimer with a second
      // pair whose ids stopContentTimers() could never clear. rAF is spied out
      // here, so exactly the two intervals (tagline + log) should be pending.
      expect(vi.getTimerCount()).toBe(2);

      // A genuine stop/resume cycle after that should still add exactly one
      // more registration, confirming the guard isn't just permanently
      // latched shut.
      setMatches(true);
      await wrapper.vm.$nextTick();
      setMatches(false);
      await wrapper.vm.$nextTick();

      const mouseMoveRegistrationsAfterCycle =
        addEventListenerSpy.mock.calls.filter(
          ([eventName]) => eventName === "mousemove",
        );
      expect(mouseMoveRegistrationsAfterCycle).toHaveLength(2);

      wrapper.unmount();
    });

    it("clears the tagline and log timers on unmount so they cannot keep mutating after teardown", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      // rAF is spied out, so the only pending fake timers are the two intervals.
      expect(vi.getTimerCount()).toBe(2);

      wrapper.unmount();

      expect(vi.getTimerCount()).toBe(0);
    });

    it("leaves no pending timers and cancels the rAF loop when unmounted with every timer path active", async () => {
      mockPrefersReducedMotion(false);
      const { requestAnimationFrameSpy, cancelAnimationFrameSpy } =
        mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      await findRaveButton(wrapper).trigger("click");

      // tagline interval + log interval + toast-hide + announcement-clear
      // (rAF is spied out, so it is not part of the fake-timer count).
      expect(vi.getTimerCount()).toBe(4);
      const pendingFrameId =
        requestAnimationFrameSpy.mock.results.at(-1)?.value;
      expect(pendingFrameId).toBeDefined();

      wrapper.unmount();

      expect(vi.getTimerCount()).toBe(0);
      expect(cancelAnimationFrameSpy).toHaveBeenCalledWith(pendingFrameId);
    });

    it("removes the exact prefers-reduced-motion change listener that was registered, on unmount", async () => {
      const { mediaQueryList } = mockPrefersReducedMotion(false);
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const [, registeredListener] =
        mediaQueryList.addEventListener.mock.calls[0];

      wrapper.unmount();

      // Asserting identity (not expect.any(Function)) catches a common leak
      // pattern: registering an inline wrapper closure and removing a
      // different function reference, which would otherwise pass this check
      // while still leaking the original listener.
      expect(mediaQueryList.removeEventListener).toHaveBeenCalledWith(
        "change",
        registeredListener,
      );
    });

    it("removes the mousemove listener and stops scheduling frames on unmount", async () => {
      mockPrefersReducedMotion(false);
      const {
        runNextFrame,
        requestAnimationFrameSpy,
        cancelAnimationFrameSpy,
      } = mockAnimationFrame();
      const { findRegisteredListener, removeEventListenerSpy } =
        mockWindowEventListeners();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const registeredMouseMoveListener = findRegisteredListener("mousemove");
      expect(registeredMouseMoveListener).toBeDefined();

      const framesRequestedBeforeUnmount =
        requestAnimationFrameSpy.mock.calls.length;

      wrapper.unmount();

      expect(removeEventListenerSpy).toHaveBeenCalledWith(
        "mousemove",
        registeredMouseMoveListener,
      );
      expect(cancelAnimationFrameSpy).toHaveBeenCalled();

      // The loop calls requestAnimationFrame again from inside its own
      // callback, so cancelling the pending frame is the only thing that
      // stops it: running whatever frame was still queued at unmount must
      // not re-schedule another one.
      runNextFrame();
      expect(requestAnimationFrameSpy.mock.calls.length).toBe(
        framesRequestedBeforeUnmount,
      );
    });

    it("mounts without throwing and does not start the parallax loop when window.matchMedia is unavailable", async () => {
      const originalMatchMedia = window.matchMedia;
      Reflect.deleteProperty(window, "matchMedia");
      const { requestAnimationFrameSpy } = mockAnimationFrame();
      const { findRegisteredListener } = mockWindowEventListeners();

      try {
        let wrapper: GrimicornWrapper | undefined;
        expect(() => {
          wrapper = shallowMount(GrimicornPage);
        }).not.toThrow();
        await wrapper?.vm.$nextTick();

        expect(requestAnimationFrameSpy).not.toHaveBeenCalled();
        expect(findRegisteredListener("mousemove")).toBeUndefined();

        // Same rest pose as every other "no cursor-linked motion" path, so
        // an environment without matchMedia doesn't render a permanently
        // different image crop than every other visitor. wrapper is always
        // defined here: shallowMount() throwing would have already failed
        // the expect(...).not.toThrow() assertion above.
        expect(getHeroTransform(wrapper as GrimicornWrapper)).toBe(
          HERO_REST_TRANSFORM,
        );
        expect(getPortraitTransform(wrapper as GrimicornWrapper)).toBe(
          PORTRAIT_REST_TRANSFORM,
        );

        // Content timers fail closed on this path too: with the preference
        // unknowable, the tagline and log stream stay frozen on their static
        // seed rather than auto-mutating without a way to know it's safe.
        const definedWrapper = wrapper as GrimicornWrapper;
        const taglineAtMount = definedWrapper
          .find(".text-fg-muted span:last-child")
          .text();
        await vi.advanceTimersByTimeAsync(
          TAGLINE_ROTATION_INTERVAL_MS * 2 + LOG_APPEND_INTERVAL_MS * 2,
        );
        await definedWrapper.vm.$nextTick();
        expect(
          definedWrapper.find(".text-fg-muted span:last-child").text(),
        ).toBe(taglineAtMount);
        expect(definedWrapper.findAll(".border-l-2 div").length).toBe(
          INITIAL_LOG_COUNT,
        );

        wrapper?.unmount();
      } finally {
        window.matchMedia = originalMatchMedia;
      }
    });

    it("resumes the tagline rotation and log stream when the preference switches away from reduced motion at runtime", async () => {
      const { setMatches } = mockPrefersReducedMotion(true);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      // Frozen while reduced motion is on.
      const frozenTagline = wrapper
        .find(".text-fg-muted span:last-child")
        .text();
      const frozenLogCount = wrapper.findAll(".border-l-2 div").length;
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS + LOG_APPEND_INTERVAL_MS,
      );
      await wrapper.vm.$nextTick();
      expect(wrapper.find(".text-fg-muted span:last-child").text()).toBe(
        frozenTagline,
      );
      expect(wrapper.findAll(".border-l-2 div").length).toBe(frozenLogCount);

      setMatches(false);
      await wrapper.vm.$nextTick();

      // Append enough to push the stream past its cap, so this also exercises
      // the .slice(-MAX_LOG_COUNT) trim rather than just "grew by some amount".
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS + LOG_APPEND_INTERVAL_MS * 5,
      );
      await wrapper.vm.$nextTick();

      expect(wrapper.find(".text-fg-muted span:last-child").text()).not.toBe(
        frozenTagline,
      );
      // 6 seeded + 5 appended, trimmed back to the cap. MAX_LOG_COUNT (8) >
      // INITIAL_LOG_COUNT (6), so this still fails if the stream never resumed.
      expect(MAX_LOG_COUNT).toBeGreaterThan(frozenLogCount);
      expect(wrapper.findAll(".border-l-2 div").length).toBe(MAX_LOG_COUNT);

      wrapper.unmount();
    });

    it("holds the first tagline and never auto-advances it when reduced motion is preferred at mount", async () => {
      mockPrefersReducedMotion(true);
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const initialTagline = wrapper
        .find(".text-fg-muted span:last-child")
        .text();
      expect(initialTagline).toBeTruthy();

      // Advance well past several rotation intervals: an unguarded timer would
      // have swapped the tagline multiple times by now.
      await vi.advanceTimersByTimeAsync(TAGLINE_ROTATION_INTERVAL_MS * 3);
      await wrapper.vm.$nextTick();

      expect(wrapper.find(".text-fg-muted span:last-child").text()).toBe(
        initialTagline,
      );

      wrapper.unmount();
    });

    it("shows the static initial log entries but never appends to the stream when reduced motion is preferred at mount", async () => {
      mockPrefersReducedMotion(true);
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      // The static seed still renders — reduced motion suppresses the mutation,
      // not the content itself.
      expect(wrapper.findAll(".border-l-2 div").length).toBe(INITIAL_LOG_COUNT);

      await vi.advanceTimersByTimeAsync(LOG_APPEND_INTERVAL_MS * 3);
      await wrapper.vm.$nextTick();

      expect(wrapper.findAll(".border-l-2 div").length).toBe(INITIAL_LOG_COUNT);

      wrapper.unmount();
    });

    it("freezes the tagline and log stream where they are when the preference switches to reduced motion at runtime", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      // While motion is allowed the content advances as normal. One rotation
      // interval both swaps the tagline once and appends one log line (6 → 7),
      // deliberately stopping below MAX_LOG_COUNT so a later append would be
      // observable as growth rather than silently trimmed at the cap — that
      // keeps the frozen-log assertion below from passing vacuously.
      const taglineBeforeStop = wrapper
        .find(".text-fg-muted span:last-child")
        .text();
      await vi.advanceTimersByTimeAsync(TAGLINE_ROTATION_INTERVAL_MS);
      await wrapper.vm.$nextTick();
      expect(wrapper.find(".text-fg-muted span:last-child").text()).not.toBe(
        taglineBeforeStop,
      );

      setMatches(true);
      await wrapper.vm.$nextTick();

      const taglineAtStop = wrapper
        .find(".text-fg-muted span:last-child")
        .text();
      const logCountAtStop = wrapper.findAll(".border-l-2 div").length;
      expect(logCountAtStop).toBeLessThan(MAX_LOG_COUNT);

      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS * 3 + LOG_APPEND_INTERVAL_MS * 3,
      );
      await wrapper.vm.$nextTick();

      expect(wrapper.find(".text-fg-muted span:last-child").text()).toBe(
        taglineAtStop,
      );
      expect(wrapper.findAll(".border-l-2 div").length).toBe(logCountAtStop);

      wrapper.unmount();
    });

    it("never starts the requestAnimationFrame loop or listens for mousemove on a coarse/no-hover pointer, even though reduced motion is not preferred", async () => {
      mockMatchMedia({ reducedMotion: false, finePointer: false });
      const { requestAnimationFrameSpy } = mockAnimationFrame();
      const { findRegisteredListener } = mockWindowEventListeners();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      expect(requestAnimationFrameSpy).not.toHaveBeenCalled();
      expect(findRegisteredListener("mousemove")).toBeUndefined();
      expect(getHeroTransform(wrapper)).toBe(HERO_REST_TRANSFORM);
      expect(getPortraitTransform(wrapper)).toBe(PORTRAIT_REST_TRANSFORM);

      wrapper.unmount();
    });

    it("starts the requestAnimationFrame loop when a fine hover-capable pointer is present and reduced motion is not preferred", async () => {
      mockMatchMedia({ reducedMotion: false, finePointer: true });
      const { requestAnimationFrameSpy } = mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      expect(requestAnimationFrameSpy).toHaveBeenCalled();

      wrapper.unmount();
    });

    it("stops the loop and clears any applied transform when the pointer capability switches to coarse/no-hover at runtime", async () => {
      const { finePointerQuery } = mockMatchMedia({
        reducedMotion: false,
        finePointer: true,
      });
      const {
        runNextFrame,
        requestAnimationFrameSpy,
        cancelAnimationFrameSpy,
      } = mockAnimationFrame();
      const { findRegisteredListener, removeEventListenerSpy } =
        mockWindowEventListeners();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const registeredMouseMoveListener = findRegisteredListener("mousemove");
      expect(registeredMouseMoveListener).toBeDefined();

      dispatchMouseMove(900, 700);
      runNextFrame();
      expect(parseTranslateXPixels(getHeroTransform(wrapper))).toBeGreaterThan(
        0,
      );

      finePointerQuery.setMatches(false);
      await wrapper.vm.$nextTick();

      expect(cancelAnimationFrameSpy).toHaveBeenCalled();
      expect(removeEventListenerSpy).toHaveBeenCalledWith(
        "mousemove",
        registeredMouseMoveListener,
      );
      expect(getHeroTransform(wrapper)).toBe(HERO_REST_TRANSFORM);
      expect(getPortraitTransform(wrapper)).toBe(PORTRAIT_REST_TRANSFORM);

      const framesRequestedAfterStop =
        requestAnimationFrameSpy.mock.calls.length;
      runNextFrame();
      expect(requestAnimationFrameSpy.mock.calls.length).toBe(
        framesRequestedAfterStop,
      );

      wrapper.unmount();
    });

    it("resumes the parallax loop when the pointer capability switches to fine at runtime, while reduced motion is not preferred", async () => {
      const { finePointerQuery } = mockMatchMedia({
        reducedMotion: false,
        finePointer: false,
      });
      const { runNextFrame, requestAnimationFrameSpy } = mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      expect(requestAnimationFrameSpy).not.toHaveBeenCalled();

      finePointerQuery.setMatches(true);
      await wrapper.vm.$nextTick();

      dispatchMouseMove(900, 700);
      runNextFrame();

      expect(parseTranslateXPixels(getHeroTransform(wrapper))).toBeGreaterThan(
        0,
      );

      wrapper.unmount();
    });

    it("never starts the loop from a fine-pointer change while reduced motion is still preferred", async () => {
      const { finePointerQuery } = mockMatchMedia({
        reducedMotion: true,
        finePointer: false,
      });
      const { requestAnimationFrameSpy } = mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      finePointerQuery.setMatches(true);
      await wrapper.vm.$nextTick();

      expect(requestAnimationFrameSpy).not.toHaveBeenCalled();

      wrapper.unmount();
    });

    it("removes the exact fine-pointer change listener that was registered, on unmount", async () => {
      const { finePointerQuery } = mockMatchMedia({
        reducedMotion: false,
        finePointer: true,
      });
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const [, registeredListener] =
        finePointerQuery.mediaQueryList.addEventListener.mock.calls[0];

      wrapper.unmount();

      expect(
        finePointerQuery.mediaQueryList.removeEventListener,
      ).toHaveBeenCalledWith("change", registeredListener);
    });
  });

  describe("tab visibility", () => {
    let hidden = false;

    function setTabHidden(nextHidden: boolean) {
      hidden = nextHidden;
      document.dispatchEvent(new Event("visibilitychange"));
    }

    beforeEach(() => {
      hidden = false;
      vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("stops the tagline and log timers while hidden and restarts them when visible", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      setTabHidden(true);
      const taglineWhenHidden = getTagline(wrapper);
      const logCountWhenHidden = getLogCount(wrapper);
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS * 3 + LOG_APPEND_INTERVAL_MS * 3,
      );
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).toBe(taglineWhenHidden);
      expect(getLogCount(wrapper)).toBe(logCountWhenHidden);

      setTabHidden(false);
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS + LOG_APPEND_INTERVAL_MS * 5,
      );
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).not.toBe(taglineWhenHidden);
      expect(getLogCount(wrapper)).toBe(MAX_LOG_COUNT);

      wrapper.unmount();
    });

    it("keeps the timers stopped after hide and show when the visitor paused", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      await findPauseButton(wrapper).trigger("click");
      const taglineAtPause = getTagline(wrapper);
      const logCountAtPause = getLogCount(wrapper);

      setTabHidden(true);
      setTabHidden(false);
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS * 3 + LOG_APPEND_INTERVAL_MS * 3,
      );
      await wrapper.vm.$nextTick();

      expect(getTagline(wrapper)).toBe(taglineAtPause);
      expect(getLogCount(wrapper)).toBe(logCountAtPause);

      wrapper.unmount();
    });

    it("keeps the timers stopped after hide and show under reduced motion", async () => {
      mockPrefersReducedMotion(true);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const taglineAtMount = getTagline(wrapper);
      const logCountAtMount = getLogCount(wrapper);

      setTabHidden(true);
      setTabHidden(false);
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS * 3 + LOG_APPEND_INTERVAL_MS * 3,
      );
      await wrapper.vm.$nextTick();

      expect(getTagline(wrapper)).toBe(taglineAtMount);
      expect(getLogCount(wrapper)).toBe(logCountAtMount);
      expect(vi.getTimerCount()).toBe(0);

      wrapper.unmount();
    });

    it("never starts the timers when the page mounts in a hidden tab, then starts them when shown", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      hidden = true;
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const taglineAtMount = getTagline(wrapper);
      const logCountAtMount = getLogCount(wrapper);
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS * 3 + LOG_APPEND_INTERVAL_MS * 3,
      );
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).toBe(taglineAtMount);
      expect(getLogCount(wrapper)).toBe(logCountAtMount);

      setTabHidden(false);
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS + LOG_APPEND_INTERVAL_MS * 5,
      );
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).not.toBe(taglineAtMount);
      expect(getLogCount(wrapper)).toBeGreaterThan(logCountAtMount);

      wrapper.unmount();
    });

    it("keeps the timers stopped when reduced motion turns off while hidden", async () => {
      const { setMatches } = mockPrefersReducedMotion(true);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      setTabHidden(true);
      setMatches(false);
      await wrapper.vm.$nextTick();

      const taglineWhenHidden = getTagline(wrapper);
      await vi.advanceTimersByTimeAsync(TAGLINE_ROTATION_INTERVAL_MS * 3);
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).toBe(taglineWhenHidden);
      expect(vi.getTimerCount()).toBe(0);

      setTabHidden(false);
      await vi.advanceTimersByTimeAsync(TAGLINE_ROTATION_INTERVAL_MS);
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).not.toBe(taglineWhenHidden);

      wrapper.unmount();
    });

    it("keeps the timers stopped when the visitor resumes while hidden", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const pauseButton = findPauseButton(wrapper);
      await pauseButton.trigger("click");
      setTabHidden(true);
      await pauseButton.trigger("click");

      const taglineWhenHidden = getTagline(wrapper);
      await vi.advanceTimersByTimeAsync(TAGLINE_ROTATION_INTERVAL_MS * 3);
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).toBe(taglineWhenHidden);

      setTabHidden(false);
      await vi.advanceTimersByTimeAsync(TAGLINE_ROTATION_INTERVAL_MS);
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).not.toBe(taglineWhenHidden);

      wrapper.unmount();
    });

    it("does not stack timers on a visibilitychange while already visible", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const timersBefore = vi.getTimerCount();
      setTabHidden(false);
      setTabHidden(false);

      expect(vi.getTimerCount()).toBe(timersBefore);

      wrapper.unmount();
    });

    it("keeps the pause control and its label while hidden", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      setTabHidden(true);
      await wrapper.vm.$nextTick();

      const pauseButton = findPauseButton(wrapper);
      expect(pauseButton.exists()).toBe(true);
      expect(pauseButton.text()).toBe("pause animations");
      expect(pauseButton.attributes("aria-pressed")).toBe("false");

      wrapper.unmount();
    });

    it("removes the exact visibilitychange listener that was registered, on unmount", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const addSpy = vi.spyOn(document, "addEventListener");
      const removeSpy = vi.spyOn(document, "removeEventListener");
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const registered = addSpy.mock.calls.find(
        ([eventName]) => eventName === "visibilitychange",
      );
      expect(registered).toBeDefined();

      wrapper.unmount();

      expect(removeSpy).toHaveBeenCalledWith(
        "visibilitychange",
        registered![1],
      );
    });
  });

  describe("visitor-facing pause control (WCAG 2.2.2)", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("renders a pause toggle whose aria-pressed reflects the paused state", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const pauseButton = findPauseButton(wrapper);
      expect(pauseButton.exists()).toBe(true);
      // A stable label carries the affordance; aria-pressed alone carries the
      // on/off state (mirroring the rave toggle), so the two never contradict.
      expect(pauseButton.text()).toBe("pause animations");
      expect(pauseButton.attributes("aria-pressed")).toBe("false");

      await pauseButton.trigger("click");
      expect(pauseButton.attributes("aria-pressed")).toBe("true");
      expect(pauseButton.text()).toBe("pause animations");

      await pauseButton.trigger("click");
      expect(pauseButton.attributes("aria-pressed")).toBe("false");

      wrapper.unmount();
    });

    it("marks the page root as paused only while the control is pressed", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();
      expect(getPageRoot(wrapper).classes()).not.toContain("gx-paused");

      await findPauseButton(wrapper).trigger("click");
      expect(getPageRoot(wrapper).classes()).toContain("gx-paused");

      await findPauseButton(wrapper).trigger("click");
      expect(getPageRoot(wrapper).classes()).not.toContain("gx-paused");

      wrapper.unmount();
    });

    it("stops the parallax loop while paused, even if the pointer turns fine", async () => {
      const { finePointerQuery } = mockMatchMedia();
      const { requestAnimationFrameSpy, cancelAnimationFrameSpy } =
        mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      await findPauseButton(wrapper).trigger("click");
      expect(cancelAnimationFrameSpy).toHaveBeenCalled();
      requestAnimationFrameSpy.mockClear();

      finePointerQuery.setMatches(false);
      finePointerQuery.setMatches(true);
      expect(requestAnimationFrameSpy).not.toHaveBeenCalled();

      await findPauseButton(wrapper).trigger("click");
      expect(requestAnimationFrameSpy).toHaveBeenCalled();

      wrapper.unmount();
    });

    it("freezes the tagline rotation and log stream when paused via the control", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      // Advance one interval below the cap first so a later append would show
      // as growth, not be silently trimmed — keeps the frozen assertion honest.
      await vi.advanceTimersByTimeAsync(LOG_APPEND_INTERVAL_MS);
      await wrapper.vm.$nextTick();

      await findPauseButton(wrapper).trigger("click");

      const taglineAtPause = getTagline(wrapper);
      // Pinned to the exact expected count (6 seeded + 1 appended), not a
      // range: a bare `< MAX_LOG_COUNT` would be satisfied by a 0 from a
      // selector that stopped matching, letting the freeze assertion below pass
      // vacuously against a component rendering no log at all.
      const logCountAtPause = getLogCount(wrapper);
      expect(logCountAtPause).toBe(INITIAL_LOG_COUNT + 1);

      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS * 3 + LOG_APPEND_INTERVAL_MS * 3,
      );
      await wrapper.vm.$nextTick();

      expect(getTagline(wrapper)).toBe(taglineAtPause);
      expect(getLogCount(wrapper)).toBe(logCountAtPause);

      wrapper.unmount();
    });

    it("resumes the tagline rotation and log stream when unpaused via the control", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const pauseButton = findPauseButton(wrapper);
      await pauseButton.trigger("click");

      const taglineWhilePaused = getTagline(wrapper);
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS + LOG_APPEND_INTERVAL_MS,
      );
      await wrapper.vm.$nextTick();
      expect(getTagline(wrapper)).toBe(taglineWhilePaused);

      await pauseButton.trigger("click");
      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS + LOG_APPEND_INTERVAL_MS * 5,
      );
      await wrapper.vm.$nextTick();

      expect(getTagline(wrapper)).not.toBe(taglineWhilePaused);
      expect(getLogCount(wrapper)).toBe(MAX_LOG_COUNT);

      wrapper.unmount();
    });

    it("does not render the pause control while the OS prefers reduced motion, since nothing is moving to pause", async () => {
      mockPrefersReducedMotion(true);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      // WCAG 2.2.2 needs a pause mechanism only for content that actually
      // auto-updates; reduced motion already froze it, so the control is absent
      // rather than advertising a paused state that doesn't correspond to
      // anything on the page.
      expect(findPauseButton(wrapper).exists()).toBe(false);

      wrapper.unmount();
    });

    it("appears when the OS reduced-motion preference switches off, and hides again when it switches back on", async () => {
      const { setMatches } = mockPrefersReducedMotion(true);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(false);

      setMatches(false);
      await wrapper.vm.$nextTick();
      expect(findPauseButton(wrapper).exists()).toBe(true);

      setMatches(true);
      await wrapper.vm.$nextTick();
      expect(findPauseButton(wrapper).exists()).toBe(false);

      wrapper.unmount();
    });

    it("hides the now-inert control on the next toggle if the preference drifted to reduced motion without a change event", async () => {
      const { mediaQueryList } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(true);

      // The OS flips to reduced motion but the change listener never fires
      // (e.g. addEventListener failed to attach, which onMounted anticipates).
      // Without a shared reconcile step the control would be stranded — visible
      // over a stream it can no longer move.
      mediaQueryList.matches = true;

      await findPauseButton(wrapper).trigger("click");
      await wrapper.vm.$nextTick();

      // The toggle re-reads the live preference through the same reconcile path
      // the listener uses, so the control self-corrects and hides.
      expect(findPauseButton(wrapper).exists()).toBe(false);

      wrapper.unmount();
    });

    it("does not render the pause control, nor start the stream, when window.matchMedia is unavailable", async () => {
      const originalMatchMedia = window.matchMedia;
      Reflect.deleteProperty(window, "matchMedia");
      mockAnimationFrame();

      try {
        const wrapper = shallowMount(GrimicornPage);
        await wrapper.vm.$nextTick();

        // The preference is unknowable, so the component fails closed: no
        // moving content, therefore no pause control to (mis)report state.
        expect(findPauseButton(wrapper).exists()).toBe(false);

        const frozenTagline = getTagline(wrapper);
        const frozenLogCount = getLogCount(wrapper);
        // Pinned to the seeded count so a selector miss (which would return 0)
        // can't make the freeze assertion pass against an empty log.
        expect(frozenLogCount).toBe(INITIAL_LOG_COUNT);
        await vi.advanceTimersByTimeAsync(
          TAGLINE_ROTATION_INTERVAL_MS * 2 + LOG_APPEND_INTERVAL_MS * 2,
        );
        await wrapper.vm.$nextTick();

        expect(getTagline(wrapper)).toBe(frozenTagline);
        expect(getLogCount(wrapper)).toBe(frozenLogCount);

        wrapper.unmount();
      } finally {
        window.matchMedia = originalMatchMedia;
      }
    });

    it("keeps a visitor's pause when the OS reduced-motion preference flips off", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      await findPauseButton(wrapper).trigger("click");
      const taglineAtPause = getTagline(wrapper);
      const logCountAtPause = getLogCount(wrapper);
      expect(logCountAtPause).toBe(INITIAL_LOG_COUNT);

      // A reduced-motion change event that resolves to "not reduced" must not
      // resurrect the stream the visitor explicitly paused.
      setMatches(true);
      await wrapper.vm.$nextTick();
      setMatches(false);
      await wrapper.vm.$nextTick();

      await vi.advanceTimersByTimeAsync(
        TAGLINE_ROTATION_INTERVAL_MS * 2 + LOG_APPEND_INTERVAL_MS * 2,
      );
      await wrapper.vm.$nextTick();

      expect(getTagline(wrapper)).toBe(taglineAtPause);
      expect(getLogCount(wrapper)).toBe(logCountAtPause);

      wrapper.unmount();
    });

    // Focus management when the v-if control is hidden mid-keyboard-nav. These
    // mount with attachTo so the elements are connected to the document and
    // document.activeElement / focus() behave like the browser.
    it("moves focus to the window-chrome title when an OS reduced-motion flip hides the focused control", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
      await wrapper.vm.$nextTick();

      const pauseButton = findPauseButton(wrapper);
      (pauseButton.element as HTMLButtonElement).focus();
      expect(document.activeElement).toBe(pauseButton.element);

      // The OS switches to reduced motion: the stream freezes, so the control
      // has nothing to pause and unmounts via v-if. Without focus management
      // the focus it held would fall to <body>.
      setMatches(true);
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(false);
      expect(document.activeElement).toBe(getWindowChromeTitle(wrapper));

      wrapper.unmount();
    });

    it("moves focus to the window-chrome title when the drift-toggle path hides the focused control", async () => {
      const { mediaQueryList } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
      await wrapper.vm.$nextTick();

      const pauseButton = findPauseButton(wrapper);
      (pauseButton.element as HTMLButtonElement).focus();
      expect(document.activeElement).toBe(pauseButton.element);

      // The preference drifts to reduced motion without firing a change event;
      // the next toggle re-reads it and hides the now-inert control.
      mediaQueryList.matches = true;
      await pauseButton.trigger("click");
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(false);
      expect(document.activeElement).toBe(getWindowChromeTitle(wrapper));

      wrapper.unmount();
    });

    it("clears the announcement when the control returns", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
      await wrapper.vm.$nextTick();

      (findPauseButton(wrapper).element as HTMLButtonElement).focus();
      setMatches(true);
      await wrapper.vm.$nextTick();
      setMatches(false);
      await wrapper.vm.$nextTick();

      expect(findFocusAnnouncement(wrapper).text()).toBe("");

      wrapper.unmount();
    });

    it("does not move focus when the control is hidden while some other element holds focus", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
      await wrapper.vm.$nextTick();

      // Focus lives on an unrelated control (the rave toggle), not the pause
      // control, so hiding the pause control must leave focus untouched.
      const raveButton = findRaveButton(wrapper);
      (raveButton.element as HTMLButtonElement).focus();
      expect(document.activeElement).toBe(raveButton.element);

      setMatches(true);
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(false);
      expect(document.activeElement).toBe(raveButton.element);

      wrapper.unmount();
    });

    it("does not move focus when the control is hidden while nothing holds focus", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
      await wrapper.vm.$nextTick();

      // The common mouse-only visitor: nothing is focused, so activeElement is
      // <body>. Hiding the control must not commandeer focus to the title.
      expect(findPauseButton(wrapper).exists()).toBe(true);
      expect(document.activeElement).toBe(document.body);

      setMatches(true);
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(false);
      expect(document.activeElement).toBe(document.body);

      wrapper.unmount();
    });

    it("does not touch focus when the control reappears as reduced motion switches off", async () => {
      const { setMatches } = mockPrefersReducedMotion(true);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
      await wrapper.vm.$nextTick();

      // The control is absent under reduced motion; focus sits on the rave
      // toggle. When motion switches on and the control reappears, focus must
      // stay put — the focus move is only for the hide direction.
      expect(findPauseButton(wrapper).exists()).toBe(false);
      const raveButton = findRaveButton(wrapper);
      (raveButton.element as HTMLButtonElement).focus();
      expect(document.activeElement).toBe(raveButton.element);

      setMatches(false);
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(true);
      expect(document.activeElement).toBe(raveButton.element);

      wrapper.unmount();
    });

    it("exposes a visually-hidden polite status region that starts empty", async () => {
      mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage);
      await wrapper.vm.$nextTick();

      const announcement = findFocusAnnouncement(wrapper);
      expect(announcement.exists()).toBe(true);
      // role="status" + aria-live="polite" is the live-region contract screen
      // readers rely on; sr-only keeps it out of the visual layout.
      expect(announcement.attributes("role")).toBe("status");
      expect(announcement.attributes("aria-live")).toBe("polite");
      expect(announcement.classes()).toContain("sr-only");
      // Empty until focus actually jumps, so nothing is announced on load.
      expect(announcement.text()).toBe("");

      wrapper.unmount();
    });

    it("announces why focus moved when an OS reduced-motion flip removes the focused control", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
      await wrapper.vm.$nextTick();

      const pauseButton = findPauseButton(wrapper);
      (pauseButton.element as HTMLButtonElement).focus();
      expect(findFocusAnnouncement(wrapper).text()).toBe("");

      setMatches(true);
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(false);
      expect(document.activeElement).toBe(getWindowChromeTitle(wrapper));
      expect(findFocusAnnouncement(wrapper).text()).toBe(
        PAUSE_CONTROL_REMOVED_ANNOUNCEMENT,
      );

      wrapper.unmount();
    });

    it("does not announce a focus move when the control is removed while another element holds focus", async () => {
      const { setMatches } = mockPrefersReducedMotion(false);
      mockAnimationFrame();
      const wrapper = shallowMount(GrimicornPage, { attachTo: document.body });
      await wrapper.vm.$nextTick();

      // Focus sits on an unrelated control, so removing the pause control moves
      // no focus and there is nothing to explain.
      const raveButton = findRaveButton(wrapper);
      (raveButton.element as HTMLButtonElement).focus();

      setMatches(true);
      await wrapper.vm.$nextTick();

      expect(findPauseButton(wrapper).exists()).toBe(false);
      expect(findFocusAnnouncement(wrapper).text()).toBe("");

      wrapper.unmount();
    });
  });

  describe("footer copyright year", () => {
    const BUILD_TIME = new Date(2026, 11, 31, 12);
    const NEW_YEAR_TIME = new Date(2027, 0, 1, 12);

    const LATE_BUILD_YEAR_TIME = new Date(2026, 11, 31, 23);
    let hydratedApp: App | undefined;

    afterEach(() => {
      hydratedApp?.unmount();
      hydratedApp = undefined;
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    // Prerenders at build time, then hydrates that HTML at visit time.
    async function hydrateBuildFromVisit(visitTime: Date) {
      vi.stubEnv("VITE_BUILD_YEAR", "2026");
      vi.setSystemTime(BUILD_TIME);
      const prerenderedHtml = await renderToString(createSSRApp(GrimicornPage));
      expect(prerenderedHtml).toContain("© 2026");

      vi.setSystemTime(visitTime);
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const container = document.createElement("div");
      container.innerHTML = prerenderedHtml;
      const app = createSSRApp(GrimicornPage);
      app.mount(container);
      hydratedApp = app;
      await nextTick();
      return { container, warnSpy };
    }

    function footerText(container: HTMLElement): string {
      return container.querySelector("footer")?.textContent ?? "";
    }

    function hydrationWarnings(warnSpy: { mock: { calls: unknown[][] } }) {
      return warnSpy.mock.calls.filter((call) =>
        String(call[0]).includes("Hydration"),
      );
    }

    it("hydrates the build-year HTML without a mismatch, then shows the new year", async () => {
      const { container, warnSpy } = await hydrateBuildFromVisit(NEW_YEAR_TIME);

      expect(hydrationWarnings(warnSpy)).toEqual([]);
      expect(footerText(container)).toContain("2027");
      expect(footerText(container)).not.toContain("2026");
    });

    it("keeps the same year when the visit is in the build year", async () => {
      const { container, warnSpy } =
        await hydrateBuildFromVisit(LATE_BUILD_YEAR_TIME);

      expect(hydrationWarnings(warnSpy)).toEqual([]);
      expect(footerText(container)).toContain("2026");
    });
  });
});
