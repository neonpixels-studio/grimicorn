import { defineConfig, globalIgnores } from "eslint/config";
import vitepress from "@neon-pixels/eslint-config/vitepress";

export default defineConfig(
  globalIgnores([
    ".vitepress/dist/**",
    ".vitepress/dist-sentry/**",
    ".vitepress/cache/**",
    "node_modules/**",
    "support.js",
  ]),
  vitepress,
);
