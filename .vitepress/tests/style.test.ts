import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const STYLE_CSS_PATH = resolve(process.cwd(), ".vitepress/theme/style.css");
const GRIMICORN_PAGE_PATH = resolve(
  process.cwd(),
  ".vitepress/theme/components/GrimicornPage.vue",
);
const NOT_FOUND_PATH = resolve(
  process.cwd(),
  ".vitepress/theme/components/NotFound.vue",
);

const BRAND_BG = "#0a0a0b";
const BRAND_BG_TOKEN = "--color-bg";

const RAINBOW_TOKEN = "--gx-rainbow";
const RAINBOW_CTA_TOKEN = "--gx-rainbow-cta";
// The seamless-loop spectrum repeats the leading pink stop; the CTA fill omits
// it. Whitespace is stripped before matching so multi-line CSS formatting
// doesn't break the comparison.
const RAINBOW_LOOP_LITERAL =
  "linear-gradient(90deg,#ff2d9b,#fb923c,#facc15,#a3e635,#22d3ee,#a855f7,#ff2d9b)";
const RAINBOW_CTA_LITERAL =
  "linear-gradient(90deg,#ff2d9b,#fb923c,#facc15,#a3e635,#22d3ee,#a855f7)";

function readStyleCss() {
  return readFileSync(STYLE_CSS_PATH, "utf8");
}

function stripWhitespace(source: string) {
  return source.replace(/\s+/g, "");
}

// The stylesheet's own comments quote selectors and declarations verbatim, so
// matching or counting braces against the raw source risks landing inside a
// comment instead of real CSS.
function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

// Scans forward from an opening `{` counting nested braces, rather than
// anchoring on a bare `\n}`. A plain "next unindented close-brace" match
// would silently start truncating (or mismatching) the block the moment a
// formatter change re-indents it, or a second rule is added inside it —
// this ties correctness to actual brace nesting instead of source
// formatting. Fails loudly on unbalanced braces (depth never returning to
// 0) instead of silently returning a block truncated by one character,
// which would otherwise surface as a confusing declaration mismatch
// somewhere else instead of naming the actual parse failure.
function extractBracedBlock(source: string, openBraceIndex: number) {
  let depth = 1;
  let index = openBraceIndex + 1;
  while (depth > 0 && index < source.length) {
    if (source[index] === "{") {
      depth += 1;
    } else if (source[index] === "}") {
      depth -= 1;
    }
    index += 1;
  }
  expect(depth, "unbalanced braces while scanning style.css").toBe(0);
  return {
    content: source.slice(openBraceIndex + 1, index - 1),
    endIndex: index,
  };
}

function braceDepthBefore(source: string, index: number) {
  const before = source.slice(0, index);
  return countOccurrences(before, "{") - countOccurrences(before, "}");
}

function countOccurrences(haystack: string, needle: string) {
  return haystack.split(needle).length - 1;
}

// Checks a static `class="..."` attribute for an exact class token. A plain
// substring match on the tag (e.g. `tag.includes('class="colorful-btn')`)
// would false-positive on a hyphenated class like `colorful-btn-sm`, or on a
// Vue binding like `:class="{ 'colorful-btn': isVisible }"` that never
// renders the class unconditionally.
function hasStaticClass(tag: string, className: string) {
  const classAttribute = tag.match(/\sclass="([^"]*)"/);
  return classAttribute?.[1].split(/\s+/).includes(className) ?? false;
}

describe("color-scheme declaration", () => {
  it("sets color-scheme: dark on the plain :root rule", () => {
    const css = stripComments(readStyleCss());
    const rootRules = [...css.matchAll(/(?:^|\})\s*:root\s*\{([^}]*)\}/g)];
    const declaresDark = rootRules.some((rule) =>
      /(^|;)\s*color-scheme\s*:\s*dark\s*(;|$)/.test(rule[1]),
    );
    expect(declaresDark).toBe(true);
  });
});

describe("brand background token", () => {
  const css = readStyleCss();

  it("defines --color-bg in @theme as the brand background literal", () => {
    const themeBlock = css.match(/@theme\b[^{]*\{([\s\S]*?)\}/);
    expect(themeBlock, "@theme block not found").not.toBeNull();
    expect(themeBlock![1]).toMatch(
      new RegExp(`${BRAND_BG_TOKEN}:\\s*${BRAND_BG}\\s*;`, "i"),
    );
  });

  it("keeps the brand background literal in exactly one place", () => {
    const occurrences = css.match(new RegExp(BRAND_BG, "gi")) ?? [];
    expect(occurrences).toHaveLength(1);
  });

  it("sets the html/body background from the token, not a second literal", () => {
    const htmlBodyBlock = css.match(
      /(?:^|\})\s*html\s*,\s*body\s*\{([^}]*background[^}]*)\}/m,
    );
    expect(htmlBodyBlock, "html/body rule not found").not.toBeNull();
    const block = htmlBodyBlock![1];
    expect(block).toMatch(
      new RegExp(`background:\\s*var\\(${BRAND_BG_TOKEN}\\)\\s*;`),
    );
    expect(block).not.toMatch(new RegExp(BRAND_BG, "i"));
  });
});

