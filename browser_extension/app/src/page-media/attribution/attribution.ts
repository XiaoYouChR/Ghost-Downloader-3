import {isCatCatchMedia} from "../../shared/cat-catch";
import {parseMediaBytes, parseMediaMime} from "../../shared/media-head";
import {LIVE_DURATION, type MediaPatch} from "../../shared/types";
import {toFileExtension, toMimeFromUrl, toUrlFilename} from "../../shared/url";
import {fbCdnDuration, instagramAssetId, instagramKindOf, isInstagramCdnUrl, isStreamUrl, matchClickedVideoById, parseUrlIdHints, stripRangeParams, type ClickedVideoMatch} from "../resolution/url-classify";
import {selectMediaForPage, type AttributedUrlView, type FindUrlsByIdHint, type ResolveContext, type ResolveHints, type SessionSnapshot} from "../resolution/strategy";
import type {AttributedUrlMeta, AttributionTier, MseAttributionSignal, Resolution, VideoSession, VideoSessionFormKind, VideoSessionState} from "../types";
import {AttributionLedger} from "./attribution-ledger";
import {isMediaSignal} from "./attribution-signal";
import {parseSiteMediaLabel} from "./site-media-label";

const LOG_PREFIX = "[GD Media]";
const WAIT_FOR_TIMEOUT_MS = 8000;
const TERMINAL_RESET_MS = 1600;
const FETCH_BUFFER_CORRELATION_MS = 2500;
const RECENT_FETCHES_CAP = 16;
const ORPHAN_STREAMS_CAP = 8;
const FEEDS_CAP = 32;
// One AAC frame: a DASH audio track ends up to a frame short of the element's (video) duration.
const SAME_DURATION_TOLERANCE_S = 0.025;
// The element lasts as long as its longest track, so only a file outlasting it by more than any rounding is another video.
const OTHER_DURATION_GAP_S = 1;
const DURATIONS_CAP = 512;
const MAX_DURATION_PROBES = 8;
const DURATION_PROBE_BYTES = 4096;
// A player starts fetching a moment before its element's loadstart fires.
const FETCH_LEAD_MS = 1000;
const THUMBNAIL_MAX_WIDTH = 320;
const MEDIA_LABEL_MAX_LEN = 120;
const GENERIC_MEDIA_LABELS = new Set(["video", "audio", "video player", "audio player", "embedded video", "media player"]);
const SKIPPED_LABEL_ANCESTORS = "button, nav, footer, time, svg, script, style, video, audio, noscript, input, textarea, select, [aria-hidden='true']";
const SKIPPED_INITIATOR_TYPES = new Set(["fetch", "xmlhttprequest", "img", "script", "css", "link", "beacon", "icon"]);
const MEDIA_DOM_EVENTS = ["loadstart", "loadedmetadata", "loadeddata", "canplay", "playing", "durationchange", "resize"] as const;
const VIDEO_TOKEN_BY_CODEC: Record<string, string> = { AV1: "av01", DV: "dvh1", HEVC: "hev1", AVC: "avc1", VP9: "vp09", VP8: "vp08" };
const AUDIO_TOKEN_BY_CODEC: Record<string, string> = { Opus: "opus", AAC: "mp4a", "E-AC-3": "ec-3", "AC-3": "ac-3", FLAC: "flac", Vorbis: "vorbis", MP3: "mp3" };

type ResolveStateListener = (state: VideoSessionState, reason: string) => void;
type MatchClickedVideo = (url: string) => ClickedVideoMatch;
type CapturedFrame = { kind: "ok"; dataUrl: string } | { kind: "black" | "tainted" | "skip" };
type MediaSourceFeed = {
  id: string;
  objectUrl: string;
  mimeTypes: Set<string>;
  sourceUrlsByMime: Map<string, string[]>;
  session: VideoSession | null;
};

function isHttpUrl(url: string): boolean {
  return /^https?:/i.test(url);
}

function toMimeMajorType(mime?: string): "video" | "audio" | "" {
  const base = parseMediaMime(mime).mime;
  if (base.startsWith("video/")) { return "video"; }
  if (base.startsWith("audio/")) { return "audio"; }
  return "";
}

function toHeadContentType(patch: MediaPatch): string {
  const base = patch.mime?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const vToken = (patch.codec && VIDEO_TOKEN_BY_CODEC[patch.codec]) || "encv";
  const aToken = (patch.codec && AUDIO_TOKEN_BY_CODEC[patch.codec]) || "enca";
  if (patch.hasVideo && patch.hasAudio) { return `${base || "video/mp4"}; codecs="${vToken},enca"`; }
  if (patch.hasVideo && patch.hasAudio === false) { return `${base || "video/mp4"}; codecs="${vToken}"`; }
  if (patch.hasAudio && !patch.hasVideo) {
    const container = base.includes("/") ? base.split("/")[1] : "mp4";
    return `audio/${container}; codecs="${aToken}"`;
  }
  return patch.mime ?? "";
}

function toCleanLabel(raw?: string | null): string | undefined {
  const clean = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!clean || GENERIC_MEDIA_LABELS.has(clean.toLowerCase())) { return undefined; }
  const chars = Array.from(clean);
  return chars.length > MEDIA_LABEL_MAX_LEN ? `${chars.slice(0, MEDIA_LABEL_MAX_LEN - 3).join("").trimEnd()}...` : clean;
}

