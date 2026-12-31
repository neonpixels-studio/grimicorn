// WebKit on macOS leaves links out of the Tab order by default (Safari exposes
// this as Settings > Advanced > "Press Tab to highlight each item on a webpage").
// Holding Option flips that setting for a single keypress, so Option+Tab reaches
// links while it's at its default, which is what Playwright's macOS WebKit
// always uses. Playwright's Linux WebKit build (what CI runs) Tab-focuses links
// by default, like Chromium and Firefox, so plain Tab is used everywhere else.
export function linkTabKeyFor(browserName: string) {
  if (browserName === "webkit" && process.platform === "darwin") {
    return "Alt+Tab";
  }
  return "Tab";
}