describe("brand rainbow gradient token", () => {
  const strippedCss = stripWhitespace(readStyleCss());

  it("defines both rainbow tokens with their gradient literals in style.css", () => {
    expect(strippedCss).toContain(`${RAINBOW_TOKEN}:${RAINBOW_LOOP_LITERAL}`);
    expect(strippedCss).toContain(
      `${RAINBOW_CTA_TOKEN}:${RAINBOW_CTA_LITERAL}`,
    );
  });

  it("keeps each rainbow gradient literal in exactly one place in style.css", () => {
    expect(countOccurrences(strippedCss, RAINBOW_LOOP_LITERAL)).toBe(1);
    expect(countOccurrences(strippedCss, RAINBOW_CTA_LITERAL)).toBe(1);
  });

  it("references the tokens from .colorful-btn instead of a second literal", () => {
    const colorfulBtnBlock = strippedCss.match(/\.colorful-btn\{([^}]*)\}/);
    expect(colorfulBtnBlock, ".colorful-btn rule not found").not.toBeNull();
    const block = colorfulBtnBlock![1];
    expect(block).toContain(`background-image:var(${RAINBOW_TOKEN})`);
    expect(block).not.toContain(RAINBOW_LOOP_LITERAL);
  });

  it("paints the templates from the tokens via style.css classes, with no gradient literal left", () => {
    expect(strippedCss).toMatch(
      new RegExp(`\\.bg-rainbow\\{background-image:var\\(${RAINBOW_TOKEN}\\)`),
    );
    expect(strippedCss).toMatch(
      new RegExp(
        `\\.bg-rainbow-cta\\{background-image:var\\(${RAINBOW_CTA_TOKEN}\\)`,
      ),
    );
    [GRIMICORN_PAGE_PATH, NOT_FOUND_PATH].forEach((templatePath) => {
      const template = readFileSync(templatePath, "utf8");
      const strippedTemplate = stripWhitespace(template);
      // Whole class tokens: "bg-rainbow" alone also matches inside "bg-rainbow-cta".
      expect(template).toMatch(/(?:^|[\s"'])bg-rainbow(?=[\s"'])/);
      expect(template).toMatch(/(?:^|[\s"'])bg-rainbow-cta(?=[\s"'])/);
      expect(strippedTemplate).not.toContain(RAINBOW_LOOP_LITERAL);
      expect(strippedTemplate).not.toContain(RAINBOW_CTA_LITERAL);
    });
  });
});

// The skip link ships `sr-only` and is surfaced only by `.skip-link:focus`
// overriding that hiding. Without this guard the reveal rule can be deleted and
// every DOM/markup test still passes while the link stays invisible forever.
describe("skip link focus reveal", () => {
  const css = readStyleCss();

  // Each Tailwind `sr-only` property the reveal must undo to become visible on
  // focus; dropping any one leaves the link clipped. Mirrors Tailwind's `sr-only`
  // definition (including `clip-path`, which newer variants use instead of the
  // legacy `clip`), so re-check this list on Tailwind major upgrades.
  const SR_ONLY_OVERRIDES = [
    "position:fixed",
    "width:auto",
    "height:auto",
    "margin:0",
    "overflow:visible",
    "clip:auto",
    "clip-path:none",
    "white-space:normal",
  ];

  it("undoes every sr-only property that affects visibility on focus", () => {
    const rule = css.match(/(?:^|\})\s*\.skip-link:focus\s*\{([^}]*)\}/m);
    expect(rule, ".skip-link:focus rule not found").not.toBeNull();

    const declarations = stripWhitespace(rule![1]);
    SR_ONLY_OVERRIDES.forEach((declaration) => {
      expect(declarations).toContain(declaration);
    });
  });

  it("keeps the reveal rule outside any @layer so it outranks Tailwind's utilities layer", () => {
    // An @layer wrapping .skip-link:focus would drop it below Tailwind's
    // `sr-only` in the utilities layer. Anchor on the real rule (same regex the
    // sibling test uses, so a mention in a comment can't move the offset) and
    // strip comments before counting braces, so their braces can't skew the
    // depth. Enclosure via brace depth is immune to closed sibling @layer blocks.
    const anchor = css.match(/(?:^|\})\s*\.skip-link:focus\s*\{/m);
    expect(anchor, ".skip-link:focus rule not found").not.toBeNull();
    // Land on the selector itself, not the matched prefix: the `\}` branch would
    // otherwise put the offset before a closing brace and undercount depth by one.
    const ruleStart = anchor!.index! + anchor![0].indexOf(".skip-link");
    const beforeRule = stripComments(css.slice(0, ruleStart));
    const openBraceDepth =
      countOccurrences(beforeRule, "{") - countOccurrences(beforeRule, "}");
    expect(
      openBraceDepth,
      ".skip-link:focus sits inside a nested at-rule",
    ).toBe(0);
  });

  it("suppresses the focus ring on the programmatically-focused landmark", () => {
    const rule = css.match(
      /(?:^|\})\s*main\[tabindex="-1"\]:focus\s*\{([^}]*)\}/m,
    );
    expect(rule, 'main[tabindex="-1"]:focus rule not found').not.toBeNull();
    expect(stripWhitespace(rule![1])).toContain("outline:none");
  });
});

// .colorful-btn:hover sets its own independent `animation-name: gx-rainbow-pan`
// (infinite) rather than relying on the `.animate-rainbow-pan` class the
// reduced-motion block already silences, so hovering it kept spinning the
// rainbow forever for prefers-reduced-motion visitors until reset here too.
//
// The reset selector (`.colorful-btn:hover`) carries the exact same
// specificity as the base hover rule it's meant to override, so wrapping it
// in `@media` alone isn't enough — with equal specificity the cascade falls
// back to source order, and a guard declared *before* the base rule would
// still lose to it. This test checks placement, not just presence, so a
// guard that exists but is ordered before the base rule (and therefore
// silently loses the cascade in a real browser) fails here too.
describe("reduced motion guards", () => {
  // Stripped once, like the sibling enclosure checks above (skip-link focus,
  // colorful-btn focus-visible): comments can otherwise be mistaken for real
  // CSS (see stripComments).
  const cssWithoutComments = stripComments(readStyleCss());

  // Anchored on the preceding `{`, `}`, `,` (a grouped selector list), or
  // start of file, so a future compound selector ending in
  // `.colorful-btn:hover` (e.g. some `.foo .colorful-btn:hover` override)
  // can't be mistaken for one of these two top-level rules. No `m` flag: with
  // it, `^` matches at every line start, which would treat an indented
  // continuation line as "start of file" and defeat the anchor (see the
  // `.colorful-btn:focus-visible` enclosure test below for the same hazard).
  const HOVER_RULE_PATTERN =
    /(?:^|\}|\{|,)\s*\.colorful-btn:hover\s*\{([^}]*)\}/g;

  // The anchor alternation `(?:^|\}|\{)` can consume a real preceding brace
  // (e.g. the @media block's own opening `{` when the rule is the block's
  // first declaration) as part of the match. Land on the selector itself, not
  // that consumed prefix, so index-based ordering/depth math below isn't off
  // by one — mirrors the `.colorful-btn:focus-visible` enclosure check above.
  function selectorStart(match: RegExpMatchArray) {
    return match.index! + match[0].indexOf(".colorful-btn:hover");
  }

  it("orders the colorful-btn hover reduced-motion guard after the base hover rule so it wins the cascade", () => {
    const hoverRuleMatches = [
      ...cssWithoutComments.matchAll(HOVER_RULE_PATTERN),
    ];

    // Select each rule by what it declares, not by array position — matchAll
    // already returns matches in source order, so destructuring by index
    // would make the ordering assertion below true by construction and
    // unable to ever fail.
    const baseHoverRule = hoverRuleMatches.find((rule) =>
      stripWhitespace(rule[1]).includes("animation-name:gx-rainbow-pan"),
    );
    const guardRule = hoverRuleMatches.find((rule) =>
      stripWhitespace(rule[1]).includes("animation:none"),
    );
    expect(
      baseHoverRule,
      "base .colorful-btn:hover rainbow-pan rule not found",
    ).toBeDefined();
    expect(
      guardRule,
      ".colorful-btn:hover reduced-motion reset (animation: none) not found",
    ).toBeDefined();

    const baseHoverStart = selectorStart(baseHoverRule!);
    const guardStart = selectorStart(guardRule!);

    expect(
      guardStart,
      "the reduced-motion guard must be declared after the base .colorful-btn:hover rule — equal specificity means an earlier guard loses the cascade regardless of the @media wrapper",
    ).toBeGreaterThan(baseHoverStart);

    // Whitespace-insensitive, unlike a literal lastIndexOf on the exact
    // source string, so a formatter change to the query's internal spacing
    // (e.g. `prefers-reduced-motion:reduce`) can't fail this for a reason
    // unrelated to the cascade bug it guards.
    const beforeGuard = cssWithoutComments.slice(0, guardStart);
    const mediaQueryMatches = [
      ...beforeGuard.matchAll(
        /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g,
      ),
    ];
    const lastMediaQueryMatch = mediaQueryMatches.at(-1);
    expect(
      lastMediaQueryMatch,
      "guard rule is not preceded by a prefers-reduced-motion media query",
    ).toBeDefined();
    const mediaQueryStart = lastMediaQueryMatch!.index!;

    const betweenMediaAndGuard = cssWithoutComments.slice(
      mediaQueryStart,
      guardStart,
    );
    const openBraceDepth =
      countOccurrences(betweenMediaAndGuard, "{") -
      countOccurrences(betweenMediaAndGuard, "}");
    expect(
      openBraceDepth,
      "guard rule must still be inside an open prefers-reduced-motion block, not after it closed",
    ).toBe(1);
  });
});

