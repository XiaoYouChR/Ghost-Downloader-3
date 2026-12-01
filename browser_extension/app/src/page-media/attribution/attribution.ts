import {isCatCatchMedia} from "../../shared/cat-catch";
import {fileExtension, filenameFromUrl, mimeFromUrl} from "../../shared/utils";
import {fbCdnDuration, instagramAssetId, isInstagramCdnUrl, isStreamUrl, matchClickedVideoById, urlIdHints} from "../resolution/url-classify";
import type {ClickedVideoMatch} from "../resolution/url-classify";

import {AttributionLedger} from "./attribution-ledger";
import {selectMediaForPage} from "../resolution/strategy";
import {isMediaSignal, postMediaSignal} from "./attribution-signal";
import type {AttributedUrlView, FindUrlsByIdHint, SessionSnapshot, ResolveContext, ResolveHints} from "../resolution/strategy";
import type {
  AttributionTier,
  MseAttributionSignal,
  Resolution,
  VideoSession,
  VideoSessionFormKind,
  AttributedUrlMeta,
  VideoSessionState,
  DouyinWork,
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

function candidateScore(candidate: DouyinWork["muxedCandidates"][number]): number {
  return [candidate.width, candidate.height, candidate.bitrate, candidate.size, candidate.codec, candidate.format, candidate.isH265, candidate.isBytevc1].filter((value) => value !== undefined).length;
}

export function mergeDouyinWork(existing: DouyinWork | undefined, incoming: DouyinWork): DouyinWork {
  if (!existing) return incoming;
  const candidates = [...existing.muxedCandidates];
  for (const candidate of incoming.muxedCandidates) {
    const index = candidates.findIndex((item) => item.url === candidate.url);
    if (index < 0) candidates.push(candidate);
    else if (candidateScore(candidate) > candidateScore(candidates[index])) candidates[index] = candidate;
  }
  return {
    ...existing,
    title: existing.title || incoming.title,
    durationSec: existing.durationSec ?? incoming.durationSec,
    audioUrl: existing.audioUrl || incoming.audioUrl,
    coverUrl: existing.coverUrl || incoming.coverUrl,
    coverHints: [...new Set([...existing.coverHints, ...incoming.coverHints])],
    videoUriHints: [...new Set([...existing.videoUriHints, ...incoming.videoUriHints])],
    muxedCandidates: candidates,
  };
}

export function performanceTimeForCapturedAt(capturedAt: number, now = Date.now(), perfNow = performance.now()): number {
  return capturedAt > 1e11 ? Math.max(0, perfNow - Math.max(0, now - capturedAt)) : capturedAt;
}

type MatchClickedVideo = (url: string) => ClickedVideoMatch;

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

function toSessionSnapshot(session: VideoSession, matchClickedVideo: MatchClickedVideo): SessionSnapshot {
  const attributedUrls: SessionSnapshot["attributedUrls"] = Object.freeze(
    [...session.attributedUrls.entries()].map(([url, meta]) => toView(url, meta, matchClickedVideo)),
  );
  return Object.freeze({
    formKind: session.formKind,
    lastBoundAt: session.lastBoundAt,
    attributedUrls,
    tracks: Object.freeze([...session.mimeTypes].map((mimeType) => ({ mimeType, sourceUrls: session.sourceUrlsByMime.get(mimeType) ?? [] }))),
  });
}


class MediaAttribution {
  private readonly elementsWithListeners = new WeakSet<HTMLMediaElement>();
  private readonly sessionsByElement = new WeakMap<HTMLMediaElement, VideoSession>();
  private readonly sessionsById = new Map<string, VideoSession>();
  private readonly sessionByMediaSourceId = new Map<string, VideoSession>();
  private readonly mediaSourceIdByObjectUrl = new Map<string, string>();
  private readonly mimeTypesByMediaSourceId = new Map<string, Set<string>>();
  private readonly sourceUrlsByMediaSourceId = new Map<string, Map<string, string[]>>();
  private readonly selectionListenerByElement = new WeakMap<HTMLMediaElement, ResolveStateListener>();
  private readonly ledger = new AttributionLedger();
  private mutationObserver: MutationObserver | null = null;
  private performanceObserver: PerformanceObserver | null = null;
  private lastBoundSession: VideoSession | null = null;
  private sessionCounter = 0;
  // The only way to definitively bind a URL to a specific <video>: lock the most recent
  // unlocked fetch to whichever session consumed it via appendBuffer.
  private readonly recentFetches: Array<{ url: string; capturedAt: number; idHints: ReadonlySet<string> }> = [];
  // Players like Vimeo's fetch the manifest before any <video> opens a session; it waits here
  // until a session's own URLs prove by id that the manifest is theirs.
  private readonly orphanStreams: Array<{ url: string; isMaster: boolean }> = [];
  // Read off the moov of files the player itself fetched, so no extra request.
  private readonly durationByUrl = new Map<string, number>();
  private readonly douyinWorks = new Map<string, DouyinWork>();
  private readonly directProbeWaiters = new Map<string, (work: DouyinWork | null) => void>();

  start(): void {
    document.querySelectorAll<HTMLMediaElement>("video, audio").forEach((element) => {
      this.trackMediaElement(element);
    });

    this.mutationObserver = new MutationObserver(this.onMutations);
    this.mutationObserver.observe(document.documentElement, { childList: true, subtree: true });

    try {
      this.performanceObserver = new PerformanceObserver(this.onResourceTimingEntries);
      this.performanceObserver.observe({ type: "resource", buffered: true });
    } catch {
      // mse-probe.ts covers attribution if PerformanceObserver throws.
    }

    window.addEventListener("message", this.onMessage);
    console.log(`${LOG_PREFIX} attribution started in frame ${location.href}`);
  }

  private onMutations = (mutations: MutationRecord[]): void => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach((node) => {
        if (node instanceof HTMLMediaElement) {
          this.trackMediaElement(node);
          return;
        }
        if (node instanceof Element) {
          node.querySelectorAll<HTMLMediaElement>("video, audio").forEach((element) => {
            this.trackMediaElement(element);
          });
        }
      });
    }
  };

  private trackMediaElement(element: HTMLMediaElement): void {
    if (this.elementsWithListeners.has(element)) { return; }
    this.elementsWithListeners.add(element);

    element.addEventListener("loadstart", () => this.onMediaLoadStart(element));
    element.addEventListener("loadedmetadata", () => this.onMediaLoadedMetadata(element));
    element.addEventListener("durationchange", () => this.onMediaDurationChange(element));
    element.addEventListener("emptied", () => this.onMediaEmptied(element));

    const initialSrc = element.currentSrc || element.src || "";
    if (initialSrc || element.srcObject) {
      this.openSessionFor(element);
    }
  }

  private onMediaLoadStart(element: HTMLMediaElement): void {
    const src = element.currentSrc || element.src || "";
    if (!src && !element.srcObject) { return; }
    const existing = this.sessionsByElement.get(element);
    if (!existing) {
      this.openSessionFor(element);
      return;
    }
    if (existing.src !== src) {
      console.log(`${LOG_PREFIX} ${existing.id} src changed → new session`, { from: existing.src, to: src });
      this.openSessionFor(element);
    }
  }

  private onMediaLoadedMetadata(element: HTMLMediaElement): void {
    let session = this.sessionsByElement.get(element);
    if (!session) {
      const src = element.currentSrc || element.src || "";
      if (!src && !element.srcObject) { return; }
      session = this.openSessionFor(element);
    }
    this.transition(session, "armed", "loadedmetadata");
    const src = element.currentSrc || element.src || "";
    console.log(`${LOG_PREFIX} ${session.id} loadedmetadata`, { state: session.state, src });
    this.bindBlobToMediaSource(session, src);
    this.emitMediaMetadata(element, session);
  }

  private onMediaDurationChange(element: HTMLMediaElement): void {
    const session = this.sessionsByElement.get(element);
    if (!session) { return; }
    this.emitMediaMetadata(element, session);
  }

  private emitMediaMetadata(element: HTMLMediaElement, session: VideoSession): void {
    const tracks = [...session.attributedUrls].map(([url, meta]) => ({ url, mime: meta.contentType }));
    if (element.currentSrc && !session.attributedUrls.has(element.currentSrc)) {
      tracks.push({ url: element.currentSrc, mime: "" });
    }
    if (tracks.length === 0) { return; }
    try {
      chrome.runtime.sendMessage({
        type: "media_metadata",
        tracks,
        duration: Number.isFinite(element.duration) ? element.duration : 0,
        videoWidth: element instanceof HTMLVideoElement ? element.videoWidth : 0,
        videoHeight: element instanceof HTMLVideoElement ? element.videoHeight : 0,
        posterUrl: element instanceof HTMLVideoElement ? (element.poster || "") : "",
      });
    } catch { /* Extension context invalidated. */ }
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

  private openSessionFor(element: HTMLMediaElement): VideoSession {
    this.sessionCounter += 1;
    const src = element.currentSrc || element.src || "";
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
    };
    this.sessionsByElement.set(element, session);
    this.sessionsById.set(session.id, session);
    console.log(`${LOG_PREFIX} ${session.id} opened`, { tag: element.tagName.toLowerCase(), src });

    if (element instanceof HTMLVideoElement && element.poster) {
      this.addIdHints(session, element.poster);
    }

    if (src) {
      this.bindBlobToMediaSource(session, src);
      if (!src.startsWith("blob:")) {
        // Direct <video src=...>, no MSE — provisional until something else confirms.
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
    for (let i = this.recentFetches.length - 1; i >= 0; i -= 1) {
      const entry = this.recentFetches[i];
      if (now - entry.capturedAt > FETCH_BUFFER_CORRELATION_MS) { break; }
      const ledgerEntry = this.ledger.lookup(entry.url);
      if (ledgerEntry?.lockedByMse) {
        const owner = this.sessionsById.get(ledgerEntry.sessionId);
        const meta = owner?.attributedUrls.get(entry.url);
        if (owner && meta && this.upgradeTrackMime(meta, sourceBufferMime)) { this.emitSessionMetadata(owner); }
        if (ledgerEntry.sessionId === session.id && (!meta?.contentType.includes("codecs") || meta.contentType === sourceBufferMime)) {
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
      const claim = this.ledger.claim(entry.url, session.id, "mse", now, true);
      if (claim.moved || claim.ownerId === session.id) {
        if (!session.attributedUrls.has(entry.url)) {
          this.handoffUrl(entry.url, session, sourceBufferMime);
          this.emitSessionMetadata(session);
        } else {
          const meta = session.attributedUrls.get(entry.url);
          if (meta) {
            meta.lockedByMse = true;
            if (this.upgradeTrackMime(meta, sourceBufferMime)) { this.emitSessionMetadata(session); }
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
            meta.lockedByMse = true;
            if (this.upgradeTrackMime(meta, mimeType)) { this.emitSessionMetadata(session); }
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

      case "media_duration":
        this.durationByUrl.set(signal.url, signal.duration);
        if (this.durationByUrl.size > DURATIONS_CAP) {
          this.durationByUrl.delete(this.durationByUrl.keys().next().value!);
        }
        return;

      case "request_completed":
        this.recordFetch(signal.url, signal.contentType);
        this.attributeFetch(signal.url, signal.contentType);
        return;

      case "stream_detected": {
        if (!/^https?:/i.test(signal.url)) { return; }
        this.detectStream(signal.url, signal.isMaster);
        return;
      }
      case "douyin_work": {
        this.douyinWorks.set(signal.work.awemeId, mergeDouyinWork(this.douyinWorks.get(signal.work.awemeId), signal.work));
        while (this.douyinWorks.size > 200) { this.douyinWorks.delete(this.douyinWorks.keys().next().value!); }
        for (const session of this.sessionsById.values()) { this.notifyResolveListener(session, session.state, "douyin-work"); }
        return;
      }
      case "douyin_probe_result": {
        const resolve = this.directProbeWaiters.get(signal.token);
        if (resolve) { this.directProbeWaiters.delete(signal.token); resolve(signal.work); }
        if (signal.work && signal.work.muxedCandidates.length > 0) { this.douyinWorks.set(signal.work.awemeId, mergeDouyinWork(this.douyinWorks.get(signal.work.awemeId), signal.work)); }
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
      if (entry.initiatorType === "fetch" || entry.initiatorType === "xmlhttprequest") { continue; }
      if (entry.responseStatus >= 400) { continue; }
      this.attributeFetch(entry.name, "");
    }
  };

  private attributeFetch(url: string, contentType: string): void {
    if (!this.isMediaUrl(url, contentType)) { return; }

    const existingEntry = this.ledger.lookup(url);
    if (existingEntry?.lockedByMse) {
      const owner = this.sessionsById.get(existingEntry.sessionId);
      if (owner && !owner.attributedUrls.has(url)) {
        this.recordAttribution(owner, url, contentType, "mse", true);
      }
      return;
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

    if (incoming.size > 0) {
      for (const session of this.sessionsById.values()) {
        for (const d of incoming) {
          if (session.idHints.has(d)) {
            return { session, tier: 1 };
          }
        }
      }
    }

    if (this.lastBoundSession && this.sessionsById.has(this.lastBoundSession.id)) {
      return { session: this.lastBoundSession, tier: 2 };
    }

    if (this.sessionsById.size === 1) {
      for (const session of this.sessionsById.values()) {
        return { session, tier: 3 };
      }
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
    console.log(`${LOG_PREFIX} ${session.id} +=`, url, { hint: contentType, count: session.attributedUrls.size, tier, locked, state: session.state });
  }

  private isMediaUrl(url: string, contentType: string): boolean {
    if (!/^https?:/i.test(url)) { return false; }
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
    const session = this.sessionsByElement.get(element);
    if (!session) {
      return { kind: "refused", message: chrome.i18n.getMessage("errorMediaSourceUnrecognized") };
    }

    const isDouyin = /(?:^|\.)douyin\.com$/i.test(location.hostname);
    let directDouyinWork: DouyinWork | undefined;
    if (isDouyin) { directDouyinWork = (await this.probeDirectDouyinWork(element)) ?? undefined; }

    const hasStream = [...session.attributedUrls.entries()].some(
      ([url, meta]) => isStreamUrl(url, meta.contentType),
    );
    if (session.attributedUrls.size === 0 || !hasStream) {
      await this.fetchUrlsFromBackground(session);
    }

    const pageUrl = new URL(location.href);
    const findUrlsByIdHint: FindUrlsByIdHint = (idHint) =>
      this.viewsOfAllSessions(this.buildClickedVideoMatcher(pageUrl, element)).filter((view) => urlIdHints(view.url).has(idHint));

    const buildCtx = (): ResolveContext => {
      const matchClickedVideo = this.buildClickedVideoMatcher(pageUrl, element);
      return {
        clicked: toSessionSnapshot(session, matchClickedVideo),
        pageUrl,
        hints,
        clickedVideoUrls: this.viewsOfAllSessions(matchClickedVideo).filter((view) => view.clickedVideo === "same"),
        douyinWorks: [...this.douyinWorks.values()],
        directDouyinWork,
      };
    };

    const initial = trySelect(buildCtx(), findUrlsByIdHint);
    if (initial.kind !== "pending") {
      this.applyResolutionToState(session, initial);
      return initial;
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
        this.applyResolutionToState(session, result);
        resolve(result);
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
        finish({ kind: "refused", message: chrome.i18n.getMessage("waitedTimeout", [lastPendingReason, String(Math.round(WAIT_FOR_TIMEOUT_MS / 1000))]) });
      }, WAIT_FOR_TIMEOUT_MS);
    });
  }

  private probeDirectDouyinWork(element: HTMLMediaElement): Promise<DouyinWork | null> {
    const token = `gd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    element.setAttribute("data-gd-probe-token", token);
    return new Promise((resolve) => {
      const finish = (work: DouyinWork | null) => {
        this.directProbeWaiters.delete(token);
        element.removeAttribute("data-gd-probe-token");
        resolve(work);
      };
      this.directProbeWaiters.set(token, finish);
      postMediaSignal({kind: "douyin_probe_request", token});
      window.setTimeout(() => finish(null), 200);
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
  // 1. Background's webRequest captures (URLs the player already fetched)
  // 2. Page's embedded JSON data (all quality levels from the DASH manifest)
  private async fetchUrlsFromBackground(session: VideoSession): Promise<void> {
    const element = session.elementRef.deref();
    const videoDuration = element instanceof HTMLVideoElement && Number.isFinite(element.duration) ? element.duration : 0;
    const now = performance.now();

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
          const capturedAt = Number(entry.capturedAt) || now;
          const perfTime = performanceTimeForCapturedAt(capturedAt);
          addUrl(entry.url, entry.mime || "", perfTime);
        }
      }
    } catch { /* Extension context invalidated. */ }

    // Page's embedded JSON often contains higher-quality DASH representation URLs that
    // the adaptive player hasn't fetched yet.
    for (const url of this.parseFbCdnUrlsFromPage()) { addUrl(url, "", now); }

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

  private applyResolutionToState(session: VideoSession, resolution: Resolution): void {
    if (resolution.kind === "selection") {
      this.transition(session, "resolving", "selection-dispatch");
      return;
    }
    if (resolution.kind === "refused") {
      this.transition(session, "refused", resolution.message);
    }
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
