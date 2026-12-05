import {LIVE_DURATION, type MediaPatch, type StreamVariant} from "./types";

export const MP4_HEAD_LIMIT = 256 * 1024;
const SMALL_HEAD_LIMIT = 64 * 1024;
const MIN_TRUNCATED_MDAT_BYTES = 4096;

const AUDIO_CODEC_RE = /\b(mp4a|opus|aac|ac-3|ec-3|flac|vorbis|alac|mp3|enca)\b/i;
const VIDEO_CODEC_RE = /\b(avc1|avc3|hev1|hvc1|dvh1|dvhe|dva1|dvav|av01|vp09|vp9|vp08|vp8|mp4v|theora|h264|h265|encv)\b/i;

const FTYP = 0x66747970;
const STYP = 0x73747970;
const SIDX = 0x73696478;
const MOOV = 0x6d6f6f76;
const MOOF = 0x6d6f6f66;
const MDAT = 0x6d646174;
const EMSG = 0x656d7367;
const PRFT = 0x70726674;
const FREE = 0x66726565;
const SKIP = 0x736b6970;
const PDIN = 0x7064696e;
const MVHD = 0x6d766864;
const MVEX = 0x6d766578;
const MEHD = 0x6d656864;
const TRAK = 0x7472616b;
const TKHD = 0x746b6864;
const MDIA = 0x6d646961;
const HDLR = 0x68646c72;
const MINF = 0x6d696e66;
const STBL = 0x7374626c;
const STSD = 0x73747364;
const VIDE = 0x76696465;
const SOUN = 0x736f756e;

const MP4_TOP_TYPES = new Set([FTYP, STYP, SIDX, MOOV, MOOF, MDAT, EMSG, PRFT, FREE, SKIP, PDIN]);

export interface ParsedMediaMime {
  mime: string;
  hasVideo: boolean;
  hasAudio: boolean;
  codec: string;
}

export interface ParsedMediaHead {
  done: boolean;
  unsupported?: boolean;
  patch?: MediaPatch;
  mp4?: { hasMoov: boolean; hasMdat: boolean };
}

type Box = { type: number; start: number; end: number; openEnded?: boolean };

function toCodecLabel(tokens: readonly string[]): string {
  for (const raw of tokens) {
    const token = raw.trim().toLowerCase();
    if (!token) { continue; }
    if (token.startsWith("av01")) { return "AV1"; }
    if (token.startsWith("dvh1") || token.startsWith("dvhe") || token.startsWith("dva1") || token.startsWith("dvav")) { return "DV"; }
    if (token.startsWith("hev1") || token.startsWith("hvc1") || token.startsWith("h265")) { return "HEVC"; }
    if (token.startsWith("avc1") || token.startsWith("avc3") || token.startsWith("h264")) { return "AVC"; }
    if (token.startsWith("vp09") || token.startsWith("vp9")) { return "VP9"; }
    if (token.startsWith("vp08") || token.startsWith("vp8")) { return "VP8"; }
  }
  for (const raw of tokens) {
    const token = raw.trim().toLowerCase();
    if (!token) { continue; }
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

export function parseMediaMime(raw?: string): ParsedMediaMime {
  const lowered = (raw ?? "").trim().toLowerCase();
  if (!lowered) {
    return { mime: "", hasVideo: false, hasAudio: false, codec: "" };
  }
  const base = lowered.split(";", 1)[0]?.trim() ?? "";
  const isLegacyHlsMime = base === "audio/x-mpegurl" || base === "audio/vnd.apple.mpegurl";
  const match = /codecs\s*=\s*"([^"]*)"|codecs\s*=\s*([^;]*)/i.exec(lowered);
  const codecsText = (match?.[1] ?? match?.[2] ?? "").trim();
  if (!codecsText) {
    return {
      mime: base,
      hasVideo: false,
      hasAudio: !isLegacyHlsMime && base.startsWith("audio/"),
      codec: "",
    };
  }

  const hasVideo = VIDEO_CODEC_RE.test(codecsText) || (base.startsWith("video/") && !AUDIO_CODEC_RE.test(codecsText));
  const hasAudio = AUDIO_CODEC_RE.test(codecsText) || (!isLegacyHlsMime && base.startsWith("audio/") && !hasVideo);
  const normalizedBase = base.startsWith("video/") && hasAudio && !hasVideo
    ? `audio/${base.slice("video/".length)}`
    : base;
  const codec = toCodecLabel(codecsText.split(","));
  return { mime: normalizedBase, hasVideo, hasAudio, codec };
}