// .rave-toast transitions `translate` because the Tailwind v4 translate-y
// utilities set the individual `translate` property, not `transform`. Reduced
// motion keeps the fade but must neither animate nor change the vertical
// offset, so the toast doesn't snap down 10px at full opacity when it hides.
describe("rave toast transition", () => {
  const cssWithoutComments = stripComments(readStyleCss());
  const RAVE_RULE_PATTERN = /(?<=(?:^|[{}])\s*)\.rave-toast\s*\{([^}]*)\}/g;
  const REDUCED_MOTION_OPEN =
    /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g;

  // The top-level rule only: the reduced-motion guard shares the selector but
  // sits one brace deeper.
  function findBaseRaveRule() {
    return [...cssWithoutComments.matchAll(RAVE_RULE_PATTERN)].find(
      (rule) => braceDepthBefore(cssWithoutComments, rule.index!) === 0,
    );
  }

  function readRaveRule(open: RegExpMatchArray) {
    const openBraceIndex = open.index! + open[0].length - 1;
    const { content } = extractBracedBlock(cssWithoutComments, openBraceIndex);
    const rule = content.match(/\.rave-toast\s*\{([^}]*)\}/);
    return {
      declarations: rule?.[1],
      ruleIndex: openBraceIndex + 1 + (rule?.index ?? 0),
    };
  }

  function findReducedMotionRaveRule() {
    return [...cssWithoutComments.matchAll(REDUCED_MOTION_OPEN)]
      .map(readRaveRule)
      .find((rule) => rule.declarations !== undefined);
  }

  it("transitions translate and opacity, not transform", () => {
    const baseRule = findBaseRaveRule();
    expect(baseRule, ".rave-toast rule not found").toBeDefined();
    const declarations = stripWhitespace(baseRule![1]);
    expect(declarations).toContain(
      "transition:opacity0.35sease,translate0.35sease;",
    );
    expect(declarations).not.toContain("transform");
  });

  it("keeps the fade but drops the slide under prefers-reduced-motion, after the base rule", () => {
    const guard = findReducedMotionRaveRule();
    expect(
      guard,
      ".rave-toast guard not inside a reduced-motion block",
    ).toBeDefined();
    const declarations = stripWhitespace(guard!.declarations!);
    expect(declarations).toContain("transition:opacity0.35sease;");
    expect(declarations).toContain("translate:-50%0;");
    // Depth 1 means only the @media is open at the rule: no @layer wrapper
    // inside or outside it, which would let Tailwind's utilities win.
    expect(
      braceDepthBefore(cssWithoutComments, guard!.ruleIndex),
      "rave-toast guard sits inside a nested at-rule (e.g. @layer) besides the media query",
    ).toBe(1);
    const baseRule = findBaseRaveRule();
    expect(baseRule, ".rave-toast rule not found").toBeDefined();
    expect(
      guard!.ruleIndex,
      "equal specificity: the guard must come after the base rule to win",
    ).toBeGreaterThan(baseRule!.index!);
  });
});

