import type {MediaMetaPatch, StreamVariant} from "../../shared/types";

export const MP4_HEAD_LIMIT = 256 * 1024;
const SMALL_HEAD_LIMIT = 64 * 1024;
const MIN_TRUNCATED_MDAT_BYTES = 4096;

export type MediaHeadMeta = MediaMetaPatch & {
  isMaster?: boolean;
  partUrls?: string[];
};

type MediaHeadProbe = {
  status: "need_more" | "done" | "unsupported";
  limitBytes?: number;
  mp4?: { hasMoov: boolean; hasMdat: boolean };
  meta?: MediaHeadMeta;
};

// MP4 box FourCCs as big-endian uint32.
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

type Box = { type: number; start: number; end: number; openEnded?: boolean };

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

function fourcc(value: number): string {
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

function parseMoov(view: DataView, moov: Box, isMoovComplete: boolean): MediaHeadMeta | undefined {
  const limit = Math.min(moov.end, view.byteLength);
  const children = readBoxes(view, moov.start, limit);

  let duration: number | undefined;
  const mvhd = children.find((b) => b.type === MVHD);
  if (mvhd && mvhd.start + 24 <= limit) {
    const isV1 = view.getUint8(mvhd.start) === 1;
    if (!isV1 || mvhd.start + 32 <= limit) {
      const timescale = view.getUint32(mvhd.start + (isV1 ? 20 : 12));
      let rawDuration = 0;
      if (isV1) {
        const hi = view.getUint32(mvhd.start + 24);
        const lo = view.getUint32(mvhd.start + 28);
        if (hi !== 0xffffffff || lo !== 0xffffffff) {
          rawDuration = hi * 0x100000000 + lo;
        }
      } else {
        const d32 = view.getUint32(mvhd.start + 16);
        if (d32 !== 0xffffffff) { rawDuration = d32; }
      }
      if (rawDuration === 0) {
        const mvex = children.find((b) => b.type === MVEX);
        const mehd = mvex && readBoxes(view, mvex.start, Math.min(mvex.end, limit)).find((b) => b.type === MEHD);
        if (mehd && mehd.start + 8 <= limit) {
          const mehdV1 = view.getUint8(mehd.start) === 1;
          if (!mehdV1 || mehd.start + 12 <= limit) {
            if (mehdV1) {
              const hi = view.getUint32(mehd.start + 4);
              const lo = view.getUint32(mehd.start + 8);
              if (hi !== 0xffffffff || lo !== 0xffffffff) {
                rawDuration = hi * 0x100000000 + lo;
              }
            } else {
              const d32 = view.getUint32(mehd.start + 4);
              if (d32 !== 0xffffffff) { rawDuration = d32; }
            }
          }
        }
      }
      if (timescale > 0 && rawDuration > 0) {
        duration = rawDuration / timescale;
      }
    }
  }

  let videoWidth = 0;
  let videoHeight = 0;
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
        // 90° / 270° rotation swaps display width and height.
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
      if (trackWidth > 0 && trackHeight > 0 && trackWidth * trackHeight > videoWidth * videoHeight) {
        videoWidth = trackWidth;
        videoHeight = trackHeight;
      }
    } else if (handler === SOUN) {
      hasAudio = true;
    }

    const minf = mdiaKids.find((b) => b.type === MINF);
    const stbl = minf && readBoxes(view, minf.start, Math.min(minf.end, mdiaEnd)).find((b) => b.type === STBL);
    const stsd = stbl && readBoxes(view, stbl.start, Math.min(stbl.end, mdiaEnd)).find((b) => b.type === STSD);
    if (stsd && stsd.start + 16 <= mdiaEnd) {
      const entryType = view.getUint32(stsd.start + 12);
      const codec = fourcc(entryType).trim().toLowerCase();
      if (/^[a-z0-9-]{3,4}$/.test(codec) && !codecs.includes(codec)) {
        codecs.push(codec);
      }
      if (handler === VIDE && videoWidth === 0 && stsd.start + 44 <= mdiaEnd) {
        const codedW = view.getUint16(stsd.start + 40);
        const codedH = view.getUint16(stsd.start + 42);
        if (codedW > 0 && codedH > 0) {
          videoWidth = codedW;
          videoHeight = codedH;
        }
      }
    }
  }

  const meta: MediaHeadMeta = {};
  if (duration && Number.isFinite(duration)) { meta.duration = duration; }
  if (videoWidth > 0 && videoHeight > 0) {
    meta.videoWidth = videoWidth;
    meta.videoHeight = videoHeight;
  }
  if (hasVideo || (isMoovComplete && hasAudio)) {
    const base = hasVideo ? "video/mp4" : "audio/mp4";
    meta.mime = isMoovComplete && codecs.length > 0 ? `${base}; codecs="${codecs.join(",")}"` : base;
  }
  if (hasVideo && hasAudio) {
    meta.trackComposition = "muxed";
  } else if (isMoovComplete && hasVideo) {
    meta.trackComposition = "video_only";
  } else if (isMoovComplete && hasAudio) {
    meta.trackComposition = "audio_only";
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

function probeMp4(bytes: Uint8Array, view: DataView): MediaHeadProbe {
  const boxes = readBoxes(view, 0, view.byteLength);
  const moov = boxes.find((b) => b.type === MOOV);
  const mdat = boxes.find((b) => b.type === MDAT && b.end > b.start);
  const hasMoov = Boolean(moov);
  const hasMdat = Boolean(mdat);
  const isMoovComplete = Boolean(moov && !moov.openEnded && moov.end <= bytes.length);
  const meta = moov ? parseMoov(view, moov, isMoovComplete) : undefined;
  const hasSampleSpan = Boolean(mdat && Math.min(mdat.end, bytes.length) - mdat.start >= MIN_TRUNCATED_MDAT_BYTES);
  const done = (isMoovComplete && hasSampleSpan) || bytes.length >= MP4_HEAD_LIMIT;

  return {
    status: done ? "done" : "need_more",
    limitBytes: MP4_HEAD_LIMIT,
    mp4: { hasMoov, hasMdat },
    meta,
  };
}

// --- WebM / Matroska EBML ---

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

function webmCodecToken(codecId: string): string {
  switch (codecId) {
    case "V_VP9": return "vp09";
    case "V_VP8": return "vp08";
    case "V_AV1": return "av01";
    case "V_MPEG4/ISO/AVC": return "avc1";
    case "V_MPEGH/ISO/HEVC": return "hev1";
    case "A_OPUS": return "opus";
    case "A_VORBIS": return "vorbis";
    case "A_AAC": return "mp4a";
    default: return "";
  }
}

function probeWebm(bytes: Uint8Array, view: DataView): MediaHeadProbe {
  const decoder = new TextDecoder();
  let timestampScale = 1_000_000;
  let rawDuration = 0;
  let videoWidth = 0;
  let videoHeight = 0;
  let hasVideo = false;
  let hasAudio = false;
  const codecs: string[] = [];
  let sawInfo = false;
  let isTracksComplete = false;

  const walk = (from: number, to: number, depth: number) => {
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
        const trackType = bytes[pos];
        if (trackType === 1) { hasVideo = true; }
        else if (trackType === 2) { hasAudio = true; }
      } else if (id.value === 0x86 && end > pos) {
        const token = webmCodecToken(decoder.decode(bytes.subarray(pos, end)));
        if (token && !codecs.includes(token)) { codecs.push(token); }
      } else if (id.value === 0xb0 && end - pos <= 4) {
        videoWidth = Math.max(videoWidth, readUint(bytes, pos, end - pos));
      } else if (id.value === 0xba && end - pos <= 4) {
        videoHeight = Math.max(videoHeight, readUint(bytes, pos, end - pos));
      }
      pos = end;
    }
  };

  walk(0, bytes.length, 0);

  const meta: MediaHeadMeta = {};
  const duration = rawDuration > 0 ? (rawDuration * timestampScale) / 1e9 : 0;
  if (duration > 0 && Number.isFinite(duration)) { meta.duration = duration; }
  if (videoWidth > 0 && videoHeight > 0) {
    meta.videoWidth = videoWidth;
    meta.videoHeight = videoHeight;
  }
  if (hasVideo || (isTracksComplete && hasAudio)) {
    const base = hasVideo ? "video/webm" : "audio/webm";
    meta.mime = isTracksComplete && codecs.length > 0 ? `${base}; codecs="${codecs.join(",")}"` : base;
  }
  if (hasVideo && hasAudio) {
    meta.trackComposition = "muxed";
  } else if (isTracksComplete && hasVideo) {
    meta.trackComposition = "video_only";
  } else if (isTracksComplete && hasAudio) {
    meta.trackComposition = "audio_only";
  }

  const done = (sawInfo && isTracksComplete) || bytes.length >= SMALL_HEAD_LIMIT;
  return {
    status: done ? "done" : "need_more",
    limitBytes: SMALL_HEAD_LIMIT,
    meta: Object.keys(meta).length > 0 ? meta : undefined,
  };
}

