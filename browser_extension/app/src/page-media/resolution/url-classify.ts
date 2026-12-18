// Strategies see only URL + content-type so they can't reach into background-only fields.

import {isCatCatchM3u8, isCatCatchMedia, isCatCatchMpd} from "../../shared/cat-catch";
import {parseMediaMime} from "../../shared/media-head";
import {toFileExtension, toMimeFromUrl, toUrlFilename} from "../../shared/url";

export type TrackRole = "video" | "audio" | "muxed" | "unknown";
export type ClickedVideoMatch = "same" | "other" | "unknown";

// Instagram serves DASH segments as byte-ranges over one signed URL; bytestart/byteend
// rotate per chunk, so stripping them gets the full track in one request. `_nc_rmd` is
// FB/IG's chunk-routing hint that changes per chunk without affecting auth.
const RANGE_PARAM_KEYS = ["bytestart", "byteend", "_nc_rmd"];
const VIDEO_ID_QUERY_KEYS = ["__vid", "v", "modal_id", "video_id", "id", "bvid", "aid"];
// CDN path segments are storage hashes and v/id/aid also carry cache busters, so neither can prove "other".
const OTHER_PROVING_QUERY_KEYS = ["__vid", "modal_id", "video_id", "bvid"];

export function stripRangeParams(url: string): string {
  try {
    const parsed = new URL(url);
    let isModified = false;
    for (const key of RANGE_PARAM_KEYS) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.delete(key);
        isModified = true;
      }
    }
    return isModified ? parsed.toString() : url;
  } catch {
    return url;
  }
}

export function isStreamUrl(url: string, contentType: string): boolean {
  const ext = toFileExtension(toUrlFilename(url));
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return isCatCatchM3u8(ext, mime) || isCatCatchMpd(ext, mime);
}

export function isDashSegmentUrl(url: string): boolean {
  if (url.includes("/media-audio-") || url.includes("/media-video-")) { return true; }
  return toFileExtension(toUrlFilename(url)) === "m4s";
}

export function isInstagramCdnUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname.endsWith("cdninstagram.com") || hostname.endsWith("fbcdn.net");
  } catch {
    return false;
  }
}

// Vimeo's stream manifest is JSON, so only its path tells it apart; the desktop's m3u8 pack translates it.
export function isVimeoPlaylistUrl(url: string): boolean {
  try {
    const path = new URL(url).pathname;
    return path.includes("/v2/playlist/") && path.endsWith("/playlist.json");
  } catch {
    return false;
  }
}

function parseEfg(url: string): Record<string, unknown> | null {
  try {
    const efg = new URL(url).searchParams.get("efg");
    return efg ? JSON.parse(atob(efg)) : null;
  } catch {
    return null;
  }
}

export function instagramAssetId(url: string): string {
  const id = parseEfg(url)?.xpv_asset_id;
  if (typeof id === "string") { return id; }
  if (typeof id === "number") { return String(id); }
  return "";
}

export function fbCdnBitrate(url: string): number {
  const br = parseEfg(url)?.bitrate;
  return typeof br === "number" && br > 0 ? br : 0;
}

export function fbCdnDuration(url: string): number {
  const dur = parseEfg(url)?.duration_s;
  return typeof dur === "number" && dur > 0 ? dur : 0;
}

// Facebook's player markup names its video (data-video-id), and so do that video's URLs. Read
// from the raw efg JSON: ids can pass 2^53, where JSON.parse would round them.
export function fbCdnVideoId(url: string): string {
  try {
    const efg = atob(new URL(url).searchParams.get("efg") ?? "");
    return /"video_id":\s*"?(\d+)/.exec(efg)?.[1] ?? "";
  } catch {
    return "";
  }
}

export function instagramKindOf(url: string): "video" | "audio" | "" {
  const tag = parseEfg(url)?.vencode_tag;
  if (typeof tag !== "string" || !tag) { return ""; }
  if (tag.includes("_audio")) { return "audio"; }
  if (tag.includes("dash_")) { return "video"; }
  return "";
}

