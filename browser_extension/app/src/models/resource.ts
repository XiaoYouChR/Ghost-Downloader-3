import {
  CAT_CATCH_AUDIO_EXTENSIONS,
  CAT_CATCH_VIDEO_EXTENSIONS,
  isCatCatchM3u8,
  isCatCatchMedia,
  isCatCatchMpd,
} from "../shared/cat-catch";
import {parseMediaMime} from "../shared/media-head";
import {
  LIVE_DURATION,
  type MediaPatch,
  type ResourceData,
  type ResourceKind,
  type ResourceSort,
  type ResourceSortField,
  type StreamVariant,
} from "../shared/types";
import {
  assetKeyByUrl,
  buildCookieHeader,
  toCanonicalUrl,
  toFileExtension,
  toHost,
  toUrlFilename,
} from "../shared/url";

const RESOURCE_LIMIT = 120;
const PENDING_PATCH_LIMIT = 256;
const PART_URL_LIMIT = 2048;
const UNSEEKABLE_PROBE_MAX_BYTES = 50 * 1024 * 1024;
const CAPTURE_NAME_MAX_LEN = 160;
const TASK_TITLE_MAX_LEN = 80;

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif", "heic"]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "7z", "rar", "tar", "gz", "bz2", "xz"]);
const PDF_EXTENSIONS = new Set(["pdf"]);
const SPREADSHEET_EXTENSIONS = new Set(["xls", "xlsx", "csv", "tsv", "ods", "numbers"]);
const DOCUMENT_EXTENSIONS = new Set(["txt", "md", "rtf", "doc", "docx", "ppt", "pptx", "pages", "key", "epub"]);
const WEB_SCRIPT_EXTENSIONS = new Set(["asp", "aspx", "cgi", "do", "htm", "html", "jsp", "php"]);

const MIME_EXTENSIONS: Record<string, string> = {
  "application/dash+xml": "mpd",
  "application/mpegurl": "m3u8",
  "application/pdf": "pdf",
  "application/vnd.apple.mpegurl": "m3u8",
  "application/vnd.ms-sstr+xml": "ismc",
  "application/x-mpegurl": "m3u8",
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/mpegurl": "m3u8",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/webm": "webm",
  "video/mp2t": "ts",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-flv": "flv",
  "video/x-m4v": "m4v",
  "video/x-matroska": "mkv",
  "video/x-ms-wmv": "wmv",
};

const KIND_ORDER: ResourceKind[] = ["video", "audio", "pdf", "image", "archive", "document", "spreadsheet", "other"];
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export type MergeBlockReason = "count" | "unsupported" | "same_role";

export interface ResourceInput {
  tabId: number;
  url: string;
  pageUrl: string;
  pageTitle: string;
  filename: string;
  mime: string;
  size: number;
  canUseRange: boolean;
  requestHeaders: Record<string, string>;
  capturedAt?: number;
  mediaLabel?: string;
}

export interface ResourceQuery {
  kind: ResourceKind | "all";
  text: string;
  sort: ResourceSort;
}

export interface ResourceView {
  primaryCount: number;
  sentCount: number;
  kindCounts: Array<{ kind: ResourceKind | "all"; count: number }>;
  resources: Resource[];
  streamParts: Resource[];
  disambiguatorById: ReadonlyMap<string, string>;
  absorbedAudioIds: ReadonlySet<string>;
}

export interface TabResourcesData {
  tabId: number;
  resources: ResourceData[];
  keys?: string[];
}

function toCleanFilename(value: string | undefined, maxLength: number): string {
  const cleaned = (value ?? "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ")
    .replace(/\s+/g, " ");
  return Array.from(cleaned)
    .slice(0, maxLength)
    .join("")
    .replace(/[. ]+$/g, "")
    .trim();
}

function toMimeExtension(mime?: string): string {
  const type = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_EXTENSIONS[type] ?? "";
}

function toValidExtension(name: string): string {
  const ext = toFileExtension(name);
  return /^[a-z0-9]{2,5}$/i.test(ext) && !/^\d+$/.test(ext) && !WEB_SCRIPT_EXTENSIONS.has(ext) ? ext : "";
}

function toFileWithExtension(baseName: string, extension: string): string {
  const normalizedExt = extension.trim().replace(/^\./, "").toLowerCase();
  if (!normalizedExt || toFileExtension(baseName) === normalizedExt) {
    return baseName;
  }
  return `${baseName}.${normalizedExt}`;
}

export function toTaskTitle(raw?: string): string {
  return toCleanFilename(raw, TASK_TITLE_MAX_LEN);
}

export function toCaptureFilename(payload: {
  url: string;
  filename?: string;
  mime?: string;
  ext?: string;
}): string {
  const ext = payload.ext?.trim() || toMimeExtension(payload.mime);
  const explicit = toCleanFilename(payload.filename, CAPTURE_NAME_MAX_LEN);
  if (explicit) {
    return toValidExtension(explicit) ? explicit : toFileWithExtension(explicit, ext);
  }
  const fromUrl = toCleanFilename(toUrlFilename(payload.url), CAPTURE_NAME_MAX_LEN) || "resource";
  return toFileWithExtension(fromUrl, ext);
}

export function taskTitleForResources(resources: readonly Resource[], fallback = "resource"): string {
  for (const resource of resources) {
    const label = toTaskTitle(resource.mediaLabel);
    if (label) { return label; }
  }
  for (const resource of resources) {
    const title = toTaskTitle(resource.pageTitle);
    if (title) { return title; }
  }
  for (const resource of resources) {
    const raw = resource.filename || toUrlFilename(resource.url);
    const ext = toValidExtension(raw);
    const stem = ext ? raw.slice(0, -(ext.length + 1)) : raw;
    const name = toTaskTitle(stem);
    if (name && name !== "resource") { return name; }
  }
  return fallback;
}

