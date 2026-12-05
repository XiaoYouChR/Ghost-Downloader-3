/*
 * Ghost Downloader — MSE attribution probe (MAIN world).
 * Proxy layout derived from cat-catch (catch-script/catch.js); upstream is GPL-3.0.
 * Built as a standalone IIFE bundle (see scripts/build.mjs).
 */
import {isCatCatchMedia} from "../../shared/cat-catch";
import {MP4_HEAD_LIMIT, isInitSegment, parseMdatTail, parseMediaBytes, readMediaHead} from "../../shared/media-head";
import {toFileExtension, toMimeFromUrl, toUrlFilename} from "../../shared/url";
import {isVimeoPlaylistUrl} from "../resolution/url-classify";
import {postMediaSignal} from "./attribution-signal";

declare global {
  interface Window {
    __gdMseAttributionInstalled?: boolean;
  }
}

type GhostXMLHttpRequest = XMLHttpRequest & { __gdUrl?: string; __gdMethod?: string; __gdIsDone?: boolean };
type Head = { url: string; bytes: Uint8Array; hasMoov: boolean };

const MDAT_TAIL_LENGTH = 32;
const HEADS_CAP = 16;
const PER_URL_HEADS_CAP = 2;
const TEXT_HEAD_LIMIT = 64 * 1024;
const STATIC_ASSET_EXTENSIONS = new Set([
  "js", "css", "json", "png", "jpg", "jpeg", "gif", "webp", "svg", "woff", "woff2", "html", "ico",
]);
const NON_MEDIA_MIME_RE = /^(application\/(json|ld\+json|javascript|x-javascript|wasm|x-www-form-urlencoded|grpc)|text\/(html|css|javascript|event-stream)|image\/|font\/)/i;