// --- HLS (.m3u8) & DASH (.mpd) ---

function resolveUrl(href: string, baseUrl?: string): string {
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

function probeM3u8(text: string, baseUrl?: string, byteLength = 0): MediaHeadProbe {
  const lines = text.split(/\r?\n/);
  const isMaster = text.includes("#EXT-X-STREAM-INF");
  const meta: MediaHeadMeta = { isMaster };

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
        const variantUrl = resolveUrl(uriMatch[1], baseUrl);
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
        variantUrl = resolveUrl(next, baseUrl);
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
        const isAudioOnly = w === 0 && h === 0
          && /\b(?:mp4a|opus|ac-3|ec-3|flac|vorbis|mp3)\b/i.test(codecs)
          && !/\b(?:avc1|avc3|hvc1|hev1|vp08|vp09|av01)\b/i.test(codecs);
        const entry: StreamVariant = { url: variantUrl, role: isAudioOnly ? "audio" : "video" };
        if (w > 0 && h > 0) { entry.videoWidth = w; entry.videoHeight = h; }
        if (bandwidth > 0) { entry.bandwidth = bandwidth; }
        if (codecs) { entry.mime = `application/vnd.apple.mpegurl; codecs="${codecs}"`; }
        variantByUrl.set(variantUrl, entry);
      }
    }

    if (bestW > 0 && bestH > 0) {
      meta.videoWidth = bestW;
      meta.videoHeight = bestH;
    }
    if (bestCodecs) {
      meta.mime = `application/vnd.apple.mpegurl; codecs="${bestCodecs}"`;
    }
    if (variantByUrl.size > 0) {
      meta.variants = [...variantByUrl.values()].sort(compareVariants);
    }
    return {
      status: byteLength >= SMALL_HEAD_LIMIT ? "done" : "need_more",
      limitBytes: SMALL_HEAD_LIMIT,
      meta,
    };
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
        const resolved = resolveUrl(uriMatch[1], baseUrl);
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
      const resolved = resolveUrl(line, baseUrl);
      if (resolved) { partUrlSet.add(resolved); }
      expectSegmentUri = false;
    }
  }
  const hasEndlist = text.includes("#EXT-X-ENDLIST");
  const isVodDeclared = /#EXT-X-PLAYLIST-TYPE:\s*VOD\b/i.test(text);
  const isTruncated = byteLength >= SMALL_HEAD_LIMIT;
  if (extinfCount > 0) {
    if (hasEndlist) {
      meta.duration = totalDuration;
    } else if (!isVodDeclared && !isTruncated) {
      meta.isLive = true;
    }
  }
  if (partUrlSet.size > 0) {
    meta.partUrls = [...partUrlSet];
  }

  return {
    status: hasEndlist || byteLength >= SMALL_HEAD_LIMIT ? "done" : "need_more",
    limitBytes: SMALL_HEAD_LIMIT,
    meta,
  };
}