// `.pause-toggle[aria-pressed="true"]` and `.colorful-btn:hover` carry the
// exact same specificity (one class + one attribute/pseudo-class each), and
// the pressed rule is declared later in the file. With equal specificity the
// cascade falls back to source order, so once pressed, the later pressed
// rule always won — including while hovering — and the rainbow hover fill
// could never come back for a paused stream. The fix scopes the pressed rule
// to `:not(:hover)`, which both raises its specificity past the hover rule
// (so it still wins the non-hover pressed look) and makes the two rules
// mutually exclusive (so hovering removes the pressed rule from
// contention entirely, rather than needing to out-rank it).
describe("pause toggle pressed+hover cascade", () => {
  const css = stripComments(readStyleCss());

  // Same anchor alternation as the other top-level-rule checks above
  // (reduced motion guards, colorful button resting contrast): a selector
  // ending in this attribute selector could in principle appear nested
  // inside some other compound selector, so anchor on a preceding
  // `{`, `}`, `,`, or start of file rather than matching anywhere.
  const PRESSED_RULE_PATTERN =
    /(?:^|\}|\{|,)\s*(\.pause-toggle\[aria-pressed="true"\][^{]*)\{([^}]*)\}/;

  // A minimal CSS specificity scorer covering exactly the selector shapes
  // this stylesheet uses (classes, attribute selectors, pseudo-classes; no
  // IDs or type selectors on these rules). `:not(...)` contributes its
  // argument's specificity rather than being specificity-free, so its
  // wrapper is unwrapped before counting rather than stripped outright —
  // stripping it entirely would under-count `:not(:hover)` as zero instead
  // of the one pseudo-class it actually costs.
  function classAttributePseudoSpecificity(selector: string) {
    const unwrapped = selector.replace(/:not\(([^)]*)\)/g, "$1");
    const classCount = unwrapped.match(/\.[a-zA-Z0-9_-]+/g)?.length ?? 0;
    const attributeCount = unwrapped.match(/\[[^\]]*\]/g)?.length ?? 0;
    const pseudoClassCount = unwrapped.match(/:[a-zA-Z-]+/g)?.length ?? 0;
    return classCount + attributeCount + pseudoClassCount;
  }

  it("scopes the pressed pause-toggle rule to :not(:hover), not a bare aria-pressed selector", () => {
    const pressedRule = css.match(PRESSED_RULE_PATTERN);
    expect(
      pressedRule,
      '.pause-toggle[aria-pressed="true"] rule not found',
    ).not.toBeNull();

    const selector = pressedRule![1].trim();
    expect(
      selector,
      "pressed rule must exclude :hover so it can't win the cascade over .colorful-btn:hover while hovering",
    ).toBe('.pause-toggle[aria-pressed="true"]:not(:hover)');

    // The non-hover pressed appearance itself must be unchanged.
    const declarations = stripWhitespace(pressedRule![2]);
    expect(declarations).toContain("color:var(--color-fg)");
    expect(declarations).toContain("text-decoration:underline");
  });

  it("gives the pressed rule higher specificity than .colorful-btn:hover so its non-hover look still wins outside hover", () => {
    const pressedRule = css.match(PRESSED_RULE_PATTERN);
    expect(
      pressedRule,
      '.pause-toggle[aria-pressed="true"] rule not found',
    ).not.toBeNull();

    const pressedSpecificity = classAttributePseudoSpecificity(
      pressedRule![1].trim(),
    );
    const hoverSpecificity = classAttributePseudoSpecificity(
      ".colorful-btn:hover",
    );

    expect(
      pressedSpecificity,
      "pressed rule regressed to the same (or lower) specificity as .colorful-btn:hover",
    ).toBeGreaterThan(hoverSpecificity);
  });

  it("keeps the base .colorful-btn:hover rainbow fill intact so a pressed+hover pause toggle can still show it", () => {
    const hoverRule = css.match(
      /(?:^|\}|\{|,)\s*\.colorful-btn:hover\s*\{([^}]*)\}/,
    );
    expect(hoverRule, ".colorful-btn:hover rule not found").not.toBeNull();

    const declarations = stripWhitespace(hoverRule![1]);
    expect(declarations).toContain("color:transparent");
    expect(declarations).toContain("animation-name:gx-rainbow-pan");
  });
});