function readBoxes(view: DataView, from: number, to: number): Box[] {
  const boxes: Box[] = [];
  let offset = from;
  while (offset + 8 <= to) {
    let size = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    let header = 8;
    let openEnded = false;
    if (size === 1) {
      if (offset + 16 > to) { break; }
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = to - offset;
      openEnded = true;
    }
    if (size < header) { break; }
    boxes.push({ type, start: offset + header, end: offset + size, openEnded });
    offset += size;
  }
  return boxes;
}

function toFourcc(value: number): string {
  return String.fromCharCode(
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  );
}

function isMp4Start(view: DataView): boolean {
  if (view.byteLength < 8) { return false; }
  const size = view.getUint32(0);
  if (size !== 0 && size !== 1 && size < 8) { return false; }
  if (size === 1 && view.byteLength >= 16 && Number(view.getBigUint64(8)) < 16) { return false; }
  return MP4_TOP_TYPES.has(view.getUint32(4));
}

function setContainerTracks(
  patch: MediaPatch,
  containerSubtype: "mp4" | "webm",
  hasVideo: boolean,
  hasAudio: boolean,
  isComplete: boolean,
  codecs: readonly string[],
): void {
  if (hasVideo && hasAudio) {
    patch.mime = `video/${containerSubtype}`;
    patch.hasVideo = true;
    patch.hasAudio = true;
  } else if (isComplete && hasVideo) {
    patch.mime = `video/${containerSubtype}`;
    patch.hasVideo = true;
    patch.hasAudio = false;
  } else if (isComplete && hasAudio) {
    patch.mime = `audio/${containerSubtype}`;
    patch.hasVideo = false;
    patch.hasAudio = true;
  } else if (hasVideo) {
    patch.mime = `video/${containerSubtype}`;
  }
  if (isComplete && codecs.length > 0 && patch.mime) {
    const codec = toCodecLabel(codecs);
    if (codec) {
      patch.codec = codec;
    }
  }
}

function readBoxDuration(view: DataView, offset: number, isV1: boolean): number {
  if (isV1) {
    const hi = view.getUint32(offset);
    const lo = view.getUint32(offset + 4);
    return hi === 0xffffffff && lo === 0xffffffff ? 0 : hi * 0x100000000 + lo;
  }
  const value = view.getUint32(offset);
  return value === 0xffffffff ? 0 : value;
}

