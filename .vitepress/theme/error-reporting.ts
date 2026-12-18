import {
  DENIED_URLS,
  IGNORED_ERRORS,
  MAX_SCRUB_LENGTH,
  allowUrlsFor,
  scrubEvent,
} from "@neon-pixels/sentry";
import { init, type getDefaultIntegrations } from "@sentry/vue";
import type { App } from "vue";

// v11 no longer re-exports the Integration type from @sentry/vue.
type Integration = ReturnType<typeof getDefaultIntegrations>[number];

// Browser half of Sentry error reporting, loaded only by builds that carry a
// DSN (see enhanceApp in ./index.ts). The DSN lives only in .env.production, so
// every event this sends is from the live site.
const SENTRY_ENVIRONMENT = "production";
// Release-health sessions: one request to Sentry on every page load, error or
// not. Dropped so a visitor who hits no error sends Sentry nothing.
const SESSION_INTEGRATION_NAME = "BrowserSession";

const FIRST_PARTY_ORIGINS = [
  "https://grimicorn.dev",
  "https://www.grimicorn.dev",
];
// allowUrlsFor takes exact origins only; local previews of a production build
// run on arbitrary ports.
const LOOPBACK_URL = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/;

// Loopback scripts are first-party only when the page itself is a local
// preview. On the live site a script from a visitor's own localhost (a local
// proxy or injector) is not ours.
function isServedFromLoopback() {
  const origin = globalThis.location?.origin;
  if (!origin) {
    return false;
  }
  return LOOPBACK_URL.test(origin);
}

function allowedUrls() {
  const firstParty = allowUrlsFor(FIRST_PARTY_ORIGINS);
  if (!isServedFromLoopback()) {
    return firstParty;
  }
  return [...firstParty, LOOPBACK_URL];
}

function withoutSessionTracking(integrations: Integration[]) {
  return integrations.filter(
    (integration) => integration.name !== SESSION_INTEGRATION_NAME,
  );
}

export function initErrorReporting(app: App, dsn: string) {
  init({
    app,
    dsn,
    environment: SENTRY_ENVIRONMENT,
    // Errors only: no tracing, session replay or session tracking.
    integrations: withoutSessionTracking,
    // Raised so beforeSend sees whole values and never a secret cut in half.
    maxValueLength: MAX_SCRUB_LENGTH,
    // Only script URLs from the live site (and, on a local preview, loopback)
    // count as first-party; extension and injected-script errors come from
    // other origins.
    allowUrls: allowedUrls(),
    denyUrls: [...DENIED_URLS],
    ignoreErrors: [...IGNORED_ERRORS],
    beforeSend: scrubEvent,
    // v11 defaults collect user info (Sentry infers the visitor's IP from it)
    // and cookies (GA's _ga ids on production), so both are turned off.
    dataCollection: { userInfo: false, cookies: false },
  });
}
