import { defineConfig, devices } from "@playwright/test";
import { createPlaywrightConfig } from "@neon-pixels/playwright-preset";

// A single real-browser smoke test for the interactive behaviors (Konami rave,
// pause-control focus handling, cursor parallax) that the happy-dom unit suite
// structurally can't exercise: real matchMedia change events, focus, and the
// requestAnimationFrame-driven transform. It runs against the production build
// served with the generated Content-Security-Policy (see .vitepress/e2e/serve-dist.mjs),
// so a CSP regression that blocks the inline bootstrap — and therefore hydration —
// fails here the way it would in production. `vitepress preview` would not apply
// that header, which is why the small static server exists.

// Off the vitepress preview/dev default (4173) so a stray `npm run preview` on that
// port can't be reused as the server — which would serve the site with no CSP and
// silently defeat the CSP-regression check.
const PORT = 4319;
// 127.0.0.1, not localhost: the static server binds IPv4 loopback exclusively, so
// matching the host here avoids a wasted ::1 connection attempt per request.
const BASE_URL = `http://127.0.0.1:${PORT}`;

// Second static server for the build made with a dummy VITE_SENTRY_DSN (see the
// build:e2e-sentry script), moved to .vitepress/dist-sentry so the plain build
// above stays DSN-free. Only error-reporting-dsn.spec.ts talks to it.
const SENTRY_PORT = 4320;
const SENTRY_DIST_DIRECTORY = "dist-sentry";

// The serve command is the repo's own static server, not a dev server. The build
// itself runs in the `e2e` npm script (not here) so a reused local server can never
// serve a stale dist, which would defeat the CSP-regression check.
const base = createPlaywrightConfig({
  command: `node .vitepress/e2e/serve-dist.mjs ${PORT}`,
  port: PORT,
});

export default defineConfig({
  ...base,
  testDir: "./.vitepress/e2e",
  // Specs are independent; run them in parallel within each project.
  fullyParallel: true,
  use: {
    ...base.use,
    // The preset defaults to localhost; the static server answers only on IPv4 loopback.
    baseURL: BASE_URL,
    // Playwright defaults reducedMotion to "no-preference", so the parallax and
    // auto-advancing stream run; the reduced-motion assertions opt into "reduce"
    // explicitly per test via page.emulateMedia.
    screenshot: "only-on-failure",
  },
  // Cover desktop and touch engines; the preset ships Chromium only.
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },
    // Touch-first viewports below the `sm` breakpoint (640px), where the nav links
    // collapse and the cursor-parallax loop must stay off. Reuse the chromium and
    // webkit browsers CI already installs. Specs that assume a desktop layout or a
    // fine pointer skip on these via the `isMobile` fixture; mobile-viewport.spec.ts
    // runs only here.
    {
      name: "mobile-chrome",
      use: { ...devices["Pixel 7"] },
    },
    {
      name: "mobile-safari",
      use: { ...devices["iPhone 14"] },
    },
  ],
  webServer: [
    {
      ...base.webServer,
      url: BASE_URL,
      // The static server can take a while to come up on a cold CI runner.
      timeout: 120_000,
    },
    {
      ...base.webServer,
      command: `node .vitepress/e2e/serve-dist.mjs ${SENTRY_PORT} ${SENTRY_DIST_DIRECTORY}`,
      url: `http://127.0.0.1:${SENTRY_PORT}`,
      timeout: 120_000,
    },
  ],
});