function parseMoov(view: DataView, moov: Box, isMoovComplete: boolean): MediaPatch | undefined {
  const limit = Math.min(moov.end, view.byteLength);
  const children = readBoxes(view, moov.start, limit);

  let duration = 0;
  const mvhd = children.find((b) => b.type === MVHD);
  if (mvhd && mvhd.start + 24 <= limit) {
    const isV1 = view.getUint8(mvhd.start) === 1;
    if (!isV1 || mvhd.start + 32 <= limit) {
      const timescale = view.getUint32(mvhd.start + (isV1 ? 20 : 12));
      let rawDuration = readBoxDuration(view, mvhd.start + (isV1 ? 24 : 16), isV1);
      if (rawDuration === 0) {
        const mvex = children.find((b) => b.type === MVEX);
        const mehd = mvex && readBoxes(view, mvex.start, Math.min(mvex.end, limit)).find((b) => b.type === MEHD);
        if (mehd && mehd.start + 8 <= limit) {
          const mehdV1 = view.getUint8(mehd.start) === 1;
          if (!mehdV1 || mehd.start + 12 <= limit) {
            rawDuration = readBoxDuration(view, mehd.start + 4, mehdV1);
          }
        }
      }
      if (timescale > 0 && rawDuration > 0) {
        duration = rawDuration / timescale;
      }
    }
  }

  let width = 0;
  let height = 0;
  let hasVideo = false;
  let hasAudio = false;
  const codecs: string[] = [];

  for (const trak of children) {
    if (trak.type !== TRAK) { continue; }
    const trakEnd = Math.min(trak.end, limit);
    const trakKids = readBoxes(view, trak.start, trakEnd);

    let trackWidth = 0;
    let trackHeight = 0;
    const tkhd = trakKids.find((b) => b.type === TKHD);
    if (tkhd) {
      const isV1 = tkhd.start < limit && view.getUint8(tkhd.start) === 1;
      const matrixOffset = tkhd.start + (isV1 ? 52 : 40);
      const dimsOffset = tkhd.start + (isV1 ? 88 : 76);
      if (dimsOffset + 8 <= trakEnd) {
        let w = Math.round(view.getUint32(dimsOffset) / 65536);
        let h = Math.round(view.getUint32(dimsOffset + 4) / 65536);
        const a = view.getInt32(matrixOffset);
        const b = view.getInt32(matrixOffset + 4);
        const c = view.getInt32(matrixOffset + 12);
        const d = view.getInt32(matrixOffset + 16);
        if (a === 0 && d === 0 && b !== 0 && c !== 0) {
          [w, h] = [h, w];
        }
        trackWidth = w;
        trackHeight = h;
      }
    }

    const mdia = trakKids.find((b) => b.type === MDIA);
    if (!mdia) { continue; }
    const mdiaEnd = Math.min(mdia.end, trakEnd);
    const mdiaKids = readBoxes(view, mdia.start, mdiaEnd);

    const hdlr = mdiaKids.find((b) => b.type === HDLR);
    const handler = hdlr && hdlr.start + 12 <= mdiaEnd ? view.getUint32(hdlr.start + 8) : 0;
    if (handler === VIDE) {
      hasVideo = true;
      if (trackWidth > 0 && trackHeight > 0 && trackWidth * trackHeight > width * height) {
        width = trackWidth;
        height = trackHeight;
      }
    } else if (handler === SOUN) {
      hasAudio = true;
    }

    const minf = mdiaKids.find((b) => b.type === MINF);
    const stbl = minf && readBoxes(view, minf.start, Math.min(minf.end, mdiaEnd)).find((b) => b.type === STBL);
    const stsd = stbl && readBoxes(view, stbl.start, Math.min(stbl.end, mdiaEnd)).find((b) => b.type === STSD);
    if (stsd && stsd.start + 16 <= mdiaEnd) {
      const codec = toFourcc(view.getUint32(stsd.start + 12)).trim().toLowerCase();
      if (/^[a-z0-9-]{3,4}$/.test(codec) && !codecs.includes(codec)) {
        codecs.push(codec);
      }
      if (handler === VIDE && width === 0 && stsd.start + 44 <= mdiaEnd) {
        const codedW = view.getUint16(stsd.start + 40);
        const codedH = view.getUint16(stsd.start + 42);
        if (codedW > 0 && codedH > 0) {
          width = codedW;
          height = codedH;
        }
      }
    }
  }

  const patch: MediaPatch = {};
  if (duration > 0 && Number.isFinite(duration)) {
    patch.duration = duration;
    patch.durationRank = 2;
  }
  if (width > 0 && height > 0) {
    patch.width = width;
    patch.height = height;
  }
  setContainerTracks(patch, "mp4", hasVideo, hasAudio, isMoovComplete, codecs);
  return Object.keys(patch).length > 0 ? patch : undefined;
}

function parseMp4(bytes: Uint8Array, view: DataView): ParsedMediaHead {
  const boxes = readBoxes(view, 0, view.byteLength);
  const moov = boxes.find((b) => b.type === MOOV);
  const mdat = boxes.find((b) => b.type === MDAT && b.end > b.start);
  const hasMoov = Boolean(moov);
  const hasMdat = Boolean(mdat);
  const isMoovComplete = Boolean(moov && !moov.openEnded && moov.end <= bytes.length);
  const patch = moov ? parseMoov(view, moov, isMoovComplete) : undefined;
  const hasSampleSpan = Boolean(mdat && Math.min(mdat.end, bytes.length) - mdat.start >= MIN_TRUNCATED_MDAT_BYTES);
  const done = (isMoovComplete && hasSampleSpan) || bytes.length >= MP4_HEAD_LIMIT;
  return { done, mp4: { hasMoov, hasMdat }, patch };
}

function readVint(bytes: Uint8Array, pos: number, keepMarker: boolean): { value: number; len: number } | null {
  if (pos >= bytes.length) { return null; }
  const first = bytes[pos];
  if (first === 0) { return null; }
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && (first & mask) === 0) {
    mask >>= 1;
    len += 1;
  }
  if (len > 8 || pos + len > bytes.length) { return null; }
  let value = keepMarker ? first : (first & (mask - 1));
  for (let i = 1; i < len; i += 1) {
    value = value * 256 + bytes[pos + i];
  }
  return { value, len };
}

function readUint(bytes: Uint8Array, start: number, len: number): number {
  let value = 0;
  for (let i = 0; i < len; i += 1) {
    value = value * 256 + bytes[start + i];
  }
  return value;
}

const WEBM_CODEC_BY_ID = new Map<string, string>([
  ["V_VP9", "vp09"],
  ["V_VP8", "vp08"],
  ["V_AV1", "av01"],
  ["V_MPEG4/ISO/AVC", "avc1"],
  ["V_MPEGH/ISO/HEVC", "hev1"],
  ["A_OPUS", "opus"],
  ["A_VORBIS", "vorbis"],
  ["A_AAC", "mp4a"],
]);

