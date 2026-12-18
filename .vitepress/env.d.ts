/// <reference types="vite/client" />

// Ambient declaration for side-effect CSS imports (e.g. `import "./style.css"`),
// which carry no type information of their own.
declare module "*.css" {}

// VITE_* keys baked into the client bundle. See .env.example. Merges into
// vite/client's ImportMetaEnv through declaration merging.
interface ImportMetaEnv {
  readonly VITE_SENTRY_DSN?: string;
  // Injected by config.ts at build time; the year the HTML was prerendered.
  readonly VITE_BUILD_YEAR?: string;
  // Injected by config.ts on the production deploy only; never read from a file.
  readonly VITE_GA_MEASUREMENT_ID?: string;
}
