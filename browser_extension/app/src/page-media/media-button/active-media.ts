// Pure media hit-testing for the overlay: locate the visible <video> under the pointer
// and measure a bound <video> without re-scanning the page.

function inViewportRect(media: HTMLVideoElement): DOMRect | null {
  if (!media.isConnected) { return null; }
  const rect = media.getBoundingClientRect();
  if (rect.width < 120 || rect.height < 80 || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) {
    return null;
  }
  return rect;
}

function isVisible(media: HTMLVideoElement): boolean {
  const style = getComputedStyle(media);
  return style.visibility !== "hidden" && parseFloat(style.opacity) !== 0;
}

// Tie-breaker when multiple visible videos overlap at the same pointer coordinate:
// playing beats paused poster, higher readyState wins, smaller box (PiP/modal) beats
// background video, and later DOM order wins on equal area.
function isPreferred(
  media: HTMLVideoElement,
  rect: DOMRect,
  best: HTMLVideoElement,
  bestRect: DOMRect,
): boolean {
  const isPlaying = !media.paused && !media.ended;
  const isBestPlaying = !best.paused && !best.ended;
  if (isPlaying !== isBestPlaying) { return isPlaying; }
  if (media.readyState !== best.readyState) { return media.readyState > best.readyState; }
  return rect.width * rect.height <= bestRect.width * bestRect.height;
}

export function mediaRect(media: HTMLVideoElement): DOMRect | null {
  const rect = inViewportRect(media);
  return rect && isVisible(media) ? rect : null;
}

export function mediaAtPoint(x: number, y: number): HTMLVideoElement | null {
  let best: HTMLVideoElement | null = null;
  let bestRect: DOMRect | null = null;
  for (const media of document.querySelectorAll<HTMLVideoElement>("video")) {
    const rect = inViewportRect(media);
    if (!rect || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) { continue; }
    if (!isVisible(media)) { continue; }
    if (!best || !bestRect || isPreferred(media, rect, best, bestRect)) {
      best = media;
      bestRect = rect;
    }
  }
  return best;
}