function parseWebm(bytes: Uint8Array, view: DataView): ParsedMediaHead {
  const decoder = new TextDecoder();
  let timestampScale = 1_000_000;
  let rawDuration = 0;
  let width = 0;
  let height = 0;
  let hasVideo = false;
  let hasAudio = false;
  const codecs: string[] = [];
  let sawInfo = false;
  let isTracksComplete = false;

  function walk(from: number, to: number, depth: number): void {
    let pos = from;
    while (pos < to && depth < 5) {
      const id = readVint(bytes, pos, true);
      if (!id) { break; }
      pos += id.len;
      const sz = readVint(bytes, pos, false);
      if (!sz) { break; }
      pos += sz.len;
      const isUnknownSize = sz.value === Math.pow(2, 7 * sz.len) - 1;
      const end = isUnknownSize ? to : Math.min(pos + sz.value, to);

      if (id.value === 0x18538067 || id.value === 0x1549a966 || id.value === 0x1654ae6b || id.value === 0xae || id.value === 0xe0) {
        if (id.value === 0x1549a966 && !isUnknownSize && pos + sz.value <= to) {
          sawInfo = true;
        }
        if (id.value === 0x1654ae6b && !isUnknownSize && pos + sz.value <= to) {
          isTracksComplete = true;
        }
        walk(pos, end, depth + 1);
      } else if (id.value === 0x2ad7b1 && end - pos <= 8) {
        timestampScale = readUint(bytes, pos, end - pos) || timestampScale;
      } else if (id.value === 0x4489 && (end - pos === 4 || end - pos === 8)) {
        rawDuration = end - pos === 4 ? view.getFloat32(pos) : view.getFloat64(pos);
      } else if (id.value === 0x83 && end - pos === 1) {
        if (bytes[pos] === 1) { hasVideo = true; }
        else if (bytes[pos] === 2) { hasAudio = true; }
      } else if (id.value === 0x86 && end > pos) {
        const token = WEBM_CODEC_BY_ID.get(decoder.decode(bytes.subarray(pos, end)));
        if (token && !codecs.includes(token)) { codecs.push(token); }
      } else if (id.value === 0xb0 && end - pos <= 4) {
        width = Math.max(width, readUint(bytes, pos, end - pos));
      } else if (id.value === 0xba && end - pos <= 4) {
        height = Math.max(height, readUint(bytes, pos, end - pos));
      }
      pos = end;
    }
  }

  walk(0, bytes.length, 0);

  const patch: MediaPatch = {};
  const duration = rawDuration > 0 ? (rawDuration * timestampScale) / 1e9 : 0;
  if (duration > 0 && Number.isFinite(duration)) {
    patch.duration = duration;
    patch.durationRank = 2;
  }
  if (width > 0 && height > 0) {
    patch.width = width;
    patch.height = height;
  }
  setContainerTracks(patch, "webm", hasVideo, hasAudio, isTracksComplete, codecs);

  const done = (sawInfo && isTracksComplete) || bytes.length >= SMALL_HEAD_LIMIT;
  return { done, patch: Object.keys(patch).length > 0 ? patch : undefined };
}

function toAbsoluteUrl(href: string, baseUrl?: string): string {
  const trimmed = href.trim();
  if (!trimmed) { return ""; }
  try {
    return baseUrl ? new URL(trimmed, baseUrl).toString() : trimmed;
  } catch {
    return trimmed;
  }
}

function compareVariants(a: StreamVariant, b: StreamVariant): number {
  if (a.role !== b.role) { return a.role === "video" ? -1 : 1; }
  if (a.role === "video") {
    const shortA = a.videoWidth && a.videoHeight ? Math.min(a.videoWidth, a.videoHeight) : 0;
    const shortB = b.videoWidth && b.videoHeight ? Math.min(b.videoWidth, b.videoHeight) : 0;
    if (shortB !== shortA) { return shortB - shortA; }
  }
  return (b.bandwidth ?? 0) - (a.bandwidth ?? 0);
}