function isVideoIdSegment(segment: string): boolean {
  if (segment.length < 10 || !/^[A-Za-z0-9_-]+$/.test(segment)) { return false; }
  return segment.split(/[-_]+/).some((run) => run.length >= 10);
}

export function parseUrlIdHints(url: string): Set<string> {
  const result = new Set<string>();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return result;
  }
  for (const segment of parsed.pathname.split("/")) {
    if (isVideoIdSegment(segment)) { result.add(segment); }
  }
  for (const key of VIDEO_ID_QUERY_KEYS) {
    const value = parsed.searchParams.get(key);
    if (value && value.length >= 4) { result.add(`${key}=${value}`); }
  }
  if (isInstagramCdnUrl(url)) {
    const assetId = instagramAssetId(url);
    if (assetId) { result.add(`xpv_asset_id=${assetId}`); }
  }
  return result;
}

function parseUrlIds(parsed: URL): Set<string> {
  const ids = new Set<string>();
  for (const key of VIDEO_ID_QUERY_KEYS) {
    const value = parsed.searchParams.get(key);
    if (value && value.length >= 4) { ids.add(value); }
  }
  for (const segment of parsed.pathname.split("/")) {
    if (isVideoIdSegment(segment)) { ids.add(segment); }
  }
  return ids;
}

function hasQueryId(parsed: URL, keys: string[]): boolean {
  return keys.some((key) => (parsed.searchParams.get(key)?.length ?? 0) >= 4);
}

// By value, not key: Douyin's page says modal_id=X where its CDN says __vid=X.
export function matchClickedVideoById(url: string, pageUrl: URL): ClickedVideoMatch {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "unknown";
  }
  const pageIds = parseUrlIds(pageUrl);
  if (pageIds.size === 0) { return "unknown"; }
  for (const id of parseUrlIds(parsed)) {
    if (pageIds.has(id)) { return "same"; }
  }
  const canProveOther = hasQueryId(parsed, OTHER_PROVING_QUERY_KEYS) && hasQueryId(pageUrl, OTHER_PROVING_QUERY_KEYS);
  return canProveOther ? "other" : "unknown";
}

export function classifyTrackRole(url: string, contentType: string): TrackRole {
  // ByteDance CDNs (Douyin, TikTok) tag track role in the URL path.
  if (url.includes("/media-audio-")) { return "audio"; }
  if (url.includes("/media-video-")) { return "video"; }

  const rawMime = contentType || toMimeFromUrl(url) || "";
  const mime = parseMediaMime(rawMime).mime || rawMime.toLowerCase();

  // SourceBuffer mime (`codecs=...`) wins outright: CDNs serve DASH audio as video/mp4 (Bilibili/TikTok).
  if (rawMime.toLowerCase().includes("codecs")) {
    if (mime.startsWith("video/")) { return "video"; }
    if (mime.startsWith("audio/")) { return "audio"; }
  }

  if (mime.startsWith("video/") && !isDashSegmentUrl(url)) { return "video"; }
  if (mime.startsWith("audio/")) { return "audio"; }

  const filename = toUrlFilename(url);
  const ext = toFileExtension(filename);

  // m4s never defaults to muxed — a lone audio segment would otherwise dispatch as a
  // video file. Returning "unknown" makes the strategy wait for a sibling track.
  if (ext === "m4s") {
    const lowered = `${filename} ${url}`.toLowerCase();
    if (/(^|[-_.\\/])video([-_.\\/]|$)/.test(lowered)) { return "video"; }
    if (/(^|[-_.\\/])audio([-_.\\/]|$)/.test(lowered)) { return "audio"; }
    return "unknown";
  }

  return isCatCatchMedia(ext, mime) ? "muxed" : "unknown";
}
