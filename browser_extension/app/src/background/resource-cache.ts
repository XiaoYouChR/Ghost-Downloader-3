import type {MediaMetaPatch, PopupResource, Resource, TrackComposition} from "../shared/types";
import {isCatCatchM3u8} from "../shared/cat-catch";
import {
  fileExtension,
  filenameFromUrl,
  hasMuxedCodecs,
  isDashSegment,
  isManifestResource,
  normalizeMediaMime,
  trackRoleOf,
} from "../shared/utils";
import {instagramAssetId} from "../page-media/resolution/url-classify";
import {
  HEADER_EXPIRATION_MS,
  HEADER_SNAPSHOT_LIMIT,
  RESOURCE_LIMIT,
  THUMBNAIL_LIMIT,
  THUMBNAIL_MAX_BYTES,
} from "./constants";

const PENDING_ENRICHMENT_LIMIT = 512;
const STREAM_PART_URL_LIMIT = 2048;
const BILIBILI_CID_RE = /\/upgcxcode\/\d+\/\d+\/(\d+)\//i;

export type HeaderSnapshot = {
  url: string;
  host: string;
  headers: Record<string, string>;
  capturedAt: number;
  tabId: number | null;
  supportsRange: boolean;
  size: number;
  hasRequestHeaders?: boolean;
};

export interface ResourceCacheCallbacks {
  onResourcesChange?: () => void;
  onHeadersChange?: () => void;
  onThumbnailAdded?: (id: string, dataUrl: string) => void;
}

export type ResourceCacheSnapshot = {
  resources: Record<string, Resource[]>;
  headers: HeaderSnapshot[];
  redirects?: Record<string, string>;
  thumbnails?: Record<string, string>;
};

type PendingEnrichment = Omit<MediaMetaPatch, "thumbnailDataUrl"> & {
  thumbnailId?: string;
  sessionId?: string;
};

// Gated CDNs use custom auth headers (x-nd-auth, ...) that no allowlist can enumerate, so only drop ones that break the desktop's own requests.
const HEADER_BLOCKLIST = new Set([
  "range",
  "if-range",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
  "content-length",
  "content-type",
  "accept-encoding",
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "proxy-authorization",
  "proxy-connection",
  "alt-used",
  "purpose",
  "sec-purpose",
]);

export function isAllowedHeader(lowerName: string): boolean {
  return Boolean(lowerName) && !HEADER_BLOCKLIST.has(lowerName);
}

export function selectAllowedHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    const name = key.trim().toLowerCase();
    if (!isAllowedHeader(name)) {
      continue;
    }
    const text = value.trim();
    if (!text) {
      continue;
    }
    result[name] = text;
  }
  return result;
}

function buildCookieHeader(base: string | undefined, override: string | undefined): string {
  if (!base) {
    return override ?? "";
  }
  if (!override) {
    return base;
  }
  const cookies = new Map<string, string>();
  for (const source of [base, override]) {
    for (const part of source.split(";")) {
      const pair = part.trim();
      const eqIndex = pair.indexOf("=");
      if (eqIndex <= 0) {
        continue;
      }
      cookies.set(pair.slice(0, eqIndex).trim(), pair.slice(eqIndex + 1).trim());
    }
  }
  return Array.from(cookies, ([name, value]) => `${name}=${value}`).join("; ");
}

function buildHeaders(
  base: Record<string, string> | undefined,
  override: Record<string, string> | undefined,
): Record<string, string> {
  const headers: Record<string, string> = { ...(base ?? {}), ...(override ?? {}) };
  const cookie = buildCookieHeader(base?.cookie, override?.cookie);
  if (cookie) {
    headers.cookie = cookie;
  }
  return headers;
}

function areHeadersEqual(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  for (const key of leftKeys) {
    if (left[key] !== right[key]) {
      return false;
    }
  }
  return true;
}