// .colorful-btn resets the UA button outline (border:none, padding:0), so
// without an explicit rule every colorful button — including the footer's
// bare rave toggle, which carries no other class — shows no keyboard focus
// indicator (WCAG 2.4.7). Guards the shared rule so it can't regress back to
// only covering .pause-toggle.
describe("colorful button focus ring", () => {
  const css = readStyleCss();

  it("restores a visible focus-visible outline shared by every .colorful-btn", () => {
    const rule = css.match(
      /(?:^|\})\s*\.colorful-btn:focus-visible\s*\{([^}]*)\}/m,
    );
    expect(rule, ".colorful-btn:focus-visible rule not found").not.toBeNull();

    const declarations = stripWhitespace(rule![1]);
    expect(declarations).toContain("outline:2pxsolidvar(--color-fg-muted)");
    expect(declarations).toContain("outline-offset:2px");
  });

  // Same enclosure hazard the `.skip-link:focus` test above guards against:
  // the `m`-flag regex treats any indented line start as a match anchor, so
  // wrapping the rule in `@media` or `@layer` would still satisfy the
  // rule-exists check above while the focus ring silently stops applying.
  it("keeps the .colorful-btn:focus-visible rule outside any nested at-rule", () => {
    const anchor = css.match(/(?:^|\})\s*\.colorful-btn:focus-visible\s*\{/m);
    expect(anchor, ".colorful-btn:focus-visible rule not found").not.toBeNull();
    const ruleStart = anchor!.index! + anchor![0].indexOf(".colorful-btn");
    const beforeRule = stripComments(css.slice(0, ruleStart));
    const openBraceDepth =
      countOccurrences(beforeRule, "{") - countOccurrences(beforeRule, "}");
    expect(
      openBraceDepth,
      ".colorful-btn:focus-visible sits inside a nested at-rule",
    ).toBe(0);
  });

  // The CSS rule alone doesn't guard against the actual reported bug: the
  // footer rave toggle regains no focus ring if it stops carrying
  // `colorful-btn` (e.g. renamed to a class the shared rule no longer
  // matches). Anchor on the toggle's unique `toggleRave` click handler
  // (GrimicornPage.vue) rather than a bare class match, so this can't be
  // fooled by some other button in the file that happens to open with
  // `class="colorful-btn"`, and can't false-fail on an unrelated class or
  // attribute reorder. The handler match tolerates `@click`/`v-on:click` and
  // a call-with-parens so a harmless template refactor doesn't trip it.
  it("keeps the footer rave toggle on the shared .colorful-btn class", () => {
    const raveToggleTag = readFileSync(GRIMICORN_PAGE_PATH, "utf8").match(
      /<button\b[^>]*(?:@|v-on:)click="[^"]*\btoggleRave\b[^"]*"[^>]*>/,
    );
    expect(raveToggleTag, "footer rave toggle button not found").not.toBeNull();
    expect(hasStaticClass(raveToggleTag![0], "colorful-btn")).toBe(true);
  });

  // Mirrors the rave-toggle guard above for the other .colorful-btn consumer:
  // this diff replaced .pause-toggle's own dedicated focus-visible rule with
  // the shared one, so the pause control's WCAG 2.4.7 coverage now depends
  // entirely on it keeping the `colorful-btn` class alongside `pause-toggle`.
  it("keeps the pause toggle on the shared .colorful-btn class", () => {
    const pauseToggleTag = readFileSync(GRIMICORN_PAGE_PATH, "utf8").match(
      /<button\b[^>]*(?:@|v-on:)click="[^"]*\btoggleContentPaused\b[^"]*"[^>]*>/,
    );
    expect(pauseToggleTag, "pause toggle button not found").not.toBeNull();
    expect(hasStaticClass(pauseToggleTag![0], "colorful-btn")).toBe(true);
  });
});

