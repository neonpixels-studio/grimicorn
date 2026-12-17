import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { App } from "vue";

const init = vi.hoisted(() => vi.fn());

vi.mock("@sentry/vue", () => ({ init }));

import {
  DENIED_URLS,
  IGNORED_ERRORS,
  MAX_SCRUB_LENGTH,
  scrubEvent,
} from "@neon-pixels/sentry";
import { initErrorReporting } from "@theme/error-reporting";

const DSN = "https://publicKey@o123.ingest.us.sentry.io/456";

type InitOptions = {
  app: App;
  dsn: string;
  environment: string;
  integrations: (_defaults: Array<{ name: string }>) => Array<{
    name: string;
  }>;
  dataCollection: { userInfo: boolean; cookies: boolean };
  allowUrls: RegExp[];
  denyUrls: RegExp[];
  ignoreErrors: RegExp[];
  beforeSend: unknown;
  maxValueLength: number;
  tracesSampleRate?: number;
};

function initOptions() {
  const app = {} as App;
  initErrorReporting(app, DSN);
  expect(init).toHaveBeenCalledOnce();
  return { app, options: init.mock.calls[0][0] as InitOptions };
}

const matchesAny = (rules: RegExp[], value: string) =>
  rules.some((rule) => rule.test(value));

const LIVE_SITE_ORIGIN = "https://grimicorn.dev/";

beforeEach(() => {
  init.mockReset();
  vi.stubGlobal("location", new URL(LIVE_SITE_ORIGIN));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("initErrorReporting", () => {
  it("initializes Sentry for the given app and DSN in the production environment", () => {
    const { app, options } = initOptions();
    expect(options.app).toBe(app);
    expect(options.dsn).toBe(DSN);
    expect(options.environment).toBe("production");
  });

  it("drops release-health session tracking and keeps every other default", () => {
    const { options } = initOptions();
    const defaults = [
      { name: "InboundFilters" },
      { name: "BrowserSession" },
      { name: "GlobalHandlers" },
    ];
    expect(options.integrations(defaults).map(({ name }) => name)).toEqual([
      "InboundFilters",
      "GlobalHandlers",
    ]);
  });

  it("collects no user info (so no inferred IP) and no cookies", () => {
    const { options } = initOptions();
    expect(options.dataCollection).toEqual({ userInfo: false, cookies: false });
  });

  it("enables no performance tracing", () => {
    const { options } = initOptions();
    expect(options.tracesSampleRate).toBeUndefined();
  });

  it("allows only first-party script URLs when served from the live site", () => {
    const { allowUrls } = initOptions().options;
    const isAllowed = (url: string) => matchesAny(allowUrls, url);
    expect(isAllowed("https://grimicorn.dev/assets/app.abc.js")).toBe(true);
    expect(isAllowed("https://www.grimicorn.dev/assets/app.js")).toBe(true);
    expect(isAllowed("https://grimicorn.dev")).toBe(true);
    expect(isAllowed("http://localhost:4173/assets/app.js")).toBe(false);
    expect(isAllowed("http://127.0.0.1:4319/assets/app.js")).toBe(false);
    expect(isAllowed("https://grimicorn.devx/app.js")).toBe(false);
    expect(isAllowed("https://grimicorn.dev@evil.com/app.js")).toBe(false);
    expect(isAllowed("https://grimicorn.dev:8080.evil.com/app.js")).toBe(false);
    expect(isAllowed("https://grimicorn.dev.evil.com/app.js")).toBe(false);
    expect(isAllowed("chrome-extension://abc/content.js")).toBe(false);
    expect(isAllowed("https://cdn.example.com/inject.js")).toBe(false);
  });

  it.each([
    "http://localhost.evil.com/",
    "http://127.0.0.1.nip.io/",
    "https://evil.com/localhost",
  ])("does not allow loopback script URLs when served from %s", (origin) => {
    vi.stubGlobal("location", new URL(origin));
    const { allowUrls } = initOptions().options;
    expect(matchesAny(allowUrls, "http://localhost:4173/assets/app.js")).toBe(
      false,
    );
    expect(matchesAny(allowUrls, "http://127.0.0.1:4319/assets/app.js")).toBe(
      false,
    );
  });

  it("allows only first-party URLs when there is no location", () => {
    vi.stubGlobal("location", undefined);
    const { allowUrls } = initOptions().options;
    expect(matchesAny(allowUrls, "http://localhost:4173/app.js")).toBe(false);
    expect(matchesAny(allowUrls, "https://grimicorn.dev/app.js")).toBe(true);
  });

  it.each(["http://localhost:4173", "http://127.0.0.1:4319"])(
    "also allows loopback script URLs on any port when served from %s",
    (origin) => {
      vi.stubGlobal("location", new URL(origin));
      const { allowUrls } = initOptions().options;
      const isAllowed = (url: string) => matchesAny(allowUrls, url);
      expect(isAllowed("http://localhost:4173/assets/app.js")).toBe(true);
      expect(isAllowed("http://127.0.0.1:4319/assets/app.js")).toBe(true);
      expect(isAllowed("https://grimicorn.dev/assets/app.js")).toBe(true);
      expect(isAllowed("https://cdn.example.com/inject.js")).toBe(false);
      expect(isAllowed("http://localhost.evil.com/app.js")).toBe(false);
    },
  );

  it("passes the shared filter lists and scrubber to Sentry", () => {
    const { options } = initOptions();
    expect(options.denyUrls).toEqual([...DENIED_URLS]);
    expect(options.ignoreErrors).toEqual([...IGNORED_ERRORS]);
    expect(options.beforeSend).toBe(scrubEvent);
  });

  it("raises the value length cap so the scrubber sees whole values", () => {
    expect(initOptions().options.maxValueLength).toBe(MAX_SCRUB_LENGTH);
  });
});
