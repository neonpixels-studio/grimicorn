<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import {
  GITHUB_PROFILE_URL,
  MAIN_CONTENT_ID,
  PAUSE_CONTROL_REMOVED_ANNOUNCEMENT,
  PRIVACY_PAGE_PATH,
  REDUCED_MOTION_QUERY,
} from "../constants";
import ConsentManageLink from "./ConsentManageLink.vue";

const GREMLIN_LINES = [
  "no such page, only gremlins",
  "404 gremlins, 0 pages found",
  "this route was broken on purpose",
  "the unicorn took a wrong turn",
  "page last seen fleeing into the void",
];

const requestedPath = ref("");
const lineIndex = ref(0);

const gremlinLine = computed(() => GREMLIN_LINES[lineIndex.value]);
const displayPath = computed(() => requestedPath.value || "/the-void");

// Same pause control as the homepage: a pressed toggle holds the looping CSS
// animations still (.gx-paused in style.css), and it is only offered while the
// OS preference lets them move.
const contentPaused = ref(false);
const motionAllowed = ref(false);
const pauseControlRef = ref<HTMLButtonElement | null>(null);
const windowChromeTitleRef = ref<HTMLElement | null>(null);
const focusMoveAnnouncement = ref("");
let reducedMotionQuery: MediaQueryList | null = null;

function handleReducedMotionChange(
  query: MediaQueryList | MediaQueryListEvent,
) {
  motionAllowed.value = !query.matches;
}

function toggleContentPaused() {
  contentPaused.value = !contentPaused.value;
}

// Runs before Vue removes the button, so document.activeElement still says
// whether it held focus. Focus is only moved when it did.
function redirectFocusFromHiddenPauseControl(allowed: boolean) {
  if (allowed) {
    // Cleared so the message does not linger, and so a later removal changes
    // the live region again and is announced.
    focusMoveAnnouncement.value = "";
    return;
  }
  if (
    !pauseControlRef.value ||
    document.activeElement !== pauseControlRef.value
  ) {
    return;
  }
  windowChromeTitleRef.value?.focus({ preventScroll: true });
  focusMoveAnnouncement.value = PAUSE_CONTROL_REMOVED_ANNOUNCEMENT;
}

watch(motionAllowed, redirectFocusFromHiddenPauseControl);

onMounted(() => {
  requestedPath.value = window.location.pathname;
  lineIndex.value = Math.floor(Math.random() * GREMLIN_LINES.length);

  // Without matchMedia the preference is unknowable, so no control is offered;
  // the CSS media query still applies on its own.
  if (typeof window.matchMedia !== "function") {
    return;
  }
  reducedMotionQuery = window.matchMedia(REDUCED_MOTION_QUERY);
  handleReducedMotionChange(reducedMotionQuery);
  reducedMotionQuery.addEventListener("change", handleReducedMotionChange);
});

onUnmounted(() => {
  reducedMotionQuery?.removeEventListener("change", handleReducedMotionChange);
});
</script>

