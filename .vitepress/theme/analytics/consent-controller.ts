import { ref } from "vue";
import {
  consentStorageKey,
  createBrowserStorage,
  createConsent,
  disableGoogleAnalytics,
  loadGoogleAnalytics,
  type Consent,
} from "@neon-pixels/consent";

export const CONSENT_APP_NAME = "grimicorn";
const CONSENT_STORAGE_KEY = consentStorageKey(CONSENT_APP_NAME);

// Empty on every build except the production deploy (see config.ts), which
// leaves analytics, the banner, and the footer link out entirely.
const MEASUREMENT_ID: string = import.meta.env.VITE_GA_MEASUREMENT_ID ?? "";

// Both start false so the server render and first client render match; they are
// set once, after mount.
export const analyticsAvailable = ref(false);
export const bannerOpen = ref(false);
// Bumped each time a visitor asks to change their choice, so the banner takes
// focus even when it is already open.
export const reopenRequests = ref(0);
// Live binding: read through the module namespace, never copied.
export let reopenTrigger: Element | null = null;

// Created on the client only, because it reads browser globals.
let consent: Consent | null = null;
// True once this tab has loaded the tag.
let analyticsLoaded = false;
// True once the visitor asks to change their choice; that banner waits for an
// answer in this tab.
let bannerReopened = false;

function createBrowserConsent() {
  return createConsent({
    app: CONSENT_APP_NAME,
    services: MEASUREMENT_ID
      ? { analytics: { measurementId: MEASUREMENT_ID } }
      : {},
    storage: createBrowserStorage(() => window.localStorage),
    navigator,
    window,
  });
}

function startGoogleAnalytics() {
  loadGoogleAnalytics(MEASUREMENT_ID, { document, window });
  analyticsLoaded = true;
}

function stopGoogleAnalytics() {
  disableGoogleAnalytics(window, MEASUREMENT_ID);
  // For a recorded denial or a privacy signal: cookies may have been written
  // again before this tab stopped. A missing choice keeps them, because it can
  // be the first half of another tab saving a new grant.
  if (consent?.status !== "unset") {
    consent?.clearCookies();
  }
}

function hideConsentUi() {
  analyticsAvailable.value = false;
  bannerOpen.value = false;
}

// The first-visit prompt is answered once any tab records a choice. A missing
// choice closes nothing: it can be another tab part way through saving one.
function closeAnsweredPrompt() {
  const choiceRecorded =
    consent?.status === "granted" || consent?.status === "denied";
  if (bannerReopened || !choiceRecorded) {
    return;
  }
  bannerOpen.value = false;
}

// Brings this tab in line with a choice made elsewhere. A grant never loads the
// tag here; it only resumes one already loaded, because another tab saves a
// choice by removing the old one first, which would otherwise leave this tab
// stopped.
function applyStoredChoice() {
  closeAnsweredPrompt();
  if (consent?.status !== "granted") {
    stopGoogleAnalytics();
    return;
  }
  if (analyticsLoaded) {
    startGoogleAnalytics();
  }
}

// The "storage" event reports changes made by other tabs only. A null key means
// storage was cleared.
function followChoiceFromOtherTab(event: StorageEvent) {
  if (event.key !== null && event.key !== CONSENT_STORAGE_KEY) {
    return;
  }
  applyStoredChoice();
}

// A page restored from the back/forward cache got no "storage" events meanwhile.
function recheckChoiceOnRestore(event: PageTransitionEvent) {
  if (!event.persisted) {
    return;
  }
  applyStoredChoice();
}

// Called once from the root layout's onMounted.
export function initAnalyticsConsent() {
  consent = createBrowserConsent();
  if (consent.status === "signal") {
    consent.clearCookies();
    return;
  }
  analyticsAvailable.value = Boolean(MEASUREMENT_ID);
  if (!analyticsAvailable.value) {
    return;
  }
  window.addEventListener("storage", followChoiceFromOtherTab);
  window.addEventListener("pageshow", recheckChoiceOnRestore);
  if (consent.status === "granted") {
    startGoogleAnalytics();
  } else {
    // A declined, expired, or malformed choice: a cookie another tab wrote after
    // the withdrawal must not linger.
    consent.clearCookies();
  }
  bannerOpen.value = consent.shouldPrompt;
}

export function acceptAnalytics() {
  if (!consent || !analyticsAvailable.value) {
    return;
  }
  // A privacy signal can appear after the page loaded; grant() then stores
  // nothing.
  if (consent.grant() === "signal") {
    hideConsentUi();
    return;
  }
  startGoogleAnalytics();
  bannerOpen.value = false;
}

export function declineAnalytics() {
  if (!consent) {
    return;
  }
  consent.deny();
  // deny() only expires cookies after a known grant; the privacy page promises
  // that declining always removes them.
  consent.clearCookies();
  bannerOpen.value = false;
}

// `trigger` is the control that was used; focus returns to it once the banner
// closes. Passed explicitly because Safari does not focus buttons on click.
export function reopenAnalyticsChoice(trigger: Element | null) {
  reopenTrigger = trigger;
  bannerReopened = true;
  bannerOpen.value = true;
  reopenRequests.value += 1;
}

export function clearReopenTrigger() {
  reopenTrigger = null;
}
