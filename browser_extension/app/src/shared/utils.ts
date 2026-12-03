import type {DesktopConnectionState, PopupResource, Resource, ResourceKind, TaskSummary} from "./types";
import {
  CAT_CATCH_AUDIO_EXTENSIONS,
  CAT_CATCH_VIDEO_EXTENSIONS,
  isCatCatchM3u8,
  isCatCatchMedia,
  isCatCatchMpd,
} from "./cat-catch";

type AnyResource = Resource | PopupResource;

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg", "avif", "heic"]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "7z", "rar", "tar", "gz", "bz2", "xz"]);
const PDF_EXTENSIONS = new Set(["pdf"]);
const SPREADSHEET_EXTENSIONS = new Set(["xls", "xlsx", "csv", "tsv", "ods", "numbers"]);
const DOCUMENT_EXTENSIONS = new Set([
  "txt",
  "md",
  "rtf",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "pages",
  "key",
  "epub",
]);

const AUDIO_CODEC_RE = /\b(mp4a|opus|aac|ac-3|ec-3|flac|vorbis|alac|mp3)\b/i;
const VIDEO_CODEC_RE = /\b(avc1|avc3|hev1|hvc1|dvh1|dvhe|dva1|dvav|av01|vp09|vp9|vp08|vp8|mp4v|theora|h264|h265)\b/i;
const UNSEEKABLE_PROBE_MAX_BYTES = 50 * 1024 * 1024;

export type AccentTone = "neutral" | "success" | "info" | "warning" | "danger";
export type VisualKind =
  | "download"
  | "video"
  | "audio"
  | "archive"
  | "document"
  | "pdf"
  | "spreadsheet"
  | "image"
  | "stream";
