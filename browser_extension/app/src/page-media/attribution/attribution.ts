import {isCatCatchMedia} from "../../shared/cat-catch";
import type {MediaMetaPatch} from "../../shared/types";
import {fileExtension, filenameFromUrl, hasMuxedCodecs, mimeFromUrl, normalizeMediaMime} from "../../shared/utils";
import {fbCdnDuration, instagramAssetId, isInstagramCdnUrl, isStreamUrl, matchClickedVideoById, urlIdHints} from "../resolution/url-classify";
import type {ClickedVideoMatch} from "../resolution/url-classify";

import {AttributionLedger} from "./attribution-ledger";
import {selectMediaForPage} from "../resolution/strategy";
import {isMediaSignal} from "./attribution-signal";
import type {AttributedUrlView, FindUrlsByIdHint, SessionSnapshot, ResolveContext, ResolveHints} from "../resolution/strategy";
import type {
  AttributionTier,
  MseAttributionSignal,
  Resolution,
  VideoSession,
  VideoSessionFormKind,
  AttributedUrlMeta,
  VideoSessionState,
} from "../types";

const LOG_PREFIX = "[GD Media]";
// Budget from the FIRST Pending — not per re-eval.
const WAIT_FOR_TIMEOUT_MS = 8000;
// Matches the Media Button status toast — auto-reset and toast fade on the same clock.
const TERMINAL_RESET_MS = 1600;

type ResolveStateListener = (state: VideoSessionState, reason: string) => void;

// mse_buffer_appended usually follows fetch_completed within tens of ms; slow CPUs stretch.
const FETCH_BUFFER_CORRELATION_MS = 2500;
const RECENT_FETCHES_CAP = 16;
const ORPHAN_STREAMS_CAP = 8;
// One AAC frame: a DASH audio track ends up to a frame short of the element's (video) duration.
const SAME_DURATION_TOLERANCE_S = 0.025;
// The element lasts as long as its longest track, so only a file outlasting it by more than any rounding is another video.
const OTHER_DURATION_GAP_S = 1;
const DURATIONS_CAP = 512;
const THUMBNAIL_MAX_WIDTH = 320;
const MEDIA_LABEL_MAX_LEN = 120;
const GENERIC_MEDIA_LABELS = new Set(["video", "audio", "video player", "audio player", "embedded video", "media player"]);
const SKIPPED_LABEL_ANCESTORS = "button, nav, footer, time, svg, script, style, video, audio, noscript, input, textarea, select, [aria-hidden='true']";
const SKIPPED_INITIATOR_TYPES = new Set([
  "fetch", "xmlhttprequest", "img", "script", "css", "link", "beacon", "icon",
]);

function mimeMajorType(mime?: string): "video" | "audio" | "" {
  if (!mime) { return ""; }
  const normalized = normalizeMediaMime(mime);
  if (normalized.startsWith("video/")) { return "video"; }
  if (normalized.startsWith("audio/")) { return "audio"; }
  return "";
}

function extractMediaLabel(element: HTMLMediaElement): string | undefined {
  const finish = (raw: string): string | undefined => {
    const clean = raw.replace(/\s+/g, " ").trim();
    if (!clean || GENERIC_MEDIA_LABELS.has(clean.toLowerCase())) { return undefined; }
    const chars = Array.from(clean);
    return chars.length > MEDIA_LABEL_MAX_LEN ? `${chars.slice(0, MEDIA_LABEL_MAX_LEN - 3).join("").trimEnd()}...` : clean;
  };

  const attrLabel = finish(element.getAttribute("title") || "") || finish(element.getAttribute("aria-label") || "");
  if (attrLabel) { return attrLabel; }

  const figcaption = element.closest("figure")?.querySelector("figcaption");
  if (figcaption?.textContent) {
    const figLabel = finish(figcaption.textContent);
    if (figLabel) { return figLabel; }
  }

  // Only read <article> in multi-post feeds (e.g. X/Mastodon); a single <article> is typically a full document (README/blog).
  const article = element.closest('article, [role="article"]');
  if (article && document.querySelectorAll('article, [role="article"]').length >= 2) {
    const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    let totalLen = 0;
    for (let node = walker.nextNode(); node && totalLen <= MEDIA_LABEL_MAX_LEN; node = walker.nextNode()) {
      let skipped = false;
      for (let cur = node.parentElement; cur && cur !== article; cur = cur.parentElement) {
        if (cur.matches(SKIPPED_LABEL_ANCESTORS)) { skipped = true; break; }
      }
      if (skipped) { continue; }
      const chunk = node.nodeValue?.replace(/\s+/g, " ").trim();
      if (!chunk) { continue; }
      parts.push(chunk);
      totalLen += (parts.length > 1 ? 1 : 0) + chunk.length;
    }
    return finish(parts.join(" "));
  }

  return undefined;
}

async function captureVideoFrame(
  video: HTMLVideoElement,
): Promise<{ kind: "ok"; dataUrl: string } | { kind: "black" } | { kind: "tainted" } | { kind: "skip" }> {
  if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) { return { kind: "skip" }; }
  const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (!ctx) { return { kind: "skip" }; }
  try {
    ctx.drawImage(video, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    let maxChannel = 0;
    for (const fy of [0.25, 0.5, 0.75]) {
      const y = Math.min(height - 1, Math.floor(height * fy));
      for (const fx of [0.25, 0.5, 0.75]) {
        const i = (y * width + Math.min(width - 1, Math.floor(width * fx))) * 4;
        maxChannel = Math.max(maxChannel, data[i], data[i + 1], data[i + 2]);
      }
    }
    if (maxChannel < 12) { return { kind: "black" }; }
    if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
      let blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.72 });
      if (blob.type !== "image/webp") { blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.72 }); }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return dataUrl ? { kind: "ok", dataUrl } : { kind: "skip" };
    }
    let dataUrl = (canvas as HTMLCanvasElement).toDataURL("image/webp", 0.72);
    if (!dataUrl.startsWith("data:image/webp")) { dataUrl = (canvas as HTMLCanvasElement).toDataURL("image/jpeg", 0.72); }
    return { kind: "ok", dataUrl };
  } catch (error) {
    return error instanceof DOMException && error.name === "SecurityError" ? { kind: "tainted" } : { kind: "skip" };
  }
}