export function isCapturableResource(extension: string, mime = ""): boolean {
  const loweredExt = extension.toLowerCase();
  const loweredMime = mime.toLowerCase();
  return isCatCatchMedia(loweredExt, loweredMime) || PDF_EXTENSIONS.has(loweredExt) || loweredMime === "application/pdf";
}

export function dashTrackRole(filename: string, url: string): "video" | "audio" | "" {
  const lowered = `${filename || toUrlFilename(url)} ${url}`.toLowerCase();
  if (/(^|[-_.\\/])(video)([-_.\\/]|$)/i.test(lowered)) { return "video"; }
  if (/(^|[-_.\\/])(audio)([-_.\\/]|$)/i.test(lowered)) { return "audio"; }
  return "";
}

export function kindFromMimeAndExt(mime: string, extension: string): ResourceKind {
  const loweredMime = mime.toLowerCase();
  const loweredExt = extension.toLowerCase();
  if (loweredMime.startsWith("video/") || CAT_CATCH_VIDEO_EXTENSIONS.has(loweredExt)) { return "video"; }
  if (loweredMime.startsWith("audio/") || CAT_CATCH_AUDIO_EXTENSIONS.has(loweredExt)) { return "audio"; }
  if (loweredMime.startsWith("image/") || IMAGE_EXTENSIONS.has(loweredExt)) { return "image"; }
  if (ARCHIVE_EXTENSIONS.has(loweredExt)) { return "archive"; }
  if (PDF_EXTENSIONS.has(loweredExt) || loweredMime === "application/pdf") { return "pdf"; }
  if (
    SPREADSHEET_EXTENSIONS.has(loweredExt)
    || loweredMime.includes("spreadsheet")
    || loweredMime.includes("excel")
    || loweredMime.includes("csv")
  ) {
    return "spreadsheet";
  }
  if (DOCUMENT_EXTENSIONS.has(loweredExt) || loweredMime.startsWith("text/")) { return "document"; }
  return "other";
}

function isValidDuration(value: number | undefined): value is number {
  return value === LIVE_DURATION || (typeof value === "number" && Number.isFinite(value) && value > 0);
}

export class Resource {
  readonly id: string;
  readonly tabId: number;
  url: string;
  pageUrl: string;
  pageTitle: string;
  filename: string;
  mediaLabel = "";
  mime = "";
  hasVideo = false;
  hasAudio = false;
  codec = "";
  size = 0;
  canUseRange = false;
  duration = 0;
  durationRank: 0 | 1 | 2 = 0;
  width = 0;
  height = 0;
  capturedAt: number;
  requestHeaders: Record<string, string>;
  sessionId = "";
  thumbnailId = "";
  variants: StreamVariant[] = [];
  isStreamPart = false;
  isProbed = false;
  isSent = false;

  contextualStreamPart = false;
  foldedDuration = 0;
  pairedAudio: Resource | null = null;

  constructor(input: ResourceInput) {
    const canonical = toCanonicalUrl(input.url);
    this.id = `${input.tabId}:${canonical}`;
    this.tabId = input.tabId;
    this.url = input.url;
    this.pageUrl = input.pageUrl;
    this.pageTitle = input.pageTitle;
    this.filename = input.filename;
    this.size = input.size;
    this.canUseRange = input.canUseRange;
    this.requestHeaders = { ...input.requestHeaders };
    this.capturedAt = input.capturedAt ?? Date.now();
    if (input.mediaLabel?.trim()) {
      this.mediaLabel = input.mediaLabel.trim();
    }
    if (input.mime) {
      const parsed = parseMediaMime(input.mime);
      this.mime = parsed.mime;
      this.hasVideo = parsed.hasVideo;
      this.hasAudio = parsed.hasAudio;
      this.codec = parsed.codec;
    }
  }

  get fileExtension(): string {
    return toFileExtension(this.filename || toUrlFilename(this.url));
  }

  get effectiveDuration(): number {
    return this.duration !== 0 ? this.duration : this.foldedDuration;
  }

  get isLive(): boolean {
    return this.effectiveDuration === LIVE_DURATION;
  }

  get isHls(): boolean {
    return isCatCatchM3u8(this.fileExtension, this.mime) || this.url.toLowerCase().includes(".m3u8");
  }

  get isManifest(): boolean {
    return this.isHls || isCatCatchMpd(this.fileExtension, this.mime) || this.url.toLowerCase().includes(".mpd");
  }

  get isEffectiveStreamPart(): boolean {
    return this.isStreamPart || this.contextualStreamPart;
  }

  get isDashTrack(): boolean {
    if (this.isEffectiveStreamPart) {
      return false;
    }
    if (this.url.includes("/media-audio-") || this.url.includes("/media-video-")) {
      return true;
    }
    return this.fileExtension === "m4s";
  }

  get isMuxed(): boolean {
    return this.hasVideo && this.hasAudio;
  }

  get kind(): ResourceKind {
    if (this.isManifest || this.hasVideo) {
      return "video";
    }
    if (this.hasAudio || this.mime.startsWith("audio/")) {
      return "audio";
    }
    if (this.isDashTrack) {
      const role = dashTrackRole(this.filename, this.url);
      if (role) { return role; }
    }
    return kindFromMimeAndExt(this.mime, this.fileExtension);
  }

  get confirmedRole(): "video" | "audio" | "" {
    if (this.hasVideo) { return "video"; }
    if (this.hasAudio || this.mime.startsWith("audio/")) { return "audio"; }
    if (this.width > 0 || this.height > 0) { return "video"; }
    if (this.url.includes("/media-video-")) { return "video"; }
    if (this.url.includes("/media-audio-")) { return "audio"; }
    const ext = this.fileExtension;
    if (CAT_CATCH_AUDIO_EXTENSIONS.has(ext) && !CAT_CATCH_VIDEO_EXTENSIONS.has(ext)) {
      return "audio";
    }
    return "";
  }

  get displayTitle(): string {
    if (this.mediaLabel) {
      return this.mediaLabel;
    }
    if ((this.isDashTrack || this.isManifest) && this.pageTitle) {
      return this.pageTitle;
    }
    return this.filename || this.pageTitle || toUrlFilename(this.url) || this.url;
  }