<template>
  <div
    class="bg-bg text-fg relative flex min-h-screen flex-col items-center justify-center overflow-hidden px-5 py-16 font-mono sm:px-8"
    :class="{ 'gx-paused': contentPaused }"
  >
    <!-- ambient glow -->
    <div
      class="ambient-glow pointer-events-none absolute top-[-200px] right-[-160px] h-[680px] w-[680px] blur-[24px]"
    />

    <main
      :id="MAIN_CONTENT_ID"
      tabindex="-1"
      class="relative w-full max-w-[680px] text-center"
    >
      <!-- crumb -->
      <div
        class="text-purple mb-6 flex items-center justify-center gap-3 text-xs tracking-[0.16em] uppercase"
      >
        <span class="bg-purple inline-block h-px w-6" />
        error 404 — page not found
        <span class="bg-purple inline-block h-px w-6" />
      </div>

      <!-- big rainbow 404 -->
      <h1
        class="font-display animate-rainbow-pan bg-rainbow m-0 bg-clip-text text-[length:clamp(6rem,22vw,12rem)] leading-[0.9] font-bold tracking-[-0.04em] text-transparent select-none"
      >
        404
      </h1>

      <!-- headline -->
      <h2
        class="font-display mt-2 mb-5 text-[26px] leading-[1.1] font-bold tracking-[-0.02em] sm:text-[34px]"
      >
        a gremlin ate this page.
      </h2>

      <!-- body -->
      <p class="text-fg-muted mx-auto mb-9 max-w-[440px] text-sm leading-[1.8]">
        The page you wanted got refactored, renamed, or broken on purpose so
        prod wouldn't be. No worries — head back to base and the agent will
        pretend this never happened.
      </p>

      <!-- actions -->
      <div class="mb-12 flex flex-wrap justify-center gap-[14px]">
        <a
          href="/"
          class="text-bg animate-rainbow-pan bg-rainbow-cta rounded-lg px-[22px] py-[13px] text-[13px] font-bold no-underline"
        >
          &#x25B8; back to home
        </a>
        <a
          :href="GITHUB_PROFILE_URL"
          target="_blank"
          rel="noopener noreferrer"
          class="text-fg rounded-lg border border-white/[0.16] bg-white/[0.02] px-[22px] py-[13px] text-[13px] font-medium no-underline"
        >
          view on github &rarr;
        </a>
      </div>

      <!-- terminal trace -->
      <div
        class="surface-bg panel-shadow mx-auto max-w-[520px] overflow-hidden rounded-xl border border-white/[0.08] text-left text-[13px] leading-loose text-[#d4d4d8]"
      >
        <div
          class="flex items-center gap-[14px] border-b border-white/[0.07] bg-white/[0.015] px-[18px] py-3"
        >
          <span class="flex gap-2">
            <span class="bg-pink h-3 w-3 rounded-full" />
            <span class="bg-yellow h-3 w-3 rounded-full" />
            <span class="bg-lime h-3 w-3 rounded-full" />
          </span>
          <span
            ref="windowChromeTitleRef"
            tabindex="-1"
            class="window-chrome-title text-fg-subtle ml-[6px] truncate text-[12.5px]"
            >grimicorn-agent &mdash; zsh</span
          >
          <button
            v-if="motionAllowed"
            ref="pauseControlRef"
            class="colorful-btn pause-toggle ml-auto shrink-0 text-[12.5px]"
            :aria-pressed="contentPaused"
            @click="toggleContentPaused"
          >
            pause animations
          </button>
        </div>

        <!-- Announces why focus moved when the focused control is removed -->
        <p
          class="pause-focus-announcement sr-only"
          role="status"
          aria-live="polite"
        >
          {{ focusMoveAnnouncement }}
        </p>
        <div class="px-[18px] py-4 sm:px-6">
          <div>
            <span class="text-lime">grimicorn</span
            ><span class="text-[#737b8a]">@</span
            ><span class="text-cyan">dev</span>
            <span class="text-[#737b8a]"> ~ %</span> cat
            <span class="text-fg-muted">{{ displayPath }}</span>
          </div>
          <div class="text-[#cdcac4]">
            cat: <span class="text-fg-muted">{{ displayPath }}</span>:
            <span class="text-pink">{{ gremlinLine }}</span>
          </div>
          <div>
            <span class="text-lime">grimicorn</span
            ><span class="text-[#737b8a]">@</span
            ><span class="text-cyan">dev</span>
            <span class="text-[#737b8a]"> ~ %</span>
            <span
              class="animate-blink ml-1 inline-block h-[15px] w-[9px] bg-[#d4d4d8] align-[-2px]"
            />
          </div>
        </div>
      </div>
    </main>

    <!-- Always rendered: the privacy page is the only disclosure of the GA4
         and Sentry data flows, and analytics consent runs on the 404 too. -->
    <footer class="text-fg-dim relative mt-12 text-center text-[11px]">
      <a
        :href="PRIVACY_PAGE_PATH"
        class="hover:text-fg underline underline-offset-[3px] transition-colors"
        >privacy</a
      >
      <ConsentManageLink separated />
    </footer>
  </div>
</template>
