import type {Resource} from "../shared/types";
import {isCatCatchM3u8, isCatCatchMpd} from "../shared/cat-catch";
import {fileExtension, filenameFromUrl} from "../shared/utils";

const CAPTURE_NAME_MAX_LEN = 160;
const TASK_TITLE_MAX_LEN = 80;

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

const WEB_SCRIPT_EXTENSIONS = new Set(["asp", "aspx", "cgi", "do", "htm", "html", "jsp", "php"]);

function cleanFilename(value: string | undefined, maxLength: number): string {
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

function extensionFromMime(mime?: string): string {
  const type = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_EXTENSIONS[type] ?? "";
}

function validExtension(name: string): string {
  const ext = fileExtension(name);
  return /^[a-z0-9]{2,5}$/i.test(ext) && !/^\d+$/.test(ext) && !WEB_SCRIPT_EXTENSIONS.has(ext) ? ext : "";
}

function filenameWithExtension(baseName: string, extension: string): string {
  const normalizedExt = extension.trim().replace(/^\./, "").toLowerCase();
  if (!normalizedExt || fileExtension(baseName) === normalizedExt) {
    return baseName;
  }
  return `${baseName}.${normalizedExt}`;
}

export function toTaskTitle(raw?: string): string {
  return cleanFilename(raw, TASK_TITLE_MAX_LEN);
}

// Capture-time name for a resource discovered via cat-catch's addMedia path.
export function resourceNameFromCapture(payload: {
  url: string;
  filename?: string;
  mime?: string;
  ext?: string;
}): string {
  const ext = payload.ext?.trim() || extensionFromMime(payload.mime);
  const explicit = cleanFilename(payload.filename, CAPTURE_NAME_MAX_LEN);
  if (explicit) {
    return ext && !validExtension(explicit) ? filenameWithExtension(explicit, ext) : explicit;
  }

  const fromUrl = cleanFilename(filenameFromUrl(payload.url), CAPTURE_NAME_MAX_LEN);
  if (fromUrl) {
    return ext ? filenameWithExtension(fromUrl, ext) : fromUrl;
  }

  return ext ? filenameWithExtension("resource", ext) : "resource";
}

// Stem without extension for desktop create_task.title (single, manifest, or merge).
export function taskTitleForResources(resources: readonly Resource[], fallback = "resource"): string {
  for (const resource of resources) {
    const label = toTaskTitle(resource.mediaLabel);
    if (label) {
      return label;
    }
  }
  for (const resource of resources) {
    const title = toTaskTitle(resource.pageTitle);
    if (title) {
      return title;
    }
  }
  for (const resource of resources) {
    const raw = resource.filename || filenameFromUrl(resource.url);
    const ext = validExtension(raw);
    const stem = ext ? raw.slice(0, -(ext.length + 1)) : raw;
    const name = toTaskTitle(stem);
    if (name && name !== "resource") {
      return name;
    }
  }
  return fallback;
}

export function taskNameForResource(resource: Resource): string {
  const urlFilename = filenameFromUrl(resource.url);
  const urlExt = validExtension(urlFilename);
  let extension = "";
  if (isCatCatchM3u8(urlExt, resource.mime)) {
    extension = "m3u8";
  } else if (isCatCatchMpd(urlExt, resource.mime)) {
    extension = "mpd";
  } else {
    extension = validExtension(resource.filename || urlFilename)
      || urlExt
      || extensionFromMime(resource.mime);
  }
  return filenameWithExtension(taskTitleForResources([resource]), extension);
}