function parseIsoDuration(value: string): number | undefined {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([0-9.]+)S)?)?$/i.exec(value.trim());
  if (!match) { return undefined; }
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
  return total > 0 && Number.isFinite(total) ? total : undefined;
}

function probeMpd(text: string, baseUrl?: string, byteLength = 0): MediaHeadProbe {
  const decodeXml = (value: string) => value.replace(/&(amp|quot|lt|gt|apos);/g, (_, entity: string) => (
    entity === "amp" ? "&" : entity === "quot" ? '"' : entity === "lt" ? "<" : entity === "gt" ? ">" : "'"
  ));
  const meta: MediaHeadMeta = {};
  const mpdOpen = /<MPD\b([^>]*)>/i.exec(text)?.[1] ?? "";
  const durAttr = /\bmediaPresentationDuration="([^"]+)"/i.exec(mpdOpen)?.[1];
  const duration = durAttr ? parseIsoDuration(durAttr) : undefined;
  if (duration) { meta.duration = duration; }
  if (/\btype="dynamic"/i.test(mpdOpen)) { meta.isLive = true; }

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

  const collectInitUrls = (xml: string, resolveBase?: string) => {
    const initRe = /<Initialization\b[^>]*\bsourceURL="([^"]+)"/gi;
    let initMatch: RegExpExecArray | null;
    while ((initMatch = initRe.exec(xml)) !== null) {
      const resolved = resolveUrl(decodeXml(initMatch[1]), resolveBase);
      if (resolved) { partUrlSet.add(resolved); }
    }
  };

  for (const set of sets) {
    const setMime = /\bmimeType="([^"]+)"/i.exec(set.attrs)?.[1]?.trim().toLowerCase() ?? "";
    const setContentType = /\bcontentType="([^"]+)"/i.exec(set.attrs)?.[1]?.trim().toLowerCase() ?? "";
    const setCodecs = /\bcodecs="([^"]+)"/i.exec(set.attrs)?.[1]?.trim() ?? "";
    const setHeader = set.body.replace(/<Representation\b[^>]*?(?:\/>|>[\s\S]*?<\/Representation>)/gi, "");
    const setBaseHref = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(setHeader)?.[1];
    const setBaseUrl = setBaseHref ? resolveUrl(decodeXml(setBaseHref), baseUrl) : baseUrl;

    if (
      setMime.startsWith("text/") || setMime.startsWith("image/") || setMime.includes("ttml")
      || setContentType === "text" || setContentType === "image"
    ) {
      continue;
    }

    collectInitUrls(setHeader, setBaseUrl);

    const repRe = /<Representation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Representation>)/gi;
    let match: RegExpExecArray | null;
    while ((match = repRe.exec(set.body)) !== null) {
      const attrs = match[1];
      const body = match[2] ?? "";
      const mimeType = (/\bmimeType="([^"]+)"/i.exec(attrs)?.[1]?.trim().toLowerCase() || setMime);
      const contentType = (/\bcontentType="([^"]+)"/i.exec(attrs)?.[1]?.trim().toLowerCase() || setContentType);
      if (
        mimeType.startsWith("text/") || mimeType.startsWith("image/") || mimeType.includes("ttml")
        || contentType === "text" || contentType === "image"
      ) {
        continue;
      }

      const w = Number(/\bwidth="(\d+)"/i.exec(attrs)?.[1] ?? 0);
      const h = Number(/\bheight="(\d+)"/i.exec(attrs)?.[1] ?? 0);
      const bandwidth = Number(/\bbandwidth="(\d+)"/i.exec(attrs)?.[1] ?? 0);
      const codecs = /\bcodecs="([^"]+)"/i.exec(attrs)?.[1]?.trim() || setCodecs;
      const repBaseHref = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(body)?.[1];
      const repUrl = repBaseHref
        ? resolveUrl(decodeXml(repBaseHref), setBaseUrl)
        : (setBaseHref && setBaseUrl && !setBaseUrl.endsWith("/") ? setBaseUrl : "");

      collectInitUrls(body, repUrl || setBaseUrl);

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

  if (bestW > 0 && bestH > 0) {
    meta.videoWidth = bestW;
    meta.videoHeight = bestH;
  }
  if (bestCodecs) {
    meta.mime = `application/dash+xml; codecs="${bestCodecs}"`;
  }
  if (variantByUrl.size > 0) {
    meta.variants = [...variantByUrl.values()].sort(compareVariants);
  }
  if (partUrlSet.size > 0) {
    meta.partUrls = [...partUrlSet];
  }

  return {
    status: /<\/MPD>/i.test(text) || byteLength >= SMALL_HEAD_LIMIT ? "done" : "need_more",
    limitBytes: SMALL_HEAD_LIMIT,
    meta: Object.keys(meta).length > 0 ? meta : undefined,
  };
}

