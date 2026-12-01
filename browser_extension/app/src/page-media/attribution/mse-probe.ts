/*
 * Ghost Downloader — MSE attribution probe (MAIN world).
 * Proxy layout derived from cat-catch (catch-script/catch.js); upstream is GPL-3.0.
 * We post tagged, typed signals to the ISOLATED-world attribution engine instead of
 * capturing buffers. Built as a standalone IIFE bundle (see scripts/build.mjs).
 */
import {postMediaSignal} from "./attribution-signal";
import {hasMdat, isInitSegment, isMp4Head, isMp4Segment, MP4_HEAD_LIMIT, parseMdatTail, parseMp4Duration} from "./mp4";
import {isCatCatchMedia} from "../../shared/cat-catch";
import {fileExtension, filenameFromUrl, mimeFromUrl} from "../../shared/utils";
import {isVimeoPlaylistUrl} from "../resolution/url-classify";
import type {DouyinWork, DouyinMuxedCandidate} from "../types";

declare global {
  interface Window {
    __gdMseAttributionInstalled?: boolean;
  }
}

type GhostXMLHttpRequest = XMLHttpRequest & { __gdUrl?: string; __gdDone?: boolean };
type Head = { url: string; bytes: Uint8Array; hasMoov: boolean };

const DOUYIN_API_PATHS = ["/aweme/v1/web/aweme/", "/aweme/v1/web/module/feed", "/aweme/v2/web/module/feed", "/aweme/v1/web/tab/feed", "/aweme/v1/web/feed/", "/aweme/v1/web/channel/feed/", "/aweme/v1/web/follow/feed/", "/aweme/v1/web/friend/feed/", "/aweme/v1/web/aweme/favorite", "/aweme/v1/web/aweme/listcollection", "/aweme/v1/web/history/read", "/aweme/v1/web/aweme/related", "/aweme/v1/web/search/item", "/aweme/v1/web/general/search/single", "/aweme/v1/web/music/aweme"];