type MatchClickedVideo = (url: string) => ClickedVideoMatch;

const isHttpUrl = (url: string) => /^https?:/i.test(url);

function toFormKind(mimeTypes: Set<string>): VideoSessionFormKind {
  if (mimeTypes.size === 0) { return "unknown"; }

  if (mimeTypes.size === 1) {
    const [mime] = mimeTypes;
    const codecsMatch = /codecs\s*=\s*"([^"]*)"|codecs\s*=\s*([^;]*)/i.exec(mime);
    const codecsText = codecsMatch?.[1] ?? codecsMatch?.[2] ?? "";
    const codecs = codecsText.split(",").map((part) => part.trim()).filter(Boolean);
    return codecs.length >= 2 ? "muxed" : "unknown";
  }

  let hasVideo = false;
  let hasAudio = false;
  for (const mime of mimeTypes) {
    if (mime.startsWith("video/")) { hasVideo = true; }
    if (mime.startsWith("audio/")) { hasAudio = true; }
  }
  return hasVideo && hasAudio ? "dash" : "unknown";
}

// A per-site strategy bubbling its exception to the download button would crash the click pipeline.
function trySelect(ctx: ResolveContext, findUrlsByIdHint: FindUrlsByIdHint): Resolution {
  try {
    return selectMediaForPage(ctx, findUrlsByIdHint);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${LOG_PREFIX} strategy for ${ctx.pageUrl.hostname} threw`, error);
    return { kind: "refused", message: chrome.i18n.getMessage("errorStrategyException", [message]) };
  }
}

function toView(url: string, meta: AttributedUrlMeta, matchClickedVideo: MatchClickedVideo): AttributedUrlView {
  return Object.freeze({
    url,
    contentType: meta.contentType,
    capturedAt: meta.capturedAt,
    isMaster: meta.isMaster,
    isLockedByMse: meta.lockedByMse,
    clickedVideo: matchClickedVideo(url),
  });
}

function toSessionSnapshot(
  session: VideoSession,
  matchClickedVideo: MatchClickedVideo,
  directSrc: string,
): SessionSnapshot {
  const attributedUrls: SessionSnapshot["attributedUrls"] = Object.freeze(
    [...session.attributedUrls.entries()].map(([url, meta]) => toView(url, meta, matchClickedVideo)),
  );
  return Object.freeze({
    directSrc,
    formKind: session.formKind,
    lastBoundAt: session.lastBoundAt,
    attributedUrls,
    tracks: Object.freeze([...session.mimeTypes].map((mimeType) => ({ mimeType, sourceUrls: session.sourceUrlsByMime.get(mimeType) ?? [] }))),
  });
}


class MediaAttribution {
  private readonly sessionsByElement = new WeakMap<HTMLMediaElement, VideoSession>();
  private readonly sessionsById = new Map<string, VideoSession>();
  private readonly sessionByMediaSourceId = new Map<string, VideoSession>();
  private readonly mediaSourceIdByObjectUrl = new Map<string, string>();
  private readonly mimeTypesByMediaSourceId = new Map<string, Set<string>>();
  private readonly sourceUrlsByMediaSourceId = new Map<string, Map<string, string[]>>();
  private readonly selectionListenerByElement = new WeakMap<HTMLMediaElement, ResolveStateListener>();
  private readonly ledger = new AttributionLedger();
  private performanceObserver: PerformanceObserver | null = null;
  private lastBoundSession: VideoSession | null = null;
  private sessionCounter = 0;
  // The only way to definitively bind a URL to a specific <video>: lock the most recent
  // unlocked fetch to whichever session consumed it via appendBuffer.
  private readonly recentFetches: Array<{ url: string; capturedAt: number; idHints: ReadonlySet<string>; mime?: string }> = [];
  // Players like Vimeo's fetch the manifest before any <video> opens a session; it waits here
  // until a session's own URLs prove by id that the manifest is theirs.
  private readonly orphanStreams: Array<{ url: string; isMaster: boolean }> = [];
  // Read off the moov of files the player itself fetched, so no extra request.
  private readonly durationByUrl = new Map<string, number>();

  start(): void {
    document.querySelectorAll<HTMLMediaElement>("video, audio").forEach((element) => {
      this.bootstrapSession(element);
    });

    const onMedia = (handler: (el: HTMLMediaElement) => void) => (event: Event) => {
      if (event.target instanceof HTMLMediaElement) { handler(event.target); }
    };
    const emitIfTracked = (el: HTMLMediaElement) => {
      const session = this.sessionsByElement.get(el);
      if (session) { this.emitMediaMetadata(el, session); }
    };
    document.addEventListener("loadstart", onMedia((el) => this.ensureSession(el)), true);
    document.addEventListener("loadedmetadata", onMedia((el) => this.onMediaLoadedMetadata(el)), true);
    document.addEventListener("loadeddata", onMedia((el) => this.onMediaLoadedData(el)), true);
    document.addEventListener("canplay", onMedia((el) => this.bootstrapSession(el)), true);
    document.addEventListener("playing", onMedia((el) => {
      const session = this.bootstrapSession(el);
      if (!session) { return; }
      const label = extractMediaLabel(el);
      if (label && label !== session.mediaLabel) {
        session.mediaLabel = label;
        this.emitMediaMetadata(el, session);
      }
    }), true);
    document.addEventListener("durationchange", onMedia(emitIfTracked), true);
    document.addEventListener("resize", onMedia(emitIfTracked), true);

    try {
      this.performanceObserver = new PerformanceObserver(this.onResourceTimingEntries);
      this.performanceObserver.observe({ type: "resource", buffered: true });
    } catch {
      // mse-probe.ts covers attribution if PerformanceObserver throws.
    }

    window.addEventListener("message", this.onMessage);
    console.log(`${LOG_PREFIX} attribution started in frame ${location.href}`);
  }

  private ensureSession(element: HTMLMediaElement): VideoSession | null {
    const src = element.srcObject ? "" : (element.currentSrc || element.src || "");
    if (!src && !element.srcObject) { return null; }
    const existing = this.sessionsByElement.get(element);
    if (existing) {
      if (existing.src === src) { return existing; }
      console.log(`${LOG_PREFIX} ${existing.id} src changed → new session`, { from: existing.src, to: src });
      this.onMediaEmptied(element);
    }
    return this.openSessionFor(element);
  }

  // Players that load a detached <video> before appending it (e.g. Bilibili Live's Hls7Player)
  // fire loadstart/loadedmetadata/loadeddata off-document, so later events or click must hydrate it.
  private bootstrapSession(element: HTMLMediaElement): VideoSession | null {
    const previous = this.sessionsByElement.get(element);
    const session = this.ensureSession(element);
    if (!session || session === previous) { return session; }
    if (element.readyState >= 1) { this.onMediaLoadedMetadata(element); }
    if (element.readyState >= 2 && element instanceof HTMLVideoElement) {
      this.scheduleFrameCapture(element, session, false);
    }
    return session;
  }

  private onMediaLoadedMetadata(element: HTMLMediaElement): void {
    const session = this.ensureSession(element);
    if (!session) { return; }
    this.transition(session, "armed", "loadedmetadata");
    const src = element.srcObject ? "" : (element.currentSrc || element.src || "");
    console.log(`${LOG_PREFIX} ${session.id} loadedmetadata`, { state: session.state, src });
    this.bindBlobToMediaSource(session, src);
    this.emitMediaMetadata(element, session);
  }

  private onMediaLoadedData(element: HTMLMediaElement): void {
    if (!(element instanceof HTMLVideoElement)) { return; }
    const session = this.ensureSession(element);
    if (!session || session.frameCaptureState !== "idle") { return; }
    this.scheduleFrameCapture(element, session, false);
  }

  private scheduleFrameCapture(video: HTMLVideoElement, session: VideoSession, isRetry: boolean): void {
    const run = () => {
      if (this.sessionsByElement.get(video) !== session) { return; }
      if (isRetry ? session.frameCaptureState !== "black" : session.frameCaptureState !== "idle") { return; }
      void captureVideoFrame(video).then((result) => {
        if (this.sessionsByElement.get(video) !== session) { return; }
        if (result.kind === "tainted") {
          session.frameCaptureState = "done";
          return;
        }
        if (result.kind === "ok") {
          session.frameCaptureState = "done";
          this.emitMediaMetadata(video, session, result.dataUrl);
          return;
        }
        if (result.kind === "black") {
          if (isRetry) {
            session.frameCaptureState = "done";
            return;
          }
          session.frameCaptureState = "black";
          video.addEventListener("playing", () => {
            if (this.sessionsByElement.get(video) === session && session.frameCaptureState === "black") {
              this.scheduleFrameCapture(video, session, true);
            }
          }, { once: true });
        }
      });
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(run);
    } else {
      setTimeout(run, 0);
    }
  }

  private sendMediaMetadata(
    payload: MediaMetaPatch & {
      tracks: Array<{ url: string; mime?: string }>;
      sessionId?: string;
      partUrls?: string[];
    },
  ): void {
    try {
      chrome.runtime.sendMessage({ type: "media_metadata", ...payload });
    } catch { /* Extension context invalidated. */ }
  }

  private emitMediaMetadata(element: HTMLMediaElement, session: VideoSession, thumbnailDataUrl?: string): void {
    const isMsePlayer = session.src.startsWith("blob:") || Boolean(element.srcObject);
    const isSingleSrcObjectTrack = !session.src.startsWith("blob:")
      && Boolean(element.srcObject)
      && session.attributedUrls.size === 1;
    const tracks = [...session.attributedUrls]
      .filter(([url, meta]) =>
        meta.lockedByMse
        || meta.tier === 1
        || meta.tier === "mse"
        || (isMsePlayer && isStreamUrl(url, meta.contentType))
        || (isSingleSrcObjectTrack && meta.tier !== 0),
      )
      .map(([url, meta]) => ({ url, mime: meta.contentType || undefined }));
    if (
      !element.srcObject
      && element.currentSrc
      && !element.currentSrc.startsWith("blob:")
      && !tracks.some((track) => track.url === element.currentSrc)
    ) {
      const existingMeta = session.attributedUrls.get(element.currentSrc);
      tracks.push({ url: element.currentSrc, mime: existingMeta?.contentType || undefined });
    }
    if (tracks.length === 0) { return; }
    session.mediaLabel ??= extractMediaLabel(element);
    const finiteDuration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : undefined;
    this.sendMediaMetadata({
      tracks,
      sessionId: session.id,
      duration: finiteDuration,
      isLive: element.duration === Infinity ? true : undefined,
      videoWidth: element instanceof HTMLVideoElement && element.videoWidth > 0 ? element.videoWidth : undefined,
      videoHeight: element instanceof HTMLVideoElement && element.videoHeight > 0 ? element.videoHeight : undefined,
      thumbnailDataUrl,
      mediaLabel: session.mediaLabel,
    });
  }

  private onMediaEmptied(element: HTMLMediaElement): void {
    const previous = this.sessionsByElement.get(element);
    if (!previous) { return; }
    console.log(`${LOG_PREFIX} ${previous.id} emptied — releasing`);

    // Unblock any inflight click before teardown, otherwise it sits orphaned for 8s.
    this.notifyResolveListener(previous, "refused", chrome.i18n.getMessage("mediaReleased"));

    // Without release, Douyin/X feeds accumulate one session per swipe forever.
    this.ledger.release(previous.id);
    this.sessionsByElement.delete(element);
    this.sessionsById.delete(previous.id);
    for (const mediaSourceId of previous.mediaSourceIds) {
      this.sessionByMediaSourceId.delete(mediaSourceId);
      this.mimeTypesByMediaSourceId.delete(mediaSourceId);
      this.sourceUrlsByMediaSourceId.delete(mediaSourceId);
    }
    if (this.lastBoundSession?.id === previous.id) {
      this.lastBoundSession = null;
    }
  }

  private readonly onElementEmptied = (event: Event): void => {
    if (event.currentTarget instanceof HTMLMediaElement) {
      this.onMediaEmptied(event.currentTarget);
    }
  };

  private openSessionFor(element: HTMLMediaElement): VideoSession {
    this.sessionCounter += 1;
    const src = element.srcObject ? "" : (element.currentSrc || element.src || "");
    const session: VideoSession = {
      id: `v-${this.sessionCounter}`,
      elementRef: new WeakRef(element),
      src,
      state: "inert",
      startedAt: performance.now(),
      lastBoundAt: 0,
      attributedUrls: new Map(),
      mimeTypes: new Set(),
      sourceUrlsByMime: new Map(),
      mediaSourceIds: new Set(),
      idHints: new Set(),
      formKind: "unknown",
      frameCaptureState: "idle",
      mediaLabel: extractMediaLabel(element),
    };
    this.sessionsByElement.set(element, session);
    element.addEventListener("emptied", this.onElementEmptied);
    this.sessionsById.set(session.id, session);
    console.log(`${LOG_PREFIX} ${session.id} opened`, { tag: element.tagName.toLowerCase(), src });

    if (element instanceof HTMLVideoElement && element.poster) {
      this.addIdHints(session, element.poster);
    }

    if (src) {
      this.bindBlobToMediaSource(session, src);
      if (isHttpUrl(src)) {
        this.attribute(session, src, mimeFromUrl(src), 2, false);
      }
    }
    return session;
  }

  private bindBlobToMediaSource(session: VideoSession, src: string): void {
    if (!src.startsWith("blob:")) { return; }
    const mediaSourceId = this.mediaSourceIdByObjectUrl.get(src);
    if (!mediaSourceId) { return; }
    if (session.mediaSourceIds.has(mediaSourceId)) { return; }
    session.mediaSourceIds.add(mediaSourceId);
    this.sessionByMediaSourceId.set(mediaSourceId, session);
    this.lastBoundSession = session;
    session.lastBoundAt = performance.now();
    console.log(`${LOG_PREFIX} ${session.id} bound to ${mediaSourceId}`);

    // Reclaim URLs the prior session provisionally grabbed during prefetch (Douyin v-2).
    const reclaimed = this.ledger.reclaimUrls(
      session.id,
      session.idHints,
      (url) => urlIdHints(url),
      performance.now(),
    );
    if (reclaimed.urls.length > 0) {
      for (const url of reclaimed.urls) {
        this.handoffUrl(url, session);
      }
      console.log(`${LOG_PREFIX} ${session.id} reclaimed ${reclaimed.urls.length} url(s)`);
    }
    // Pins re-fetches (rebuffering) to this session even after lastBoundSession changes.
    this.ledger.lockAllFor(session.id);
    for (const meta of session.attributedUrls.values()) {
      meta.lockedByMse = true;
    }

    const cachedMimes = this.mimeTypesByMediaSourceId.get(mediaSourceId);
    if (cachedMimes) {
      for (const mimeType of cachedMimes) { this.addTrackMime(session, mimeType); }
    }
    const cachedSources = this.sourceUrlsByMediaSourceId.get(mediaSourceId);
    if (cachedSources) {
      for (const [mimeType, urls] of cachedSources) { this.setTrackSourceUrls(session, mimeType, urls); }
    }
  }

  // capturedAt is reset so newSession's post-bind filter sees the URL as fresh.
  // trackMime, when present, beats the inherited container mime — Instagram's URLs have
  // no audio/video marker, so the SourceBuffer's `codecs=...` is the only way to know.
  private handoffUrl(url: string, newSession: VideoSession, trackMime: string = ""): void {
    let oldSession: VideoSession | null = null;
    let inheritedContentType = "";
    let inheritedIsMaster: boolean | undefined;
    for (const session of this.sessionsById.values()) {
      if (session.id === newSession.id) { continue; }
      const meta = session.attributedUrls.get(url);
      if (meta) { oldSession = session; inheritedContentType = meta.contentType; inheritedIsMaster = meta.isMaster; break; }
    }

    const meta: AttributedUrlMeta = {
      contentType: trackMime || inheritedContentType,
      capturedAt: performance.now(),
      tier: "mse",
      lockedByMse: true,
      isMaster: inheritedIsMaster,
    };

    if (oldSession) {
      oldSession.attributedUrls.delete(url);
      // Only locked attributed URLs contribute to idHints (see recordAttribution).
      const recomputed = new Set<string>();
      for (const [remainingUrl, remainingMeta] of oldSession.attributedUrls) {
        if (!remainingMeta.lockedByMse) { continue; }
        for (const d of urlIdHints(remainingUrl)) { recomputed.add(d); }
      }
      oldSession.idHints = recomputed;
    }

    newSession.attributedUrls.set(url, meta);
    this.addIdHints(newSession, url);
    this.notifyResolveListener(newSession, newSession.state, "url-handoff");

    if (newSession.state === "inert" || newSession.state === "armed" || newSession.state === "waiting") {
      this.transition(newSession, "ready", `attributed ${url}`);
    }
  }

  // Only a fetch that can feed a SourceBuffer can become a track.
  private recordFetch(url: string, contentType: string): void {
    if (!this.isMediaUrl(url, contentType) || isStreamUrl(url, contentType)) { return; }
    this.recentFetches.push({ url, capturedAt: performance.now(), idHints: urlIdHints(url) });
    if (this.recentFetches.length > RECENT_FETCHES_CAP) {
      this.recentFetches.shift();
    }
  }

  // Whichever session's MSE consumed the bytes is the URL's true owner — the network
  // mime alone can't distinguish DASH audio from DASH video when they share a container.
  private attributeBufferAppend(mediaSourceId: string, sourceBufferMime: string): void {
    const session = this.sessionByMediaSourceId.get(mediaSourceId);
    if (!session) { return; }
    const now = performance.now();
    const bufferMajor = mimeMajorType(sourceBufferMime);
    for (let i = this.recentFetches.length - 1; i >= 0; i -= 1) {
      const entry = this.recentFetches[i];
      if (now - entry.capturedAt > FETCH_BUFFER_CORRELATION_MS) { break; }
      const entryMajor = mimeMajorType(entry.mime);
      const ledgerEntry = this.ledger.lookup(entry.url);
      if (ledgerEntry?.lockedByMse) {
        if (ledgerEntry.sessionId !== session.id) { continue; }
        if (entryMajor && bufferMajor && entryMajor !== bufferMajor) { continue; }
        const meta = session.attributedUrls.get(entry.url);
        if (meta) {
          const newlyLocked = !meta.lockedByMse;
          meta.lockedByMse = true;
          if (this.upgradeTrackMime(meta, sourceBufferMime) || newlyLocked) {
            this.emitSessionMetadata(session);
          }
        }
        if (!meta?.contentType.includes("codecs") || meta.contentType === sourceBufferMime) {
          this.recentFetches.splice(i, 1);
          return;
        }
        continue;
      }
      if (entry.idHints.size > 0 && session.idHints.size > 0) {
        let overlaps = false;
        for (const h of entry.idHints) {
          if (session.idHints.has(h)) { overlaps = true; break; }
        }
        if (!overlaps) { continue; }
      }
      if (entryMajor && bufferMajor && entryMajor !== bufferMajor) { continue; }
      const claim = this.ledger.claim(entry.url, session.id, "mse", now, true);
      if (claim.moved || claim.ownerId === session.id) {
        if (!session.attributedUrls.has(entry.url)) {
          this.handoffUrl(entry.url, session, sourceBufferMime);
          this.emitSessionMetadata(session);
        } else {
          const meta = session.attributedUrls.get(entry.url);
          if (meta) {
            const newlyLocked = !meta.lockedByMse;
            meta.lockedByMse = true;
            if (this.upgradeTrackMime(meta, sourceBufferMime) || newlyLocked) {
              this.emitSessionMetadata(session);
            }
          }
          this.addIdHints(session, entry.url);
        }
        console.log(`${LOG_PREFIX} ${session.id} attributed buffer-append → ${entry.url} via ${sourceBufferMime}`);
      }
      // Consume the entry so repeated appendBuffer events don't lock it to multiple sessions.
      this.recentFetches.splice(i, 1);
      return;
    }
  }

  // SourceBuffer mime (with `codecs=...`) is always more specific than the container mime
  // it would overwrite, so once it's in place we leave it.
  private upgradeTrackMime(meta: AttributedUrlMeta, sourceBufferMime: string): boolean {
    if (!sourceBufferMime || meta.contentType.includes("codecs")) { return false; }
    meta.contentType = sourceBufferMime;
    return true;
  }

  private addTrackMime(session: VideoSession, mimeType: string): void {
    if (session.mimeTypes.has(mimeType)) { return; }
    session.mimeTypes.add(mimeType);
    console.log(`${LOG_PREFIX} ${session.id} mime +=`, mimeType);
    const formKind = toFormKind(session.mimeTypes);
    if (formKind !== session.formKind) {
      session.formKind = formKind;
      console.log(`${LOG_PREFIX} ${session.id} formKind = ${formKind}`);
      this.notifyResolveListener(session, session.state, "formKind-changed");
    }
  }

  private setTrackSourceUrls(session: VideoSession, mimeType: string, urls: string[]): void {
    session.sourceUrlsByMime.set(mimeType, urls);
    if (urls.length === 1) {
      const url = urls[0];
      const now = performance.now();
      const claim = this.ledger.claim(url, session.id, "mse", now, true);
      if (claim.moved || claim.ownerId === session.id) {
        if (!session.attributedUrls.has(url)) {
          this.handoffUrl(url, session, mimeType);
          this.emitSessionMetadata(session);
        } else {
          const meta = session.attributedUrls.get(url);
          if (meta) {
            meta.capturedAt = now;
            const newlyLocked = !meta.lockedByMse;
            meta.lockedByMse = true;
            if (this.upgradeTrackMime(meta, mimeType) || newlyLocked) {
              this.emitSessionMetadata(session);
            }
          }
          this.addIdHints(session, url);
        }
      }
    }
    console.log(`${LOG_PREFIX} ${session.id} samples come from`, mimeType, urls);
    this.notifyResolveListener(session, session.state, "source-matched");
  }

  // Track mimes can land after loadedmetadata; resend so Resources learn each URL's track role.
  private emitSessionMetadata(session: VideoSession): void {
    const element = session.elementRef.deref();
    if (element) { this.emitMediaMetadata(element, session); }
  }

  private onMessage = (event: MessageEvent): void => {
    if (isMediaSignal(event.data)) {
      this.onSignal(event.data);
    }
  };

  private onSignal(signal: MseAttributionSignal): void {
    switch (signal.kind) {
      case "mse_objecturl": {
        this.mediaSourceIdByObjectUrl.set(signal.objectUrl, signal.mediaSourceId);
        for (const session of this.sessionsById.values()) {
          if (session.src === signal.objectUrl) {
            this.bindBlobToMediaSource(session, signal.objectUrl);
          }
        }
        return;
      }

      case "mse_source_buffer_added": {
        let mimes = this.mimeTypesByMediaSourceId.get(signal.mediaSourceId);
        if (!mimes) { mimes = new Set(); this.mimeTypesByMediaSourceId.set(signal.mediaSourceId, mimes); }
        mimes.add(signal.mimeType);
        const session = this.sessionByMediaSourceId.get(signal.mediaSourceId);
        if (session) { this.addTrackMime(session, signal.mimeType); }
        return;
      }

      case "mse_buffer_appended":
        this.attributeBufferAppend(signal.mediaSourceId, signal.mimeType);
        return;

      case "mse_buffer_matched": {
        let sources = this.sourceUrlsByMediaSourceId.get(signal.mediaSourceId);
        if (!sources) { sources = new Map(); this.sourceUrlsByMediaSourceId.set(signal.mediaSourceId, sources); }
        sources.set(signal.mimeType, signal.urls);
        const session = this.sessionByMediaSourceId.get(signal.mediaSourceId);
        if (session) { this.setTrackSourceUrls(session, signal.mimeType, signal.urls); }
        return;
      }

      case "request_completed":
        this.recordFetch(signal.url, signal.contentType);
        this.attributeFetch(signal.url, signal.contentType);
        return;

      case "media_head_parsed": {
        if (!isHttpUrl(signal.url)) { return; }
        const { url, meta } = signal;
        if (meta.mime) {
          for (const entry of this.recentFetches) {
            if (entry.url === url) { entry.mime = meta.mime; }
          }
          const headMajor = mimeMajorType(meta.mime);
          const isIncomingMuxed = hasMuxedCodecs(meta.mime);
          for (const session of this.sessionsById.values()) {
            const existing = session.attributedUrls.get(url);
            if (!existing) { continue; }
            if (hasMuxedCodecs(existing.contentType) && !isIncomingMuxed) { continue; }
            const existingMajor = mimeMajorType(existing.contentType);
            if (isIncomingMuxed || !existing.contentType.includes("codecs") || (headMajor && existingMajor && headMajor !== existingMajor)) {
              existing.contentType = meta.mime;
            }
          }
        }
        if (meta.duration !== undefined) {
          this.durationByUrl.set(url, meta.duration);
          if (this.durationByUrl.size > DURATIONS_CAP) {
            this.durationByUrl.delete(this.durationByUrl.keys().next().value!);
          }
        }
        if (meta.isMaster !== undefined) {
          this.detectStream(url, meta.isMaster);
        }
        if (
          meta.mime
          || meta.trackComposition
          || meta.duration !== undefined
          || meta.videoWidth
          || meta.videoHeight
          || meta.isLive
          || meta.isStreamPart
          || meta.variants?.length
          || meta.partUrls?.length
        ) {
          this.sendMediaMetadata({
            tracks: [{ url, mime: meta.mime }],
            trackComposition: meta.trackComposition,
            duration: meta.duration,
            videoWidth: meta.videoWidth,
            videoHeight: meta.videoHeight,
            isLive: meta.isLive,
            isStreamPart: meta.isStreamPart,
            variants: meta.variants,
            partUrls: meta.partUrls,
          });
        }
        if (meta.variants) {
          for (const variant of meta.variants) {
            const mime = variant.role === "audio" ? (variant.mime || "audio/mpegurl") : variant.mime;
            if (!variant.videoWidth && !variant.videoHeight && !mime) { continue; }
            this.sendMediaMetadata({
              tracks: [{ url: variant.url, mime }],
              videoWidth: variant.videoWidth,
              videoHeight: variant.videoHeight,
            });
          }
        }
        return;
      }
    }
  }

  private detectStream(url: string, isMaster: boolean): void {
    const { session, tier } = this.pickSessionAndTier(url);
    if (!session) {
      if (this.orphanStreams.some((orphan) => orphan.url === url)) { return; }
      this.orphanStreams.push({ url, isMaster });
      if (this.orphanStreams.length > ORPHAN_STREAMS_CAP) { this.orphanStreams.shift(); }
      return;
    }
    if (!session.attributedUrls.has(url)) {
      this.attribute(session, url, "application/vnd.apple.mpegurl", tier, false);
    }
    const ledgerEntry = this.ledger.lookup(url);
    const owner = ledgerEntry
      ? (this.sessionsById.get(ledgerEntry.sessionId) ?? session)
      : session;
    const meta = owner.attributedUrls.get(url);
    if (meta) {
      meta.isMaster = isMaster;
      if (!isStreamUrl(url, meta.contentType)) {
        meta.contentType = "application/vnd.apple.mpegurl";
      }
      this.notifyResolveListener(owner, owner.state, "stream-detected");
      this.emitSessionMetadata(owner);
    }
  }

  // Every idHint enters here, so an orphan manifest is claimed the moment a session proves it owns it.
  private addIdHints(session: VideoSession, url: string): void {
    for (const d of urlIdHints(url)) { session.idHints.add(d); }
    const claimed = this.orphanStreams.filter((orphan) => [...urlIdHints(orphan.url)].some((d) => session.idHints.has(d)));
    for (const orphan of claimed) { this.orphanStreams.splice(this.orphanStreams.indexOf(orphan), 1); }
    for (const orphan of claimed) { this.detectStream(orphan.url, orphan.isMaster); }
  }

  private onResourceTimingEntries = (list: PerformanceObserverEntryList): void => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      // Main-thread fetch and XHR are already observed with true HTTP status by mse-probe.ts;
      // skipping them here keeps cross-origin 403s (whose responseStatus is 0 without CORS) out.
      if (SKIPPED_INITIATOR_TYPES.has(entry.initiatorType)) { continue; }
      if (entry.responseStatus >= 400) { continue; }
      this.attributeFetch(entry.name, "");
    }
  };

  private attributeFetch(url: string, contentType: string): void {
    if (!this.isMediaUrl(url, contentType)) { return; }

    const existingEntry = this.ledger.lookup(url);
    if (existingEntry) {
      const owner = this.sessionsById.get(existingEntry.sessionId);
      if (owner?.attributedUrls.has(url)) { return; }
      if (existingEntry.lockedByMse) {
        if (owner) { this.recordAttribution(owner, url, contentType, "mse", true); }
        return;
      }
    }

    const { session, tier } = this.pickSessionAndTier(url);
    if (!session) {
      console.log(`${LOG_PREFIX} orphan resource`, { url, contentType });
      return;
    }
    if (session.attributedUrls.has(url)) { return; }
    this.attribute(session, url, contentType, tier, false);
  }

  private pickSessionAndTier(url: string): { session: VideoSession | null; tier: AttributionTier } {
    const incoming = urlIdHints(url);
    const indirect: VideoSession[] = [];
    for (const session of this.sessionsById.values()) {
      if (isHttpUrl(session.src)) { continue; }
      indirect.push(session);
      for (const d of incoming) {
        if (session.idHints.has(d)) {
          return { session, tier: 1 };
        }
      }
    }

    if (this.lastBoundSession && this.sessionsById.has(this.lastBoundSession.id)) {
      return { session: this.lastBoundSession, tier: 2 };
    }

    if (indirect.length === 1) {
      return { session: indirect[0], tier: 3 };
    }

    return { session: null, tier: 3 };
  }

  private attribute(session: VideoSession, url: string, contentType: string, tier: AttributionTier, locked: boolean): void {
    const claim = this.ledger.claim(url, session.id, tier, performance.now(), locked);
    const ownerSession = claim.ownerId === session.id ? session : this.sessionsById.get(claim.ownerId);
    if (!ownerSession) { return; }
    if (ownerSession.attributedUrls.has(url)) { return; }
    this.recordAttribution(ownerSession, url, contentType, tier, locked || claim.ownerId !== session.id);
  }

  private recordAttribution(session: VideoSession, url: string, contentType: string, tier: AttributionTier, locked: boolean): void {
    session.attributedUrls.set(url, {
      contentType,
      capturedAt: performance.now(),
      tier,
      lockedByMse: locked,
    });
    // Provisional claims do NOT update idHints — a v-2 prefetch URL provisionally
    // attributed to lastBoundSession=v-1 would otherwise add v-2's __vid to v-1's set,
    // and v-2's own later URLs would forever tier-1 match v-1.
    if (locked || tier === 0 || tier === 1 || tier === "mse") {
      this.addIdHints(session, url);
    }
    if (session.state === "inert" || session.state === "armed" || session.state === "waiting") {
      this.transition(session, "ready", `attributed ${url}`);
    } else {
      this.notifyResolveListener(session, session.state, `attributed ${url}`);
    }
    if (url.includes("efg=")) {
      const duration = fbCdnDuration(url);
      if (duration > 0) {
        this.durationByUrl.set(url, duration);
        if (this.durationByUrl.size > DURATIONS_CAP) {
          this.durationByUrl.delete(this.durationByUrl.keys().next().value!);
        }
        this.sendMediaMetadata({
          tracks: [{ url, mime: contentType || undefined }],
          sessionId: session.id,
          duration,
        });
      }
    }
    console.log(`${LOG_PREFIX} ${session.id} +=`, url, { hint: contentType, count: session.attributedUrls.size, tier, locked, state: session.state });
  }

  private isMediaUrl(url: string, contentType: string): boolean {
    if (!isHttpUrl(url)) { return false; }
    const extension = fileExtension(filenameFromUrl(url));
    const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    return isCatCatchMedia(extension, mime);
  }

  private transition(session: VideoSession, next: VideoSessionState, reason: string): void {
    const changed = session.state !== next;
    if (changed) {
      const previous = session.state;
      session.state = next;
      console.log(`${LOG_PREFIX} ${session.id} state ${previous} → ${next}`, { reason });
    }
    this.notifyResolveListener(session, next, reason);
    if (changed && (next === "dispatched" || next === "failed" || next === "refused")) {
      // Re-arm so the user can click again without reloading.
      setTimeout(() => {
        if (session.state === next) {
          this.transition(session, session.attributedUrls.size > 0 ? "ready" : "armed", "terminal-reset");
        }
      }, TERMINAL_RESET_MS);
    }
  }

  private notifyResolveListener(session: VideoSession, state: VideoSessionState, reason: string): void {
    const element = session.elementRef.deref();
    if (!element) { return; }
    const listener = this.selectionListenerByElement.get(element);
    if (!listener) { return; }
    try { listener(state, reason); } catch { /* swallow */ }
  }

  attributedUrlsFor(element: HTMLMediaElement | null): string[] {
    if (!element) { return []; }
    const session = this.sessionsByElement.get(element);
    return session ? [...session.attributedUrls.keys()] : [];
  }

  async selectMediaForElement(
    element: HTMLMediaElement | null,
    hints: ResolveHints,
    onStateChange?: ResolveStateListener,
  ): Promise<Resolution> {
    if (!element) {
      return { kind: "refused", message: chrome.i18n.getMessage("errorMediaSourceUnrecognized") };
    }
    const session = this.bootstrapSession(element);
    if (!session) {
      return { kind: "refused", message: chrome.i18n.getMessage("errorMediaSourceUnrecognized") };
    }

    const directSrc = () => {
      const src = element.srcObject ? "" : (element.currentSrc || element.src || session.src);
      return isHttpUrl(src) ? src : "";
    };
    const hasStream = [...session.attributedUrls.entries()].some(
      ([url, meta]) => isStreamUrl(url, meta.contentType),
    );
    const skippedNonStreams = !directSrc() && session.attributedUrls.size > 0 && !hasStream;
    if (!directSrc() && (session.attributedUrls.size === 0 || !hasStream)) {
      await this.fetchUrlsFromBackground(session, session.attributedUrls.size > 0);
    }

    const pageUrl = new URL(location.href);
    const findUrlsByIdHint: FindUrlsByIdHint = (idHint) =>
      this.viewsOfAllSessions(this.buildClickedVideoMatcher(pageUrl, element)).filter((view) => urlIdHints(view.url).has(idHint));

    const buildCtx = (): ResolveContext => {
      const matchClickedVideo = this.buildClickedVideoMatcher(pageUrl, element);
      return {
        clicked: toSessionSnapshot(session, matchClickedVideo, directSrc()),
        pageUrl,
        hints,
        clickedVideoUrls: this.viewsOfAllSessions(matchClickedVideo).filter((view) => view.clickedVideo === "same"),
      };
    };

    let initial = trySelect(buildCtx(), findUrlsByIdHint);
    if (initial.kind === "pending" && skippedNonStreams) {
      await this.fetchUrlsFromBackground(session, false);
      initial = trySelect(buildCtx(), findUrlsByIdHint);
    }
    if (initial.kind !== "pending") {
      return this.finishResolution(element, session, initial);
    }

    this.transition(session, "waiting", initial.reason);
    let lastPendingReason = initial.reason;

    return new Promise<Resolution>((resolve) => {
      let settled = false;
      const finish = (result: Resolution) => {
        if (settled) { return; }
        settled = true;
        this.selectionListenerByElement.delete(element);
        clearTimeout(timer);
        resolve(this.finishResolution(element, session, result));
      };

      this.selectionListenerByElement.set(element, (state, reason) => {
        onStateChange?.(state, reason);
        // onMediaEmptied fires "refused" through this channel; don't run strategy on a torn-down snapshot.
        if (state === "refused" || state === "failed") {
          finish({ kind: "refused", message: reason });
          return;
        }
        const next = trySelect(buildCtx(), findUrlsByIdHint);
        if (next.kind === "pending") {
          lastPendingReason = next.reason;
          return;
        }
        finish(next);
      });

      const timer = setTimeout(() => {
        const isUnrecognizedMse = session.mimeTypes.size > 0
          && lastPendingReason === chrome.i18n.getMessage("waitingForVideoResource");
        const message = isUnrecognizedMse
          ? chrome.i18n.getMessage("errorMseStreamUseCacheCapture")
          : chrome.i18n.getMessage("waitedTimeout", [lastPendingReason, String(Math.round(WAIT_FOR_TIMEOUT_MS / 1000))]);
        finish({ kind: "refused", message });
      }, WAIT_FOR_TIMEOUT_MS);
    });
  }

  // Reaches across sessions for a prefetched URL claimed by a sibling before the new <video> existed.
  private viewsOfAllSessions(matchClickedVideo: MatchClickedVideo): AttributedUrlView[] {
    return [...this.sessionsById.values()].flatMap((session) =>
      [...session.attributedUrls].map(([url, meta]) => toView(url, meta, matchClickedVideo)));
  }

  // When no known file has the element's length, this site's MSE duration isn't the file's, so durations stay silent.
  private buildClickedVideoMatcher(pageUrl: URL, element: HTMLMediaElement): MatchClickedVideo {
    const target = element.duration;
    const isSameLength = (duration: number) => Math.abs(duration - target) <= SAME_DURATION_TOLERANCE_S;
    const canCompare = Number.isFinite(target) && target > 0 && [...this.durationByUrl.values()].some(isSameLength);
    return (url) => {
      const byPage = matchClickedVideoById(url, pageUrl);
      if (byPage !== "unknown" || !canCompare) { return byPage; }
      const duration = this.durationByUrl.get(url);
      if (duration === undefined) { return "unknown"; }
      if (isSameLength(duration)) { return "same"; }
      return duration - target > OTHER_DURATION_GAP_S ? "other" : "unknown";
    };
  }

  // Worker-based MediaSourceHandle bypasses the MSE probe — the probe only patches
  // main-thread MediaSource/fetch/XHR. Combine two fallback sources:
  // 1. Background's webRequest captures (URLs the player already fetched; restricted to
  //    stream manifests when the session already attributed its own URL so unrelated probe
  //    videos in the same tab cannot turn a single stream into "multiple media found")
  // 2. Page's embedded JSON data (all quality levels from the DASH manifest)
  private async fetchUrlsFromBackground(session: VideoSession, streamsOnly: boolean): Promise<void> {
    const element = session.elementRef.deref();
    const videoDuration = element instanceof HTMLVideoElement && Number.isFinite(element.duration) ? element.duration : 0;
    const now = performance.now();
    const wallOffset = Date.now() - now;

    const addUrl = (url: string, mime: string, capturedAt: number): void => {
      if (session.attributedUrls.has(url)) { return; }
      const urlDuration = fbCdnDuration(url);
      if (videoDuration > 0 && urlDuration > 0 && Math.abs(videoDuration - urlDuration) > 2) { return; }
      session.attributedUrls.set(url, { contentType: mime, capturedAt, tier: 0, lockedByMse: false });
    };

    try {
      const response = await chrome.runtime.sendMessage({ type: "request_tab_video_resources" });
      if (Array.isArray(response?.urls)) {
        for (const entry of response.urls) {
          const mime = entry.mime || "";
          if (streamsOnly && !isStreamUrl(entry.url, mime)) { continue; }
          const rawCapturedAt = typeof entry.capturedAt === "number" && entry.capturedAt > 0
            ? Math.min(now, Math.max(0, entry.capturedAt - wallOffset))
            : now;
          const capturedAt = Math.max(session.lastBoundAt, rawCapturedAt);
          addUrl(entry.url, mime, capturedAt);
        }
      }
    } catch { /* Extension context invalidated. */ }

    // Page's embedded JSON often contains higher-quality DASH representation URLs that
    // the adaptive player hasn't fetched yet.
    if (!streamsOnly || [...session.attributedUrls.keys()].some(isInstagramCdnUrl)) {
      for (const url of this.parseFbCdnUrlsFromPage()) { addUrl(url, "", now); }
    }

    if (session.attributedUrls.size > 0) {
      console.log(`${LOG_PREFIX} ${session.id} populated ${session.attributedUrls.size} url(s) from background`);
    }
  }

  private parseFbCdnUrlsFromPage(): string[] {
    const results: string[] = [];
    for (const script of document.querySelectorAll<HTMLScriptElement>('script[type="application/json"]')) {
      const text = script.textContent;
      if (!text || !text.includes("fbcdn")) { continue; }
      const regex = /https?:(?:\\\/){2}[^"]*\.fbcdn\.net[^"]*\.mp4\?(?:[^"\\<>]|\\u(?!003[cCeE])[0-9a-fA-F]{4}|\\[/\\])*/g;
      let m;
      while ((m = regex.exec(text)) !== null) {
        const url = m[0]
          .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
          .replace(/\\\//g, "/")
          .replace(/&amp;/g, "&");
        if (isInstagramCdnUrl(url)) { results.push(url); }
      }
    }
    return results;
  }

  private finishResolution(element: HTMLMediaElement, session: VideoSession, resolution: Resolution): Resolution {
    if (resolution.kind === "selection") {
      const label = extractMediaLabel(element);
      if (label && label !== session.mediaLabel) {
        session.mediaLabel = label;
        this.emitMediaMetadata(element, session);
      }
      this.transition(session, "resolving", "selection-dispatch");
      return { ...resolution, mediaLabel: session.mediaLabel };
    }
    if (resolution.kind === "refused") {
      this.transition(session, "refused", resolution.message);
    }
    return resolution;
  }

  markDispatchResult(element: HTMLMediaElement | null, ok: boolean, message: string): void {
    if (!element) { return; }
    const session = this.sessionsByElement.get(element);
    if (!session) { return; }
    this.transition(session, ok ? "dispatched" : "failed", message);
  }
}

declare global {
  interface Window {
    __gdPageMedia?: {
      attributedUrlsForElement(element: HTMLMediaElement | null): string[];
      selectMediaForElement(
        element: HTMLMediaElement | null,
        hints: ResolveHints,
        onStateChange?: (state: VideoSessionState, reason: string) => void,
      ): Promise<Resolution>;
      markDispatchResult(element: HTMLMediaElement | null, ok: boolean, message: string): void;
    };
  }
}

let attributionInstance: MediaAttribution | null = null;

export function startMediaAttribution(): void {
  if (attributionInstance) { return; }
  attributionInstance = new MediaAttribution();
  attributionInstance.start();
  window.__gdPageMedia = {
    attributedUrlsForElement: (element) => attributionInstance?.attributedUrlsFor(element) ?? [],
    selectMediaForElement: (element, hints, onStateChange) =>
     attributionInstance?.selectMediaForElement(element, hints, onStateChange) ?? Promise.resolve({ kind: "refused" as const, message: "attribution not ready" }),
    markDispatchResult: (element, ok, message) =>
      attributionInstance?.markDispatchResult(element, ok, message),
  };
}