function parseMediaLabel(element: HTMLMediaElement): string | undefined {
  const directLabel = toCleanLabel(parseSiteMediaLabel(element))
    ?? toCleanLabel(element.getAttribute("title"))
    ?? toCleanLabel(element.getAttribute("aria-label"))
    ?? toCleanLabel(element.closest("figure")?.querySelector("figcaption")?.textContent);
  if (directLabel) { return directLabel; }

  // Only read <article> in multi-post feeds (X/Mastodon); a single <article> is usually a full document.
  const article = element.closest('article, [role="article"]');
  if (!article || document.querySelectorAll('article, [role="article"]').length < 2) {
    return undefined;
  }
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  let totalLen = 0;
  for (let node = walker.nextNode(); node && totalLen <= MEDIA_LABEL_MAX_LEN; node = walker.nextNode()) {
    let isSkipped = false;
    for (let cur = node.parentElement; cur && cur !== article; cur = cur.parentElement) {
      if (cur.matches(SKIPPED_LABEL_ANCESTORS)) { isSkipped = true; break; }
    }
    if (isSkipped) { continue; }
    const chunk = node.nodeValue?.replace(/\s+/g, " ").trim();
    if (!chunk) { continue; }
    parts.push(chunk);
    totalLen += (parts.length > 1 ? 1 : 0) + chunk.length;
  }
  return toCleanLabel(parts.join(" "));
}

function captureVideoFrame(video: HTMLVideoElement): CapturedFrame {
  if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) { return { kind: "skip" }; }
  const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) { return { kind: "skip" }; }
    ctx.drawImage(video, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    let maxChannel = 0;
    for (const fy of [0.25, 0.5, 0.75]) {
      const y = Math.floor(height * fy);
      for (const fx of [0.25, 0.5, 0.75]) {
        const i = (y * width + Math.floor(width * fx)) * 4;
        maxChannel = Math.max(maxChannel, data[i], data[i + 1], data[i + 2]);
      }
    }
    if (maxChannel < 12) { return { kind: "black" }; }
    let dataUrl = canvas.toDataURL("image/webp", 0.72);
    if (!dataUrl.startsWith("data:image/webp")) { dataUrl = canvas.toDataURL("image/jpeg", 0.72); }
    return dataUrl ? { kind: "ok", dataUrl } : { kind: "skip" };
  } catch (error) {
    return error instanceof DOMException && error.name === "SecurityError" ? { kind: "tainted" } : { kind: "skip" };
  }
}