export function parseDouyinWorks(value: unknown): DouyinWork[] {
  const result: DouyinWork[] = [];
  const seen = new Set<string>();
  const text = (v: unknown): string => typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
  const urlList = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(urlList) : typeof value === "string" ? [douyinUrl(value)] : value && typeof value === "object" ? urlList((value as any).url_list || (value as any).urlList || (value as any).url || (value as any).uri) : [];
  const stable = (value: unknown): string => text(value).split(/[?&#]/, 1)[0];
  const candidateUrls = (entry: Record<string, any>): string[] => {
    const urls = urlList(entry.url_list || entry.url || entry.urls);
    const direct = urls.filter((url) => /^https?:\/\//i.test(url) && !/\/media-(?:video|audio)-|\.m4s(?:$|\?)/i.test(url));
    const cdn = direct.filter((url) => /douyinvod\.com|zjcdn\.com/i.test(url));
    return [...cdn, ...direct.filter((url) => !cdn.includes(url))];
  };
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") { return; }
    const item = node as Record<string, any>;
    const detail = item.aweme_detail && typeof item.aweme_detail === "object" ? item.aweme_detail : item.aweme_info && typeof item.aweme_info === "object" ? item.aweme_info : item;
    const awemeId = text(detail.aweme_id || detail.awemeId || detail.item_id);
    const video = detail.video as Record<string, any> | undefined;
    if (awemeId && video && !seen.has(awemeId)) {
      const play = (video.play_addr || {}) as Record<string, any>;
      const rawCandidates = [play, ...(Array.isArray(video.bit_rate) ? video.bit_rate : [])];
      const candidates: DouyinMuxedCandidate[] = rawCandidates.flatMap((entry: any) => {
        const playAddr = (entry?.play_addr || entry?.play_addr_h264 || entry?.play_addr_265 || entry || {}) as Record<string, any>;
        const urls = candidateUrls(playAddr);
        return urls.length ? [{ url: urls[0], urls, width: Number(playAddr.width || entry?.width) || undefined, height: Number(playAddr.height || entry?.height) || undefined, bitrate: Number(entry?.bit_rate || entry?.bitrate) || undefined, codec: text(entry?.codec || entry?.gear_name), format: text(entry?.format || playAddr.format), size: Number(playAddr.data_size || entry?.data_size || playAddr.size || entry?.size) || undefined, isH265: Boolean(entry?.is_h265), isBytevc1: Boolean(entry?.is_bytevc1) }] : [];
      });
      const audioUrls = urlList(video.play_addr?.audio_url || detail.music?.play_url?.url_list || detail.music?.play_url?.uri || detail.music?.playUrl?.urlList || detail.music?.playUrl?.uri || detail.music?.playUrl).filter((url) => /^https?:\/\//i.test(url));
      const coverCandidates = [video.origin_cover, video.cover, detail.cover].flatMap(urlList).filter((url) => /^https?:\/\//i.test(url));
      const coverUrl = coverCandidates.sort((a, b) => Number(/\.(?:jpe?g|png)(?:$|\?)/i.test(b)) - Number(/\.(?:jpe?g|png)(?:$|\?)/i.test(a)))[0];
      const coverHints = [...coverCandidates, stable(video.cover?.uri), stable(video.origin_cover?.uri)].filter(Boolean);
      const videoUriHints = [text(video.vid), text(video.video_id), `__vid=${awemeId}`, stable(play.uri), ...rawCandidates.map((entry: any) => stable(entry?.play_addr?.uri || entry?.play_addr_h264?.uri || entry?.play_addr_265?.uri || entry?.uri)), ...candidates.map((candidate) => candidate.url)].filter(Boolean);
      const desc = text(detail.desc);
      const nickname = text(detail.author?.nickname || detail.author?.unique_id);
      result.push({ awemeId, title: [nickname, desc].filter(Boolean).join(" - ").slice(0, 160), durationSec: Number(video.duration) > 0 ? Number(video.duration) / 1000 : undefined, coverHints, coverUrl, audioUrl: audioUrls[0], videoUriHints, muxedCandidates: candidates });
      seen.add(awemeId);
    }
    if (!(detail === item && awemeId && video)) {
      for (const child of Object.values(item)) {
        if (detail !== item && child === detail) { continue; }
        walk(child);
      }
    }
  };
  walk(value);
  return result;
}

function douyinUrl(value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  if (raw.startsWith("//")) { return `https:${raw}`; }
  return raw.replace(/^http:/i, "https:");
}

function collectDouyinUrls(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(collectDouyinUrls);
  if (typeof value === "string") {
    const url = douyinUrl(value);
    return /^https?:\/\//i.test(url) ? [url] : [];
  }
  if (!value || typeof value !== "object") return [];
  const entry = value as Record<string, unknown>;
  return [entry.urlList, entry.url_list, entry.url, entry.uri].flatMap(collectDouyinUrls);
}

function directDouyinWorkFromObject(value: any): DouyinWork | null {
  if (!value || typeof value !== "object") { return null; }
  const awemeId = String(value.awemeId || value.aweme_id || value.item_id || value.id || "");
  if (!/^\d{10,25}$/.test(awemeId) || Number(value.awemeType ?? value.aweme_type) === 101) { return null; }
  const video = value.video;
  if (!video && !value.awemeId && !value.aweme_id) { return null; }
  const entries = [
    ...(Array.isArray(video?.bitRateList) ? video.bitRateList : []),
    ...(Array.isArray(video?.bit_rate) ? video.bit_rate : []),
    ...(video?.playApi ? [video.playApi] : []),
    ...(video?.play_addr ? [video.play_addr] : []),
  ];
  const candidates = entries.flatMap((outer: any) => {
    const inner = outer?.playAddr || outer?.play_addr || (typeof outer === "object" ? outer : {});
    const rawUrls = (typeof outer === "string" ? outer : undefined) || inner?.urlList || inner?.url_list || inner?.url || outer?.playApi || outer?.play_addr?.url_list || [];
    const urls = (Array.isArray(rawUrls) ? rawUrls : [rawUrls]).map(douyinUrl).filter((url) => /^https?:/i.test(url) && !/\/media-(?:video|audio)-|\.m4s(?:$|\?)/i.test(url));
    const preferred = urls.sort((a, b) => Number(/douyinvod\.com|zjcdn\.com/i.test(b)) - Number(/douyinvod\.com|zjcdn\.com/i.test(a)));
    return preferred.length ? [{url: preferred[0], urls: preferred, width: Number(inner?.width || outer?.width) || undefined, height: Number(inner?.height || outer?.height) || undefined, bitrate: Number(outer?.bitRate || outer?.bitrate || outer?.bit_rate) || undefined, codec: String(outer?.codec || ""), format: String(outer?.format || outer?.gearName || outer?.gear_name || ""), size: Number(inner?.dataSize || inner?.data_size || outer?.dataSize) || undefined, isH265: Boolean(outer?.isH265 || outer?.is_h265), isBytevc1: Boolean(outer?.isBytevc1 || outer?.is_bytevc1)}] : [];
  });
  const music = value.music;
  const audioUrls = [music?.playUrl?.uri, ...(music?.playUrl?.urlList || []), music?.playUrl, music?.play_url?.uri, ...(music?.play_url?.url_list || [])].map(douyinUrl).filter((url) => /^https?:\/\//i.test(url));
  const coverCandidates = [video?.originCover, video?.origin_cover, video?.cover, value.cover].flatMap(collectDouyinUrls);
  const coverUrl = coverCandidates.sort((a, b) => Number(/\.(?:jpe?g|png)(?:$|\?)/i.test(b)) - Number(/\.(?:jpe?g|png)(?:$|\?)/i.test(a)))[0];
  const coverHints = [...coverCandidates, ...[video?.originCover, video?.origin_cover, video?.cover, value.cover].flatMap((entry: any) => typeof entry === "object" && entry ? [entry.uri] : [])].filter((hint): hint is string => typeof hint === "string");
  const videoUriHints = [awemeId, `__vid=${awemeId}`, video?.vid, video?.video_id, video?.playApi?.uri, ...entries.map((entry: any) => entry?.playAddr?.uri || entry?.play_addr?.uri || entry?.uri)].filter((hint): hint is string | number => typeof hint === "string" || typeof hint === "number").map(String).filter(Boolean);
  const nickname = value.authorInfo?.nickname || value.author?.nickname || "";
  const title = String(value.title || value.desc || "");
  return {awemeId, title: [nickname, title].filter(Boolean).join(" - ").slice(0, 160), coverHints, coverUrl, audioUrl: audioUrls[0], videoUriHints, muxedCandidates: candidates};
}

export function extractDouyinWorkFromElement(element: Element): DouyinWork | null {
  let fallback: DouyinWork | null = null;
  const inspect = (node: any): DouyinWork | null => {
    const keys = Object.keys(node || {}).filter((key) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$") || key.startsWith("__reactProps$"));
    for (const key of keys) {
      let current = node[key];
      for (let depth = 0; current && depth < 40; depth += 1, current = current.return) {
        const props = current.memoizedProps || current.props || current;
        const values = [props, props.awemeInfo, props.info, props.itemInfo, props.aweme, props.awemeDetail, props.aweme_detail, props.aweme_info, props.data?.awemeInfo, props.data?.info, props.data?.aweme, props.children?.props?.info, props.children?.props?.awemeInfo, props.children?.props?.itemInfo, props.children?.props?.data?.awemeInfo, ...(Array.isArray(props.children) ? props.children.map((child: any) => child?.props?.info || child?.props?.awemeInfo || child?.props?.itemInfo) : [])];
        for (const value of values) {
          const work = directDouyinWorkFromObject(value);
          if (!work) { continue; }
          if (work.muxedCandidates.length > 0 && (!fallback || work.awemeId === fallback.awemeId)) { return work; }
          if (work.muxedCandidates.length === 0 && !fallback) { fallback = work; }
        }
      }
    }
    return null;
  };
  let current: Element | null = element;
  for (let depth = 0; current && depth < 15; depth += 1, current = current.parentElement) { const work = inspect(current); if (work) { return work; } }
  return fallback;
}

export function extractDouyinSsr(): void {
  document.querySelectorAll("script#RENDER_DATA").forEach((script) => {
    const raw = script.textContent || "";
    try { emitDouyin(JSON.parse(raw)); } catch {
      try { emitDouyin(JSON.parse(decodeURIComponent(raw))); } catch { /* SSR 数据尚未可用 */ }
    }
  });
}

function emitDouyin(value: unknown): void {
  for (const work of parseDouyinWorks(value)) { postMediaSignal({ kind: "douyin_work", work }); }
}

function isDouyinApi(url: string): boolean {
  if (!/douyin\.com$/i.test(location.hostname) && !/\.douyin\.com$/i.test(location.hostname)) { return false; }
  try { const path = new URL(url, location.href).pathname; return DOUYIN_API_PATHS.some((prefix) => path.startsWith(prefix)); } catch { return false; }
}

const MDAT_TAIL_LENGTH = 32;
const HEADS_CAP = 16;
const PER_URL_HEADS_CAP = 2;

(function installGhostDownloaderMseAttribution() {
  if (window.__gdMseAttributionInstalled) { return; }
  window.__gdMseAttributionInstalled = true;

  if (/douyin\.com$/i.test(location.hostname) || /\.douyin\.com$/i.test(location.hostname)) {
    if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", extractDouyinSsr, {once: true}); } else { extractDouyinSsr(); }
    window.addEventListener("message", (event) => {
      const data = event.data as { [key: string]: unknown } | null;
      if (!data || data.__gdMediaSignal !== true || data.kind !== "douyin_probe_request" || typeof data.token !== "string") { return; }
      const target = document.querySelector(`[data-gd-probe-token="${CSS.escape(data.token)}"]`);
      const work = target ? extractDouyinWorkFromElement(target) : null;
      postMediaSignal({kind: "douyin_probe_result", token: data.token, work});
    });
  }

  const mediaSourceIdByInstance = new WeakMap<MediaSource, string>();
  let mediaSourceCounter = 0;

  // Remuxing players (TikTok) copy sample bytes verbatim, so the MP4 heads they fetched name where appended samples came from.
  const recentHeads: Head[] = [];

  function addHead(url: string, bytes: Uint8Array, hasMoov: boolean): Head {
    let sameUrlCount = 0;
    let oldestSameUrlIndex = -1;
    for (let i = 0; i < recentHeads.length; i += 1) {
      if (recentHeads[i].url === url) {
        sameUrlCount += 1;
        if (oldestSameUrlIndex < 0) { oldestSameUrlIndex = i; }
      }
    }
    if (sameUrlCount >= PER_URL_HEADS_CAP && oldestSameUrlIndex >= 0) {
      recentHeads.splice(oldestSameUrlIndex, 1);
    }
    const head = { url, bytes, hasMoov };
    recentHeads.push(head);
    if (recentHeads.length > HEADS_CAP) { recentHeads.shift(); }
    return head;
  }

  function isMediaRequest(url: string, contentType: string): boolean {
    if (!/^https?:/i.test(url)) { return false; }
    const mime = contentType.split(";")[0]?.trim().toLowerCase() || mimeFromUrl(url);
    return isCatCatchMedia(fileExtension(filenameFromUrl(url)), mime);
  }

  function hasRangeParam(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.searchParams.has("bytestart") || parsed.searchParams.has("byteend");
    } catch {
      return false;
    }
  }

  // Repeated silent AAC frames are byte-identical across unrelated videos.
  function isDistinctive(tail: Uint8Array): boolean {
    return new Set(tail).size >= MDAT_TAIL_LENGTH / 2;
  }

  function hasBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
    for (let i = haystack.indexOf(needle[0]); i >= 0 && i + needle.length <= haystack.length; i = haystack.indexOf(needle[0], i + 1)) {
      let j = 1;
      while (j < needle.length && haystack[i + j] === needle[j]) { j += 1; }
      if (j === needle.length) { return true; }
    }
    return false;
  }

  // Hook each MediaSource instance, never MediaSource.prototype: CCTV's player stops
  // decrypting video when its prototype methods are not native.
  if (typeof window.URL?.createObjectURL === "function" && typeof window.MediaSource !== "undefined") {
    const originalCreateObjectUrl = window.URL.createObjectURL;
    window.URL.createObjectURL = function patchedCreateObjectURL(source: Blob | MediaSource): string {
      const url = originalCreateObjectUrl(source);
      if (!(source instanceof MediaSource)) { return url; }
      let mediaSourceId = mediaSourceIdByInstance.get(source);
      if (mediaSourceId == null) {
        mediaSourceCounter += 1;
        const id = `ms-${mediaSourceCounter}`;
        mediaSourceId = id;
        mediaSourceIdByInstance.set(source, id);
        try {
          const originalAddSourceBuffer = source.addSourceBuffer;
          source.addSourceBuffer = function patchedAddSourceBuffer(this: MediaSource, mimeType: string): SourceBuffer {
            const sourceBuffer = originalAddSourceBuffer.call(this, mimeType);
            postMediaSignal({ kind: "mse_source_buffer_added", mediaSourceId: id, mimeType });
            try {
              const originalAppendBuffer = sourceBuffer.appendBuffer;
              let sourceUrls: string[] = [];
              let isProgressiveLocked = false;
              sourceBuffer.appendBuffer = function patchedAppendBuffer(this: SourceBuffer, data: BufferSource): void {
                try {
                  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
                  if (isInitSegment(bytes)) {
                    // An init segment starts the next video in a reused SourceBuffer, so the old match must not outlive it.
                    if (sourceUrls.length > 0) { postMediaSignal({ kind: "mse_buffer_matched", mediaSourceId: id, mimeType, urls: [] }); }
                    sourceUrls = [];
                    isProgressiveLocked = false;
                  }
                  const tail = !isProgressiveLocked ? parseMdatTail(bytes, MDAT_TAIL_LENGTH) : undefined;
                  if (tail && isDistinctive(tail)) {
                    const matches = recentHeads.filter((head) => hasBytes(head.bytes, tail));
                    const found = [...new Set(matches.map((head) => head.url))];
                    if (found.length > 0) {
                      const narrowed = sourceUrls.length === 0 ? found : sourceUrls.filter((url) => found.includes(url));
                      // Progressive MP4s stay strictly narrowing-only so TikTok shared-sound reels cannot flip;
                      // range-sliced DASH segments switch when CDN failover or ABR moves to another URL.
                      const next = narrowed.length > 0 ? narrowed : (matches.every((head) => !head.hasMoov) ? found : []);
                      if (next.length > 0 && (next.length !== sourceUrls.length || next.some((u, i) => u !== sourceUrls[i]))) {
                        sourceUrls = next;
                        isProgressiveLocked = next.length === 1 && matches.some((head) => head.url === next[0] && head.hasMoov);
                        postMediaSignal({ kind: "mse_buffer_matched", mediaSourceId: id, mimeType, urls: sourceUrls });
                      }
                    }
                  }
                } catch { /* Detached buffer. */ }
                if (sourceUrls.length !== 1) {
                  postMediaSignal({ kind: "mse_buffer_appended", mediaSourceId: id, mimeType });
                }
                return originalAppendBuffer.call(this, data);
              };
            } catch {
              // Frozen SourceBuffer prototype on some players.
            }
            return sourceBuffer;
          };
        } catch {
          // Frozen MediaSource prototype on some players.
        }
      }
      postMediaSignal({ kind: "mse_objecturl", mediaSourceId, objectUrl: url });
      return url;
    };
  }

  function toBytes(chunks: Uint8Array[]): Uint8Array {
    if (chunks.length === 1) { return chunks[0]; }
    const all = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length; }
    return all;
  }

  // An MP4's moov duration tells this file's video apart from a prefetched sibling's.
  async function probeContent(response: Response, url: string): Promise<void> {
    if (!/^https?:/i.test(url)) { return; }
    const contentLength = parseInt(response.headers.get("content-length") || "", 10);
    const contentType = response.headers.get("content-type") || "";
    if (/^(application\/(json|ld\+json|javascript|x-javascript|wasm|x-www-form-urlencoded|grpc)|text\/(html|css|javascript|event-stream)|image\/|font\/)/i.test(contentType)) { return; }
    if (contentLength > 2_000_000 && !/^(video|audio)\/|octet-stream/i.test(contentType)) { return; }
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      reader = response.clone().body?.getReader();
    } catch { return; /* Opaque response — clone() throws. */ }
    if (!reader) { return; }
    const isRangeSlice = response.status === 206 || hasRangeParam(url);
    const chunks: Uint8Array[] = [];
    let size = 0;
    let mp4Head: Head | undefined;
    try {
      while (size < MP4_HEAD_LIMIT) {
        const { done, value } = await reader.read();
        if (done || !value) { break; }
        chunks.push(value);
        size += value.length;
        const current = toBytes(chunks);
        if (current.length < 8) { continue; }
        // One chunk settles an m3u8; MP4 heads and range segments stay open up to MP4_HEAD_LIMIT for sample matching.
        if (!isMp4Head(current) && !(isRangeSlice && isMp4Segment(current))) { break; }
        // Grown chunk by chunk: the player may append first segments before the head finishes arriving.
        if (hasMdat(current)) {
          const hasMoov = isInitSegment(current);
          if (mp4Head) {
            mp4Head.bytes = current;
            mp4Head.hasMoov = hasMoov;
          } else {
            mp4Head = addHead(url, current, hasMoov);
          }
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    const head = mp4Head?.bytes ?? toBytes(chunks);
    const duration = parseMp4Duration(head);
    if (duration !== undefined) {
      postMediaSignal({ kind: "media_duration", url, duration });
      return;
    }
    if (head[0] !== 0x23) { return; }
    const text = new TextDecoder().decode(head);
    if (!text.startsWith("#EXTM3U")) { return; }
    postMediaSignal({
      kind: "stream_detected",
      url,
      isMaster: text.includes("#EXT-X-STREAM-INF"),
    });
  }

  if (typeof window.fetch === "function") {
    const originalFetch = window.fetch;
    window.fetch = function patchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : String(input ?? "");
      const promise = originalFetch(input, init);
      promise.then((response) => {
        try {
          if (!response || !response.ok) { return; }
          const resolvedUrl = response.url || url;
          if (isDouyinApi(resolvedUrl) && /json/i.test(response.headers?.get?.("content-type") || "")) { response.clone().json().then(emitDouyin).catch(() => {}); }
          if (isVimeoPlaylistUrl(resolvedUrl)) { postMediaSignal({ kind: "stream_detected", url: resolvedUrl, isMaster: true }); }
          const contentType = response.headers?.get?.("content-type") ?? "";
          if (isMediaRequest(resolvedUrl, contentType)) {
            postMediaSignal({
              kind: "request_completed",
              url: resolvedUrl,
              contentType,
            });
          }
          probeContent(response, resolvedUrl).catch(() => {});
        } catch {
          // Opaque response.
        }
      }).catch(() => {});
      return promise;
    };
  }

  try {
    const hookedXhrs = new WeakSet<XMLHttpRequest>();
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function patchedOpen(this: GhostXMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]): void {
      this.__gdUrl = String(url);
      this.__gdDone = false;
      if (!hookedXhrs.has(this)) {
        hookedXhrs.add(this);
        const xhr = this;
        // Fire on readystatechange DONE (before load / loadend) so recentHeads and request_completed
        // land before players appendBuffer synchronously inside onload.
        xhr.addEventListener("readystatechange", () => {
          if (xhr.readyState !== 4 || xhr.__gdDone) { return; }
          xhr.__gdDone = true;
          if (xhr.status < 200 || xhr.status >= 300) { return; }
          const resolvedUrl = xhr.responseURL || xhr.__gdUrl || "";
          if (isDouyinApi(resolvedUrl) && (xhr.responseType === "" || xhr.responseType === "text")) { try { emitDouyin(JSON.parse(xhr.responseText)); } catch { /* 非 JSON 响应 */ } }
          if (isVimeoPlaylistUrl(resolvedUrl)) { postMediaSignal({ kind: "stream_detected", url: resolvedUrl, isMaster: true }); }
          let contentType = "";
          try {
            contentType = xhr.getResponseHeader?.("content-type") ?? "";
            if (isMediaRequest(resolvedUrl, contentType)) {
              postMediaSignal({
                kind: "request_completed",
                url: resolvedUrl,
                contentType,
              });
            }
          } catch {
            // Opaque response.
          }
          try {
            if ((xhr.responseType === "" || xhr.responseType === "text") && xhr.responseText?.startsWith("#EXTM3U")) {
              postMediaSignal({
                kind: "stream_detected",
                url: resolvedUrl,
                isMaster: xhr.responseText.includes("#EXT-X-STREAM-INF"),
              });
            }
          } catch { /* responseText throws on non-text responseType. */ }
          try {
            if (xhr.responseType === "arraybuffer" && xhr.response instanceof ArrayBuffer) {
              const preview = new Uint8Array(xhr.response, 0, Math.min(xhr.response.byteLength, 16));
              const isRangeSlice = xhr.status === 206 || hasRangeParam(resolvedUrl);
              if (isMp4Head(preview) || (isRangeSlice && isMp4Segment(preview))) {
                const head = new Uint8Array(xhr.response.slice(0, MP4_HEAD_LIMIT));
                if (hasMdat(head)) { addHead(resolvedUrl, head, isInitSegment(head)); }
                const duration = parseMp4Duration(head);
                if (duration !== undefined) { postMediaSignal({ kind: "media_duration", url: resolvedUrl, duration }); }
              }
            }
          } catch { /* Detached buffer — the player transferred it to a worker. */ }
        });
      }
      return (originalOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
    };
  } catch {
    // Frozen XHR prototype on some players.
  }
})();