  get canPreview(): boolean {
    if (this.url.startsWith("blob:") || this.isEffectiveStreamPart || this.isManifest) {
      return false;
    }
    return isCatCatchMedia(this.fileExtension, this.mime);
  }

  get canProbe(): boolean {
    if (this.url.startsWith("blob:") || this.isProbed || this.isEffectiveStreamPart || this.kind !== "video") {
      return false;
    }
    const hasResolution = this.width > 0 && this.height > 0;
    const hasDuration = this.effectiveDuration !== 0;
    if (this.isManifest) {
      return !hasResolution || !hasDuration;
    }
    if (!this.canUseRange && this.size > UNSEEKABLE_PROBE_MAX_BYTES) {
      return false;
    }
    return !this.thumbnailId || !hasResolution || !hasDuration;
  }

  get canMerge(): boolean {
    if (this.url.startsWith("blob:") || this.isManifest) {
      return false;
    }
    if (isCatCatchMedia(this.fileExtension, this.mime)) {
      return true;
    }
    if (this.mime.endsWith("octet-stream")) {
      const kind = this.kind;
      return kind === "video" || kind === "audio" || kind === "other";
    }
    return false;
  }

  update(patch: MediaPatch): boolean {
    let changed = false;
    const wasMuxed = this.isMuxed;
    const parsedMime = patch.mime ? parseMediaMime(patch.mime) : null;
    const hasExplicitAudio = patch.hasAudio !== undefined || Boolean(patch.mime && /codecs\s*=/i.test(patch.mime));
    const inVideo = patch.hasVideo ?? (parsedMime?.hasVideo ? true : undefined);
    const inAudio = patch.hasAudio ?? (parsedMime?.hasAudio && (hasExplicitAudio || !this.hasVideo) ? true : undefined);

    if (!wasMuxed) {
      let nextVideo = inVideo ?? this.hasVideo;
      let nextAudio = inAudio ?? this.hasAudio;
      if (inVideo && inAudio) {
        nextVideo = true;
        nextAudio = true;
      } else if (inVideo) {
        nextVideo = true;
        nextAudio = false;
      } else if (inAudio) {
        nextVideo = false;
        nextAudio = true;
      }
      if (nextVideo !== this.hasVideo || nextAudio !== this.hasAudio) {
        this.hasVideo = nextVideo;
        this.hasAudio = nextAudio;
        changed = true;
      }
    }

    if (parsedMime?.mime) {
      let nextMime = parsedMime.mime;
      if (this.hasVideo && !this.isManifest && nextMime.startsWith("audio/")) {
        nextMime = `video/${nextMime.slice("audio/".length)}`;
      } else if (!this.hasVideo && (this.mime === "audio/mpegurl" || (this.mime.startsWith("audio/") && !nextMime.startsWith("audio/")))) {
        nextMime = this.mime;
      }
      if (nextMime !== this.mime) {
        this.mime = nextMime;
        changed = true;
      }
    } else if (this.hasVideo && !this.isManifest && this.mime.startsWith("audio/")) {
      this.mime = `video/${this.mime.slice("audio/".length)}`;
      changed = true;
    } else if (!this.isManifest && !this.hasVideo && this.hasAudio && this.mime.startsWith("video/")) {
      this.mime = `audio/${this.mime.slice("video/".length)}`;
      changed = true;
    }

    const nextCodec = patch.codec || parsedMime?.codec || "";
    if (nextCodec && (!this.codec || (inVideo && inAudio) || (!wasMuxed && nextCodec !== this.codec))) {
      this.codec = nextCodec;
      changed = true;
    }

    if (isValidDuration(patch.duration)) {
      const inRank: 1 | 2 = patch.durationRank ?? (patch.sessionId ? 1 : 2);
      const shouldProtect = inRank === 1
        && !this.isManifest
        && this.duration > 0
        && (this.durationRank >= 2 || (Boolean(this.sessionId) && this.sessionId !== patch.sessionId));
      if (!shouldProtect && (this.duration !== patch.duration || inRank > this.durationRank)) {
        this.duration = patch.duration;
        this.durationRank = Math.max(this.durationRank, inRank) as 0 | 1 | 2;
        changed = true;
      }
    }

    if (patch.sessionId && this.sessionId !== patch.sessionId) {
      this.sessionId = patch.sessionId;
      changed = true;
    }

    const label = patch.mediaLabel?.trim() ?? "";
    if (label && this.mediaLabel !== label) {
      this.mediaLabel = label;
      changed = true;
    }

    if (patch.isStreamPart && !this.isStreamPart) {
      this.isStreamPart = true;
      changed = true;
    }

    if (patch.variants?.length) {
      this.variants = patch.variants;
      changed = true;
    }

    const isAudioOnly = !this.hasVideo && (this.hasAudio || this.kind === "audio");
    if (isAudioOnly) {
      if (this.width !== 0 || this.height !== 0 || this.thumbnailId !== "") {
        this.width = 0;
        this.height = 0;
        this.thumbnailId = "";
        changed = true;
      }
    } else {
      const inW = patch.width && patch.width > 0 ? patch.width : 0;
      const inH = patch.height && patch.height > 0 ? patch.height : 0;
      const currentArea = this.width * this.height;
      const canUpdateDims = !this.variants.length || !patch.sessionId || currentArea === 0 || inW * inH > currentArea;
      if (canUpdateDims && inW > 0 && inH > 0 && (this.width !== inW || this.height !== inH)) {
        this.width = inW;
        this.height = inH;
        changed = true;
      }
      if (patch.thumbnailId && this.thumbnailId !== patch.thumbnailId) {
        this.thumbnailId = patch.thumbnailId;
        changed = true;
      }
    }

    return changed;
  }