function toFormKind(mimeTypes: Set<string>): VideoSessionFormKind {
  if (mimeTypes.size === 0) { return "unknown"; }
  if (mimeTypes.size === 1) {
    const [mime] = mimeTypes;
    const codecsMatch = /codecs\s*=\s*"([^"]*)"|codecs\s*=\s*([^;]*)/i.exec(mime);
    const codecs = (codecsMatch?.[1] ?? codecsMatch?.[2] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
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

function selectMedia(ctx: ResolveContext, findUrlsByIdHint: FindUrlsByIdHint): Resolution {
  try {
    return selectMediaForPage(ctx, findUrlsByIdHint);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${LOG_PREFIX} strategy for ${ctx.pageUrl.hostname} threw`, error);
    return { kind: "refused", message: chrome.i18n.getMessage("errorStrategyException", [message]) };
  }
}

function toAttributedUrlView(
  url: string,
  meta: AttributedUrlMeta,
  matchClickedVideo: MatchClickedVideo,
  headDurationByUrl: ReadonlyMap<string, number>,
): AttributedUrlView {
  return Object.freeze({
    url,
    contentType: meta.contentType,
    capturedAt: meta.capturedAt,
    isMaster: meta.isMaster,
    isLockedByMse: meta.isLockedByMse,
    clickedVideo: matchClickedVideo(url),
    duration: headDurationByUrl.get(url) ?? 0,
    isFetchedInSession: meta.isFetchedInSession ?? false,
  });
}

function toSessionSnapshot(
  session: VideoSession,
  matchClickedVideo: MatchClickedVideo,
  directSrc: string,
  headDurationByUrl: ReadonlyMap<string, number>,
): SessionSnapshot {
  const duration = session.elementRef.deref()?.duration ?? 0;
  return Object.freeze({
    directSrc,
    formKind: session.formKind,
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    lastBoundAt: session.lastBoundAt,
    attributedUrls: Object.freeze([...session.attributedUrls].map(([url, meta]) => toAttributedUrlView(url, meta, matchClickedVideo, headDurationByUrl))),
    tracks: Object.freeze([...session.mimeTypes].map((mimeType) => ({ mimeType, sourceUrls: session.sourceUrlsByMime.get(mimeType) ?? [] }))),
  });
}

function parseFbCdnUrlsFromPage(): string[] {
  const results: string[] = [];
  for (const script of document.querySelectorAll<HTMLScriptElement>('script[type="application/json"]')) {
    const text = script.textContent;
    if (!text || !text.includes("fbcdn")) { continue; }
    const regex = /https?:(?:\\\/){2}[^"]*\.fbcdn\.net[^"]*\.mp4\?(?:[^"\\<>]|\\u(?!003[cCeE])[0-9a-fA-F]{4}|\\[/\\])*/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const url = match[0]
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/\\\//g, "/")
        .replace(/&amp;/g, "&");
      if (isInstagramCdnUrl(url)) { results.push(url); }
    }
  }
  return results;
}

class MediaAttribution {
  private readonly sessionByElement = new WeakMap<HTMLMediaElement, VideoSession>();
  private readonly sessionById = new Map<string, VideoSession>();
  private readonly feedById = new Map<string, MediaSourceFeed>();
  private readonly feedByObjectUrl = new Map<string, MediaSourceFeed>();
  private readonly ledger = new AttributionLedger();
  private readonly sessionRegistry = typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry<string>((sessionId) => this.releaseSessionById(sessionId))
    : null;
  private lastBoundSession: VideoSession | null = null;
  private sessionCounter = 0;
  private readonly recentFetches: Array<{ url: string; capturedAt: number; idHints: ReadonlySet<string>; mime?: string }> = [];
  private readonly orphanStreams: Array<{ url: string; isMaster: boolean }> = [];
  private readonly durationByUrl = new Map<string, number>();
  // Exact lengths read from file headers, unlike efg's whole seconds that durationByUrl also holds.
  private readonly headDurationByUrl = new Map<string, number>();

  start(): void {
    for (const el of document.querySelectorAll<HTMLMediaElement>("video, audio")) {
      this.updateSession(el);
    }
    for (const type of MEDIA_DOM_EVENTS) {
      document.addEventListener(type, this.onMediaEvent, true);
    }
    try {
      const observer = new PerformanceObserver(this.onResourceTimingEntries);
      observer.observe({ type: "resource", buffered: true });
    } catch { /* mse-probe.ts covers attribution if PerformanceObserver throws. */ }
    window.addEventListener("message", this.onMessage);
  }

  private readonly onMediaEvent = (event: Event): void => {
    const el = event.target;
    if (!(el instanceof HTMLMediaElement)) { return; }
    if (event.type === "durationchange" || event.type === "resize") {
      const session = this.sessionByElement.get(el);
      if (session) { this.sendSessionMetadata(session); }
      return;
    }
    const session = this.updateSession(el, event.type === "loadedmetadata");
    if (event.type === "playing" && session) {
      this.refreshMediaLabel(el, session);
    }
  };

  private refreshMediaLabel(element: HTMLMediaElement, session: VideoSession): void {
    const label = parseMediaLabel(element);
    if (label && label !== session.mediaLabel) {
      session.mediaLabel = label;
      this.sendSessionMetadata(session);
    }
  }

  private feedFor(id: string): MediaSourceFeed {
    let feed = this.feedById.get(id);
    if (!feed) {
      feed = { id, objectUrl: "", mimeTypes: new Set(), sourceUrlsByMime: new Map(), session: null };
      this.feedById.set(id, feed);
      while (this.feedById.size > FEEDS_CAP) {
        const evicted = [...this.feedById.values()].find((item) => !item.session) ?? this.feedById.values().next().value;
        if (!evicted) { break; }
        this.feedById.delete(evicted.id);
        if (evicted.objectUrl) { this.feedByObjectUrl.delete(evicted.objectUrl); }
      }
    }
    return feed;
  }

  // Hydrates both live DOM media and detached <video> elements inserted after loadstart/loadedmetadata.
  private updateSession(element: HTMLMediaElement, isMetadataEvent = false): VideoSession | null {
    const src = element.srcObject ? "" : (element.currentSrc || element.src || "");
    if (!src && !element.srcObject) { return null; }

    let session = this.sessionByElement.get(element) ?? null;
    if (session && session.src !== src) {
      this.onMediaEmptied(element);
      session = null;
    }
    session ??= this.createSession(element, src);

    if (src.startsWith("blob:")) {
      const feed = this.feedByObjectUrl.get(src);
      if (feed) { this.bindFeed(session, feed); }
    }

    if (isMetadataEvent || element.readyState >= 1) {
      if (session.state === "inert") {
        this.transition(session, "armed", "loadedmetadata");
      } else if (isMetadataEvent) {
        this.notifyResolveListener(session, session.state, "loadedmetadata");
      }
      if (isMetadataEvent || !session.hasMetadata) {
        if (this.sendSessionMetadata(session)) {
          session.hasMetadata = true;
        }
      }
    }

    if (element instanceof HTMLVideoElement && element.readyState >= 2 && session.frameCaptureState === "idle") {
      this.scheduleFrameCapture(element, session, false);
    }
    return session;
  }

  private scheduleFrameCapture(video: HTMLVideoElement, session: VideoSession, isRetry: boolean): void {
    if (!isRetry) { session.frameCaptureState = "queued"; }
    const run = (): void => {
      if (this.sessionByElement.get(video) !== session) { return; }
      const expectedState = isRetry ? "black" : "queued";
      if (session.frameCaptureState !== expectedState) { return; }
      const result = captureVideoFrame(video);
      if (result.kind === "tainted") {
        session.frameCaptureState = "done";
      } else if (result.kind === "ok") {
        session.frameCaptureState = "done";
        this.sendSessionMetadata(session, result.dataUrl);
      } else if (result.kind === "black") {
        if (isRetry) { session.frameCaptureState = "done"; return; }
        session.frameCaptureState = "black";
        video.addEventListener("playing", () => {
          if (this.sessionByElement.get(video) === session && session.frameCaptureState === "black") {
            this.scheduleFrameCapture(video, session, true);
          }
        }, { once: true });
      } else {
        session.frameCaptureState = isRetry ? "done" : "idle";
      }
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(run);
    } else {
      setTimeout(run, 0);
    }
  }

  private sendMediaMetadata(tracks: Array<{ url: string; mime?: string }>, patch: MediaPatch): void {
    try {
      void chrome.runtime.sendMessage({ type: "media_metadata", tracks, patch })?.catch?.(() => {});
    } catch { /* Extension context invalidated. */ }
  }

  private sendSessionMetadata(session: VideoSession, thumbnailDataUrl?: string): boolean {
    const element = session.elementRef.deref();
    if (!element) { return false; }
    const isMsePlayer = session.src.startsWith("blob:") || Boolean(element.srcObject);
    const isSingleSrcObjectTrack = !session.src.startsWith("blob:") && Boolean(element.srcObject) && session.attributedUrls.size === 1;
    const tracks = [...session.attributedUrls]
      .filter(([url, meta]) =>
        meta.isLockedByMse
        || meta.tier === 1
        || meta.tier === "mse"
        || (isMsePlayer && isStreamUrl(url, meta.contentType))
        || (isSingleSrcObjectTrack && meta.tier !== 0),
      )
      .map(([url, meta]) => ({ url, mime: meta.contentType || undefined }));
    if (!element.srcObject && element.currentSrc && !element.currentSrc.startsWith("blob:") && !tracks.some((t) => t.url === element.currentSrc)) {
      tracks.push({ url: element.currentSrc, mime: session.attributedUrls.get(element.currentSrc)?.contentType || undefined });
    }
    if (tracks.length === 0) {
      if (thumbnailDataUrl) { session.pendingThumbnail = thumbnailDataUrl; }
      return false;
    }

    const thumbnail = thumbnailDataUrl ?? session.pendingThumbnail;
    session.pendingThumbnail = undefined;
    session.hasMetadata = true;
    session.mediaLabel ??= parseMediaLabel(element);
    let duration: number | undefined;
    if (element.duration === Infinity) { duration = LIVE_DURATION; }
    else if (Number.isFinite(element.duration) && element.duration > 0) { duration = element.duration; }
    const isVideo = element instanceof HTMLVideoElement;
    this.sendMediaMetadata(tracks, {
      sessionId: session.id,
      duration,
      durationRank: 1,
      width: isVideo && element.videoWidth > 0 ? element.videoWidth : undefined,
      height: isVideo && element.videoHeight > 0 ? element.videoHeight : undefined,
      thumbnailDataUrl: thumbnail,
      mediaLabel: session.mediaLabel,
    });
    return true;
  }

  private releaseSessionById(sessionId: string): void {
    const previous = this.sessionById.get(sessionId);
    if (!previous) { return; }
    this.notifyResolveListener(previous, "refused", chrome.i18n.getMessage("mediaReleased"));
    this.ledger.release(previous.id);
    this.sessionById.delete(previous.id);
    this.sessionRegistry?.unregister(previous);
    const element = previous.elementRef.deref();
    if (element) {
      this.sessionByElement.delete(element);
      element.removeEventListener?.("emptied", this.onElementEmptied);
    }
    for (const feed of this.feedById.values()) {
      if (feed.session !== previous) { continue; }
      feed.session = null;
      feed.mimeTypes.clear();
      feed.sourceUrlsByMime.clear();
    }
    if (this.lastBoundSession?.id === previous.id) {
      this.lastBoundSession = null;
    }
  }

  private onMediaEmptied(element: HTMLMediaElement): void {
    const previous = this.sessionByElement.get(element);
    if (previous) {
      this.releaseSessionById(previous.id);
    }
  }

  private readonly onElementEmptied = (event: Event): void => {
    if (event.currentTarget instanceof HTMLMediaElement) {
      this.onMediaEmptied(event.currentTarget);
    }
  };

  private createSession(element: HTMLMediaElement, src: string): VideoSession {
    const session: VideoSession = {
      id: `v-${++this.sessionCounter}`,
      elementRef: new WeakRef(element),
      src,
      startedAt: performance.now(),
      state: "inert",
      lastBoundAt: 0,
      hasMetadata: false,
      attributedUrls: new Map(),
      mimeTypes: new Set(),
      sourceUrlsByMime: new Map(),
      idHints: new Set(),
      formKind: "unknown",
      frameCaptureState: "idle",
      mediaLabel: parseMediaLabel(element),
    };
    this.sessionByElement.set(element, session);
    element.addEventListener("emptied", this.onElementEmptied);
    this.sessionById.set(session.id, session);
    this.sessionRegistry?.register(element, session.id, session);

    if (element instanceof HTMLVideoElement && element.poster) {
      this.addIdHints(session, element.poster);
    }
    if (isHttpUrl(src)) {
      this.attribute(session, src, toMimeFromUrl(src), 2, false);
    }
    return session;
  }

  private bindFeed(session: VideoSession, feed: MediaSourceFeed): void {
    if (feed.session === session) { return; }
    feed.session = session;
    this.lastBoundSession = session;
    session.lastBoundAt = performance.now();

    // Reclaim URLs a prior session provisionally grabbed during prefetch (Douyin v-2).
    const reclaimed = this.ledger.reclaimUrls(session.id, session.idHints, parseUrlIdHints, performance.now());
    for (const url of reclaimed.urls) { this.handoffUrl(url, session); }
    this.ledger.lockAllFor(session.id);
    for (const meta of session.attributedUrls.values()) { meta.isLockedByMse = true; }
    for (const mimeType of feed.mimeTypes) { this.addTrackMime(session, mimeType); }
    for (const [mimeType, urls] of feed.sourceUrlsByMime) { this.setTrackSourceUrls(session, mimeType, urls); }
  }

  private handoffUrl(url: string, newSession: VideoSession, trackMime = ""): void {
    let inheritedContentType = "";
    let inheritedIsMaster: boolean | undefined;
    for (const session of this.sessionById.values()) {
      if (session.id === newSession.id) { continue; }
      const meta = session.attributedUrls.get(url);
      if (!meta) { continue; }
      inheritedContentType = meta.contentType;
      inheritedIsMaster = meta.isMaster;
      session.attributedUrls.delete(url);
      session.idHints = new Set(
        [...session.attributedUrls]
          .filter(([, m]) => m.isLockedByMse)
          .flatMap(([u]) => [...parseUrlIdHints(u)]),
      );
      break;
    }

    newSession.attributedUrls.set(url, {
      contentType: trackMime || inheritedContentType,
      capturedAt: performance.now(),
      tier: "mse",
      isLockedByMse: true,
      isMaster: inheritedIsMaster,
    });
    this.addIdHints(newSession, url);
    this.notifyResolveListener(newSession, newSession.state, "url-handoff");
    if (newSession.state === "inert" || newSession.state === "armed" || newSession.state === "waiting") {
      this.transition(newSession, "ready", `attributed ${url}`);
    }
  }

  private upgradeMseMeta(session: VideoSession, meta: AttributedUrlMeta, trackMime: string, shouldRefreshTime: boolean): void {
    if (shouldRefreshTime) { meta.capturedAt = performance.now(); }
    const isNewlyLocked = !meta.isLockedByMse;
    meta.isLockedByMse = true;
    const isUpgraded = Boolean(trackMime && !meta.contentType.includes("codecs"));
    if (isUpgraded) { meta.contentType = trackMime; }
    if (isUpgraded || isNewlyLocked) { this.sendSessionMetadata(session); }
    // Strategies see the lock, so an inflight click must re-resolve.
    if (isNewlyLocked) { this.notifyResolveListener(session, session.state, "mse-locked"); }
  }

  private claimMseUrl(session: VideoSession, url: string, trackMime: string, shouldRefreshTime: boolean): void {
    const claim = this.ledger.claim(url, session.id, "mse", performance.now(), true);
    if (!claim.moved && claim.ownerId !== session.id) { return; }
    const meta = session.attributedUrls.get(url);
    if (!meta) {
      this.handoffUrl(url, session, trackMime);
      this.sendSessionMetadata(session);
      return;
    }
    this.upgradeMseMeta(session, meta, trackMime, shouldRefreshTime);
    this.addIdHints(session, url);
  }

  private attributeBufferAppend(session: VideoSession, sourceBufferMime: string): void {
    const now = performance.now();
    const bufferMajor = toMimeMajorType(sourceBufferMime);
    for (let i = this.recentFetches.length - 1; i >= 0; i -= 1) {
      const entry = this.recentFetches[i];
      if (now - entry.capturedAt > FETCH_BUFFER_CORRELATION_MS) { break; }
      const entryMajor = toMimeMajorType(entry.mime);
      const ledgerEntry = this.ledger.lookup(entry.url);
      if (ledgerEntry?.lockedByMse) {
        if (ledgerEntry.sessionId !== session.id || (entryMajor && bufferMajor && entryMajor !== bufferMajor)) { continue; }
        const meta = session.attributedUrls.get(entry.url);
        if (meta) { this.upgradeMseMeta(session, meta, sourceBufferMime, false); }
        const metaMajor = toMimeMajorType(meta?.contentType);
        if (!meta?.contentType.includes("codecs") || meta.contentType === sourceBufferMime || (metaMajor && metaMajor === bufferMajor)) {
          this.recentFetches.splice(i, 1);
          return;
        }
        continue;
      }
      if (entry.idHints.size > 0 && session.idHints.size > 0 && ![...entry.idHints].some((h) => session.idHints.has(h))) {
        continue;
      }
      if (entryMajor && bufferMajor && entryMajor !== bufferMajor) { continue; }
      this.claimMseUrl(session, entry.url, sourceBufferMime, false);
      this.recentFetches.splice(i, 1);
      return;
    }
  }

  private addTrackMime(session: VideoSession, mimeType: string): void {
    if (session.mimeTypes.has(mimeType)) { return; }
    session.mimeTypes.add(mimeType);
    const formKind = toFormKind(session.mimeTypes);
    if (formKind !== session.formKind) {
      session.formKind = formKind;
      this.notifyResolveListener(session, session.state, "formKind-changed");
    }
  }

  private setTrackSourceUrls(session: VideoSession, mimeType: string, urls: string[]): void {
    session.sourceUrlsByMime.set(mimeType, urls);
    if (urls.length === 1) {
      this.claimMseUrl(session, urls[0], mimeType, true);
    }
    this.notifyResolveListener(session, session.state, "source-matched");
  }

  private setUrlDuration(url: string, duration: number): void {
    this.durationByUrl.set(url, duration);
    if (this.durationByUrl.size > DURATIONS_CAP) {
      this.durationByUrl.delete(this.durationByUrl.keys().next().value!);
    }
  }

  private setHeadDuration(url: string, duration: number): void {
    this.headDurationByUrl.set(url, duration);
    if (this.headDurationByUrl.size > DURATIONS_CAP) {
      this.headDurationByUrl.delete(this.headDurationByUrl.keys().next().value!);
    }
  }

  private readonly onMessage = (event: MessageEvent): void => {
    if (isMediaSignal(event.data)) { this.onSignal(event.data); }
  };

  private onSignal(signal: MseAttributionSignal): void {
    switch (signal.kind) {
      case "mse_objecturl": {
        const feed = this.feedFor(signal.mediaSourceId);
        if (feed.objectUrl && feed.objectUrl !== signal.objectUrl) {
          this.feedByObjectUrl.delete(feed.objectUrl);
        }
        feed.objectUrl = signal.objectUrl;
        this.feedByObjectUrl.set(signal.objectUrl, feed);
        for (const session of this.sessionById.values()) {
          if (session.src === signal.objectUrl) { this.bindFeed(session, feed); }
        }
        return;
      }
      case "mse_source_buffer_added": {
        const feed = this.feedFor(signal.mediaSourceId);
        feed.mimeTypes.add(signal.mimeType);
        if (feed.session) { this.addTrackMime(feed.session, signal.mimeType); }
        return;
      }
      case "mse_buffer_appended": {
        const feed = this.feedById.get(signal.mediaSourceId);
        if (feed?.session) { this.attributeBufferAppend(feed.session, signal.mimeType); }
        return;
      }
      case "mse_buffer_matched": {
        const feed = this.feedFor(signal.mediaSourceId);
        feed.sourceUrlsByMime.set(signal.mimeType, signal.urls);
        if (feed.session) { this.setTrackSourceUrls(feed.session, signal.mimeType, signal.urls); }
        return;
      }
      case "request_completed":
        if (this.isMediaUrl(signal.url, signal.contentType) && !isStreamUrl(signal.url, signal.contentType)) {
          this.recentFetches.push({ url: signal.url, capturedAt: performance.now(), idHints: parseUrlIdHints(signal.url) });
          if (this.recentFetches.length > RECENT_FETCHES_CAP) { this.recentFetches.shift(); }
        }
        this.attributeFetch(signal.url, signal.contentType);
        return;
      case "media_head_parsed":
        this.onMediaHeadParsed(signal.url, signal.patch);
        return;
    }
  }

  private onMediaHeadParsed(url: string, patch: MediaPatch): void {
    if (!isHttpUrl(url)) { return; }
    const headContentType = toHeadContentType(patch);
    if (headContentType) {
      for (const entry of this.recentFetches) {
        if (entry.url === url) { entry.mime = headContentType; }
      }
      const headMajor = toMimeMajorType(headContentType);
      const headParsed = parseMediaMime(headContentType);
      const isIncomingMuxed = headParsed.hasVideo && headParsed.hasAudio;
      for (const session of this.sessionById.values()) {
        const existing = session.attributedUrls.get(url);
        if (!existing) { continue; }
        const curParsed = parseMediaMime(existing.contentType);
        if (curParsed.hasVideo && curParsed.hasAudio && !isIncomingMuxed) { continue; }
        const existingMajor = toMimeMajorType(existing.contentType);
        if (isIncomingMuxed || !existing.contentType.includes("codecs") || (headMajor && existingMajor && headMajor !== existingMajor)) {
          existing.contentType = headContentType;
        }
      }
    }
    if (patch.duration && patch.duration > 0) {
      this.setUrlDuration(url, patch.duration);
      this.setHeadDuration(url, patch.duration);
    }
    if (patch.isMaster !== undefined) {
      this.attributeStream(url, patch.isMaster);
    }
    if (Object.keys(patch).some((key) => key !== "isMaster")) {
      this.sendMediaMetadata([{ url, mime: patch.mime || headContentType || undefined }], patch);
    }
  }

  private attributeStream(url: string, isMaster: boolean): void {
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
    const owner = (ledgerEntry && this.sessionById.get(ledgerEntry.sessionId)) ?? session;
    const meta = owner.attributedUrls.get(url);
    if (meta) {
      meta.isMaster = isMaster;
      if (!isStreamUrl(url, meta.contentType)) { meta.contentType = "application/vnd.apple.mpegurl"; }
      this.notifyResolveListener(owner, owner.state, "stream-detected");
      this.sendSessionMetadata(owner);
    }
  }

  private addIdHints(session: VideoSession, url: string): void {
    for (const hint of parseUrlIdHints(url)) { session.idHints.add(hint); }
    if (this.orphanStreams.length === 0) { return; }
    const claimed: Array<{ url: string; isMaster: boolean }> = [];
    for (let i = this.orphanStreams.length - 1; i >= 0; i -= 1) {
      const orphan = this.orphanStreams[i];
      if ([...parseUrlIdHints(orphan.url)].some((hint) => session.idHints.has(hint))) {
        claimed.unshift(orphan);
        this.orphanStreams.splice(i, 1);
      }
    }
    for (const orphan of claimed) { this.attributeStream(orphan.url, orphan.isMaster); }
  }

  private readonly onResourceTimingEntries = (list: PerformanceObserverEntryList): void => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      if (SKIPPED_INITIATOR_TYPES.has(entry.initiatorType) || entry.responseStatus >= 400) { continue; }
      this.attributeFetch(entry.name, "");
    }
  };

  private attributeFetch(url: string, contentType: string): void {
    if (!this.isMediaUrl(url, contentType)) { return; }
    const existingEntry = this.ledger.lookup(url);
    if (existingEntry) {
      const owner = this.sessionById.get(existingEntry.sessionId);
      if (owner?.attributedUrls.has(url)) { return; }
      if (existingEntry.lockedByMse) {
        if (owner) { this.recordAttribution(owner, url, contentType, "mse", true); }
        return;
      }
    }
    const { session, tier } = this.pickSessionAndTier(url);
    if (!session || session.attributedUrls.has(url)) { return; }
    this.attribute(session, url, contentType, tier, false);
  }

  private pickSessionAndTier(url: string): { session: VideoSession | null; tier: AttributionTier } {
    const incoming = parseUrlIdHints(url);
    const indirect: VideoSession[] = [];
    for (const session of [...this.sessionById.values()]) {
      if (!session.elementRef.deref()) {
        this.releaseSessionById(session.id);
        continue;
      }
      if (isHttpUrl(session.src)) { continue; }
      indirect.push(session);
      for (const hint of incoming) {
        if (session.idHints.has(hint)) { return { session, tier: 1 }; }
      }
    }
    if (this.lastBoundSession && this.sessionById.has(this.lastBoundSession.id)) {
      return { session: this.lastBoundSession, tier: 2 };
    }
    return { session: indirect.length === 1 ? indirect[0] : null, tier: 3 };
  }

  private attribute(session: VideoSession, url: string, contentType: string, tier: AttributionTier, isLocked: boolean): void {
    const claim = this.ledger.claim(url, session.id, tier, performance.now(), isLocked);
    const ownerSession = claim.ownerId === session.id ? session : this.sessionById.get(claim.ownerId);
    if (!ownerSession || ownerSession.attributedUrls.has(url)) { return; }
    this.recordAttribution(ownerSession, url, contentType, tier, isLocked || claim.ownerId !== session.id);
  }

  private recordAttribution(session: VideoSession, url: string, contentType: string, tier: AttributionTier, isLocked: boolean): void {
    session.attributedUrls.set(url, { contentType, capturedAt: performance.now(), tier, isLockedByMse: isLocked });
    // Provisional claims must NOT update idHints — a prefetched v-2 URL would otherwise poison v-1's hints.
    if (isLocked || tier === 0 || tier === 1 || tier === "mse") {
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
        this.setUrlDuration(url, duration);
        this.sendMediaMetadata([{ url, mime: contentType || undefined }], { sessionId: session.id, duration, durationRank: 2 });
      }
    }
    if (!session.hasMetadata || session.pendingThumbnail) {
      this.sendSessionMetadata(session);
    }
  }

  private isMediaUrl(url: string, contentType: string): boolean {
    if (!isHttpUrl(url)) { return false; }
    const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    return isCatCatchMedia(toFileExtension(toUrlFilename(url)), mime);
  }

  private transition(session: VideoSession, next: VideoSessionState, reason: string): void {
    const hasChanged = session.state !== next;
    if (hasChanged) { session.state = next; }
    this.notifyResolveListener(session, next, reason);
    if (hasChanged && (next === "dispatched" || next === "failed" || next === "refused")) {
      setTimeout(() => {
        if (session.state === next) {
          this.transition(session, session.attributedUrls.size > 0 ? "ready" : "armed", "terminal-reset");
        }
      }, TERMINAL_RESET_MS);
    }
  }

  private notifyResolveListener(session: VideoSession, state: VideoSessionState, reason: string): void {
    const listener = session.onResolveState;
    if (!listener) { return; }
    try { listener(state, reason); } catch { /* swallow */ }
  }

  attributedUrlsFor(element: HTMLMediaElement | null): string[] {
    if (!element) { return []; }
    const session = this.sessionByElement.get(element);
    return session ? [...session.attributedUrls.keys()] : [];
  }

  private resolveSession(element: HTMLMediaElement, session: VideoSession, pageUrl: URL, hints: ResolveHints): Resolution {
    const matchClickedVideo = this.buildClickedVideoMatcher(pageUrl, element);
    const rawSrc = element.srcObject ? "" : (element.currentSrc || element.src || session.src);
    const directSrc = isHttpUrl(rawSrc) ? rawSrc : "";
    const allViews = [...this.sessionById.values()].flatMap((s) =>
      [...s.attributedUrls].map(([url, meta]) => toAttributedUrlView(url, meta, matchClickedVideo, this.headDurationByUrl)),
    );
    const ctx: ResolveContext = {
      clicked: toSessionSnapshot(session, matchClickedVideo, directSrc, this.headDurationByUrl),
      pageUrl,
      hints,
      clickedVideoUrls: allViews.filter((view) => view.clickedVideo === "same"),
    };
    return selectMedia(ctx, (idHint) => allViews.filter((view) => parseUrlIdHints(view.url).has(idHint)));
  }

  async selectMediaForElement(
    element: HTMLMediaElement | null,
    hints: ResolveHints,
    onStateChange?: ResolveStateListener,
  ): Promise<Resolution> {
    if (!element) {
      return { kind: "refused", message: chrome.i18n.getMessage("errorMediaSourceUnrecognized") };
    }
    const session = this.updateSession(element);
    if (!session) {
      return { kind: "refused", message: chrome.i18n.getMessage("errorMediaSourceUnrecognized") };
    }

    const rawSrc = element.srcObject ? "" : (element.currentSrc || element.src || session.src);
    const hasDirectSrc = isHttpUrl(rawSrc);
    const hasStream = [...session.attributedUrls].some(([url, meta]) => isStreamUrl(url, meta.contentType));
    const shouldRetryAll = !hasDirectSrc && session.attributedUrls.size > 0 && !hasStream;
    if (!hasDirectSrc && !hasStream) {
      await this.fetchUrlsFromBackground(session, session.attributedUrls.size > 0);
    }

    const pageUrl = new URL(location.href);
    let initial = this.resolveSession(element, session, pageUrl, hints);
    if (initial.kind === "pending" && shouldRetryAll) {
      await this.fetchUrlsFromBackground(session, false);
      initial = this.resolveSession(element, session, pageUrl, hints);
    }
    if (initial.kind !== "pending") {
      return this.finishResolution(element, session, initial);
    }

    this.transition(session, "waiting", initial.reason);
    let lastPendingReason = initial.reason;
    // Exact lengths may be all the strategy lacks.
    void this.probeDurations(session).then((count) => {
      if (count > 0) { this.notifyResolveListener(session, session.state, "durations-probed"); }
    });

    return new Promise<Resolution>((resolve) => {
      let isSettled = false;
      const listener: ResolveStateListener = (state, reason) => {
        onStateChange?.(state, reason);
        if (state === "refused" || state === "failed") {
          finish({ kind: "refused", message: reason });
          return;
        }
        const next = this.resolveSession(element, session, pageUrl, hints);
        if (next.kind === "pending") {
          lastPendingReason = next.reason;
          return;
        }
        finish(next);
      };
      const finish = (result: Resolution): void => {
        if (isSettled) { return; }
        isSettled = true;
        if (session.onResolveState === listener) { session.onResolveState = undefined; }
        clearTimeout(timer);
        resolve(this.finishResolution(element, session, result));
      };

      session.onResolveState = listener;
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

  private buildClickedVideoMatcher(pageUrl: URL, element: HTMLMediaElement): MatchClickedVideo {
    const target = element.duration;
    const isSameLength = (duration: number): boolean => Math.abs(duration - target) <= SAME_DURATION_TOLERANCE_S;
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

  // Worker-based MediaSourceHandle bypasses the main-thread MSE probe; fall back to background captures and page JSON.
  private async fetchUrlsFromBackground(session: VideoSession, isStreamsOnly: boolean): Promise<void> {
    const element = session.elementRef.deref();
    const videoDuration = element instanceof HTMLVideoElement && Number.isFinite(element.duration) ? element.duration : 0;
    const now = performance.now();
    const wallOffset = Date.now() - now;

    // Fetch times below are moved onto performance.now()'s clock, like startedAt.
    const sessionStartedAt = session.startedAt - FETCH_LEAD_MS;

    function addUrl(url: string, mime: string, capturedAt: number, isFetchedInSession: boolean): void {
      if (session.attributedUrls.has(url)) { return; }
      const urlDuration = fbCdnDuration(url);
      if (videoDuration > 0 && urlDuration > 0 && Math.abs(videoDuration - urlDuration) > 2) { return; }
      session.attributedUrls.set(url, { contentType: mime, capturedAt, tier: 0, isLockedByMse: false, isFetchedInSession });
    }

    try {
      const response = await chrome.runtime.sendMessage({ type: "request_tab_video_resources" });
      if (Array.isArray(response?.urls)) {
        for (const entry of response.urls) {
          const mime = entry.mime || "";
          if (isStreamsOnly && !isStreamUrl(entry.url, mime)) { continue; }
          const hasCapturedAt = typeof entry.capturedAt === "number" && entry.capturedAt > 0;
          const rawCapturedAt = hasCapturedAt
            ? Math.min(now, Math.max(0, entry.capturedAt - wallOffset))
            : now;
          addUrl(entry.url, mime, Math.max(session.lastBoundAt, rawCapturedAt), hasCapturedAt && rawCapturedAt >= sessionStartedAt);
        }
      }
    } catch { /* Extension context invalidated. */ }

    if (!isStreamsOnly || [...session.attributedUrls.keys()].some(isInstagramCdnUrl)) {
      for (const url of parseFbCdnUrlsFromPage()) { addUrl(url, "", now, false); }
    }
  }

  // efg's duration_s is whole seconds, which stories often share, and a worker's fetches never
  // reach the probe that reads MP4 headers. So when several assets share the element's second,
  // each one's exact length is read from the first bytes of one of its files — a video track or
  // a muxed file, since audio runs a tenth of a second long, unless audio is all there is.
  private async probeDurations(session: VideoSession): Promise<number> {
    const element = session.elementRef.deref();
    const elementDuration = element && Number.isFinite(element.duration) ? element.duration : 0;
    const urlsByAsset = new Map<string, string[]>();
    for (const url of session.attributedUrls.keys()) {
      const asset = isInstagramCdnUrl(url) ? instagramAssetId(url) : "";
      if (asset && Math.abs(fbCdnDuration(url) - elementDuration) <= 2) {
        urlsByAsset.set(asset, [...(urlsByAsset.get(asset) ?? []), url]);
      }
    }
    if (elementDuration <= 0 || urlsByAsset.size < 2) { return 0; }
    const urls = [...urlsByAsset.values()]
      .filter((assetUrls) => !assetUrls.some((url) => this.headDurationByUrl.has(url)))
      .map((assetUrls) => assetUrls.find((url) => instagramKindOf(url) !== "audio") ?? assetUrls[0])
      .slice(0, MAX_DURATION_PROBES);
    await Promise.all(urls.map(async (url) => {
      try {
        const response = await fetch(stripRangeParams(url), {
          headers: { Range: `bytes=0-${DURATION_PROBE_BYTES - 1}` },
          credentials: "omit",
        });
        const bytes = new Uint8Array(await response.arrayBuffer()).subarray(0, DURATION_PROBE_BYTES);
        const duration = parseMediaBytes(bytes).patch?.duration ?? 0;
        if (duration > 0) { this.setHeadDuration(url, duration); }
      } catch { /* The asset keeps efg's whole seconds. */ }
    }));
    if (urls.length > 0) {
      console.log(`${LOG_PREFIX} ${session.id} probed ${urls.length} duration(s) near ${elementDuration.toFixed(3)}s`);
    }
    return urls.length;
  }

  private finishResolution(element: HTMLMediaElement, session: VideoSession, resolution: Resolution): Resolution {
    if (resolution.kind === "selection") {
      this.refreshMediaLabel(element, session);
      this.transition(session, "resolving", "selection-dispatch");
      return { ...resolution, mediaLabel: session.mediaLabel };
    }
    if (resolution.kind === "refused") {
      this.transition(session, "refused", resolution.message);
    }
    return resolution;
  }

  setDispatchResult(element: HTMLMediaElement | null, isOk: boolean, message: string): void {
    if (!element) { return; }
    const session = this.sessionByElement.get(element);
    if (!session) { return; }
    this.transition(session, isOk ? "dispatched" : "failed", message);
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

export function startMediaAttribution(): void {
  if (window.__gdPageMedia) { return; }
  const attribution = new MediaAttribution();
  attribution.start();
  window.__gdPageMedia = {
    attributedUrlsForElement: (element) => attribution.attributedUrlsFor(element),
    selectMediaForElement: (element, hints, onStateChange) =>
      attribution.selectMediaForElement(element, hints, onStateChange),
    markDispatchResult: (element, isOk, message) => {
      attribution.setDispatchResult(element, isOk, message);
    },
  };
}