function parseM3u8(text: string, baseUrl: string | undefined, byteLength: number): ParsedMediaHead {
  const lines = text.split(/\r?\n/);
  const isMaster = text.includes("#EXT-X-STREAM-INF");
  const patch: MediaPatch = { isMaster };

  if (isMaster) {
    const variantByUrl = new Map<string, StreamVariant>();
    let bestW = 0;
    let bestH = 0;
    let bestCodecs = "";

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (line.startsWith("#EXT-X-MEDIA:")) {
        if (!/\bTYPE=AUDIO(?=[,\s]|$)/i.test(line)) { continue; }
        const uriMatch = /\bURI="([^"]+)"/i.exec(line);
        if (!uriMatch) { continue; }
        const variantUrl = toAbsoluteUrl(uriMatch[1], baseUrl);
        if (!variantUrl || variantByUrl.has(variantUrl)) { continue; }
        const label = /\bNAME="([^"]+)"/i.exec(line)?.[1]?.trim()
          || /\bLANGUAGE="([^"]+)"/i.exec(line)?.[1]?.trim()
          || "";
        const entry: StreamVariant = { url: variantUrl, role: "audio" };
        if (label) { entry.label = label; }
        variantByUrl.set(variantUrl, entry);
        continue;
      }

      if (!line.startsWith("#EXT-X-STREAM-INF:")) { continue; }
      const resMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
      const bwMatch = /(?:[:,]\s*)BANDWIDTH=(\d+)/i.exec(line);
      const codecMatch = /CODECS="([^"]+)"/i.exec(line);
      const w = resMatch ? Number(resMatch[1]) : 0;
      const h = resMatch ? Number(resMatch[2]) : 0;
      const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;
      const codecs = codecMatch?.[1]?.trim() ?? "";

      let variantUrl = "";
      for (let j = i + 1; j < lines.length; j += 1) {
        const next = lines[j].trim();
        if (!next) { continue; }
        if (next.startsWith("#")) {
          if (next.startsWith("#EXT-X-STREAM-INF:") || next.startsWith("#EXT-X-MEDIA:")) { break; }
          continue;
        }
        variantUrl = toAbsoluteUrl(next, baseUrl);
        i = j;
        break;
      }

      const short = w > 0 && h > 0 ? Math.min(w, h) : 0;
      const bestShort = bestW > 0 && bestH > 0 ? Math.min(bestW, bestH) : 0;
      if (short > bestShort || (short === bestShort && w * h > bestW * bestH)) {
        bestW = w;
        bestH = h;
        bestCodecs = codecs || bestCodecs;
      } else if (!bestCodecs && codecs) {
        bestCodecs = codecs;
      }

      if (variantUrl && !variantByUrl.has(variantUrl)) {
        const isAudioOnly = w === 0 && h === 0 && AUDIO_CODEC_RE.test(codecs) && !VIDEO_CODEC_RE.test(codecs);
        const entry: StreamVariant = { url: variantUrl, role: isAudioOnly ? "audio" : "video" };
        if (w > 0 && h > 0) { entry.videoWidth = w; entry.videoHeight = h; }
        if (bandwidth > 0) { entry.bandwidth = bandwidth; }
        if (codecs) { entry.mime = `application/vnd.apple.mpegurl; codecs="${codecs}"`; }
        variantByUrl.set(variantUrl, entry);
      }
    }

    const variants = [...variantByUrl.values()].sort(compareVariants);
    if (bestW > 0 && bestH > 0) {
      patch.width = bestW;
      patch.height = bestH;
    }
    if (bestW > 0 || VIDEO_CODEC_RE.test(bestCodecs) || variants.some((v) => v.role === "video")) {
      patch.hasVideo = true;
    }
    if (AUDIO_CODEC_RE.test(bestCodecs) || variants.some((v) => v.role === "audio")) {
      patch.hasAudio = true;
    }
    if (bestCodecs || patch.hasVideo) {
      patch.mime = "application/vnd.apple.mpegurl";
      if (bestCodecs) {
        const codec = toCodecLabel(bestCodecs.split(","));
        if (codec) { patch.codec = codec; }
      }
    }
    if (variants.length > 0) {
      patch.variants = variants;
    }
    return { done: byteLength >= SMALL_HEAD_LIMIT, patch };
  }

  let totalDuration = 0;
  let extinfCount = 0;
  const partUrlSet = new Set<string>();
  let expectSegmentUri = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { continue; }
    if (line.startsWith("#EXT-X-MAP:")) {
      const uriMatch = /\bURI="([^"]+)"/i.exec(line);
      if (uriMatch) {
        const resolved = toAbsoluteUrl(uriMatch[1], baseUrl);
        if (resolved) { partUrlSet.add(resolved); }
      }
      continue;
    }
    const match = /^#EXTINF:\s*([0-9.]+)/i.exec(line);
    if (match) {
      const sec = Number(match[1]);
      if (Number.isFinite(sec) && sec > 0) {
        totalDuration += sec;
        extinfCount += 1;
      }
      expectSegmentUri = true;
      continue;
    }
    if (line.startsWith("#")) { continue; }
    if (expectSegmentUri) {
      const resolved = toAbsoluteUrl(line, baseUrl);
      if (resolved) { partUrlSet.add(resolved); }
      expectSegmentUri = false;
    }
  }

  const hasEndlist = text.includes("#EXT-X-ENDLIST");
  const isVodDeclared = /#EXT-X-PLAYLIST-TYPE:\s*VOD\b/i.test(text);
  const isTruncated = byteLength >= SMALL_HEAD_LIMIT;
  if (extinfCount > 0) {
    if (hasEndlist) {
      patch.duration = totalDuration;
      patch.durationRank = 2;
    } else if (!isVodDeclared && !isTruncated) {
      patch.duration = LIVE_DURATION;
      patch.durationRank = 2;
    }
  }
  if (partUrlSet.size > 0) {
    patch.partUrls = [...partUrlSet];
  }
  return { done: hasEndlist || isTruncated, patch };
}

