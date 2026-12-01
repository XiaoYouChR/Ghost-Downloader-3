import {selectGeneric} from "./generic";
import {postBindAttributedUrls} from "../strategy";
import type {ResolveContext} from "../strategy";
import type {DouyinMuxedCandidate, DouyinWork, Resolution} from "../../types";

const AWEME_ID = /^\d{10,25}$/;

function workIdFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const pathMatch = parsed.pathname.match(/\/(?:video|note)\/(\d{10,25})(?:\/|$)/);
    if (pathMatch && AWEME_ID.test(pathMatch[1])) { return pathMatch[1]; }
    const modalId = parsed.searchParams.get("modal_id") || "";
    return AWEME_ID.test(modalId) ? modalId : "";
  } catch { return ""; }
}

function isCompatible(candidate: DouyinMuxedCandidate): boolean {
  const codec = `${candidate.codec || ""} ${candidate.format || ""}`.toLowerCase();
  return !(candidate.isH265 || candidate.isBytevc1 || /hevc|h265|bytevc1/.test(codec));
}

function compareCandidates(a: DouyinMuxedCandidate, b: DouyinMuxedCandidate): number {
  const pixelsA = (a.width || 0) * (a.height || 0);
  const pixelsB = (b.width || 0) * (b.height || 0);
  if (pixelsA !== pixelsB) { return pixelsB - pixelsA; }
  if (isCompatible(a) !== isCompatible(b)) { return isCompatible(a) ? -1 : 1; }
  if ((a.bitrate || 0) !== (b.bitrate || 0)) { return (b.bitrate || 0) - (a.bitrate || 0); }
  return (b.size || 0) - (a.size || 0);
}

function bestCandidate(work: DouyinWork): DouyinMuxedCandidate | undefined {
  return work.muxedCandidates
    .filter((candidate) => /^https?:\/\//i.test(candidate.url) && !/^(blob:|data:)/i.test(candidate.url))
    .sort(compareCandidates)[0];
}

function currentUriHints(ctx: ResolveContext): string[] {
  const hints = postBindAttributedUrls(ctx.clicked).filter((entry) => entry.isLockedByMse).map((entry) => entry.url);
  for (const track of ctx.clicked.tracks) { hints.push(...track.sourceUrls); }
  return hints.filter(Boolean);
}

function findByUri(works: readonly DouyinWork[], hints: readonly string[]): DouyinWork | undefined {
  return works.find((work) => work.videoUriHints.some((hint) => hint.length >= 12 && hints.some((value) => value.includes(hint) || hint.includes(value))));
}

export function selectDouyin(ctx: ResolveContext): Resolution {
  const works = ctx.douyinWorks || [];
  if (ctx.directDouyinWork) {
    const work = bestCandidate(ctx.directDouyinWork)
      ? ctx.directDouyinWork
      : works.find((item) => item.awemeId === ctx.directDouyinWork?.awemeId);
    const candidate = work && bestCandidate(work);
    if (candidate) {
      return { kind: "selection", selection: { kind: "single", url: candidate.url.replace(/^http:\/\//i, "https://"), formKind: "muxed", mime: "video/mp4", title: work.title || undefined, headers: { referer: "https://www.douyin.com/", origin: "https://www.douyin.com" } } };
    }
    return selectGeneric(ctx);
  }
  const explicitId = workIdFromUrl(ctx.hints.linkUrl) || workIdFromUrl(ctx.pageUrl.toString());
  let work: DouyinWork | undefined;
  if (explicitId) {
    work = works.find((item) => item.awemeId === explicitId);
  } else {
    work = findByUri(works, currentUriHints(ctx));
    if (!work && ctx.hints.poster) {
      work = works.find((item) => item.coverHints.some((hint) => hint && (ctx.hints.poster.includes(hint) || hint.includes(ctx.hints.poster))));
    }
  }
  const candidate = work && bestCandidate(work);
  if (work && candidate) {
    return { kind: "selection", selection: { kind: "single", url: candidate.url.replace(/^http:\/\//i, "https://"), formKind: "muxed", mime: "video/mp4", title: work.title || undefined, headers: { referer: "https://www.douyin.com/", origin: "https://www.douyin.com" } } };
  }
  return selectGeneric(ctx);
}