export function parseMediaHead(bytes: Uint8Array, baseUrl?: string): MediaHeadProbe {
  if (bytes.length < 8) {
    return { status: "need_more", limitBytes: SMALL_HEAD_LIMIT };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (isMp4Start(view)) {
    return probeMp4(bytes, view);
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return probeWebm(bytes, view);
  }

  // Strip optional UTF-8 BOM and leading ASCII whitespace before sniffing text manifests.
  let start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (start < bytes.length && (bytes[start] === 0x20 || bytes[start] === 0x09 || bytes[start] === 0x0a || bytes[start] === 0x0d)) {
    start += 1;
  }
  const firstByte = bytes[start];
  if (firstByte === 0x23) {
    const text = new TextDecoder().decode(bytes.subarray(start));
    if (text.startsWith("#EXTM3U")) {
      return probeM3u8(text, baseUrl, bytes.length);
    }
  } else if (firstByte === 0x3c) {
    const text = new TextDecoder().decode(bytes.subarray(start));
    if (/^(?:<\?xml[\s\S]{0,200}?)?<MPD\b/i.test(text)) {
      return probeMpd(text, baseUrl, bytes.length);
    }
  }

  return { status: "unsupported" };
}

export function isInitSegment(bytes: Uint8Array): boolean {
  if (bytes.length < 8) { return false; }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return readBoxes(view, 0, view.byteLength).some((box) => box.type === MOOV);
}

// Tail of a media segment's samples: entropy-coded bytes, unlike the head's encoder SEI that repeats across videos.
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