function isHttpUrl(url: string): boolean {
  return /^https?:/i.test(url);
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

function isBodylessMethod(method?: string): boolean {
  const upper = (method || "GET").toUpperCase();
  return upper === "HEAD" || upper === "OPTIONS";
}

function isMediaRequest(url: string, contentType: string): boolean {
  if (!isHttpUrl(url)) { return false; }
  const mime = contentType.split(";")[0]?.trim().toLowerCase() || toMimeFromUrl(url);
  return isCatCatchMedia(toFileExtension(toUrlFilename(url)), mime);
}

(function installGhostDownloaderMseAttribution(): void {
  if (window.__gdMseAttributionInstalled) { return; }
  window.__gdMseAttributionInstalled = true;

  const mediaSourceIdByInstance = new WeakMap<MediaSource, string>();
  let mediaSourceCounter = 0;
  // Remuxing players (TikTok) copy sample bytes verbatim, so fetched MP4 heads identify appended samples.
  const recentHeads: Head[] = [];

  function addHead(url: string, bytes: Uint8Array, hasMoov: boolean): Head {
    if (recentHeads.filter((h) => h.url === url).length >= PER_URL_HEADS_CAP) {
      recentHeads.splice(recentHeads.findIndex((h) => h.url === url), 1);
    }
    const head = { url, bytes, hasMoov };
    recentHeads.push(head);
    if (recentHeads.length > HEADS_CAP) { recentHeads.shift(); }
    return head;
  }

  function onRequestCompleted(url: string, contentType: string): void {
    if (isVimeoPlaylistUrl(url)) {
      postMediaSignal({ kind: "media_head_parsed", url, patch: { isMaster: true } });
    }
    if (isMediaRequest(url, contentType)) {
      postMediaSignal({ kind: "request_completed", url, contentType });
    }
  }

  function patchSourceBuffer(sourceBuffer: SourceBuffer, mediaSourceId: string, mimeType: string): void {
    try {
      const originalAppendBuffer = sourceBuffer.appendBuffer;
      let sourceUrls: string[] = [];
      let isProgressiveLocked = false;

      sourceBuffer.appendBuffer = function patchedAppendBuffer(this: SourceBuffer, data: BufferSource): void {
        try {
          const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          const isInit = isInitSegment(bytes);
          if (isInit) {
            if (sourceUrls.length > 0) {
              postMediaSignal({ kind: "mse_buffer_matched", mediaSourceId, mimeType, urls: [] });
            }
            sourceUrls = [];
            isProgressiveLocked = false;
          }
          if (!isProgressiveLocked && recentHeads.length > 0) {
            const tail = parseMdatTail(bytes, MDAT_TAIL_LENGTH);
            if (tail && isDistinctive(tail)) {
              const matches = recentHeads.filter((head) => hasBytes(head.bytes, tail));
              const found = [...new Set(matches.map((head) => head.url))];
              if (found.length > 0) {
                let next = sourceUrls.length === 0 ? found : sourceUrls.filter((u) => found.includes(u));
                // Progressive MP4s only narrow so shared-sound reels don't flip; headless segments can switch on ABR/failover.
                if (next.length === 0 && matches.every((head) => !head.hasMoov)) { next = found; }
                const hasChanged = next.length !== sourceUrls.length || next.some((u, i) => u !== sourceUrls[i]);
                if (next.length > 0 && hasChanged) {
                  sourceUrls = next;
                  isProgressiveLocked = next.length === 1 && matches.some((head) => head.url === next[0] && head.hasMoov);
                  postMediaSignal({ kind: "mse_buffer_matched", mediaSourceId, mimeType, urls: sourceUrls });
                }
              }
            }
          }
          if (isInit && sourceUrls.length === 1) {
            const { patch } = parseMediaBytes(bytes);
            if (patch) { postMediaSignal({ kind: "media_head_parsed", url: sourceUrls[0], patch }); }
          }
        } catch { /* Detached buffer. */ }
        if (sourceUrls.length !== 1) {
          postMediaSignal({ kind: "mse_buffer_appended", mediaSourceId, mimeType });
        }
        return originalAppendBuffer.call(this, data);
      };
    } catch { /* Frozen SourceBuffer. */ }
  }

  function patchMediaSource(source: MediaSource, mediaSourceId: string): void {
    try {
      const originalAddSourceBuffer = source.addSourceBuffer;
      source.addSourceBuffer = function patchedAddSourceBuffer(this: MediaSource, mimeType: string): SourceBuffer {
        const sourceBuffer = originalAddSourceBuffer.call(this, mimeType);
        postMediaSignal({ kind: "mse_source_buffer_added", mediaSourceId, mimeType });
        patchSourceBuffer(sourceBuffer, mediaSourceId, mimeType);
        return sourceBuffer;
      };
    } catch { /* Frozen MediaSource. */ }
  }

  // Hook each MediaSource instance, never MediaSource.prototype: CCTV's player stops decrypting when prototype methods aren't native.
  if (typeof window.URL?.createObjectURL === "function" && typeof window.MediaSource !== "undefined") {
    const originalCreateObjectUrl = window.URL.createObjectURL;
    window.URL.createObjectURL = function patchedCreateObjectURL(source: Blob | MediaSource): string {
      const url = originalCreateObjectUrl(source);
      if (!(source instanceof MediaSource)) { return url; }
      let mediaSourceId = mediaSourceIdByInstance.get(source);
      if (mediaSourceId == null) {
        mediaSourceId = `ms-${++mediaSourceCounter}`;
        mediaSourceIdByInstance.set(source, mediaSourceId);
        patchMediaSource(source, mediaSourceId);
      }
      postMediaSignal({ kind: "mse_objecturl", mediaSourceId, objectUrl: url });
      return url;
    };
  }

  async function probeFetchBody(response: Response, url: string): Promise<void> {
    if (!isHttpUrl(url) || !response.body || response.type === "opaque" || response.status === 204) { return; }
    const rawLength = parseInt(response.headers.get("content-length") || "", 10);
    if (rawLength === 0) { return; }
    const contentLength = rawLength > 0 ? rawLength : undefined;
    const contentType = response.headers.get("content-type") || "";
    if (NON_MEDIA_MIME_RE.test(contentType)) { return; }
    const ext = toFileExtension(toUrlFilename(url));
    const isKnownMedia = isMediaRequest(url, contentType);
    if (STATIC_ASSET_EXTENSIONS.has(ext) && !isKnownMedia) { return; }
    if (contentLength && contentLength > 2_000_000 && !/^(video|audio)\/|octet-stream/i.test(contentType) && !isKnownMedia) { return; }

    let cloned: Response;
    try { cloned = response.clone(); } catch { return; }
    if (!cloned.body) { return; }

    let mp4Head: Head | undefined;
    const patch = await readMediaHead(cloned, {
      url,
      status: response.status,
      contentLength,
      onMp4Bytes(slice, hasMoov) {
        const copy = slice.slice();
        if (mp4Head) {
          mp4Head.bytes = copy;
          mp4Head.hasMoov = hasMoov;
        } else {
          mp4Head = addHead(url, copy, hasMoov);
        }
      },
    });
    if (patch) { postMediaSignal({ kind: "media_head_parsed", url, patch }); }
  }

  function probeXhrBody(xhr: GhostXMLHttpRequest, url: string): void {
    if (!isHttpUrl(url)) { return; }
    try {
      let bytes: Uint8Array | null = null;
      if (xhr.responseType === "" || xhr.responseType === "text") {
        const text = xhr.responseText;
        if (text && /^(?:#EXTM3U|<MPD\b|<\?xml\b)/i.test(text.slice(0, 64).replace(/^\uFEFF/, "").trimStart())) {
          bytes = new TextEncoder().encode(text.slice(0, TEXT_HEAD_LIMIT));
        }
      } else if (xhr.responseType === "arraybuffer" && xhr.response instanceof ArrayBuffer && xhr.response.byteLength >= 8) {
        bytes = new Uint8Array(xhr.response, 0, Math.min(xhr.response.byteLength, MP4_HEAD_LIMIT));
      }
      if (!bytes) { return; }
      const { mp4, patch } = parseMediaBytes(bytes, url);
      if (mp4?.hasMdat) { addHead(url, bytes.slice(), mp4.hasMoov); }
      if (patch) {
        const isInitOnly = xhr.status !== 206 && xhr.response instanceof ArrayBuffer && xhr.response.byteLength <= MP4_HEAD_LIMIT && Boolean(mp4?.hasMoov && !mp4.hasMdat);
        postMediaSignal({ kind: "media_head_parsed", url, patch: isInitOnly ? { ...patch, isStreamPart: true } : patch });
      }
    } catch { /* Non-text responseType or detached buffer. */ }
  }

  if (typeof window.fetch === "function") {
    const originalFetch = window.fetch;
    window.fetch = function patchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (isBodylessMethod(method)) { return originalFetch(input, init); }
      const fallbackUrl = input instanceof Request ? input.url : String(input ?? "");
      const promise = originalFetch(input, init);
      promise.then((response) => {
        try {
          if (!response?.ok) { return; }
          const resolvedUrl = response.url || fallbackUrl;
          onRequestCompleted(resolvedUrl, response.headers?.get?.("content-type") ?? "");
          void probeFetchBody(response, resolvedUrl).catch(() => {});
        } catch { /* Opaque response. */ }
      }).catch(() => {});
      return promise;
    };
  }

  try {
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function patchedOpen(this: GhostXMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]): void {
      const isFirstOpen = this.__gdIsDone === undefined;
      this.__gdUrl = String(url);
      this.__gdMethod = String(method || "GET");
      this.__gdIsDone = false;
      if (isFirstOpen) {
        // Run at readystatechange DONE before onload so recentHeads land before synchronous appendBuffer calls.
        this.addEventListener("readystatechange", () => {
          if (this.readyState !== 4 || this.__gdIsDone) { return; }
          this.__gdIsDone = true;
          if (isBodylessMethod(this.__gdMethod) || this.status < 200 || this.status >= 300) { return; }
          const resolvedUrl = this.responseURL || this.__gdUrl || "";
          let contentType = "";
          try { contentType = this.getResponseHeader?.("content-type") ?? ""; } catch {}
          onRequestCompleted(resolvedUrl, contentType);
          probeXhrBody(this, resolvedUrl);
        });
      }
      return (originalOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
    };
  } catch { /* Frozen XHR prototype. */ }
})();
