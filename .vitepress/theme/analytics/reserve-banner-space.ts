// Name of the custom property style.css reads for the bottom padding and scroll
// padding that keep page content clear of the fixed consent banner.
export const BANNER_HEIGHT_PROPERTY = "--consent-banner-height";

function setReservedSpace(height: number) {
  document.documentElement.style.setProperty(
    BANNER_HEIGHT_PROPERTY,
    `${height}px`,
  );
}

function clearReservedSpace() {
  document.documentElement.style.removeProperty(BANNER_HEIGHT_PROPERTY);
}

// Keeps the reserved space equal to the banner's real height while it exists
// (text wrapping and viewport resizes included) and releases it on stop. The
// value goes through the CSSOM, not a style attribute in the prerendered HTML,
// so the Content-Security-Policy is unaffected. Returns the stop function.
export function reserveSpaceFor(banner: HTMLElement) {
  // Rounded up: the banner's height is fractional, and rounding down would
  // leave a sliver of content under it.
  const measure = () =>
    setReservedSpace(Math.ceil(banner.getBoundingClientRect().height));
  measure();
  const observer = new ResizeObserver(measure);
  // border-box matches what measure() reads, so padding changes are seen too.
  observer.observe(banner, { box: "border-box" });
  return () => {
    observer.disconnect();
    clearReservedSpace();
  };
}