function parseIsoDuration(value: string): number | undefined {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([0-9.]+)S)?)?$/i.exec(value.trim());
  if (!match) { return undefined; }
  const total = Number(match[1] ?? 0) * 86400
    + Number(match[2] ?? 0) * 3600
    + Number(match[3] ?? 0) * 60
    + Number(match[4] ?? 0);
  return total > 0 && Number.isFinite(total) ? total : undefined;
}

function decodeXml(value: string): string {
  return value.replace(/&(amp|quot|lt|gt|apos);/g, (_unused, entity: string) => {
    switch (entity) {
      case "amp": return "&";
      case "quot": return '"';
      case "lt": return "<";
      case "gt": return ">";
      default: return "'";
    }
  });
}

function isIgnoredMpdTrack(mimeType: string, contentType: string): boolean {
  return (
    mimeType.startsWith("text/")
    || mimeType.startsWith("image/")
    || mimeType.includes("ttml")
    || contentType === "text"
    || contentType === "image"
  );
}

function parseMpd(text: string, baseUrl: string | undefined, byteLength: number): ParsedMediaHead {
  const patch: MediaPatch = {};
  const mpdOpen = /<MPD\b([^>]*)>/i.exec(text)?.[1] ?? "";
  const durAttr = /\bmediaPresentationDuration="([^"]+)"/i.exec(mpdOpen)?.[1];
  const duration = durAttr ? parseIsoDuration(durAttr) : undefined;
  if (/\btype="dynamic"/i.test(mpdOpen)) {
    patch.duration = LIVE_DURATION;
    patch.durationRank = 2;
  } else if (duration) {
    patch.duration = duration;
    patch.durationRank = 2;
  }

  let bestW = 0;
  let bestH = 0;
  let bestCodecs = "";
  const variantByUrl = new Map<string, StreamVariant>();
  const partUrlSet = new Set<string>();

  const sets: Array<{ attrs: string; body: string }> = [];
  const setRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let setMatch: RegExpExecArray | null;
  while ((setMatch = setRe.exec(text)) !== null) {
    sets.push({ attrs: setMatch[1], body: setMatch[2] });
  }
  if (sets.length === 0) {
    sets.push({ attrs: "", body: text });
  }

  function addInitUrls(xml: string, resolveBase?: string): void {
    const initRe = /<Initialization\b[^>]*\bsourceURL="([^"]+)"/gi;
    let initMatch: RegExpExecArray | null;
    while ((initMatch = initRe.exec(xml)) !== null) {
      const resolved = toAbsoluteUrl(decodeXml(initMatch[1]), resolveBase);
      if (resolved) { partUrlSet.add(resolved); }
    }
  }

  for (const set of sets) {
    const setMime = /\bmimeType="([^"]+)"/i.exec(set.attrs)?.[1]?.trim().toLowerCase() ?? "";
    const setContentType = /\bcontentType="([^"]+)"/i.exec(set.attrs)?.[1]?.trim().toLowerCase() ?? "";
    const setCodecs = /\bcodecs="([^"]+)"/i.exec(set.attrs)?.[1]?.trim() ?? "";
    const setHeader = set.body.replace(/<Representation\b[^>]*?(?:\/>|>[\s\S]*?<\/Representation>)/gi, "");
    const setBaseHref = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(setHeader)?.[1];
    const setBaseUrl = setBaseHref ? toAbsoluteUrl(decodeXml(setBaseHref), baseUrl) : baseUrl;

    if (isIgnoredMpdTrack(setMime, setContentType)) {
      continue;
    }

    addInitUrls(setHeader, setBaseUrl);

    const repRe = /<Representation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Representation>)/gi;
    let match: RegExpExecArray | null;
    while ((match = repRe.exec(set.body)) !== null) {
      const attrs = match[1];
      const body = match[2] ?? "";
      const mimeType = /\bmimeType="([^"]+)"/i.exec(attrs)?.[1]?.trim().toLowerCase() || setMime;
      const contentType = /\bcontentType="([^"]+)"/i.exec(attrs)?.[1]?.trim().toLowerCase() || setContentType;
      if (isIgnoredMpdTrack(mimeType, contentType)) {
        continue;
      }

      const w = Number(/\bwidth="(\d+)"/i.exec(attrs)?.[1] ?? 0);
      const h = Number(/\bheight="(\d+)"/i.exec(attrs)?.[1] ?? 0);
      const bandwidth = Number(/\bbandwidth="(\d+)"/i.exec(attrs)?.[1] ?? 0);
      const codecs = /\bcodecs="([^"]+)"/i.exec(attrs)?.[1]?.trim() || setCodecs;
      const repBaseHref = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(body)?.[1];
      let repUrl = "";
      if (repBaseHref) {
        repUrl = toAbsoluteUrl(decodeXml(repBaseHref), setBaseUrl);
      } else if (setBaseHref && setBaseUrl && !setBaseUrl.endsWith("/")) {
        repUrl = setBaseUrl;
      }

      addInitUrls(body, repUrl || setBaseUrl);

      const short = w > 0 && h > 0 ? Math.min(w, h) : 0;
      const bestShort = bestW > 0 && bestH > 0 ? Math.min(bestW, bestH) : 0;
      if (short > bestShort || (short === bestShort && w * h > bestW * bestH)) {
        bestW = w;
        bestH = h;
        bestCodecs = codecs || bestCodecs;
      }

      if (repUrl && !variantByUrl.has(repUrl)) {
        const role: StreamVariant["role"] = w > 0 || mimeType.startsWith("video/") || contentType === "video" ? "video" : "audio";
        const entry: StreamVariant = { url: repUrl, role };
        if (w > 0 && h > 0) { entry.videoWidth = w; entry.videoHeight = h; }
        if (bandwidth > 0) { entry.bandwidth = bandwidth; }
        if (mimeType || codecs) {
          const base = mimeType || (role === "video" ? "video/mp4" : "audio/mp4");
          entry.mime = codecs ? `${base}; codecs="${codecs}"` : base;
        }
        variantByUrl.set(repUrl, entry);
      }
    }
  }

  const variants = [...variantByUrl.values()].sort(compareVariants);
  if (bestW > 0 && bestH > 0) {
    patch.width = bestW;
    patch.height = bestH;
  }
  if (bestW > 0 || VIDEO_CODEC_RE.test(bestCodecs) || variants.some((v) => v.role === "video")) {
    patch.hasVideo = true;
  }
  if (AUDIO_CODEC_RE.test(bestCodecs) || variants.some((v) => v.role === "audio")) {
    patch.hasAudio = true;
  }
  if (bestCodecs || patch.hasVideo) {
    patch.mime = "application/dash+xml";
    if (bestCodecs) {
      const codec = toCodecLabel(bestCodecs.split(","));
      if (codec) { patch.codec = codec; }
    }
  }
  if (variants.length > 0) {
    patch.variants = variants;
  }
  if (partUrlSet.size > 0) {
    patch.partUrls = [...partUrlSet];
  }

  return {
    done: /<\/MPD>/i.test(text) || byteLength >= SMALL_HEAD_LIMIT,
    patch: Object.keys(patch).length > 0 ? patch : undefined,
  };
}

