// Pure media discovery for the overlay: locate the <video> the user most likely wants
// to download. Split out of overlay.ts so the overlay owns only UI + messaging, not the
// scoring heuristic that picks which video is "active".

export type ActiveMedia = { media: HTMLVideoElement; rect: DOMRect; score: number };

function isElementVisible(media: HTMLVideoElement): boolean {
  if (typeof getComputedStyle !== "function") { return true; }
  const style = getComputedStyle(media);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
    return false;
  }
  const opacity = parseFloat(style.opacity);
  return !Number.isFinite(opacity) || opacity > 0.01;
}

function mediaRect(media: HTMLVideoElement): DOMRect | null {
  if (!isElementVisible(media)) { return null; }
  const rect = media.getBoundingClientRect();
  if (rect.width < 120 || rect.height < 80 || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) {
    return null;
  }
  return rect;
}

// Digit slots: playing (1e9) beats readyState (1e6) beats viewport area, so the user's
// active video always wins over a paused full-screen poster.
function mediaScore(media: HTMLVideoElement, rect: DOMRect): number {
  const playing = !media.paused && !media.ended ? 1_000_000_000 : 0;
  return playing + media.readyState * 1_000_000 + rect.width * rect.height;
}

function isPointInRect(x: number, y: number, rect: DOMRect): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function hitRankAtPoint(media: HTMLVideoElement, stack: Element[]): number {
  if (stack.length === 0) { return Infinity; }
  const directIndex = stack.indexOf(media);
  if (directIndex !== -1) { return directIndex; }
  const topEl = stack[0];
  if (topEl && (media.contains(topEl) || Boolean(media.parentElement?.contains(topEl)))) {
    return 0.5;
  }
  return Infinity;
}

export function findActiveMedia(point?: { x: number; y: number }): ActiveMedia | null {
  const candidates: ActiveMedia[] = [];
  for (const media of Array.from(document.querySelectorAll<HTMLVideoElement>("video"))) {
    const rect = mediaRect(media);
    if (!rect) { continue; }
    candidates.push({ media, rect, score: mediaScore(media, rect) });
  }
  if (candidates.length === 0) { return null; }

  if (point && point.x >= 0 && point.y >= 0) {
    const hovered = candidates.filter((c) => isPointInRect(point.x, point.y, c.rect));
    if (hovered.length > 0) {
      const stack = typeof document.elementsFromPoint === "function"
        ? document.elementsFromPoint(point.x, point.y)
        : [];
      let best = hovered[0];
      let bestRank = hitRankAtPoint(best.media, stack);
      for (let i = 1; i < hovered.length; i++) {
        const candidate = hovered[i];
        const rank = hitRankAtPoint(candidate.media, stack);
        if (rank < bestRank || (rank === bestRank && candidate.score > best.score)) {
          best = candidate;
          bestRank = rank;
        }
      }
      return best;
    }
  }

  let selected = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (candidates[i].score > selected.score) {
      selected = candidates[i];
    }
  }
  return selected;
}
