// Shared by playwright.config.ts (which starts the server) and
// error-reporting-dsn.spec.ts (which visits it) so the two can't drift apart.
// The directory is where the build:e2e-sentry script moves the dummy-DSN build.
export const SENTRY_PORT = 4320;
export const SENTRY_BASE_URL = `http://127.0.0.1:${SENTRY_PORT}`;
export const SENTRY_DIST_DIRECTORY = "dist-sentry";
