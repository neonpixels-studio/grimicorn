import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// A style attribute in the server-rendered HTML cannot be covered by a hashed
// style-src policy, and the browser blocks it before Vue hydrates. Static styles
// belong in Tailwind classes or style.css; runtime values go through the CSSOM
// (element.style) after mount. v-show is banned because it renders
// style="display: none".
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const THEME_DIR = join(PROJECT_ROOT, ".vitepress/theme");
const MARKDOWN_PAGES = ["index.md", "privacy.md"];

const STYLE_ATTRIBUTE_PATTERN = /(?:^|\s)(?:v-bind:|:)?style\s*=/;
const V_SHOW_PATTERN = /(?:^|\s)v-show\b/;
const TEMPLATE_BLOCK_PATTERN = /<template[\s>][\s\S]*<\/template>/;

function findVueTemplates(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      return findVueTemplates(entryPath);
    }
    return entry.name.endsWith(".vue") ? [entryPath] : [];
  });
}

function extractTemplate(vueSource: string) {
  return vueSource.match(TEMPLATE_BLOCK_PATTERN)?.[0] ?? "";
}

function findViolations(markup: string) {
  const violations: string[] = [];
  if (STYLE_ATTRIBUTE_PATTERN.test(markup)) {
    violations.push("style attribute or :style binding");
  }
  if (V_SHOW_PATTERN.test(markup)) {
    violations.push("v-show");
  }
  return violations;
}

function readRepoFile(absolutePath: string) {
  return readFileSync(absolutePath, "utf8");
}

describe("violation detector", () => {
  it.each([
    ["a static style attribute", `<div style="color: red"></div>`],
    [
      "a multi-line style attribute",
      `<div\n  style="\n    color: red;\n  "\n/>`,
    ],
    ["a :style binding", `<div :style="pageStyle"></div>`],
    ["a v-bind:style binding", `<div v-bind:style="pageStyle"></div>`],
    ["v-show", `<div v-show="open"></div>`],
  ])("flags %s", (_description, markup) => {
    expect(findViolations(markup)).not.toEqual([]);
  });

  it("passes markup that only uses classes and unrelated attributes", () => {
    const markup = `<div class="a" data-style-name="x" aria-label="style guide"></div>`;
    expect(findViolations(markup)).toEqual([]);
  });

  it("only inspects the template block of a single-file component", () => {
    const source = `<script setup>\nel.style = "x";\n</script>\n<template><div class="a" /></template>`;
    expect(findViolations(extractTemplate(source))).toEqual([]);
  });
});

describe("theme templates", () => {
  const vueFiles = findVueTemplates(THEME_DIR);

  it("covers the page components, so the scan cannot pass by finding nothing", () => {
    const names = vueFiles.map((file) => file.split("/").pop());
    expect(names).toEqual(
      expect.arrayContaining([
        "GrimicornPage.vue",
        "PrivacyPage.vue",
        "NotFound.vue",
        "AppLayout.vue",
      ]),
    );
  });

  it.each(vueFiles.map((file) => [relative(PROJECT_ROOT, file), file]))(
    "%s has no style attribute, :style binding, or v-show",
    (_relativePath, file) => {
      expect(findViolations(extractTemplate(readRepoFile(file)))).toEqual([]);
    },
  );
});

describe("markdown pages", () => {
  it.each(MARKDOWN_PAGES)("%s has no raw style attribute", (page) => {
    const source = readRepoFile(join(PROJECT_ROOT, page));
    expect(STYLE_ATTRIBUTE_PATTERN.test(source)).toBe(false);
  });
});