export function urlWithoutHash(value: string, allowBlob = false): string {
  if (!value) {
    return "";
  }
  if (allowBlob && value.startsWith("blob:")) {
    return value;
  }
  try {
    const url = new URL(value);
    url.hash = "";
    return url.toString();
  } catch {
    return value.split("#", 1)[0] ?? value;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function hashThumbnail(dataUrl: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < dataUrl.length; i += 1) {
    hash ^= dataUrl.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16)}-${dataUrl.length}`;
}

function sortResources<T extends { capturedAt: number }>(resources: Iterable<T>): T[] {
  return [...resources].sort((left, right) => right.capturedAt - left.capturedAt);
}

function sortForRetention(resources: Iterable<Resource>): Resource[] {
  return [...resources].sort(
    (left, right) => (left.isStreamPart ? 1 : 0) - (right.isStreamPart ? 1 : 0) || right.capturedAt - left.capturedAt,
  );
}

function pickPreferredMime(current: string, incoming?: string): string {
  if (!incoming) {
    return current;
  }
  if (hasMuxedCodecs(incoming)) {
    return incoming;
  }
  if (hasMuxedCodecs(current)) {
    return current;
  }
  if (incoming.includes("codecs")) {
    return incoming;
  }
  if (current.includes("codecs") || current === "audio/mpegurl") {
    return current;
  }
  if (current.startsWith("audio/") && !incoming.startsWith("audio/")) {
    return current;
  }
  return incoming;
}

function pickTrackComposition(
  current: TrackComposition | undefined,
  incoming: TrackComposition | undefined,
  currentMime = "",
): TrackComposition | undefined {
  if (current === "muxed" || incoming === "muxed" || hasMuxedCodecs(currentMime)) {
    return "muxed";
  }
  return incoming ?? current;
}

function assetKeyOf(url: string): string {
  if (url.includes("/media-video-") || url.includes("/media-audio-")) {
    try {
      const params = new URL(url).searchParams;
      const vid = params.get("__vid") || params.get("video_id");
      if (vid) {
        return `douyin:${vid}`;
      }
    } catch { /* ignore malformed URL */ }
  }
  const igId = instagramAssetId(url);
  if (igId) {
    return `ig:${igId}`;
  }
  const biliMatch = BILIBILI_CID_RE.exec(url);
  if (biliMatch?.[1]) {
    return `bili:${biliMatch[1]}`;
  }
  return "";
}

function pickBestPairedAudio(video: Resource, candidates: Resource[] | undefined, videoAssetKey: string): Resource | undefined {
  if (!candidates?.length) {
    return undefined;
  }
  const videoDuration = video.duration ?? 0;
  let best: Resource | undefined;
  for (const audio of candidates) {
    if (videoAssetKey) {
      const audioAssetKey = assetKeyOf(audio.url);
      if (audioAssetKey && audioAssetKey !== videoAssetKey) {
        continue;
      }
    }
    const audioDuration = audio.duration ?? 0;
    if (videoDuration > 0 && audioDuration > 0 && Math.abs(videoDuration - audioDuration) > Math.max(2, videoDuration * 0.05)) {
      continue;
    }
    if (!best || audio.size > best.size) {
      best = audio;
    }
  }
  return best;
}

function mergePendingEnrichment(base: PendingEnrichment, override: PendingEnrichment): PendingEnrichment {
  const mime = pickPreferredMime(base.mime ?? "", override.mime) || undefined;
  const merged: PendingEnrichment = {
    ...base,
    ...override,
    mime,
    trackComposition: pickTrackComposition(base.trackComposition, override.trackComposition, mime),
    duration: override.duration ?? base.duration,
    videoWidth: override.videoWidth ?? base.videoWidth,
    videoHeight: override.videoHeight ?? base.videoHeight,
    isLive: override.isLive ?? base.isLive,
    thumbnailId: override.thumbnailId || base.thumbnailId,
    sessionId: override.sessionId || base.sessionId,
    mediaLabel: override.mediaLabel || base.mediaLabel,
    isStreamPart: override.isStreamPart || base.isStreamPart || undefined,
    variants: override.variants?.length ? override.variants : base.variants,
  };
  if (merged.mime?.startsWith("audio/") || merged.trackComposition === "audio_only") {
    delete merged.videoWidth;
    delete merged.videoHeight;
    delete merged.thumbnailId;
  }
  return merged;
}

function isAudioTrack(resource: Resource): boolean {
  return resource.trackComposition === "audio_only"
    || trackRoleOf(resource) === "audio"
    || normalizeMediaMime(resource.mime).startsWith("audio/");
}

function resourceFromStorage(resource: Resource): Resource {
  return {
    ...resource,
    mime: normalizeMediaMime(resource.mime),
    requestHeaders: selectAllowedHeaders(resource.requestHeaders),
  };
}

function headerSnapshotFromStorage(snapshot: HeaderSnapshot): HeaderSnapshot {
  return {
    ...snapshot,
    host: snapshot.host || hostOf(snapshot.url),
    headers: selectAllowedHeaders(snapshot.headers),
    hasRequestHeaders: Boolean(snapshot.hasRequestHeaders),
  };
}

function mergeResource(existing: Resource, incoming: Resource, isObserved: boolean): Resource {
  const mime = pickPreferredMime(existing.mime, normalizeMediaMime(incoming.mime));

  const merged: Resource = {
    ...existing,
    ...incoming,
    pageTitle: incoming.pageTitle || existing.pageTitle,
    pageUrl: incoming.pageUrl || existing.pageUrl,
    filename: incoming.filename && incoming.filename !== "resource" ? incoming.filename : existing.filename,
    mime,
    trackComposition: pickTrackComposition(existing.trackComposition, incoming.trackComposition, mime),
    size: incoming.size > 0 ? incoming.size : existing.size,
    supportsRange: incoming.supportsRange || existing.supportsRange,
    requestHeaders: isObserved ? incoming.requestHeaders : buildHeaders(existing.requestHeaders, incoming.requestHeaders),
    capturedAt: Math.max(existing.capturedAt, incoming.capturedAt),
    sentToDesktopAt: existing.sentToDesktopAt ?? incoming.sentToDesktopAt,
    duration: incoming.duration ?? existing.duration,
    videoWidth: incoming.videoWidth ?? existing.videoWidth,
    videoHeight: incoming.videoHeight ?? existing.videoHeight,
    isLive: incoming.isLive ?? existing.isLive,
    sessionId: incoming.sessionId ?? existing.sessionId,
    thumbnailId: incoming.thumbnailId ?? existing.thumbnailId,
    mediaLabel: incoming.mediaLabel || existing.mediaLabel,
    isStreamPart: incoming.isStreamPart || existing.isStreamPart || undefined,
    variants: incoming.variants?.length ? incoming.variants : existing.variants,
    isProbed: incoming.isProbed ?? existing.isProbed,
    probeError: incoming.isProbed || existing.isProbed ? undefined : (incoming.probeError ?? existing.probeError),
  };

  if (isAudioTrack(merged)) {
    delete merged.videoWidth;
    delete merged.videoHeight;
    delete merged.thumbnailId;
  }
  return merged;
}

// Pure in-memory cache for captured resources, request-header snapshots, and thumbnails.
// No chrome deps so it unit-tests cleanly. The bridge owns persistence and wires callbacks
// to debounced saves and popup pushes.
export class ResourceCache {
  private resourcesByTab = new Map<number, Map<string, Resource>>();
  private resourcesById = new Map<string, Resource>();
  private resourcesByUrl = new Map<string, Set<Resource>>();
  private pendingEnrichments = new Map<string, PendingEnrichment>();
  private streamPartUrls = new Set<string>();
  private thumbnails = new Map<string, string>();
  private thumbnailBytes = 0;
  private headerSnapshotsByUrl = new Map<string, HeaderSnapshot>();
  private redirectsByUrl = new Map<string, string>();
  private awaiters = new Map<string, Set<(resource: Resource) => void>>();
  private readonly callbacks: ResourceCacheCallbacks;

  constructor(callbacks: ResourceCacheCallbacks = {}) {
    this.callbacks = callbacks;
  }

  add(resource: Resource): void {
    const normalizedInputMime = normalizeMediaMime(resource.mime);
    let resourceMap = this.resourcesByTab.get(resource.tabId);
    if (!resourceMap) {
      resourceMap = new Map<string, Resource>();
      this.resourcesByTab.set(resource.tabId, resourceMap);
    }
    const existing = resourceMap.get(resource.id);
    const isObserved = Boolean(this.headerSnapshotByUrl(resource.url)?.hasRequestHeaders);
    const merged: Resource = existing
      ? mergeResource(existing, resource, isObserved)
      : {
          ...resource,
          mime: normalizedInputMime,
        };

    const mergedUrl = urlWithoutHash(merged.url, true);
    if (mergedUrl) {
      const finalUrl = this.finalUrlOf(mergedUrl);
      const pendingDirect = this.pendingEnrichments.get(mergedUrl);
      if (pendingDirect) {
        this.pendingEnrichments.delete(mergedUrl);
        this.applyEnrichment(merged, pendingDirect);
      }
      if (finalUrl !== mergedUrl) {
        const pendingFinal = this.pendingEnrichments.get(finalUrl);
        if (pendingFinal) {
          this.pendingEnrichments.delete(finalUrl);
          this.applyEnrichment(merged, pendingFinal);
        }
      }
      if (this.streamPartUrls.has(mergedUrl) || this.streamPartUrls.has(finalUrl)) {
        merged.isStreamPart = true;
      }
    }

    if (existing) {
      this.unindexResource(existing);
    }
    resourceMap.set(merged.id, merged);
    this.resourcesById.set(merged.id, merged);
    this.indexResource(merged);

    for (const [awaiterId, awaiterSet] of [...this.awaiters.entries()]) {
      if (awaiterId !== merged.id && this.finalIdOf(awaiterId) !== merged.id) {
        continue;
      }
      this.awaiters.delete(awaiterId);
      for (const resolver of awaiterSet) {
        try {
          resolver(merged);
        } catch {
          // Awaiter callback failed — swallow so a bad consumer can't break capture.
        }
      }
    }

    // A late webRequest event can carry real size/headers for a row an earlier click
    // synthesised. Propagate the enrichment to every row sharing this URL.
    if (mergedUrl && (merged.size > 0 || merged.mime || merged.supportsRange)) {
      for (const related of this.matchingResourcesByUrl(mergedUrl)) {
        if (related.id === merged.id) {
          continue;
        }
        related.size = merged.size > 0 ? merged.size : related.size;
        related.mime = pickPreferredMime(related.mime, merged.mime);
        related.filename = related.filename && related.filename !== "resource" ? related.filename : merged.filename;
        related.supportsRange = merged.supportsRange || related.supportsRange;
      }
    }

    this.removeOverflow(resource.tabId);
    this.callbacks.onResourcesChange?.();
  }

  resourceById(id: string): Resource | undefined {
    return this.resourcesById.get(id) ?? this.resourcesById.get(this.finalIdOf(id));
  }

  resourceByUrl(url: string, tabId?: number): Resource | null {
    const normalizedUrl = urlWithoutHash(url, true);
    if (!normalizedUrl) {
      return null;
    }
    let matched: Resource | null = null;
    for (const resource of this.matchingResourcesByUrl(normalizedUrl)) {
      if (tabId != null && resource.tabId !== tabId) {
        continue;
      }
      if (matched == null || resource.capturedAt > matched.capturedAt) {
        matched = resource;
      }
    }
    return matched;
  }

  resourcesForTab(tabId: number): Resource[] {
    return sortResources(this.resourcesByTab.get(tabId)?.values() ?? []);
  }

  // CDNs often serve DASH audio as video/mp4; only the page's SourceBuffer/moov mime (with codecs) tells tracks apart.
  enrich(
    tracks: Array<{ url: string; mime?: string }>,
    meta: MediaMetaPatch & { sessionId?: string; partUrls?: string[]; tabId?: number },
  ): void {
    let cachedThumbnailId: string | undefined;
    const ensureThumbnailId = (): string | undefined => {
      if (!meta.thumbnailDataUrl) {
        return undefined;
      }
      if (cachedThumbnailId === undefined) {
        cachedThumbnailId = this.storeThumbnail(meta.thumbnailDataUrl);
      }
      return cachedThumbnailId || undefined;
    };

    const metaMime = meta.mime ? normalizeMediaMime(meta.mime) : "";
    const trimmedLabel = meta.mediaLabel?.trim() || undefined;
    let changed = false;

    for (const track of tracks) {
      const normalizedUrl = urlWithoutHash(track.url, true);
      if (!normalizedUrl) {
        continue;
      }
      const effectiveMime = (track.mime ? normalizeMediaMime(track.mime) : "") || metaMime;
      const matched = this.matchingResourcesByUrl(normalizedUrl, meta.tabId);

      if (matched.length === 0) {
        const pendingKey = this.finalUrlOf(normalizedUrl);
        const existing = this.pendingEnrichments.get(pendingKey);
        const next: PendingEnrichment = { ...existing };
        const preferredMime = pickPreferredMime(next.mime ?? "", effectiveMime || undefined);
        if (preferredMime) {
          next.mime = preferredMime;
        }
        const preferredComposition = pickTrackComposition(next.trackComposition, meta.trackComposition, next.mime ?? "");
        if (preferredComposition) {
          next.trackComposition = preferredComposition;
        }
        const shouldProtectPendingDuration = Boolean(meta.sessionId)
          && !next.variants?.length
          && Boolean(next.duration && next.duration > 0)
          && next.sessionId !== meta.sessionId;
        if (!shouldProtectPendingDuration && meta.duration != null && Number.isFinite(meta.duration) && meta.duration > 0) {
          next.duration = meta.duration;
        }
        if (meta.isLive !== undefined) {
          next.isLive = meta.isLive;
        }
        if (meta.sessionId) {
          next.sessionId = meta.sessionId;
        }
        if (trimmedLabel) {
          next.mediaLabel = trimmedLabel;
        }
        if (meta.isStreamPart) {
          next.isStreamPart = true;
        }
        if (meta.variants?.length) {
          next.variants = meta.variants;
        }
        const isAudio = next.trackComposition === "audio_only" || Boolean(next.mime?.startsWith("audio/"));
        if (isAudio) {
          delete next.videoWidth;
          delete next.videoHeight;
          delete next.thumbnailId;
        } else {
          const incomingW = meta.videoWidth != null && meta.videoWidth > 0 ? meta.videoWidth : 0;
          const incomingH = meta.videoHeight != null && meta.videoHeight > 0 ? meta.videoHeight : 0;
          const currentArea = (next.videoWidth ?? 0) * (next.videoHeight ?? 0);
          const canUpdateDims = !next.variants?.length || !meta.sessionId || currentArea === 0 || incomingW * incomingH > currentArea;
          if (canUpdateDims) {
            if (incomingW > 0) { next.videoWidth = incomingW; }
            if (incomingH > 0) { next.videoHeight = incomingH; }
          }
          const tid = ensureThumbnailId();
          if (tid) { next.thumbnailId = tid; }
        }
        this.setPendingEnrichment(pendingKey, next);
        continue;
      }

      for (const resource of matched) {
        const tid = isAudioTrack(resource) || effectiveMime.startsWith("audio/") || meta.trackComposition === "audio_only"
          ? undefined
          : ensureThumbnailId();
        if (
          this.applyEnrichment(resource, {
            mime: effectiveMime || undefined,
            trackComposition: meta.trackComposition,
            duration: meta.duration,
            videoWidth: meta.videoWidth,
            videoHeight: meta.videoHeight,
            isLive: meta.isLive,
            thumbnailId: tid,
            sessionId: meta.sessionId,
            mediaLabel: trimmedLabel,
            isStreamPart: meta.isStreamPart,
            variants: meta.variants,
          })
        ) {
          changed = true;
        }
      }
    }

    if (meta.partUrls?.length) {
      for (const partUrl of meta.partUrls) {
        const normalizedUrl = urlWithoutHash(partUrl, true);
        if (!normalizedUrl) {
          continue;
        }
        const matched = this.matchingResourcesByUrl(normalizedUrl, meta.tabId);
        if (matched.length === 0) {
          this.addStreamPartUrl(this.finalUrlOf(normalizedUrl));
          continue;
        }
        for (const resource of matched) {
          if (!resource.isStreamPart) {
            resource.isStreamPart = true;
            changed = true;
          }
        }
      }
    }

    if (changed) {
      this.callbacks.onResourcesChange?.();
    }
  }

  setProbeResult(resourceId: string, result: { patch: MediaMetaPatch } | { error: string }): boolean {
    const resource = this.resourceById(resourceId);
    if (!resource) {
      return false;
    }

    if ("patch" in result) {
      const { patch } = result;
      const normalizedMime = patch.mime ? normalizeMediaMime(patch.mime) : undefined;
      const tid = !isAudioTrack(resource)
        && !normalizedMime?.startsWith("audio/")
        && patch.trackComposition !== "audio_only"
        && patch.thumbnailDataUrl
        ? this.storeThumbnail(patch.thumbnailDataUrl) || undefined
        : undefined;
      this.applyEnrichment(resource, {
        mime: normalizedMime,
        trackComposition: patch.trackComposition,
        duration: patch.duration,
        videoWidth: patch.videoWidth,
        videoHeight: patch.videoHeight,
        isLive: patch.isLive,
        thumbnailId: tid,
        mediaLabel: patch.mediaLabel,
        isStreamPart: patch.isStreamPart,
        variants: patch.variants,
      });
      resource.isProbed = true;
      delete resource.probeError;
    } else {
      resource.probeError = result.error;
    }

    this.callbacks.onResourcesChange?.();
    return true;
  }

  setSent(id: string): void {
    const resource = this.resourcesById.get(id);
    if (!resource) {
      return;
    }
    resource.sentToDesktopAt = Date.now();
    this.callbacks.onResourcesChange?.();
  }

  remove(ids: string[]): number {
    let removed = 0;
    for (const id of ids) {
      const resource = this.resourcesById.get(id);
      if (!resource) {
        continue;
      }
      this.resourcesById.delete(id);
      const tabMap = this.resourcesByTab.get(resource.tabId);
      if (tabMap) {
        tabMap.delete(id);
        if (tabMap.size === 0) {
          this.resourcesByTab.delete(resource.tabId);
        }
      }
      this.unindexResource(resource);
      removed += 1;
    }
    if (removed > 0) {
      this.callbacks.onResourcesChange?.();
    }
    return removed;
  }

  clear(filter: { tabId?: number } = {}): number {
    if (filter.tabId != null) {
      const resourceMap = this.resourcesByTab.get(filter.tabId);
      if (!resourceMap || resourceMap.size === 0) {
        return 0;
      }
      const count = resourceMap.size;
      for (const resource of resourceMap.values()) {
        this.resourcesById.delete(resource.id);
        this.unindexResource(resource);
      }
      this.resourcesByTab.delete(filter.tabId);
      this.callbacks.onResourcesChange?.();
      return count;
    }

    const count = this.resourcesById.size;
    if (count === 0) {
      return 0;
    }
    this.resourcesByTab.clear();
    this.resourcesById.clear();
    this.resourcesByUrl.clear();
    this.callbacks.onResourcesChange?.();
    return count;
  }

  popupResources(activeTabId: number | null): { current: PopupResource[]; other: PopupResource[] } {
    const current: PopupResource[] = [];
    const other: PopupResource[] = [];

    for (const [tabId, resourceMap] of this.resourcesByTab) {
      let hasManifestInTab = false;
      const ownedSubManifestUrls = new Set<string>();
      const hlsSessionIds = new Set<string>();
      for (const resource of resourceMap.values()) {
        if (isManifestResource(resource)) {
          hasManifestInTab = true;
          const ext = fileExtension(resource.filename || filenameFromUrl(resource.url));
          if (resource.sessionId && (isCatCatchM3u8(ext, resource.mime) || resource.url.toLowerCase().includes(".m3u8"))) {
            hlsSessionIds.add(resource.sessionId);
          }
        }
        if (resource.variants?.length) {
          const selfUrl = urlWithoutHash(resource.url, true);
          for (const variant of resource.variants) {
            const normalized = urlWithoutHash(variant.url, true);
            if (normalized && normalized !== selfUrl) {
              ownedSubManifestUrls.add(normalized);
              const finalUrl = this.finalUrlOf(normalized);
              if (finalUrl !== normalized && finalUrl !== selfUrl) {
                ownedSubManifestUrls.add(finalUrl);
              }
            }
          }
        }
      }

      const isPart = (r: Resource): boolean => {
        if (r.isStreamPart) {
          return true;
        }
        const ext = fileExtension(r.filename || filenameFromUrl(r.url));
        if (ext === "ts" && hasManifestInTab) {
          return true;
        }
        if (r.sessionId && hlsSessionIds.has(r.sessionId)) {
          return ext === "m4s" || ext === "ts";
        }
        return false;
      };

      const audioBySession = new Map<string, Resource[]>();
      const audioByAsset = new Map<string, Resource[]>();
      for (const resource of resourceMap.values()) {
        if (
          isPart(resource)
          || isManifestResource(resource)
          || trackRoleOf(resource) !== "audio"
          || ownedSubManifestUrls.has(urlWithoutHash(resource.url, true))
        ) {
          continue;
        }
        if (resource.sessionId) {
          const list = audioBySession.get(resource.sessionId);
          if (list) {
            list.push(resource);
          } else {
            audioBySession.set(resource.sessionId, [resource]);
          }
        }
        const assetKey = assetKeyOf(resource.url);
        if (assetKey) {
          const list = audioByAsset.get(assetKey);
          if (list) {
            list.push(resource);
          } else {
            audioByAsset.set(assetKey, [resource]);
          }
        }
      }

      const target = activeTabId != null && tabId === activeTabId ? current : other;
      for (const resource of resourceMap.values()) {
        if (ownedSubManifestUrls.has(urlWithoutHash(resource.url, true))) {
          continue;
        }
        const part = isPart(resource);
        const { requestHeaders: _headers, sessionId, ...rest } = resource;
        const projected: PopupResource = rest;

        if (resource.variants?.length && !projected.duration && !projected.isLive) {
          let foldedDuration = 0;
          let sawLive = false;
          let sawNotLive = false;
          for (const variant of resource.variants) {
            const variantKey = urlWithoutHash(variant.url, true);
            if (!variantKey) {
              continue;
            }
            for (const child of this.matchingResourcesByUrl(variantKey)) {
              if (!foldedDuration && child.duration && child.duration > 0) {
                foldedDuration = child.duration;
              }
              if (child.isLive === true) {
                sawLive = true;
              } else if (child.isLive === false) {
                sawNotLive = true;
              }
            }
          }
          if (foldedDuration > 0) {
            projected.duration = foldedDuration;
            if (sawNotLive) {
              projected.isLive = false;
            } else {
              delete projected.isLive;
            }
          } else if (sawLive && projected.isLive === undefined) {
            projected.isLive = true;
          } else if (sawNotLive && projected.isLive === undefined) {
            projected.isLive = false;
          }
        }

        if (part && !projected.isStreamPart) {
          projected.isStreamPart = true;
        }

        const normalizedMime = normalizeMediaMime(resource.mime);
        const hasSingleTrackEvidence = isDashSegment(resource)
          || resource.trackComposition === "video_only"
          || normalizedMime.includes("codecs");
        if (
          !part
          && trackRoleOf(resource) === "video"
          && !isManifestResource(resource)
          && resource.trackComposition !== "muxed"
          && !hasMuxedCodecs(normalizedMime)
          && hasSingleTrackEvidence
        ) {
          const videoAssetKey = assetKeyOf(resource.url);
          const pairedAudio = (videoAssetKey ? pickBestPairedAudio(resource, audioByAsset.get(videoAssetKey), videoAssetKey) : undefined)
            ?? (sessionId ? pickBestPairedAudio(resource, audioBySession.get(sessionId), videoAssetKey) : undefined);
          if (pairedAudio) {
            projected.pairedAudioId = pairedAudio.id;
          }
        }

        target.push(projected);
      }
    }

    current.sort((left, right) => right.capturedAt - left.capturedAt);
    other.sort((left, right) => right.capturedAt - left.capturedAt);
    return { current, other };
  }

  headerSnapshotByUrl(url: string): HeaderSnapshot | null {
    const snapshot = this.headerSnapshotsByUrl.get(url)
      ?? this.headerSnapshotsByUrl.get(urlWithoutHash(url)) ?? null;
    if (!snapshot) {
      return null;
    }
    if (Date.now() - snapshot.capturedAt > HEADER_EXPIRATION_MS) {
      this.headerSnapshotsByUrl.delete(snapshot.url);
      return null;
    }
    return snapshot;
  }

  setHeaderSnapshot(
    url: string,
    headers: Record<string, string>,
    tabId: number | null,
    supportsRange: boolean,
    size = 0,
    hasRequestHeaders = false,
  ): void {
    const existing = this.headerSnapshotsByUrl.get(url);
    const mergedHeaders = buildHeaders(existing?.headers, headers);
    const mergedSupportsRange = supportsRange || Boolean(existing?.supportsRange);
    const mergedSize = (size > 0 ? size : 0) || existing?.size || 0;
    const mergedHasRequestHeaders = hasRequestHeaders || Boolean(existing?.hasRequestHeaders);
    if (!mergedHasRequestHeaders && Object.keys(mergedHeaders).length === 0 && !mergedSupportsRange && !mergedSize) {
      return;
    }

    const nextSnapshot: HeaderSnapshot = {
      url,
      host: existing?.host || hostOf(url),
      headers: mergedHeaders,
      capturedAt: Date.now(),
      tabId: tabId ?? existing?.tabId ?? null,
      supportsRange: mergedSupportsRange,
      size: mergedSize,
      hasRequestHeaders: mergedHasRequestHeaders,
    };
    this.headerSnapshotsByUrl.delete(url);
    this.headerSnapshotsByUrl.set(url, nextSnapshot);
    while (this.headerSnapshotsByUrl.size > HEADER_SNAPSHOT_LIMIT) {
      const oldestKey = this.headerSnapshotsByUrl.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.headerSnapshotsByUrl.delete(oldestKey);
    }

    if (hasRequestHeaders) {
      const normalizedUrl = urlWithoutHash(url);
      const matching = this.resourcesByUrl.get(normalizedUrl);
      if (matching && matching.size > 0) {
        const observedHeaders = this.headersForUrl(url);
        let updatedAny = false;
        for (const resource of matching) {
          if (!areHeadersEqual(resource.requestHeaders, observedHeaders)) {
            resource.requestHeaders = { ...observedHeaders };
            updatedAny = true;
          }
        }
        if (updatedAny) {
          this.callbacks.onResourcesChange?.();
        }
      }
    }

    this.callbacks.onHeadersChange?.();
  }

  // Direct URL snapshot wins for non-cookie headers; cookies merge with the freshest
  // same-host snapshot in chronological order so auth/WAF cookies set on a sibling URL
  // or challenge response propagate even when the direct URL had stale pre-auth cookies.
  headersForUrl(url: string, fallbackReferer = ""): Record<string, string> {
    this.pruneExpiredHeaders();
    const direct = this.headerSnapshotsByUrl.get(url)
      ?? this.headerSnapshotsByUrl.get(urlWithoutHash(url)) ?? null;
    let freshest: HeaderSnapshot | null = null;
    const host = hostOf(url);
    if (host) {
      for (const candidate of this.headerSnapshotsByUrl.values()) {
        if (candidate.headers.cookie && candidate.host === host && (!freshest || candidate.capturedAt >= freshest.capturedAt)) {
          freshest = candidate;
        }
      }
    }
    const headers: Record<string, string> = { ...(direct?.headers ?? freshest?.headers ?? {}) };
    const cookie = buildCookieHeader(direct?.headers.cookie, freshest?.headers.cookie);
    if (cookie) {
      headers.cookie = cookie;
    }
    if (fallbackReferer && !direct?.hasRequestHeaders) {
      headers.referer = fallbackReferer;
    }
    return headers;
  }

  // Lets resourceForMediaUrl wait when a click races ahead of webRequest (SW restart).
  waitForResource(id: string, timeoutMs: number): Promise<Resource | null> {
    return new Promise((resolve) => {
      let set = this.awaiters.get(id);
      if (!set) {
        set = new Set();
        this.awaiters.set(id, set);
      }
      let settled = false;
      const finish = (value: Resource | null) => {
        if (settled) {
          return;
        }
        settled = true;
        set?.delete(resolver);
        if (set && set.size === 0) {
          this.awaiters.delete(id);
        }
        clearTimeout(timer);
        resolve(value);
      };
      const resolver = (resource: Resource) => finish(resource);
      set.add(resolver);
      const timer = setTimeout(() => finish(null), timeoutMs);
    });
  }

  setRedirect(fromUrl: string, toUrl: string): void {
    const from = urlWithoutHash(fromUrl, true);
    const to = urlWithoutHash(toUrl, true);
    if (!from || !to || from === to) {
      return;
    }
    const changed = this.redirectsByUrl.get(from) !== to;
    this.redirectsByUrl.delete(from);
    this.redirectsByUrl.set(from, to);
    if (this.redirectsByUrl.size > RESOURCE_LIMIT) {
      const oldest = this.redirectsByUrl.keys().next().value;
      if (oldest !== undefined) {
        this.redirectsByUrl.delete(oldest);
      }
    }
    const pendingFrom = this.pendingEnrichments.get(from);
    if (pendingFrom) {
      this.pendingEnrichments.delete(from);
      const pendingTo = this.pendingEnrichments.get(to);
      this.setPendingEnrichment(to, pendingTo ? mergePendingEnrichment(pendingFrom, pendingTo) : pendingFrom);
    }
    if (this.streamPartUrls.delete(from)) {
      this.addStreamPartUrl(to);
    }
    if (changed) {
      this.callbacks.onResourcesChange?.();
    }
  }

  resourcesSnapshot(): Record<string, Resource[]> {
    const resources: Record<string, Resource[]> = {};
    for (const [tabId, resourceMap] of this.resourcesByTab) {
      resources[String(tabId)] = sortForRetention(resourceMap.values()).slice(0, RESOURCE_LIMIT);
    }
    return resources;
  }

  redirectsSnapshot(): Record<string, string> {
    return Object.fromEntries(this.redirectsByUrl);
  }

  headersSnapshot(): HeaderSnapshot[] {
    this.pruneExpiredHeaders();
    return [...this.headerSnapshotsByUrl.values()];
  }

  thumbnailSnapshot(): Record<string, string> {
    return Object.fromEntries(this.thumbnails);
  }

  load(snapshot: ResourceCacheSnapshot): void {
    // Event handlers (onSendHeaders, onResponseStarted) may have written to the
    // cache between service-worker start and this load call. Merge in-flight entries
    // with stored data so neither fresh captures nor persisted enrichments are lost.
    const inFlightResources = new Map(this.resourcesById);
    const inFlightHeaders = new Map(this.headerSnapshotsByUrl);
    const inFlightRedirects = new Map(this.redirectsByUrl);
    const inFlightThumbnails = new Map(this.thumbnails);

    // Restore redirects, headers, and thumbnails before merging resources so redirect
    // chains and observed-header flags are visible during resource reconciliation.
    this.redirectsByUrl.clear();
    for (const [from, to] of Object.entries(snapshot.redirects ?? {})) {
      if (from && to && from !== to) {
        this.redirectsByUrl.set(from, to);
      }
    }
    for (const [from, to] of inFlightRedirects) {
      this.redirectsByUrl.set(from, to);
    }

    const combinedHeaders = new Map<string, HeaderSnapshot>();
    for (const snapshotHeader of snapshot.headers ?? []) {
      const normalized = headerSnapshotFromStorage(snapshotHeader);
      if (normalized.url) {
        combinedHeaders.set(normalized.url, normalized);
      }
    }
    for (const [url, inFlight] of inFlightHeaders) {
      const stored = combinedHeaders.get(url);
      if (!stored || inFlight.capturedAt > stored.capturedAt) {
        combinedHeaders.set(url, inFlight);
      }
    }
    const orderedHeaders = [...combinedHeaders.values()]
      .sort((left, right) => left.capturedAt - right.capturedAt)
      .slice(-HEADER_SNAPSHOT_LIMIT);

    this.headerSnapshotsByUrl.clear();
    for (const header of orderedHeaders) {
      this.headerSnapshotsByUrl.set(header.url, header);
    }
    this.pruneExpiredHeaders();

    this.thumbnails.clear();
    this.thumbnailBytes = 0;
    for (const [id, dataUrl] of Object.entries(snapshot.thumbnails ?? {})) {
      this.insertThumbnailEntry(id, dataUrl);
    }
    for (const [id, dataUrl] of inFlightThumbnails) {
      this.insertThumbnailEntry(id, dataUrl);
    }

    this.resourcesByTab.clear();
    this.resourcesById.clear();
    this.resourcesByUrl.clear();

    for (const [tabIdText, resources] of Object.entries(snapshot.resources ?? {})) {
      const tabId = Number(tabIdText);
      if (!Number.isInteger(tabId) || tabId <= 0 || !Array.isArray(resources)) {
        continue;
      }
      const resourceMap = new Map<string, Resource>();
      for (const resource of sortForRetention(resources.map(resourceFromStorage)).slice(0, RESOURCE_LIMIT)) {
        resourceMap.set(resource.id, resource);
        this.resourcesById.set(resource.id, resource);
        this.indexResource(resource);
      }
      this.resourcesByTab.set(tabId, resourceMap);
    }

    for (const [id, inFlight] of inFlightResources) {
      const stored = this.resourcesById.get(id);
      const isObserved = Boolean(this.headerSnapshotByUrl(inFlight.url)?.hasRequestHeaders);
      const merged = stored ? mergeResource(stored, inFlight, isObserved) : inFlight;

      if (stored) {
        this.unindexResource(stored);
      }
      let tabMap = this.resourcesByTab.get(merged.tabId);
      if (!tabMap) {
        tabMap = new Map<string, Resource>();
        this.resourcesByTab.set(merged.tabId, tabMap);
      }
      tabMap.set(id, merged);
      this.resourcesById.set(id, merged);
      this.indexResource(merged);
    }

    for (const [key, pending] of [...this.pendingEnrichments.entries()]) {
      const matched = this.matchingResourcesByUrl(key);
      if (matched.length === 0) {
        continue;
      }
      this.pendingEnrichments.delete(key);
      for (const resource of matched) {
        this.applyEnrichment(resource, pending);
      }
    }
    for (const url of this.streamPartUrls) {
      for (const resource of this.matchingResourcesByUrl(url)) {
        resource.isStreamPart = true;
      }
    }

    for (const tabId of this.resourcesByTab.keys()) {
      this.removeOverflow(tabId);
    }
  }

  private indexResource(resource: Resource): void {
    const key = urlWithoutHash(resource.url, true);
    if (!key) {
      return;
    }
    let set = this.resourcesByUrl.get(key);
    if (!set) {
      set = new Set();
      this.resourcesByUrl.set(key, set);
    }
    set.add(resource);
  }

  private unindexResource(resource: Resource): void {
    const key = urlWithoutHash(resource.url, true);
    if (!key) {
      return;
    }
    const set = this.resourcesByUrl.get(key);
    if (!set) {
      return;
    }
    set.delete(resource);
    if (set.size === 0) {
      this.resourcesByUrl.delete(key);
    }
  }

  private matchingResourcesByUrl(normalizedUrl: string, tabId?: number): Resource[] {
    const direct = this.resourcesByUrl.get(normalizedUrl);
    const finalUrl = this.finalUrlOf(normalizedUrl);
    const redirected = finalUrl !== normalizedUrl ? this.resourcesByUrl.get(finalUrl) : undefined;
    let matches: Resource[];
    if (!direct && !redirected) {
      return [];
    }
    if (direct && !redirected) {
      matches = [...direct];
    } else if (!direct && redirected) {
      matches = [...redirected];
    } else {
      matches = [...new Set([...direct!, ...redirected!])];
    }
    return tabId != null ? matches.filter((resource) => resource.tabId === tabId) : matches;
  }

  private setPendingEnrichment(key: string, entry: PendingEnrichment): void {
    this.pendingEnrichments.delete(key);
    this.pendingEnrichments.set(key, entry);
    if (this.pendingEnrichments.size > PENDING_ENRICHMENT_LIMIT) {
      const oldest = this.pendingEnrichments.keys().next().value;
      if (oldest !== undefined) {
        this.pendingEnrichments.delete(oldest);
      }
    }
  }

  private addStreamPartUrl(url: string): void {
    if (!url) {
      return;
    }
    this.streamPartUrls.delete(url);
    this.streamPartUrls.add(url);
    if (this.streamPartUrls.size > STREAM_PART_URL_LIMIT) {
      const oldest = this.streamPartUrls.values().next().value;
      if (oldest !== undefined) {
        this.streamPartUrls.delete(oldest);
      }
    }
  }

  private applyEnrichment(resource: Resource, patch: PendingEnrichment): boolean {
    let changed = false;
    const nextMime = pickPreferredMime(resource.mime, patch.mime);
    if (nextMime !== resource.mime) {
      resource.mime = nextMime;
      changed = true;
    }
    const nextComposition = pickTrackComposition(resource.trackComposition, patch.trackComposition, resource.mime);
    if (nextComposition !== resource.trackComposition) {
      resource.trackComposition = nextComposition;
      changed = true;
    }
    const shouldProtectDuration = Boolean(patch.sessionId)
      && !isManifestResource(resource)
      && Boolean(resource.duration && resource.duration > 0)
      && (Boolean(resource.isProbed) || resource.sessionId !== patch.sessionId);
    if (
      !shouldProtectDuration
      && patch.duration != null
      && Number.isFinite(patch.duration)
      && patch.duration > 0
      && resource.duration !== patch.duration
    ) {
      resource.duration = patch.duration;
      changed = true;
    }
    if (patch.isLive !== undefined && resource.isLive !== patch.isLive) {
      resource.isLive = patch.isLive;
      changed = true;
    }
    if (patch.sessionId && resource.sessionId !== patch.sessionId) {
      resource.sessionId = patch.sessionId;
      changed = true;
    }
    const label = patch.mediaLabel?.trim();
    if (label && resource.mediaLabel !== label) {
      resource.mediaLabel = label;
      changed = true;
    }
    if (patch.isStreamPart && !resource.isStreamPart) {
      resource.isStreamPart = true;
      changed = true;
    }
    if (patch.variants?.length) {
      resource.variants = patch.variants;
      changed = true;
    }

    if (isAudioTrack(resource)) {
      if (resource.videoWidth !== undefined || resource.videoHeight !== undefined || resource.thumbnailId !== undefined) {
        delete resource.videoWidth;
        delete resource.videoHeight;
        delete resource.thumbnailId;
        changed = true;
      }
    } else {
      const incomingW = patch.videoWidth != null && patch.videoWidth > 0 ? patch.videoWidth : 0;
      const incomingH = patch.videoHeight != null && patch.videoHeight > 0 ? patch.videoHeight : 0;
      const currentArea = (resource.videoWidth ?? 0) * (resource.videoHeight ?? 0);
      // Element-level broadcasts carry the active ABR rung; never let them shrink a Master's max resolution.
      const canUpdateDims = !resource.variants?.length || !patch.sessionId || currentArea === 0 || incomingW * incomingH > currentArea;
      if (canUpdateDims) {
        if (incomingW > 0 && resource.videoWidth !== incomingW) {
          resource.videoWidth = incomingW;
          changed = true;
        }
        if (incomingH > 0 && resource.videoHeight !== incomingH) {
          resource.videoHeight = incomingH;
          changed = true;
        }
      }
      if (patch.thumbnailId && resource.thumbnailId !== patch.thumbnailId) {
        resource.thumbnailId = patch.thumbnailId;
        changed = true;
      }
    }
    return changed;
  }

  private storeThumbnail(dataUrl: string): string {
    if (!dataUrl || dataUrl.length > THUMBNAIL_MAX_BYTES) {
      return "";
    }
    const id = hashThumbnail(dataUrl);
    const existing = this.thumbnails.get(id);
    if (existing !== undefined) {
      this.thumbnails.delete(id);
      this.thumbnails.set(id, existing);
      return id;
    }
    this.insertThumbnailEntry(id, dataUrl);
    this.callbacks.onThumbnailAdded?.(id, dataUrl);
    return id;
  }

  private insertThumbnailEntry(id: string, dataUrl: string): void {
    if (!id || !dataUrl || dataUrl.length > THUMBNAIL_MAX_BYTES) {
      return;
    }
    const prev = this.thumbnails.get(id);
    if (prev !== undefined) {
      this.thumbnailBytes -= prev.length;
      this.thumbnails.delete(id);
    }
    this.thumbnails.set(id, dataUrl);
    this.thumbnailBytes += dataUrl.length;
    while (this.thumbnails.size > THUMBNAIL_LIMIT || this.thumbnailBytes > THUMBNAIL_MAX_BYTES) {
      const oldest = this.thumbnails.entries().next().value;
      if (!oldest) {
        break;
      }
      this.thumbnails.delete(oldest[0]);
      this.thumbnailBytes -= oldest[1].length;
    }
  }

  private finalUrlOf(url: string): string {
    let current = url;
    for (let i = 0; i < 10; i += 1) {
      const next = this.redirectsByUrl.get(current);
      if (!next || next === current) {
        break;
      }
      current = next;
    }
    return current;
  }

  private finalIdOf(id: string): string {
    const colon = id.indexOf(":");
    if (colon <= 0) {
      return id;
    }
    const url = id.slice(colon + 1);
    const finalUrl = this.finalUrlOf(url);
    return finalUrl === url ? id : `${id.slice(0, colon)}:${finalUrl}`;
  }

  private removeOverflow(tabId: number): void {
    const resourceMap = this.resourcesByTab.get(tabId);
    if (!resourceMap || resourceMap.size <= RESOURCE_LIMIT) {
      return;
    }
    const keepIds = new Set(sortForRetention(resourceMap.values()).slice(0, RESOURCE_LIMIT).map((resource) => resource.id));
    for (const [resourceId, resource] of resourceMap) {
      if (keepIds.has(resourceId)) {
        continue;
      }
      resourceMap.delete(resourceId);
      this.resourcesById.delete(resourceId);
      this.unindexResource(resource);
    }
  }

  private pruneExpiredHeaders(): void {
    const cutoff = Date.now() - HEADER_EXPIRATION_MS;
    for (const [url, snapshot] of this.headerSnapshotsByUrl) {
      if (snapshot.capturedAt >= cutoff) {
        break;
      }
      this.headerSnapshotsByUrl.delete(url);
    }
  }
}