  match(words: readonly string[]): boolean {
    if (words.length === 0) {
      return true;
    }
    const rawName = this.filename || toUrlFilename(this.url);
    const haystack = `${this.mediaLabel} ${rawName} ${this.url} ${this.pageTitle}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  }

  toTaskName(): string {
    const urlFilename = toUrlFilename(this.url);
    const urlExt = toValidExtension(urlFilename);
    let extension = "";
    if (isCatCatchM3u8(urlExt, this.mime)) {
      extension = "m3u8";
    } else if (isCatCatchMpd(urlExt, this.mime)) {
      extension = "mpd";
    } else {
      extension = toValidExtension(this.filename || urlFilename) || urlExt || toMimeExtension(this.mime);
    }
    return toFileWithExtension(taskTitleForResources([this]), extension);
  }

  toAttributionMime(): string {
    if (this.isMuxed && this.mime) {
      return `${this.mime}; codecs="avc1,mp4a"`;
    }
    if (this.hasVideo && this.mime) {
      return `${this.mime}; codecs="avc1"`;
    }
    return this.mime;
  }

  toData(shouldStripSecrets = false): ResourceData {
    const data: ResourceData = {
      id: this.id,
      tabId: this.tabId,
      url: this.url,
      pageUrl: this.pageUrl,
      pageTitle: this.pageTitle,
      filename: this.filename,
      mime: this.mime,
      hasVideo: this.hasVideo,
      hasAudio: this.hasAudio,
      codec: this.codec,
      size: this.size,
      canUseRange: this.canUseRange,
      duration: shouldStripSecrets ? this.effectiveDuration : this.duration,
      width: this.width,
      height: this.height,
      capturedAt: this.capturedAt,
      isStreamPart: shouldStripSecrets ? this.isEffectiveStreamPart : this.isStreamPart,
      isProbed: this.isProbed,
      isSent: this.isSent,
    };
    if (this.mediaLabel) { data.mediaLabel = this.mediaLabel; }
    if (this.thumbnailId) { data.thumbnailId = this.thumbnailId; }
    if (this.variants.length > 0) { data.variants = this.variants; }
    if (shouldStripSecrets) {
      if (this.pairedAudio) {
        data.pairedAudioId = this.pairedAudio.id;
      }
    } else {
      if (this.durationRank > 0) { data.durationRank = this.durationRank; }
      data.requestHeaders = { ...this.requestHeaders };
      if (this.sessionId) { data.sessionId = this.sessionId; }
    }
    return data;
  }

  static fromData(data: ResourceData): Resource {
    const resource = new Resource({
      tabId: data.tabId,
      url: data.url,
      pageUrl: data.pageUrl ?? "",
      pageTitle: data.pageTitle ?? "",
      filename: data.filename ?? "",
      mime: data.mime ?? "",
      size: data.size ?? 0,
      canUseRange: Boolean(data.canUseRange),
      requestHeaders: data.requestHeaders ?? {},
      capturedAt: data.capturedAt,
      mediaLabel: data.mediaLabel,
    });
    resource.hasVideo = Boolean(data.hasVideo);
    resource.hasAudio = Boolean(data.hasAudio);
    if (data.codec) { resource.codec = data.codec; }
    resource.duration = data.duration ?? 0;
    resource.durationRank = data.durationRank ?? (resource.duration !== 0 ? 2 : 0);
    resource.width = data.width ?? 0;
    resource.height = data.height ?? 0;
    resource.sessionId = data.sessionId ?? "";
    resource.thumbnailId = data.thumbnailId ?? "";
    resource.variants = data.variants ?? [];
    resource.isStreamPart = Boolean(data.isStreamPart);
    resource.isProbed = Boolean(data.isProbed);
    resource.isSent = Boolean(data.isSent);
    return resource;
  }
}

function mergeTrackFlag(current: boolean, base?: boolean, incoming?: boolean): boolean | undefined {
  if (current) { return true; }
  if (base === false || incoming === false) { return false; }
  return undefined;
}

function mergePendingPatch(url: string, base: MediaPatch, incoming: MediaPatch): MediaPatch {
  const probe = new Resource({
    tabId: 0, url, pageUrl: "", pageTitle: "",
    filename: toUrlFilename(url) || "item", mime: base.mime ?? "", size: 0, canUseRange: false, requestHeaders: {},
  });
  probe.update(base);
  probe.update(incoming);
  return {
    mime: probe.mime || undefined,
    hasVideo: mergeTrackFlag(probe.hasVideo, base.hasVideo, incoming.hasVideo),
    hasAudio: mergeTrackFlag(probe.hasAudio, base.hasAudio, incoming.hasAudio),
    codec: probe.codec || undefined,
    width: probe.width || undefined,
    height: probe.height || undefined,
    duration: probe.duration || undefined,
    durationRank: (probe.durationRank || undefined) as 1 | 2 | undefined,
    thumbnailId: probe.thumbnailId || undefined,
    sessionId: probe.sessionId || undefined,
    mediaLabel: probe.mediaLabel || undefined,
    isStreamPart: probe.isStreamPart || undefined,
    variants: probe.variants.length ? probe.variants : undefined,
  };
}

function pickBestPairedAudio(video: Resource, candidates: readonly Resource[] | undefined, videoAssetKey: string): Resource | null {
  if (!candidates?.length) {
    return null;
  }
  const videoDuration = video.effectiveDuration > 0 ? video.effectiveDuration : 0;
  let best: Resource | null = null;
  for (const audio of candidates) {
    if (videoAssetKey) {
      const audioAssetKey = assetKeyByUrl(audio.url);
      if (audioAssetKey && audioAssetKey !== videoAssetKey) {
        continue;
      }
    }
    const audioDuration = audio.effectiveDuration > 0 ? audio.effectiveDuration : 0;
    if (videoDuration > 0 && audioDuration > 0 && Math.abs(videoDuration - audioDuration) > Math.max(2, videoDuration * 0.05)) {
      continue;
    }
    if (!best || audio.size > best.size) {
      best = audio;
    }
  }
  return best;
}

function sortForRetention(resources: Iterable<Resource>): Resource[] {
  return [...resources].sort(
    (left, right) => (left.isStreamPart ? 1 : 0) - (right.isStreamPart ? 1 : 0) || right.capturedAt - left.capturedAt,
  );
}

export class TabResources {
  readonly tabId: number;
  private readonly byId = new Map<string, Resource>();
  private readonly pendingByUrl = new Map<string, MediaPatch>();
  private readonly partUrls = new Set<string>();
  private readonly decryptionKeys = new Set<string>();
  private readonly toFinalUrl: (url: string) => string;

  constructor(tabId: number, toFinalUrl: (url: string) => string = (url) => url) {
    this.tabId = tabId;
    this.toFinalUrl = toFinalUrl;
  }

  get size(): number {
    return this.byId.size;
  }

  get isEmpty(): boolean {
    return this.byId.size === 0 && this.decryptionKeys.size === 0;
  }

  add(input: ResourceInput, isObservedHeaders = false): Resource {
    const canonical = toCanonicalUrl(input.url);
    const id = `${this.tabId}:${canonical}`;
    let resource = this.byId.get(id);

    if (resource) {
      if (input.pageTitle) { resource.pageTitle = input.pageTitle; }
      if (input.pageUrl) { resource.pageUrl = input.pageUrl; }
      if (input.filename && input.filename !== "resource") { resource.filename = input.filename; }
      if (input.size > 0) { resource.size = input.size; }
      if (input.canUseRange) { resource.canUseRange = true; }
      resource.capturedAt = Math.max(resource.capturedAt, input.capturedAt ?? Date.now());
      if (isObservedHeaders) {
        resource.requestHeaders = { ...input.requestHeaders };
      } else {
        const cookie = buildCookieHeader(resource.requestHeaders.cookie, input.requestHeaders.cookie);
        resource.requestHeaders = {
          ...resource.requestHeaders,
          ...input.requestHeaders,
          ...(cookie ? { cookie } : {}),
        };
      }
      resource.update({ mime: input.mime, mediaLabel: input.mediaLabel });
    } else {
      resource = new Resource({ ...input, tabId: this.tabId });
      this.byId.set(resource.id, resource);
    }

    if (canonical) {
      const finalUrl = this.toFinalUrl(canonical);
      for (const key of finalUrl !== canonical ? [canonical, finalUrl] : [canonical]) {
        const pending = this.pendingByUrl.get(key);
        if (pending) {
          this.pendingByUrl.delete(key);
          resource.update(pending);
        }
      }
      if (this.partUrls.has(canonical) || this.partUrls.has(finalUrl)) {
        resource.isStreamPart = true;
      }
    }

    this.evictOverflow();
    return resource;
  }

  update(tracks: ReadonlyArray<{ url: string; mime?: string }>, patch: MediaPatch): boolean {
    let changed = false;

    for (const track of tracks) {
      const canonical = toCanonicalUrl(track.url);
      if (!canonical) { continue; }
      const itemPatch: MediaPatch = track.mime ? { ...patch, mime: track.mime } : patch;
      const matched = this.resourceByUrl(canonical);
      if (!matched) {
        const key = this.toFinalUrl(canonical);
        const existing = this.pendingByUrl.get(key);
        this.pendingByUrl.delete(key);
        this.pendingByUrl.set(key, existing ? mergePendingPatch(key, existing, itemPatch) : itemPatch);
        if (this.pendingByUrl.size > PENDING_PATCH_LIMIT) {
          this.pendingByUrl.delete(this.pendingByUrl.keys().next().value!);
        }
        continue;
      }

      if (matched.update(itemPatch)) {
        changed = true;
      }
    }

    if (patch.variants?.length) {
      for (const variant of patch.variants) {
        const mime = variant.role === "audio" ? (variant.mime || "audio/mpegurl") : variant.mime;
        if (!variant.videoWidth && !variant.videoHeight && !mime && !patch.sessionId) { continue; }
        if (this.update([{ url: variant.url, mime }], {
          width: variant.videoWidth,
          height: variant.videoHeight,
          sessionId: patch.sessionId,
        })) {
          changed = true;
        }
      }
    }

    if (patch.partUrls?.length) {
      for (const rawPartUrl of patch.partUrls) {
        const canonical = toCanonicalUrl(rawPartUrl);
        if (!canonical) { continue; }
        const matched = this.resourceByUrl(canonical);
        if (!matched) {
          const key = this.toFinalUrl(canonical);
          this.partUrls.delete(key);
          this.partUrls.add(key);
          if (this.partUrls.size > PART_URL_LIMIT) {
            this.partUrls.delete(this.partUrls.values().next().value!);
          }
          continue;
        }
        if (!matched.isStreamPart) {
          matched.isStreamPart = true;
          changed = true;
        }
      }
    }

    return changed;
  }

  onRedirect(fromUrl: string, toUrl: string): void {
    const from = toCanonicalUrl(fromUrl);
    const to = toCanonicalUrl(toUrl);
    if (!from || !to || from === to) { return; }
    const [fromId, toId] = [`${this.tabId}:${from}`, `${this.tabId}:${to}`];
    const syntheticFrom = this.byId.get(fromId);
    if (syntheticFrom && syntheticFrom.size === 0 && !this.byId.has(toId)) {
      this.byId.delete(fromId);
      this.byId.set(toId, Resource.fromData({ ...syntheticFrom.toData(false), id: toId, url: to }));
    }
    const pendingFrom = this.pendingByUrl.get(from);
    if (pendingFrom) {
      this.pendingByUrl.delete(from);
      const pendingTo = this.pendingByUrl.get(to);
      this.pendingByUrl.set(to, pendingTo ? mergePendingPatch(to, pendingFrom, pendingTo) : pendingFrom);
    }
    if (this.partUrls.delete(from)) {
      this.partUrls.add(to);
    }
  }

  setHeaders(url: string, headers: Record<string, string>, canUseRange: boolean): boolean {
    const canonical = toCanonicalUrl(url);
    const resource = canonical ? this.byId.get(`${this.tabId}:${canonical}`) : undefined;
    if (!resource) { return false; }
    let changed = false;
    if (canUseRange && !resource.canUseRange) {
      resource.canUseRange = true;
      changed = true;
    }
    const prevKeys = Object.keys(resource.requestHeaders);
    const nextKeys = Object.keys(headers);
    const sameHeaders = prevKeys.length === nextKeys.length
      && prevKeys.every((key) => resource.requestHeaders[key] === headers[key]);
    if (!sameHeaders) {
      resource.requestHeaders = { ...headers };
      changed = true;
    }
    return changed;
  }

  setProbed(id: string, patch?: MediaPatch): boolean {
    const resource = this.resourceById(id);
    if (!resource) { return false; }
    if (patch) {
      this.update([{ url: resource.url }], patch);
      if (patch.variants?.length && resource.sessionId && !patch.sessionId) {
        this.update(patch.variants.map((v) => ({ url: v.url })), { sessionId: resource.sessionId });
      }
    }
    resource.isProbed = true;
    return true;
  }

  setSent(ids: Iterable<string>): boolean {
    let changed = false;
    for (const id of ids) {
      const resource = this.resourceById(id);
      if (resource && !resource.isSent) {
        resource.isSent = true;
        changed = true;
      }
    }
    return changed;
  }

  addKey(hexKey: string): void {
    if (hexKey) {
      this.decryptionKeys.add(hexKey);
    }
  }

  keys(): string[] {
    return [...this.decryptionKeys];
  }

  resources(): Resource[] {
    return [...this.byId.values()].sort((a, b) => b.capturedAt - a.capturedAt);
  }

  resourceById(id: string): Resource | null {
    const direct = this.byId.get(id) ?? null;
    const colon = id.indexOf(":");
    if (colon <= 0) { return direct; }
    const rawUrl = id.slice(colon + 1);
    const finalUrl = this.toFinalUrl(rawUrl);
    const redirected = finalUrl !== rawUrl ? (this.byId.get(`${id.slice(0, colon)}:${finalUrl}`) ?? null) : null;
    if (direct && redirected) {
      return redirected.capturedAt >= direct.capturedAt ? redirected : direct;
    }
    return redirected ?? direct;
  }

  resourceByUrl(url: string): Resource | null {
    const canonical = toCanonicalUrl(url);
    return canonical ? this.resourceById(`${this.tabId}:${canonical}`) : null;
  }

  clear(): number {
    const ownedSubManifestUrls = this.updateRelations();
    let count = 0;
    for (const resource of this.byId.values()) {
      if (!ownedSubManifestUrls.has(toCanonicalUrl(resource.url))) { count += 1; }
    }
    this.byId.clear();
    return count;
  }

  remove(ids: Iterable<string>, shouldCleanPairedAudio = true): number {
    if (shouldCleanPairedAudio) {
      this.updateRelations();
    }
    const targetIds = new Set<string>();
    for (const id of ids) {
      const resource = this.resourceById(id);
      if (resource) {
        targetIds.add(resource.id);
      }
    }
    if (shouldCleanPairedAudio) {
      for (const id of [...targetIds]) {
        const audio = this.byId.get(id)?.pairedAudio;
        if (!audio || targetIds.has(audio.id)) { continue; }
        const isShared = [...this.byId.values()].some(
          (other) => !targetIds.has(other.id) && other.pairedAudio?.id === audio.id,
        );
        if (!isShared) {
          targetIds.add(audio.id);
        }
      }
    }
    let removed = 0;
    for (const id of targetIds) {
      if (this.byId.delete(id)) {
        removed += 1;
      }
    }
    return removed;
  }

  clearSent(): number {
    const ownedSubManifestUrls = this.updateRelations();
    const protectedAudioIds = new Set<string>();
    for (const resource of this.byId.values()) {
      if (!resource.isSent && resource.pairedAudio) {
        protectedAudioIds.add(resource.pairedAudio.id);
      }
    }
    const toRemove = [...this.byId.values()]
      .filter((r) => r.isSent && !protectedAudioIds.has(r.id) && !ownedSubManifestUrls.has(toCanonicalUrl(r.url)))
      .map((r) => r.id);
    return this.remove(toRemove, false);
  }

  private updateRelations(): Set<string> {
    let hasManifestInTab = false;
    const ownedSubManifestUrls = new Set<string>();
    const hlsSessionIds = new Set<string>();

    for (const resource of this.byId.values()) {
      resource.pairedAudio = null;
      resource.foldedDuration = 0;
      resource.contextualStreamPart = false;

      if (resource.isManifest) {
        hasManifestInTab = true;
        if (resource.sessionId && resource.isHls) {
          hlsSessionIds.add(resource.sessionId);
        }
      }
      if (resource.variants.length > 0) {
        const selfUrl = toCanonicalUrl(resource.url);
        for (const variant of resource.variants) {
          const normalized = toCanonicalUrl(variant.url);
          if (normalized && normalized !== selfUrl) {
            ownedSubManifestUrls.add(normalized);
            const finalUrl = this.toFinalUrl(normalized);
            if (finalUrl !== normalized && finalUrl !== selfUrl) {
              ownedSubManifestUrls.add(finalUrl);
            }
          }
        }
      }
    }

    function isEffectivePart(resource: Resource): boolean {
      if (resource.isStreamPart) { return true; }
      const ext = resource.fileExtension;
      if (ext === "ts" && hasManifestInTab) { return true; }
      if (resource.sessionId && hlsSessionIds.has(resource.sessionId)) {
        return ext === "m4s" || ext === "ts";
      }
      return false;
    }

    const audioBySession = new Map<string, Resource[]>();
    const audioByAsset = new Map<string, Resource[]>();

    for (const resource of this.byId.values()) {
      if (isEffectivePart(resource)) {
        if (!resource.isStreamPart) {
          resource.contextualStreamPart = true;
        }
        continue;
      }
      if (
        resource.isManifest
        || resource.kind !== "audio"
        || ownedSubManifestUrls.has(toCanonicalUrl(resource.url))
      ) {
        continue;
      }
      if (resource.sessionId) {
        const list = audioBySession.get(resource.sessionId);
        if (list) { list.push(resource); }
        else { audioBySession.set(resource.sessionId, [resource]); }
      }
      const assetKey = assetKeyByUrl(resource.url);
      if (assetKey) {
        const list = audioByAsset.get(assetKey);
        if (list) { list.push(resource); }
        else { audioByAsset.set(assetKey, [resource]); }
      }
    }

    for (const resource of this.byId.values()) {
      if (ownedSubManifestUrls.has(toCanonicalUrl(resource.url))) {
        continue;
      }
      if (resource.variants.length > 0 && resource.duration === 0) {
        let vodDuration = 0;
        let sawLive = false;
        for (const variant of resource.variants) {
          const child = this.resourceByUrl(variant.url);
          if (!child) { continue; }
          if (!vodDuration && child.duration > 0) {
            vodDuration = child.duration;
          } else if (child.duration === LIVE_DURATION) {
            sawLive = true;
          }
        }
        if (vodDuration > 0) {
          resource.foldedDuration = vodDuration;
        } else if (sawLive) {
          resource.foldedDuration = LIVE_DURATION;
        }
      }

      const canPairAsVideo = resource.hasVideo
        || (resource.isDashTrack && resource.width > 0)
        || dashTrackRole(resource.filename, resource.url) === "video";
      if (
        !resource.isEffectiveStreamPart
        && !resource.isManifest
        && resource.kind === "video"
        && !resource.isMuxed
        && canPairAsVideo
      ) {
        const videoAssetKey = assetKeyByUrl(resource.url);
        const paired = pickBestPairedAudio(resource, audioByAsset.get(videoAssetKey), videoAssetKey)
          ?? pickBestPairedAudio(resource, audioBySession.get(resource.sessionId), videoAssetKey);
        if (paired) {
          resource.pairedAudio = paired;
        }
      }
    }

    return ownedSubManifestUrls;
  }

  toPopupData(): ResourceData[] {
    const ownedSubManifestUrls = this.updateRelations();
    return this.resources()
      .filter((resource) => !ownedSubManifestUrls.has(toCanonicalUrl(resource.url)))
      .map((resource) => resource.toData(true));
  }

  toData(): TabResourcesData {
    return {
      tabId: this.tabId,
      resources: sortForRetention(this.byId.values())
        .slice(0, RESOURCE_LIMIT)
        .map((resource) => resource.toData(false)),
      ...(this.decryptionKeys.size > 0 ? { keys: [...this.decryptionKeys] } : {}),
    };
  }

  static fromData(data: TabResourcesData, toFinalUrl?: (url: string) => string): TabResources {
    const tab = new TabResources(data.tabId, toFinalUrl);
    for (const raw of data.resources ?? []) {
      const resource = Resource.fromData({ ...raw, tabId: data.tabId });
      tab.byId.set(resource.id, resource);
    }
    for (const key of data.keys ?? []) {
      tab.addKey(key);
    }
    tab.evictOverflow();
    return tab;
  }

  private evictOverflow(): void {
    if (this.byId.size <= RESOURCE_LIMIT) { return; }
    for (const resource of sortForRetention(this.byId.values()).slice(RESOURCE_LIMIT)) {
      this.byId.delete(resource.id);
    }
  }
}

export function hydratePopupResources(items: readonly ResourceData[]): Resource[] {
  const resources = items.map((item) => Resource.fromData(item));
  const byId = new Map(resources.map((resource) => [resource.id, resource]));
  for (let i = 0; i < items.length; i += 1) {
    const pairedAudioId = items[i].pairedAudioId;
    if (pairedAudioId) {
      resources[i].pairedAudio = byId.get(pairedAudioId) ?? null;
    }
  }
  return resources;
}

function mergeRoleRank(role: "video" | "audio" | ""): number {
  if (role === "video") { return 0; }
  if (role === "audio") { return 2; }
  return 1;
}

export function mergeBlockReason(resources: readonly Resource[]): MergeBlockReason | null {
  if (resources.length !== 2) {
    return "count";
  }
  if (!resources.every((resource) => resource.canMerge)) {
    return "unsupported";
  }
  const leftRole = resources[0].confirmedRole;
  const rightRole = resources[1].confirmedRole;
  if (leftRole && rightRole && leftRole === rightRole) {
    return "same_role";
  }
  return null;
}

export function sortResourcesForMerge(resources: readonly Resource[]): Resource[] {
  return [...resources].sort(
    (left, right) => (mergeRoleRank(left.confirmedRole) - mergeRoleRank(right.confirmedRole)) || (right.size - left.size),
  );
}

function resolutionScore(resource: Resource): number {
  if (resource.width > 0 && resource.height > 0) {
    return Math.min(resource.width, resource.height) * 100_000 + Math.max(resource.width, resource.height);
  }
  return 0;
}

function durationScore(resource: Resource): number {
  return resource.effectiveDuration > 0 ? resource.effectiveDuration : 0;
}

function unknownSortRank(resource: Resource, field: ResourceSortField): number {
  switch (field) {
    case "resolution":
      return resolutionScore(resource) > 0 ? 0 : 1;
    case "duration":
      return durationScore(resource) > 0 ? 0 : 1;
    case "size":
      return resource.size > 0 ? 0 : 1;
    default:
      return 0;
  }
}

const ASCENDING: Record<ResourceSortField, (left: Resource, right: Resource) => number> = {
  time: (left, right) => left.capturedAt - right.capturedAt,
  resolution: (left, right) => resolutionScore(left) - resolutionScore(right),
  duration: (left, right) => durationScore(left) - durationScore(right),
  size: (left, right) => left.size - right.size,
  name: (left, right) => NAME_COLLATOR.compare(left.displayTitle, right.displayTitle),
};

function absorbedAudioIdsOf(items: readonly Resource[]): Set<string> {
  const itemIds = new Set(items.map((resource) => resource.id));
  const absorbed = new Set<string>();
  for (const resource of items) {
    if (resource.pairedAudio && itemIds.has(resource.pairedAudio.id)) {
      absorbed.add(resource.pairedAudio.id);
    }
  }
  return absorbed;
}

export function primaryResourceCount(resources: readonly Resource[]): number {
  const primary = resources.filter((resource) => !resource.isStreamPart);
  return primary.length - absorbedAudioIdsOf(primary).size;
}

function addDisambiguators(items: readonly Resource[], map: Map<string, string>): void {
  const groups = new Map<string, Resource[]>();
  for (const resource of items) {
    const title = resource.displayTitle;
    const list = groups.get(title);
    if (list) { list.push(resource); }
    else { groups.set(title, [resource]); }
  }

  for (const [title, group] of groups) {
    if (group.length < 2) { continue; }
    const filenames = group.map((resource) => {
      const name = resource.filename || toUrlFilename(resource.url);
      return name && name !== title ? name : "";
    });
    if (new Set(filenames.filter(Boolean)).size >= 2) {
      group.forEach((resource, index) => {
        if (filenames[index]) { map.set(resource.id, filenames[index]); }
      });
      continue;
    }
    const hosts = group.map((resource) => toHost(resource.url));
    if (new Set(hosts.filter(Boolean)).size >= 2) {
      group.forEach((resource, index) => {
        if (hosts[index]) { map.set(resource.id, hosts[index]); }
      });
    }
  }
}

export function buildResourceView(resources: readonly Resource[], query: ResourceQuery): ResourceView {
  const primaryAll: Resource[] = [];
  const streamPartsAll: Resource[] = [];
  const protectedAudioIds = new Set<string>();
  for (const resource of resources) {
    if (!resource.isSent && resource.pairedAudio) {
      protectedAudioIds.add(resource.pairedAudio.id);
    }
    if (resource.isStreamPart) {
      streamPartsAll.push(resource);
    } else {
      primaryAll.push(resource);
    }
  }

  const primaryCount = primaryAll.length - absorbedAudioIdsOf(primaryAll).size;
  const sentCount = resources.filter((resource) => resource.isSent && !protectedAudioIds.has(resource.id)).length;

  const words = query.text.toLowerCase().split(/\s+/).filter(Boolean);
  const matchedResources = primaryAll.filter((resource) => resource.match(words));
  const absorbedAudioIds = absorbedAudioIdsOf(matchedResources);

  const sign = query.sort.direction === "asc" ? 1 : -1;
  const field = query.sort.field;
  function compare(left: Resource, right: Resource): number {
    return (
      (unknownSortRank(left, field) - unknownSortRank(right, field))
      || sign * ASCENDING[field](left, right)
      || (right.capturedAt - left.capturedAt)
    );
  }

  let allCount = 0;
  const counts = new Map<ResourceKind, number>();
  const visibleResources: Resource[] = [];
  for (const resource of matchedResources) {
    const kind = resource.kind;
    const isAbsorbed = absorbedAudioIds.has(resource.id);
    if (!isAbsorbed) {
      allCount += 1;
    }
    if (kind === "audio" || !isAbsorbed) {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    if (query.kind === "audio") {
      if (kind === "audio") {
        visibleResources.push(resource);
      }
    } else if (!isAbsorbed && (query.kind === "all" || kind === query.kind)) {
      visibleResources.push(resource);
    }
  }
  visibleResources.sort(compare);

  const kindCounts: ResourceView["kindCounts"] = [
    { kind: "all", count: allCount },
    ...KIND_ORDER
      .filter((kind) => counts.has(kind) || kind === query.kind)
      .map((kind) => ({ kind, count: counts.get(kind) ?? 0 })),
  ];

  const visibleStreamParts = streamPartsAll
    .filter((resource) => resource.match(words) && (query.kind === "all" || resource.kind === query.kind))
    .sort(compare);

  const disambiguatorById = new Map<string, string>();
  addDisambiguators(visibleResources, disambiguatorById);
  addDisambiguators(visibleStreamParts, disambiguatorById);

  return {
    primaryCount,
    sentCount,
    kindCounts,
    resources: visibleResources,
    streamParts: visibleStreamParts,
    disambiguatorById,
    absorbedAudioIds,
  };
}

export function updateSelection(
  current: ReadonlySet<string>,
  scoped: readonly Resource[],
  ids: readonly string[],
  isChecked: boolean,
): Set<string> {
  const next = new Set(current);
  if (isChecked) {
    for (const id of ids) { next.add(id); }
    return next;
  }
  if (ids.length === 2) {
    const [videoId, audioId] = ids;
    next.delete(videoId);
    const isAudioStillNeeded = scoped.some(
      (item) => next.has(item.id) && item.pairedAudio?.id === audioId,
    );
    if (!isAudioStillNeeded) {
      next.delete(audioId);
    }
    return next;
  }
  for (const id of ids) { next.delete(id); }
  return next;
}

export function buildInvertedSelection(
  current: ReadonlySet<string>,
  visible: readonly Resource[],
  scoped: readonly Resource[],
): Set<string> {
  const scopedIds = new Set(scoped.map((item) => item.id));
  const next = new Set(current);
  const uncheckedAudioIds = new Set<string>();

  for (const resource of visible) {
    const pairedId = resource.pairedAudio?.id;
    const audioId = pairedId && scopedIds.has(pairedId) ? pairedId : null;
    const isSelected = current.has(resource.id) && (!audioId || current.has(audioId));
    if (isSelected) {
      next.delete(resource.id);
      if (audioId) {
        uncheckedAudioIds.add(audioId);
      }
    } else {
      next.add(resource.id);
      if (audioId) {
        next.add(audioId);
      }
    }
  }

  for (const audioId of uncheckedAudioIds) {
    const isAudioStillNeeded = scoped.some(
      (item) => next.has(item.id) && item.pairedAudio?.id === audioId,
    );
    if (!isAudioStillNeeded) {
      next.delete(audioId);
    }
  }
  return next;
}