// The footer rave toggle carries no class besides `colorful-btn` (unlike the
// pause control, which used to layer its own compliant color on top), so its
// WCAG 1.4.3 resting-state contrast against the page's --color-bg depends
// entirely on the shared base rule's own color. #6f6c66 measured ~3.78:1
// there — under the 4.5:1 AA minimum — until this guard's fix.
describe("colorful button resting contrast", () => {
  // Stripped, like the sibling enclosure checks above (reduced motion guards,
  // colorful-btn focus-visible): comments can otherwise be mistaken for real
  // CSS (see stripComments).
  const css = stripComments(readStyleCss());

  function srgbChannelToLinear(channel: number) {
    const normalized = channel / 255;
    if (normalized <= 0.03928) {
      return normalized / 12.92;
    }
    return ((normalized + 0.055) / 1.055) ** 2.4;
  }

  function relativeLuminance(hexColor: string) {
    const hexDigits = hexColor.replace("#", "");
    const red = parseInt(hexDigits.slice(0, 2), 16);
    const green = parseInt(hexDigits.slice(2, 4), 16);
    const blue = parseInt(hexDigits.slice(4, 6), 16);
    return (
      0.2126 * srgbChannelToLinear(red) +
      0.7152 * srgbChannelToLinear(green) +
      0.0722 * srgbChannelToLinear(blue)
    );
  }

  function contrastRatio(foregroundHex: string, backgroundHex: string) {
    const foregroundLuminance = relativeLuminance(foregroundHex);
    const backgroundLuminance = relativeLuminance(backgroundHex);
    const lighter = Math.max(foregroundLuminance, backgroundLuminance);
    const darker = Math.min(foregroundLuminance, backgroundLuminance);
    return (lighter + 0.05) / (darker + 0.05);
  }

  // Reads a token's hex literal from wherever it's declared (`@theme` or
  // plain `:root` — --color-surface lives in the latter, alongside the other
  // template-only-consumed --gx-* tokens). Matches only the declaration
  // (`token: #hex;`), never a `var(token)` usage site, so it can search the
  // whole stylesheet instead of being scoped to one block.
  function readColorTokenHex(tokenName: string) {
    const tokenMatch = css.match(
      new RegExp(`${tokenName}:\\s*(#[0-9a-fA-F]{6})\\s*;`),
    );
    expect(tokenMatch, `${tokenName} declaration not found`).not.toBeNull();
    return tokenMatch![1];
  }

  const WCAG_AA_NORMAL_TEXT_MINIMUM_CONTRAST = 4.5;

  // Backgrounds every .colorful-btn instance actually sits on: the footer
  // rave toggle paints straight onto the page (--color-bg), while the
  // terminal-window pause toggle sits on the card's --color-surface.
  const COLORFUL_BTN_BACKGROUND_TOKENS = [BRAND_BG_TOKEN, "--color-surface"];

  // Same anchor alternation and `matchAll` approach as the reduced-motion
  // guard's HOVER_RULE_PATTERN above: a plain first-match `css.match` would
  // miss a later `.colorful-btn { color: #6f6c66 }` rule that wins the
  // cascade. The anchor alternation includes `{`, so a match can still be
  // nested inside an at-rule — isTopLevelMatch below filters those out
  // before either assertion below trusts a match.
  const COLORFUL_BTN_RULE_PATTERN =
    /(?:^|\}|\{|,)\s*\.colorful-btn\s*\{([^}]*)\}/g;

  function selectorStart(match: RegExpMatchArray, selector: string) {
    return match.index! + match[0].indexOf(selector);
  }

  // A rule matched by COLORFUL_BTN_RULE_PATTERN can still be nested inside an
  // at-rule (the anchor alternation includes `{`), so filter to rules that
  // sit at the stylesheet's top level before trusting any of them.
  function isTopLevelMatch(match: RegExpMatchArray, selector: string) {
    const before = css.slice(0, selectorStart(match, selector));
    return countOccurrences(before, "{") - countOccurrences(before, "}") === 0;
  }

  it("resolves every top-level .colorful-btn resting color from --color-fg-muted, not a literal", () => {
    const topLevelBlocks = [...css.matchAll(COLORFUL_BTN_RULE_PATTERN)].filter(
      (match) => isTopLevelMatch(match, ".colorful-btn"),
    );
    expect(
      topLevelBlocks.length,
      ".colorful-btn top-level rule not found",
    ).toBeGreaterThan(0);

    topLevelBlocks.forEach((block) => {
      expect(stripWhitespace(block[1])).not.toContain("#6f6c66");
    });
    expect(stripWhitespace(topLevelBlocks.at(-1)![1])).toContain(
      "color:var(--color-fg-muted)",
    );
  });

  it("meets WCAG 1.4.3 (>= 4.5:1) for .colorful-btn's resting color on every background it sits on", () => {
    const fgMuted = readColorTokenHex("--color-fg-muted");
    COLORFUL_BTN_BACKGROUND_TOKENS.forEach((backgroundToken) => {
      const ratio = contrastRatio(fgMuted, readColorTokenHex(backgroundToken));
      expect(ratio, `${fgMuted} on ${backgroundToken}`).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_TEXT_MINIMUM_CONTRAST,
      );
    });
  });

  // Mirrors the "brand background token" describe's single-source-of-truth
  // guard (:60-83) for the surface token this diff introduces: the literal
  // must live in exactly one place, and its consumers (the .surface-bg rule
  // that the GrimicornPage.vue and NotFound.vue cards use) must reference it via
  // var(), not repeat the hex value — otherwise the card can regress to a hardcoded literal and only a
  // snapshot (routinely regenerated with `-u`) would notice.
  it("keeps --color-surface's literal in exactly one place and consumed via var()", () => {
    const surfaceHex = readColorTokenHex("--color-surface");
    expect(countOccurrences(css, surfaceHex)).toBe(1);

    expect(stripWhitespace(css)).toContain(
      ".surface-bg{background:var(--color-surface);}",
    );

    [GRIMICORN_PAGE_PATH, NOT_FOUND_PATH].forEach((templatePath) => {
      const template = readFileSync(templatePath, "utf8");
      expect(template).toMatch(/(?:^|[\s"'])surface-bg(?=[\s"'])/);
      expect(template).not.toContain(surfaceHex);
    });
  });
});

// NOTE: text-only check (parses style.css, never renders a page) — see "Known
// test-coverage gaps" in the README for the WebKit rendering gap it can't
// replace.
//
// forced-colors (Windows High Contrast Mode) already forces the used value of
// any declared gradient background-image to `none` for every element, inline
// styles included, so the wordmarks need no help losing their gradient. What
// it does NOT do is force a transparent `color` to become visible, so every
// gradient-clipped-text spot — the GRIMICORN/AGENT h1, the NotFound 404
// numeral, and .colorful-btn on :hover — was left painting empty (transparent)
// glyphs for that cohort until this fallback. Guards that the override exists
// with the one declaration that's actually load-bearing, and that it still
// wins the cascade against both Tailwind's utilities layer and the base
// .colorful-btn:hover rule's identical specificity.
describe("forced-colors gradient-text fallback", () => {
  const cssWithoutComments = stripComments(readStyleCss());

  const FORCED_COLORS_HEADER_PATTERN =
    /@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/g;

  // Splits a block's content into its top-level rules by repeatedly finding
  // the next `{` and scanning its matching `}` — robust to however many
  // rules the block holds, rather than assuming exactly one.
  function extractRules(blockContent: string) {
    const rules: { selectors: string; declarations: string }[] = [];
    let cursor = 0;
    while (cursor < blockContent.length) {
      const openBrace = blockContent.indexOf("{", cursor);
      if (openBrace === -1) {
        break;
      }
      const { content: declarations, endIndex } = extractBracedBlock(
        blockContent,
        openBrace,
      );
      rules.push({
        selectors: blockContent.slice(cursor, openBrace),
        declarations,
      });
      cursor = endIndex;
    }
    return rules;
  }

  // Global match + length assertion, not a first-match `.match()`: a second
  // `@media (forced-colors: active) { ... }` block appended anywhere else in
  // the file would otherwise be silently ignored by every check below, since
  // `.match()` without the `g` flag only ever inspects the first one.
  function readForcedColorsRules() {
    const headerMatches = [
      ...cssWithoutComments.matchAll(FORCED_COLORS_HEADER_PATTERN),
    ];
    expect(
      headerMatches,
      "expected exactly one @media (forced-colors: active) block",
    ).toHaveLength(1);
    const headerMatch = headerMatches[0];
    const openBraceIndex = headerMatch.index! + headerMatch[0].length - 1;
    const { content } = extractBracedBlock(cssWithoutComments, openBraceIndex);
    return { headerIndex: headerMatch.index!, rules: extractRules(content) };
  }

  it("covers both Tailwind gradient-text wordmarks, .colorful-btn, .colorful-btn:hover, and the pause-toggle pressed state across exactly three rules", () => {
    const { rules } = readForcedColorsRules();
    expect(
      rules,
      "expected the shared rule, the hover override, and the pressed-state override",
    ).toHaveLength(3);

    const sharedSelectors = stripWhitespace(rules[0].selectors).split(",");
    expect(sharedSelectors).toContain(".bg-clip-text.text-transparent");
    expect(sharedSelectors).toContain(".colorful-btn");

    expect(stripWhitespace(rules[1].selectors)).toBe(".colorful-btn:hover");
    expect(stripWhitespace(rules[2].selectors).split(",")).toEqual([
      '.pause-toggle[aria-pressed="true"]',
      '.pause-toggle[aria-pressed="true"]:not(:hover)',
    ]);
  });

  // The base pressed rule is `...:not(:hover)` at (0,3,0); a bare
  // `[aria-pressed="true"]` override at (0,2,0) loses to it at rest, so the
  // double underline would only ever appear on hover. The override must
  // repeat the `:not(:hover)` selector and be declared after the base rule.
  it("overrides the resting pressed rule with equal specificity declared later, so the double underline shows at rest", () => {
    const { headerIndex } = readForcedColorsRules();
    // Searching only the CSS before the forced-colors block means a match
    // proves the base rule is declared earlier, and can't match the override.
    const baseRestMatch = cssWithoutComments
      .slice(0, headerIndex)
      .match(
        /(?:^|\}|\{|,)\s*\.pause-toggle\[aria-pressed="true"\]:not\(:hover\)\s*\{/,
      );
    expect(
      baseRestMatch,
      "base resting pressed rule not found before the forced-colors block",
    ).not.toBeNull();
  });

  it("restores text color with no other declaration to go stale", () => {
    const { rules } = readForcedColorsRules();
    // Exact-match, not `toContain`: the only load-bearing property here is
    // `color` (forced-colors already strips the gradient background-image
    // itself), so a stray extra declaration — like a `background-clip`
    // override that's inert against the wordmarks' inline-styled gradient —
    // should fail this test rather than pass unnoticed.
    expect(stripWhitespace(rules[0].declarations)).toBe("color:CanvasText;");
  });

  it("gives the hover override a color-independent affordance so forced-colors users still see a hover state", () => {
    const { rules } = readForcedColorsRules();
    const declarations = stripWhitespace(rules[1].declarations);
    expect(declarations).toContain("color:CanvasText");
    expect(declarations).toContain("text-decoration:underline");
  });

  // Without this, the pause toggle's pressed-state underline (already used
  // outside forced-colors, since its `color: var(--color-fg)` cue gets
  // neutralized by the UA forcing every .colorful-btn to the same
  // CanvasText) would read identically to a plain hover on any other
  // .colorful-btn — and hovering an already-paused toggle would show no
  // change at all, since both would resolve to the same single underline.
  it("keeps the pause-toggle pressed state visually distinct from a plain hover underline", () => {
    const { rules } = readForcedColorsRules();
    const declarations = stripWhitespace(rules[2].declarations);
    expect(declarations).toContain("text-decoration:underlinedouble");
    expect(declarations).not.toBe(stripWhitespace(rules[1].declarations));
  });

  // Both rules are unlayered with identical (0,2,0) specificity and `@media`
  // contributes none of its own, so — exactly like the `reduced motion
  // guards` describe above — only source order decides which one paints.
  // Anchored on `color:\s*transparent` specifically (the property this
  // override actually has to beat), not on a sibling declaration like
  // `animation-name` that happens to share the same rule today — a future
  // edit that splits `color: transparent` into its own rule would otherwise
  // silently stop being covered by this check.
  it("declares the hover override after the base .colorful-btn:hover rule so equal-specificity source order doesn't undo it", () => {
    const baseHoverMatches = [
      ...cssWithoutComments.matchAll(
        /(?:^|\}|\{|,)\s*\.colorful-btn:hover\s*\{([^}]*)\}/g,
      ),
    ].filter((match) =>
      stripWhitespace(match[1]).includes("color:transparent"),
    );
    expect(
      baseHoverMatches.length,
      "base .colorful-btn:hover rule declaring color:transparent not found",
    ).toBeGreaterThan(0);
    // Land on the selector itself, not the anchor alternation's consumed
    // prefix (`}`/`{`/`,` plus whitespace) — same hazard the sibling
    // `reduced motion guards` describe's selectorStart guards against.
    const lastBaseHoverIndex = Math.max(
      ...baseHoverMatches.map(
        (match) => match.index! + match[0].indexOf(".colorful-btn:hover"),
      ),
    );

    const { headerIndex } = readForcedColorsRules();
    expect(
      headerIndex,
      "forced-colors override must be declared after the base .colorful-btn:hover rule — equal specificity means an earlier override loses the cascade regardless of the @media wrapper",
    ).toBeGreaterThan(lastBaseHoverIndex);
  });

  // Mirrors the "skip link focus reveal" describe's identical guard: an
  // unlayered rule outranks Tailwind's `@layer utilities` regardless of
  // specificity, but only while it stays unlayered.
  it("keeps the forced-colors override outside any @layer so it outranks Tailwind's utilities layer", () => {
    const { headerIndex } = readForcedColorsRules();
    const beforeBlock = cssWithoutComments.slice(0, headerIndex);
    const openBraceDepth =
      countOccurrences(beforeBlock, "{") - countOccurrences(beforeBlock, "}");
    expect(
      openBraceDepth,
      "@media (forced-colors: active) sits inside a nested at-rule (e.g. @layer)",
    ).toBe(0);
  });

  // Sanity-checks the selector's own assumption: `.bg-clip-text.text-transparent`
  // only reaches these wordmarks while their templates keep applying both
  // Tailwind utility classes together. If either drops one of the pair, the
  // fallback silently stops applying to it.
  it("keeps both gradient-text templates on the bg-clip-text + text-transparent pair the fallback targets", () => {
    const agentSpan = readFileSync(GRIMICORN_PAGE_PATH, "utf8").match(
      /<span\b[^>]*>AGENT<\/span/,
    );
    expect(agentSpan, "AGENT wordmark span not found").not.toBeNull();
    expect(hasStaticClass(agentSpan![0], "bg-clip-text")).toBe(true);
    expect(hasStaticClass(agentSpan![0], "text-transparent")).toBe(true);

    const notFoundHeading = readFileSync(NOT_FOUND_PATH, "utf8").match(
      /<h1\b[^>]*>\s*404\s*<\/h1>/,
    );
    expect(notFoundHeading, "404 heading not found").not.toBeNull();
    expect(hasStaticClass(notFoundHeading![0], "bg-clip-text")).toBe(true);
    expect(hasStaticClass(notFoundHeading![0], "text-transparent")).toBe(true);
  });
});
