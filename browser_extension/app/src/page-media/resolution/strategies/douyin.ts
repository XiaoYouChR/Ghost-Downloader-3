import {selectGeneric} from "./generic";
import {postBindAttributedUrls} from "../strategy";
import type {ResolveContext} from "../strategy";
import type {DouyinMuxedCandidate, DouyinWork, DownloadOption, Resolution, Selection} from "../../types";

const AWEME_ID = /^\d{10,25}$/;
const DOUYIN_HEADERS = {referer: "https://www.douyin.com/", origin: "https://www.douyin.com"};

function workIdFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/(?:video|note)\/(\d{10,25})(?:\/|$)/);
    if (match && AWEME_ID.test(match[1])) return match[1];
    const id = parsed.searchParams.get("modal_id") || "";
    return AWEME_ID.test(id) ? id : "";
  } catch { return ""; }
}

function isCompatible(candidate: DouyinMuxedCandidate): boolean {
  const codec = `${candidate.codec || ""} ${candidate.format || ""}`.toLowerCase();
  return !(candidate.isH265 || candidate.isBytevc1 || /hevc|h265|bytevc1/.test(codec));
}

function compareCandidates(a: DouyinMuxedCandidate, b: DouyinMuxedCandidate): number {
  const pixelsA = (a.width || 0) * (a.height || 0);
  const pixelsB = (b.width || 0) * (b.height || 0);
  if (pixelsA !== pixelsB) return pixelsB - pixelsA;
  if (isCompatible(a) !== isCompatible(b)) return isCompatible(a) ? -1 : 1;
  if ((a.bitrate || 0) !== (b.bitrate || 0)) return (b.bitrate || 0) - (a.bitrate || 0);
  return (b.size || 0) - (a.size || 0);
}

function resolutionLabel(candidate: DouyinMuxedCandidate): string {
  const short = Math.min(candidate.width || 0, candidate.height || 0);
  if (short >= 2000) return "4K";
  if (short >= 1300) return "1440p";
  if (short >= 960) return "1080p";
  if (short >= 680) return "720p";
  if (short >= 550) return "576p";
  if (short >= 500) return "540p";
  if (short >= 420) return "480p";
  if (short >= 300) return "360p";
  return "";
}

function bestByResolution(work: DouyinWork): Array<{candidate: DouyinMuxedCandidate; label: string}> {
  const grouped = new Map<string, DouyinMuxedCandidate>();
  for (const candidate of work.muxedCandidates.filter((item) => /^https?:\/\//i.test(item.url))) {
    const label = resolutionLabel(candidate);
    const key = label || "__unknown__";
    const current = grouped.get(key);
    if (!current || compareCandidates(candidate, current) < 0) grouped.set(key, candidate);
  }
  if (grouped.size > 1) grouped.delete("__unknown__");
  return [...grouped.entries()]
    .sort((a, b) => compareCandidates(a[1], b[1]))
    .map(([label, candidate]) => ({label: label === "__unknown__" ? "" : label, candidate}));
}

function currentUriHints(ctx: ResolveContext): string[] {
  const hints = postBindAttributedUrls(ctx.clicked).filter((entry) => entry.isLockedByMse).map((entry) => entry.url);
  for (const track of ctx.clicked.tracks) hints.push(...track.sourceUrls);
  return hints.filter(Boolean);
}

function findByUri(works: readonly DouyinWork[], hints: readonly string[]): DouyinWork | undefined {
  return works.find((work) => work.videoUriHints.some((hint) => hint.length >= 12 && hints.some((value) => value.includes(hint) || hint.includes(value))));
}

function coverInfo(url: string): {label: string; mime: string} {
  const lower = url.split("?", 1)[0].toLowerCase();
  if (lower.endsWith(".png")) return {label: "PNG", mime: "image/png"};
  if (lower.endsWith(".webp")) return {label: "WEBP", mime: "image/webp"};
  return {label: "JPEG", mime: "image/jpeg"};
}

function mergeWork(direct: DouyinWork, cached: DouyinWork | undefined): DouyinWork {
  if (!cached || cached === direct) return direct;
  const candidates = [...direct.muxedCandidates];
  for (const candidate of cached.muxedCandidates) if (!candidates.some((item) => item.url === candidate.url)) candidates.push(candidate);
  return {...direct, audioUrl: direct.audioUrl || cached.audioUrl, coverUrl: direct.coverUrl || cached.coverUrl, muxedCandidates: candidates};
}

function optionsFor(work: DouyinWork): {selection: Selection; options: DownloadOption[]} | null {
  const options: DownloadOption[] = bestByResolution(work).map(({candidate, label}) => ({
    id: `video:${label || "default"}`, kind: "video", label: label ? `MP4 (${label})` : "MP4", hasAudio: true, size: candidate.size,
    selection: {kind: "single", url: candidate.url.replace(/^http:\/\//i, "https://"), formKind: "muxed", mime: "video/mp4", title: work.title || undefined, headers: DOUYIN_HEADERS},
  }));
  if (work.audioUrl && /^https?:\/\//i.test(work.audioUrl)) options.push({id: "audio:mp3", kind: "audio", label: "MP3", selection: {kind: "single", url: work.audioUrl, formKind: "unknown", mime: "audio/mpeg", title: work.title || undefined, headers: DOUYIN_HEADERS}});
  if (work.coverUrl && /^https?:\/\//i.test(work.coverUrl)) { const info = coverInfo(work.coverUrl); options.push({id: `cover:${info.label}`, kind: "cover", label: info.label, selection: {kind: "single", url: work.coverUrl, formKind: "unknown", mime: info.mime, title: work.title || undefined, headers: DOUYIN_HEADERS}}); }
  const first = options.find((item) => item.kind === "video") || options[0];
  return first ? {selection: first.selection, options} : null;
}

export function selectDouyin(ctx: ResolveContext): Resolution {
  const works = ctx.douyinWorks || [];
  let work: DouyinWork | undefined;
  if (ctx.directDouyinWork) {
    const cached = works.find((item) => item.awemeId === ctx.directDouyinWork?.awemeId);
    work = bestByResolution(ctx.directDouyinWork).length ? mergeWork(ctx.directDouyinWork, cached) : cached;
  } else {
    const explicitId = workIdFromUrl(ctx.hints.linkUrl) || workIdFromUrl(ctx.pageUrl.toString());
    if (explicitId) work = works.find((item) => item.awemeId === explicitId);
    else {
      work = findByUri(works, currentUriHints(ctx));
      if (!work && ctx.hints.poster) work = works.find((item) => item.coverHints.some((hint) => hint.length >= 12 && (ctx.hints.poster.includes(hint) || hint.includes(ctx.hints.poster))));
    }
  }
  const resolved = work && optionsFor(work);
  return resolved ? {kind: "selection", selection: resolved.selection, options: resolved.options} : selectGeneric(ctx);
}