type ResourceMediaKind = "video" | "audio" | "";
export type MergeBlockReason = "count" | "unsupported" | "same_role";

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(size >= 100 || index === 0 ? 0 : 1)} ${units[index]}`;
}

export function formatTaskStatus(status: string): string {
  switch (status) {
    case "running":
      return chrome.i18n.getMessage("downloading");
    case "waiting":
      return chrome.i18n.getMessage("waiting");
    case "paused":
      return chrome.i18n.getMessage("paused");
    case "completed":
      return chrome.i18n.getMessage("completed");
    case "failed":
      return chrome.i18n.getMessage("failed");
    default:
      return status;
  }
}

export function formatTaskMetric(task: TaskSummary): string {
  if (task.speed > 0) {
    return `${formatBytes(task.speed)}/s`;
  }
  return `${formatBytes(task.receivedBytes)} / ${task.fileSize > 0 ? formatBytes(task.fileSize) : "--"}`;
}

export function formatProgress(task: TaskSummary): string {
  if (task.fileSize > 0) {
    return `${formatBytes(task.receivedBytes)} / ${formatBytes(task.fileSize)}`;
  }
  return `${formatBytes(task.receivedBytes)} / --`;
}

export function formatDuration(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    return "00:00";
  }

  const totalSeconds = Math.floor(value);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const hours = Math.floor(totalSeconds / 3600);

  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function truncate(text: string, max = 44): string {
  if (!text || text.length <= max) {
    return text;
  }
  return `${text.slice(0, Math.max(0, max - 3))}...`;
}

export function connectionTone(state: DesktopConnectionState): AccentTone {
  switch (state) {
    case "connected":
      return "success";
    case "connecting":
    case "authenticating":
      return "info";
    case "missing_token":
      return "warning";
    case "unauthorized":
    case "disconnected":
      return "danger";
    default:
      return "neutral";
  }
}

export function connectionLabel(state: DesktopConnectionState, fallback: string): string {
  if (fallback?.trim()) {
    return fallback;
  }
  switch (state) {
    case "connected":
      return chrome.i18n.getMessage("connected");
    case "connecting":
      return chrome.i18n.getMessage("connecting");
    case "authenticating":
      return chrome.i18n.getMessage("authenticating");
    case "missing_token":
      return chrome.i18n.getMessage("awaitingPairing");
    case "unauthorized":
      return chrome.i18n.getMessage("tokenInvalid");
    default:
      return chrome.i18n.getMessage("disconnected");
  }
}

export function domainFromUrl(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

function isPdf(extension: string, mime = ""): boolean {
  return PDF_EXTENSIONS.has(extension) || mime.toLowerCase() === "application/pdf";
}

export function isCapturable(extension: string, mime = ""): boolean {
  return isCatCatchMedia(extension, mime) || isPdf(extension, mime);
}

export function mimeFromUrl(value: string): string {
  try {
    const mime = new URL(value).searchParams.get("mime_type")?.replace(/_/g, "/").toLowerCase() ?? "";
    return isCatCatchMedia("", mime) ? mime : "";
  } catch {
    return "";
  }
}

export function filenameFromUrl(value: string): string {
  try {
    const url = new URL(value);
    return decodeURIComponent(url.pathname.split("/").pop() || "");
  } catch {
    return "";
  }
}

export function fileExtension(name: string): string {
  const dotIndex = name.lastIndexOf(".");
  return dotIndex < 0 ? "" : name.slice(dotIndex + 1).toLowerCase();
}

function codecsTextOf(mime: string): string {
  const match = /codecs\s*=\s*"([^"]*)"|codecs\s*=\s*([^;]*)/i.exec(mime);
  return (match?.[1] ?? match?.[2] ?? "").trim();
}

export function hasMuxedCodecs(mime: string): boolean {
  const codecs = codecsTextOf(mime);
  return Boolean(codecs && VIDEO_CODEC_RE.test(codecs) && AUDIO_CODEC_RE.test(codecs));
}

// Normalizes audio-only codec declarations masquerading under video/ (e.g. TikTok video/mp4; codecs="mp4a...").
export function normalizeMediaMime(mime: string): string {
  const lowered = mime.trim().toLowerCase();
  if (!lowered) {
    return "";
  }
  const codecs = codecsTextOf(lowered);
  if (lowered.startsWith("video/") && codecs && AUDIO_CODEC_RE.test(codecs) && !VIDEO_CODEC_RE.test(codecs)) {
    return `audio/${lowered.slice("video/".length)}`;
  }
  return lowered;
}

export function codecLabelOf(mime: string): string {
  const codecs = codecsTextOf(mime);
  if (!codecs) {
    return "";
  }
  const tokens = codecs.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  for (const token of tokens) {
    if (token.startsWith("av01")) { return "AV1"; }
    if (token.startsWith("dvh1") || token.startsWith("dvhe") || token.startsWith("dva1") || token.startsWith("dvav")) { return "DV"; }
    if (token.startsWith("hev1") || token.startsWith("hvc1") || token.startsWith("h265")) { return "HEVC"; }
    if (token.startsWith("avc1") || token.startsWith("avc3") || token.startsWith("h264")) { return "AVC"; }
    if (token.startsWith("vp09") || token.startsWith("vp9")) { return "VP9"; }
    if (token.startsWith("vp08") || token.startsWith("vp8")) { return "VP8"; }
  }
  for (const token of tokens) {
    if (token.startsWith("opus")) { return "Opus"; }
    if (token.startsWith("mp4a") || token === "aac") { return "AAC"; }
    if (token.startsWith("ec-3")) { return "E-AC-3"; }
    if (token.startsWith("ac-3")) { return "AC-3"; }
    if (token.startsWith("flac")) { return "FLAC"; }
    if (token.startsWith("vorbis")) { return "Vorbis"; }
    if (token.startsWith("mp3")) { return "MP3"; }
  }
  return "";
}

// Fallback when no SourceBuffer/moov mime is around: explicit video/audio markers in the URL.
export function dashTrackRoleOf(filename: string, url: string): ResourceMediaKind {
  const name = filename || filenameFromUrl(url);
  const lowered = `${name} ${url}`.toLowerCase();

  if (/(^|[-_.\\/])(video)([-_.\\/]|$)/i.test(lowered)) {
    return "video";
  }
  if (/(^|[-_.\\/])(audio)([-_.\\/]|$)/i.test(lowered)) {
    return "audio";
  }
  return "";
}

// Container mime can't tell DASH tracks apart (Bilibili serves audio as video/mp4), so DASH
// segments trust trackComposition, explicit audio/* mime, codecs, or explicit URL markers.
export function trackRoleOf(resource: AnyResource): ResourceMediaKind {
  if (resource.trackComposition === "audio_only") { return "audio"; }
  if (resource.trackComposition === "video_only" || resource.trackComposition === "muxed") { return "video"; }
  const mime = normalizeMediaMime(resource.mime);
  if (mime.includes("codecs")) {
    if (mime.startsWith("video/")) { return "video"; }
    if (mime.startsWith("audio/")) { return "audio"; }
  }
  if (mime.startsWith("audio/")) { return "audio"; }
  if (isDashSegment(resource)) {
    return dashTrackRoleOf(resource.filename, resource.url);
  }

  if (mime.startsWith("video/")) { return "video"; }
  const extension = fileExtension(resource.filename || filenameFromUrl(resource.url));
  if (CAT_CATCH_VIDEO_EXTENSIONS.has(extension) && !CAT_CATCH_AUDIO_EXTENSIONS.has(extension)) { return "video"; }
  if (CAT_CATCH_AUDIO_EXTENSIONS.has(extension) && !CAT_CATCH_VIDEO_EXTENSIONS.has(extension)) { return "audio"; }
  return "";
}

function visualKindOf({
  extension,
  mime,
  isManifest,
  trackRole,
}: {
  extension: string;
  mime?: string;
  isManifest?: boolean;
  trackRole?: ResourceMediaKind;
}): VisualKind {
  const loweredMime = mime?.toLowerCase() ?? "";
  const loweredExtension = extension.toLowerCase();

  if (isManifest) {
    return "stream";
  }
  if (trackRole) {
    return trackRole;
  }
  if (loweredMime.startsWith("video/") || CAT_CATCH_VIDEO_EXTENSIONS.has(loweredExtension)) {
    return "video";
  }
  if (loweredMime.startsWith("audio/") || CAT_CATCH_AUDIO_EXTENSIONS.has(loweredExtension)) {
    return "audio";
  }
  if (loweredMime.startsWith("image/") || IMAGE_EXTENSIONS.has(loweredExtension)) {
    return "image";
  }
  if (ARCHIVE_EXTENSIONS.has(loweredExtension)) {
    return "archive";
  }
  if (isPdf(loweredExtension, loweredMime)) {
    return "pdf";
  }
  if (
    SPREADSHEET_EXTENSIONS.has(loweredExtension)
    || loweredMime.includes("spreadsheet")
    || loweredMime.includes("excel")
    || loweredMime.includes("csv")
  ) {
    return "spreadsheet";
  }
  if (DOCUMENT_EXTENSIONS.has(loweredExtension) || loweredMime.startsWith("text/")) {
    return "document";
  }
  return "download";
}

function isManifestParts(url: string, mime: string, extension: string): boolean {
  const loweredUrl = url.toLowerCase();
  const loweredMime = mime.toLowerCase();
  const loweredExt = extension.toLowerCase();
  return (
    isCatCatchM3u8(loweredExt, loweredMime)
    || loweredUrl.includes(".m3u8")
    || isCatCatchMpd(loweredExt, loweredMime)
    || loweredUrl.includes(".mpd")
  );
}

export function resourceVisualKindOf(resource: AnyResource): VisualKind {
  const extension = fileExtension(resource.filename || filenameFromUrl(resource.url));
  return visualKindOf({
    extension,
    mime: resource.mime,
    isManifest: isManifestParts(resource.url, resource.mime, extension),
    trackRole: trackRoleOf(resource),
  });
}

export function kindOf(resource: AnyResource): ResourceKind {
  const kind = resourceVisualKindOf(resource);
  if (kind === "stream") {
    return "video";
  }
  if (kind === "download") {
    return "other";
  }
  return kind;
}

export function isManifestResource(resource: AnyResource): boolean {
  const extension = fileExtension(resource.filename || filenameFromUrl(resource.url));
  return isManifestParts(resource.url, resource.mime, extension);
}

export function resolutionLabel(width?: number, height?: number): string {
  if (!width || !height || width <= 0 || height <= 0) {
    return "";
  }
  const shortEdge = Math.min(width, height);
  if (shortEdge >= 4320) {
    return "8K";
  }
  if (shortEdge >= 2160) {
    return "4K";
  }
  return `${shortEdge}p`;
}

export function canPreviewResource(resource: AnyResource): boolean {
  if (resource.url.startsWith("blob:") || resource.isStreamPart) {
    return false;
  }
  const extension = fileExtension(resource.filename || filenameFromUrl(resource.url));
  return !isManifestParts(resource.url, resource.mime, extension) && isCatCatchMedia(extension, resource.mime);
}

export function canProbeResource(resource: AnyResource): boolean {
  if (resource.url.startsWith("blob:") || resource.isProbed || resource.probeError || resource.isStreamPart) {
    return false;
  }
  if (kindOf(resource) !== "video") {
    return false;
  }
  const hasResolution = Boolean(resource.videoWidth && resource.videoWidth > 0 && resource.videoHeight && resource.videoHeight > 0);
  const hasDuration = Boolean(resource.duration && resource.duration > 0) || Boolean(resource.isLive);
  if (isManifestResource(resource)) {
    return !hasResolution || !hasDuration;
  }
  if (!resource.supportsRange && resource.size > UNSEEKABLE_PROBE_MAX_BYTES) {
    return false;
  }
  return !resource.thumbnailId || !hasResolution || !hasDuration;
}

// A standalone DASH track can't stand alone without its sibling audio/video — either the
// path carries /media-(audio|video)- (Douyin) or it's an unowned .m4s (Bilibili/CMAF DASH).
export function isDashSegment(resource: AnyResource): boolean {
  if (resource.isStreamPart) {
    return false;
  }
  const url = resource.url;
  if (url.includes("/media-audio-") || url.includes("/media-video-")) {
    return true;
  }
  const extension = fileExtension(resource.filename || filenameFromUrl(url));
  return extension === "m4s";
}

function canUseOnlineMerge(resource: AnyResource): boolean {
  if (resource.url.startsWith("blob:")) {
    return false;
  }
  const extension = fileExtension(resource.filename || filenameFromUrl(resource.url));
  if (isManifestParts(resource.url, resource.mime, extension)) {
    return false;
  }
  const mime = resource.mime.toLowerCase();
  if (isCatCatchMedia(extension, mime)) {
    return true;
  }
  if (mime.endsWith("octet-stream")) {
    const kind = resourceVisualKindOf(resource);
    return kind === "video" || kind === "audio" || kind === "download";
  }
  return false;
}

function confirmedTrackRoleOf(resource: AnyResource): ResourceMediaKind {
  if (resource.trackComposition === "audio_only") {
    return "audio";
  }
  if (resource.trackComposition === "video_only" || resource.trackComposition === "muxed") {
    return "video";
  }
  const mime = normalizeMediaMime(resource.mime);
  if (mime.includes("codecs")) {
    if (mime.startsWith("video/")) { return "video"; }
    if (mime.startsWith("audio/")) { return "audio"; }
  }
  if ((resource.videoWidth ?? 0) > 0 || (resource.videoHeight ?? 0) > 0) {
    return "video";
  }
  if (mime.startsWith("audio/")) {
    return "audio";
  }
  if (resource.url.includes("/media-video-")) {
    return "video";
  }
  if (resource.url.includes("/media-audio-")) {
    return "audio";
  }
  const extension = fileExtension(resource.filename || filenameFromUrl(resource.url));
  if (CAT_CATCH_AUDIO_EXTENSIONS.has(extension) && !CAT_CATCH_VIDEO_EXTENSIONS.has(extension)) {
    return "audio";
  }
  return "";
}

function mergeRoleRank(role: ResourceMediaKind): number {
  if (role === "video") { return 0; }
  if (role === "audio") { return 2; }
  return 1;
}

export function mergeBlockReason(resources: AnyResource[]): MergeBlockReason | null {
  if (resources.length !== 2) {
    return "count";
  }
  if (!resources.every(canUseOnlineMerge)) {
    return "unsupported";
  }
  const leftRole = confirmedTrackRoleOf(resources[0]);
  const rightRole = confirmedTrackRoleOf(resources[1]);
  if (leftRole && rightRole && leftRole === rightRole) {
    return "same_role";
  }
  return null;
}

export function sortResourcesForOnlineMerge<T extends AnyResource>(resources: T[]): T[] {
  return [...resources].sort((left, right) =>
    (mergeRoleRank(confirmedTrackRoleOf(left)) - mergeRoleRank(confirmedTrackRoleOf(right)))
    || (right.size - left.size),
  );
}

export function taskActionLabel(task: TaskSummary): string {
  if (task.status === "running") {
    return chrome.i18n.getMessage("pause");
  }
  if (task.status === "paused" || task.status === "waiting" || task.status === "failed") {
    return chrome.i18n.getMessage("resume");
  }
  return "";
}

export function taskVisual(task: TaskSummary): { kind: VisualKind } {
  const extension = fileExtension(task.fileExt || task.name);
  return {
    kind: visualKindOf({
      extension,
      isManifest: task.packName.includes("m3u8") || extension === "m3u8" || extension === "mpd",
    }),
  };
}