export function parseMediaBytes(bytes: Uint8Array, baseUrl?: string): ParsedMediaHead {
  if (bytes.length < 8) {
    return { done: false };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (isMp4Start(view)) {
    return parseMp4(bytes, view);
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return parseWebm(bytes, view);
  }

  let start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (start < bytes.length && (bytes[start] === 0x20 || bytes[start] === 0x09 || bytes[start] === 0x0a || bytes[start] === 0x0d)) {
    start += 1;
  }
  if (bytes.length - start < 7) {
    return { done: false };
  }
  const firstByte = bytes[start];
  if (firstByte === 0x23) {
    const text = new TextDecoder().decode(bytes.subarray(start));
    if (text.startsWith("#EXTM3U")) {
      return parseM3u8(text, baseUrl, bytes.length);
    }
  } else if (firstByte === 0x3c) {
    const text = new TextDecoder().decode(bytes.subarray(start));
    if (/^(?:<\?xml[\s\S]{0,200}?)?<MPD\b/i.test(text)) {
      return parseMpd(text, baseUrl, bytes.length);
    }
    if (/^<\?xml\b/i.test(text) && text.length < 256) {
      return { done: false };
    }
  }

  return { done: true, unsupported: true };
}

function finalizeHeadPatch(
  patch: MediaPatch | undefined,
  mp4: { hasMoov: boolean; hasMdat: boolean } | undefined,
  status: number | undefined,
  isFullSmallBody: boolean,
): MediaPatch | undefined {
  if (patch && status !== 206 && isFullSmallBody && mp4?.hasMoov && !mp4.hasMdat) {
    return { ...patch, isStreamPart: true };
  }
  return patch;
}

export async function readMediaHead(
  source: Response | ReadableStream<Uint8Array>,
  options: {
    url?: string;
    status?: number;
    contentLength?: number;
    onMp4Bytes?: (bytes: Uint8Array, hasMoov: boolean) => void;
  } = {},
): Promise<MediaPatch | undefined> {
  if (!(source instanceof ReadableStream) && !source.body) {
    const raw = new Uint8Array(await source.arrayBuffer());
    const bytes = raw.subarray(0, MP4_HEAD_LIMIT);
    const parsed = parseMediaBytes(bytes, options.url);
    if (parsed.mp4?.hasMdat) {
      options.onMp4Bytes?.(bytes, parsed.mp4.hasMoov);
    }
    return finalizeHeadPatch(parsed.patch, parsed.mp4, options.status, raw.length <= MP4_HEAD_LIMIT);
  }

  const stream = source instanceof ReadableStream ? source : source.body!;
  const reader = stream.getReader();
  let buffer = new Uint8Array(0);
  let offset = 0;
  let limit = SMALL_HEAD_LIMIT;
  let reachedEof = false;
  let lastPatch: MediaPatch | undefined;
  let lastMp4: { hasMoov: boolean; hasMdat: boolean } | undefined;

  try {
    while (offset < limit) {
      const { done, value } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      if (!value || value.length === 0) {
        continue;
      }

      if (offset < 8 && offset + value.length >= 8) {
        const probe = new Uint8Array(Math.min(16, offset + value.length));
        if (offset > 0) {
          probe.set(buffer.subarray(0, offset), 0);
        }
        probe.set(value.subarray(0, probe.length - offset), offset);
        if (isMp4Start(new DataView(probe.buffer))) {
          limit = MP4_HEAD_LIMIT;
        }
      }

      const copyLen = Math.min(value.length, limit - offset);
      if (offset + copyLen > buffer.length) {
        const target = buffer.length === 0 && options.contentLength
          ? Math.min(limit, Math.max(options.contentLength, copyLen))
          : limit;
        const next = new Uint8Array(target);
        if (offset > 0) {
          next.set(buffer.subarray(0, offset), 0);
        }
        buffer = next;
      }
      buffer.set(value.subarray(0, copyLen), offset);
      offset += copyLen;

      const slice = buffer.subarray(0, offset);
      const parsed = parseMediaBytes(slice, options.url);
      if (parsed.unsupported) {
        return undefined;
      }
      if (parsed.patch) {
        lastPatch = parsed.patch;
      }
      lastMp4 = parsed.mp4;
      if (parsed.mp4?.hasMdat) {
        options.onMp4Bytes?.(slice, parsed.mp4.hasMoov);
      }
      if (parsed.done) {
        break;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }

  const isFullSmallBody = reachedEof
    || Boolean(options.contentLength && options.contentLength <= MP4_HEAD_LIMIT && offset >= options.contentLength);
  return finalizeHeadPatch(lastPatch, lastMp4, options.status, isFullSmallBody);
}

export function isInitSegment(bytes: Uint8Array): boolean {
  if (bytes.length < 8) { return false; }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return readBoxes(view, 0, view.byteLength).some((box) => box.type === MOOV);
}

export function parseMdatTail(bytes: Uint8Array, length: number): Uint8Array | undefined {
  if (bytes.length < 8) { return undefined; }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mdat = readBoxes(view, 0, view.byteLength).find((box) => box.type === MDAT);
  if (!mdat) { return undefined; }
  const end = Math.min(mdat.end, bytes.length, MP4_HEAD_LIMIT);
  const minSpan = end < mdat.end ? Math.max(length, MIN_TRUNCATED_MDAT_BYTES) : length;
  if (end - mdat.start < minSpan) { return undefined; }
  return bytes.subarray(end - length, end);
}
