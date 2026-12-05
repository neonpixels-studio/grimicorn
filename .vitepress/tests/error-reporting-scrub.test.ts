import { afterEach, describe, it, expect, vi } from "vitest";
import { createApp } from "vue";

type SentryModule = typeof import("@sentry/vue");

const sentTransportPayloads: string[] = [];

// Network stub: nothing leaves the test; every envelope is recorded instead.
const stubTransport = () => ({
  send: async (envelope: unknown) => {
    sentTransportPayloads.push(JSON.stringify(envelope));
    return {};
  },
  flush: async () => true,
});

vi.mock("@sentry/vue", async (importOriginal) => {
  const original = await importOriginal<SentryModule>();
  return {
    ...original,
    init: (options: Parameters<SentryModule["init"]>[0]) =>
      original.init({ ...options, transport: stubTransport }),
  };
});

import {
  captureException,
  close,
  flush,
  getClient,
  getDefaultIntegrations,
} from "@sentry/vue";
import { initErrorReporting } from "@theme/error-reporting";

const DSN = "https://publicKey@o123.ingest.us.sentry.io/456";
// Assembled at runtime so secret scanners do not flag the test file.
const SECRET = ["sk", "live", "abcdefghijklmnopqrstuvwx"].join("_");

afterEach(async () => {
  await close();
  sentTransportPayloads.length = 0;
});

describe("initErrorReporting event scrubbing", () => {
  it("scrubs a secret from an event before it reaches the transport", async () => {
    initErrorReporting(createApp({}), DSN);
    const error = new Error(`checkout failed with key ${SECRET}`);
    // A first-party frame, so the event passes allowUrls like a real one.
    error.stack = `Error: ${error.message}\n    at checkout (https://grimicorn.dev/assets/app.abc.js:1:1)`;
    captureException(error);
    await flush(2000);
    const payload = sentTransportPayloads.join("");
    expect(payload).toContain("checkout failed with key");
    expect(payload).not.toContain(SECRET);
  });

  it("runs the real SDK without the session tracking integration", () => {
    const defaultNames = getDefaultIntegrations({}).map(
      (integration) => integration.name,
    );
    expect(defaultNames).toContain("BrowserSession");
    initErrorReporting(createApp({}), DSN);
    expect(getClient()?.getIntegrationByName("BrowserSession")).toBeUndefined();
  });

  it("scrubs a secret that straddles Sentry's default value length cap", async () => {
    const error = new Error(`${"x".repeat(240)} key ${SECRET}`);
    error.stack = `Error: ${error.message}\n    at checkout (https://grimicorn.dev/assets/app.abc.js:1:1)`;
    initErrorReporting(createApp({}), DSN);
    captureException(error);
    await flush(2000);
    const payload = sentTransportPayloads.join("");
    expect(payload).toContain("xxxx");
    expect(payload).not.toContain(SECRET.slice(0, 12));
  });
});
