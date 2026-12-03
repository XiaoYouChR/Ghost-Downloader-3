/*
 * Ghost Downloader — MSE attribution probe (MAIN world).
 * Proxy layout derived from cat-catch (catch-script/catch.js); upstream is GPL-3.0.
 * We post tagged, typed signals to the ISOLATED-world attribution engine instead of
 * capturing buffers. Built as a standalone IIFE bundle (see scripts/build.mjs).
 */
import {postMediaSignal} from "./attribution-signal";
import {MP4_HEAD_LIMIT, isInitSegment, parseMdatTail, parseMediaHead, type MediaHeadMeta} from "./media-head";
import {isCatCatchMedia} from "../../shared/cat-catch";
import {fileExtension, filenameFromUrl, mimeFromUrl} from "../../shared/utils";
import {isVimeoPlaylistUrl} from "../resolution/url-classify";

declare global {
  interface Window {
    __gdMseAttributionInstalled?: boolean;
  }
}

type GhostXMLHttpRequest = XMLHttpRequest & { __gdUrl?: string; __gdMethod?: string; __gdDone?: boolean };
type Head = { url: string; bytes: Uint8Array; hasMoov: boolean };

const MDAT_TAIL_LENGTH = 32;
const HEADS_CAP = 16;
const PER_URL_HEADS_CAP = 2;
const TEXT_HEAD_LIMIT = 64 * 1024;
const STATIC_ASSET_EXTENSIONS = new Set([
  "js", "css", "json", "png", "jpg", "jpeg", "gif", "webp", "svg", "woff", "woff2", "html", "ico",
]);

(function installGhostDownloaderMseAttribution() {
  if (window.__gdMseAttributionInstalled) { return; }
  window.__gdMseAttributionInstalled = true;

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
                  const isInit = isInitSegment(bytes);
                  if (isInit) {
                    // An init segment starts the next video in a reused SourceBuffer, so the old match must not outlive it.
                    if (sourceUrls.length > 0) { postMediaSignal({ kind: "mse_buffer_matched", mediaSourceId: id, mimeType, urls: [] }); }
                    sourceUrls = [];
                    isProgressiveLocked = false;
                  }
                  if (!isProgressiveLocked && recentHeads.length > 0) {
                    const tail = parseMdatTail(bytes, MDAT_TAIL_LENGTH);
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
                  }
                  if (isInit && sourceUrls.length === 1) {
                    const probe = parseMediaHead(bytes);
                    if (probe.meta) {
                      postMediaSignal({ kind: "media_head_parsed", url: sourceUrls[0], meta: probe.meta });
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

  // Parse MP4/WebM/HLS/DASH headers off the first bytes the player fetched, with zero extra requests.
  async function probeContent(response: Response, url: string): Promise<void> {
    if (!/^https?:/i.test(url)) { return; }
    if (!response.body || response.type === "opaque" || response.status === 204) { return; }
    const contentLength = parseInt(response.headers.get("content-length") || "", 10);
    if (contentLength === 0) { return; }
    const contentType = response.headers.get("content-type") || "";
    if (/^(application\/(json|ld\+json|javascript|x-javascript|wasm|x-www-form-urlencoded|grpc)|text\/(html|css|javascript|event-stream)|image\/|font\/)/i.test(contentType)) { return; }
    const ext = fileExtension(filenameFromUrl(url));
    if (STATIC_ASSET_EXTENSIONS.has(ext) && !isMediaRequest(url, contentType)) { return; }
    if (contentLength > 2_000_000 && !/^(video|audio)\/|octet-stream/i.test(contentType) && !isMediaRequest(url, contentType)) { return; }

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      reader = response.clone().body?.getReader();
    } catch { return; /* Opaque response — clone() throws. */ }
    if (!reader) { return; }

    let mp4Head: Head | undefined;
    let lastMeta: MediaHeadMeta | undefined;
    let lastMp4: { hasMoov: boolean; hasMdat: boolean } | undefined;
    let bytesRead = 0;
    let reachedEof = false;
    const syncMp4Head = (slice: Uint8Array, hasMoov: boolean) => {
      if (mp4Head) {
        mp4Head.bytes = slice;
        mp4Head.hasMoov = hasMoov;
      } else {
        mp4Head = addHead(url, slice, hasMoov);
      }
    };

    try {
      const firstRead = await reader.read();
      if (firstRead.done || !firstRead.value || firstRead.value.length === 0) { return; }
      const first = firstRead.value.length > MP4_HEAD_LIMIT
        ? firstRead.value.slice(0, MP4_HEAD_LIMIT)
        : firstRead.value;
      bytesRead = first.length;
      let probe = parseMediaHead(first, url);
      if (probe.status === "unsupported") { return; }
      if (probe.meta) { lastMeta = probe.meta; }
      lastMp4 = probe.mp4;
      if (probe.mp4?.hasMdat) { syncMp4Head(first, probe.mp4.hasMoov); }

      let limitBytes = probe.limitBytes ?? MP4_HEAD_LIMIT;
      if (probe.status !== "done" && first.length < limitBytes) {
        const capacity = Math.min(limitBytes, Math.max(first.length, contentLength > 0 ? contentLength : limitBytes));
        let buf = new Uint8Array(capacity);
        let offset = first.length;
        buf.set(first, 0);
        if (mp4Head) { mp4Head.bytes = buf.subarray(0, offset); }

        while (offset < limitBytes) {
          const { done, value } = await reader.read();
          if (done) { reachedEof = true; break; }
          if (!value || value.length === 0) { continue; }
          let copied = Math.min(value.length, limitBytes - offset);
          if (offset + copied > buf.length) {
            const grown = new Uint8Array(limitBytes);
            grown.set(buf.subarray(0, offset), 0);
            buf = grown;
          }
          buf.set(value.subarray(0, copied), offset);
          offset += copied;
          bytesRead = offset;

          probe = parseMediaHead(buf.subarray(0, offset), url);
          if (probe.status === "unsupported") { return; }
          if (probe.limitBytes && probe.limitBytes > limitBytes) {
            limitBytes = probe.limitBytes;
            const extra = Math.min(value.length - copied, limitBytes - offset);
            if (extra > 0) {
              if (offset + extra > buf.length) {
                const grown = new Uint8Array(limitBytes);
                grown.set(buf.subarray(0, offset), 0);
                buf = grown;
              }
              buf.set(value.subarray(copied, copied + extra), offset);
              offset += extra;
              bytesRead = offset;
              probe = parseMediaHead(buf.subarray(0, offset), url);
              if (probe.status === "unsupported") { return; }
            }
          }
          if (probe.meta) { lastMeta = probe.meta; }
          lastMp4 = probe.mp4;
          if (probe.mp4?.hasMdat) { syncMp4Head(buf.subarray(0, offset), probe.mp4.hasMoov); }
          if (probe.status === "done") { break; }
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }

    const isFullSmallBody = reachedEof
      || (contentLength > 0 && contentLength <= MP4_HEAD_LIMIT && bytesRead >= contentLength);
    if (lastMeta && response.status !== 206 && isFullSmallBody && lastMp4?.hasMoov && !lastMp4.hasMdat) {
      lastMeta = { ...lastMeta, isStreamPart: true };
    }
    if (lastMeta) {
      postMediaSignal({ kind: "media_head_parsed", url, meta: lastMeta });
    }
  }

  function isBodylessMethod(method: string | undefined): boolean {
    const upper = (method || "GET").toUpperCase();
    return upper === "HEAD" || upper === "OPTIONS";
  }

  if (typeof window.fetch === "function") {
    const originalFetch = window.fetch;
    window.fetch = function patchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (isBodylessMethod(method)) { return originalFetch(input, init); }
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
          if (isVimeoPlaylistUrl(resolvedUrl)) {
            postMediaSignal({ kind: "media_head_parsed", url: resolvedUrl, meta: { isMaster: true } });
          }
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
      this.__gdMethod = String(method || "GET");
      this.__gdDone = false;
      if (!hookedXhrs.has(this)) {
        hookedXhrs.add(this);
        const xhr = this;
        // Fire on readystatechange DONE (before load / loadend) so recentHeads and request_completed
        // land before players appendBuffer synchronously inside onload.
        xhr.addEventListener("readystatechange", () => {
          if (xhr.readyState !== 4 || xhr.__gdDone) { return; }
          xhr.__gdDone = true;
          if (isBodylessMethod(xhr.__gdMethod)) { return; }
          if (xhr.status < 200 || xhr.status >= 300) { return; }
          const resolvedUrl = xhr.responseURL || xhr.__gdUrl || "";
          if (isVimeoPlaylistUrl(resolvedUrl)) {
            postMediaSignal({ kind: "media_head_parsed", url: resolvedUrl, meta: { isMaster: true } });
          }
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
            if (xhr.responseType === "" || xhr.responseType === "text") {
              const text = xhr.responseText;
              if (text && /^(?:#EXTM3U|<MPD\b|<\?xml\b)/i.test(text.slice(0, 64).replace(/^\uFEFF/, "").trimStart())) {
                const bytes = new TextEncoder().encode(text.slice(0, TEXT_HEAD_LIMIT));
                const probe = parseMediaHead(bytes, resolvedUrl);
                if (probe.meta) {
                  postMediaSignal({ kind: "media_head_parsed", url: resolvedUrl, meta: probe.meta });
                }
              }
            }
          } catch { /* responseText throws on non-text responseType. */ }
          try {
            if (xhr.responseType === "arraybuffer" && xhr.response instanceof ArrayBuffer && xhr.response.byteLength >= 8) {
              const view = new Uint8Array(xhr.response, 0, Math.min(xhr.response.byteLength, MP4_HEAD_LIMIT));
              const probe = parseMediaHead(view, resolvedUrl);
              if (probe.mp4?.hasMdat) {
                addHead(resolvedUrl, view.slice(), probe.mp4.hasMoov);
              }
              if (probe.meta) {
                const meta = xhr.status !== 206
                  && xhr.response.byteLength <= MP4_HEAD_LIMIT
                  && probe.mp4?.hasMoov
                  && !probe.mp4.hasMdat
                  ? { ...probe.meta, isStreamPart: true }
                  : probe.meta;
                postMediaSignal({ kind: "media_head_parsed", url: resolvedUrl, meta });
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
