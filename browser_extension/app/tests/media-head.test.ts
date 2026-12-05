import assert from "node:assert/strict";
import test from "node:test";

import {isInitSegment, MP4_HEAD_LIMIT, parseMdatTail, parseMediaBytes, parseMediaMime, readMediaHead} from "../src/shared/media-head";
import {LIVE_DURATION} from "../src/shared/types";

function toUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function buildBox(type: string, ...parts: Uint8Array[]): Uint8Array {
  const payload = concatBytes(...parts);
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i += 1) { out[4 + i] = type.charCodeAt(i); }
  out.set(payload, 8);
  return out;
}

function buildMvhdV0(timescale: number, duration: number): Uint8Array {
  const buf = new Uint8Array(24);
  const view = new DataView(buf.buffer);
  view.setUint32(12, timescale);
  view.setUint32(16, duration);
  return buildBox("mvhd", buf);
}

function buildMvhdV1(timescale: number, durationHi: number, durationLo: number): Uint8Array {
  const buf = new Uint8Array(32);
  const view = new DataView(buf.buffer);
  view.setUint8(0, 1);
  view.setUint32(20, timescale);
  view.setUint32(24, durationHi);
  view.setUint32(28, durationLo);
  return buildBox("mvhd", buf);
}

function buildTkhdV0(width: number, height: number, isRotated90 = false): Uint8Array {
  const buf = new Uint8Array(84);
  const view = new DataView(buf.buffer);
  if (isRotated90) {
    view.setInt32(44, 0x00010000);
    view.setInt32(52, -0x00010000);
  } else {
    view.setInt32(40, 0x00010000);
    view.setInt32(56, 0x00010000);
  }
  view.setUint32(76, width << 16);
  view.setUint32(80, height << 16);
  return buildBox("tkhd", buf);
}

function buildHdlr(handler: string): Uint8Array {
  const buf = new Uint8Array(16);
  for (let i = 0; i < 4; i += 1) { buf[8 + i] = handler.charCodeAt(i); }
  return buildBox("hdlr", buf);
}

function buildStsd(codec: string): Uint8Array {
  const buf = new Uint8Array(20);
  const view = new DataView(buf.buffer);
  view.setUint32(4, 1);
  view.setUint32(8, 12);
  for (let i = 0; i < 4; i += 1) { buf[12 + i] = codec.charCodeAt(i); }
  return buildBox("stsd", buf);
}

function buildTrak(handler: string, codec: string, width = 0, height = 0, isRotated90 = false): Uint8Array {
  return buildBox("trak", buildTkhdV0(width, height, isRotated90), buildBox("mdia", buildHdlr(handler), buildBox("minf", buildBox("stbl", buildStsd(codec)))));
}

function buildEbml(idBytes: number[], ...parts: Uint8Array[]): Uint8Array {
  const payload = concatBytes(...parts);
  assert.ok(payload.length < 127);
  return concatBytes(new Uint8Array([...idBytes, 0x80 | payload.length]), payload);
}

function buildWebmTrack(trackType: number, codecId: string, ...extra: Uint8Array[]): Uint8Array {
  return buildEbml([0xae], buildEbml([0x83], new Uint8Array([trackType])), buildEbml([0x86], toUtf8(codecId)), ...extra);
}

const FTYP = buildBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));
const WEBM_HEADER = buildEbml([0x1a, 0x45, 0xdf, 0xa3], new Uint8Array([0x42, 0x86, 0x81, 0x01]));
const WEBM_DURATION = new Uint8Array(8);
new DataView(WEBM_DURATION.buffer).setFloat64(0, 12_500);
const WEBM_INFO = buildEbml([0x15, 0x49, 0xa9, 0x66], buildEbml([0x2a, 0xd7, 0xb1], new Uint8Array([0x0f, 0x42, 0x40])), buildEbml([0x44, 0x89], WEBM_DURATION));

function buildWebmSegment(...tracks: Uint8Array[]): Uint8Array {
  return concatBytes(WEBM_HEADER, buildEbml([0x18, 0x53, 0x80, 0x67], WEBM_INFO, buildEbml([0x16, 0x54, 0xae, 0x6b], ...tracks)));
}

test("parse_media_mime_normalizes_audio_under_video_container_and_maps_codec_labels", () => {
  assert.deepEqual(parseMediaMime('video/mp4; codecs="mp4a.40.2"'), { mime: "audio/mp4", hasVideo: false, hasAudio: true, codec: "AAC" });
  assert.deepEqual(parseMediaMime('video/mp4; codecs="avc1.640028, mp4a.40.2"'), { mime: "video/mp4", hasVideo: true, hasAudio: true, codec: "AVC" });
  assert.deepEqual(parseMediaMime('video/mp4; codecs="dvh1.05.06,mp4a.40.2"'), { mime: "video/mp4", hasVideo: true, hasAudio: true, codec: "DV" });
  assert.equal(parseMediaMime('video/mp4; codecs="hev1.1.6.L120.90"').codec, "HEVC");
  assert.equal(parseMediaMime('video/mp4; codecs="av01.0.08M.08"').codec, "AV1");
  assert.equal(parseMediaMime('video/mp4; codecs="dvhe.08.06"').codec, "DV");
  assert.equal(parseMediaMime('video/mp4; codecs="dva1.05.06"').codec, "DV");
  assert.equal(parseMediaMime('video/mp4; codecs="dvav.05.06"').codec, "DV");
  assert.equal(parseMediaMime('audio/mp4; codecs="mp4a.40.2"').codec, "AAC");
  assert.equal(parseMediaMime('audio/webm; codecs="opus"').codec, "Opus");
  assert.equal(parseMediaMime('video/mp4; codecs="avc1"').hasAudio, false);
});

test("parse_mp4_head_extracts_duration_rotated_dimensions_and_codec", () => {
  const videoTrak = buildTrak("vide", "hev1", 1920, 1080, true);
  const file = concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 107_000), videoTrak), buildBox("mdat", new Uint8Array(4096).fill(0x5a)));

  const probe = parseMediaBytes(file);
  assert.equal(probe.done, true);
  assert.deepEqual(probe.patch, {
    duration: 107, durationRank: 2, width: 1080, height: 1920, mime: "video/mp4", codec: "HEVC", hasVideo: true, hasAudio: false,
  });
});

test("parse_mp4_head_matches_init_segment_and_reads_mdat_sample_tail", () => {
  const file = concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 10_000)), buildBox("mdat", new Uint8Array(512).fill(0x5a)));
  assert.equal(isInitSegment(file), true);
  assert.equal(parseMdatTail(file, 32)?.length, 32);
});

test("parse_mp4_head_identifies_init_only_audio_and_video_stream_parts", () => {
  const audioProbe = parseMediaBytes(concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 62_500), buildTrak("soun", "mp4a"))));
  assert.equal(audioProbe.done, false);
  assert.deepEqual(audioProbe.mp4, { hasMoov: true, hasMdat: false });
  assert.deepEqual(audioProbe.patch, { duration: 62.5, durationRank: 2, mime: "audio/mp4", codec: "AAC", hasVideo: false, hasAudio: true });

  const videoProbe = parseMediaBytes(concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 30_000), buildTrak("vide", "avc1", 1280, 720))));
  assert.equal(videoProbe.done, false);
  assert.deepEqual(videoProbe.mp4, { hasMoov: true, hasMdat: false });
  assert.deepEqual(videoProbe.patch, {
    duration: 30, durationRank: 2, width: 1280, height: 720, mime: "video/mp4", codec: "AVC", hasVideo: true, hasAudio: false,
  });
});

test("parse_mp4_head_ignores_64bit_unknown_duration_sentinel", () => {
  const videoTrak = buildTrak("vide", "avc1", 1280, 720);
  const unknownProbe = parseMediaBytes(concatBytes(FTYP, buildBox("moov", buildMvhdV1(1000, 0xffffffff, 0xffffffff), videoTrak)));
  assert.equal(unknownProbe.patch?.duration, undefined);
  assert.equal(unknownProbe.patch?.width, 1280);

  const knownProbe = parseMediaBytes(concatBytes(FTYP, buildBox("moov", buildMvhdV1(1000, 0, 90_000), videoTrak)));
  assert.equal(knownProbe.patch?.duration, 90);
});

test("parse_webm_head_extracts_duration_dimensions_and_codec", () => {
  const videoEl = buildEbml([0xe0], buildEbml([0xb0], new Uint8Array([0x05, 0x00])), buildEbml([0xba], new Uint8Array([0x02, 0xd0])));
  const probe = parseMediaBytes(buildWebmSegment(buildWebmTrack(1, "V_VP9", videoEl)));

  assert.equal(probe.done, true);
  assert.deepEqual(probe.patch, {
    duration: 12.5, durationRank: 2, width: 1280, height: 720, mime: "video/webm", codec: "VP9", hasVideo: true, hasAudio: false,
  });
});

test("parse_hls_master_manifest_sorts_video_and_audio_variants", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="audio/en.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="ja",URI="audio/ja.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="CC",URI="subs/cc.m3u8"',
    '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=600000,BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
    "360p/index.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1080x1920,CODECS="avc1.640028,mp4a.40.2"',
    "1080p-low/index.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
    "1080p-high/index.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
    "360p/index.m3u8",
  ].join("\n");

  const probe = parseMediaBytes(toUtf8(master), "https://cdn.example.com/hls/master.m3u8");
  assert.equal(probe.patch?.isMaster, true);
  assert.equal(probe.patch?.width, 1080);
  assert.equal(probe.patch?.height, 1920);
  assert.equal(probe.patch?.codec, "AVC");
  assert.deepEqual(probe.patch?.variants, [
    { url: "https://cdn.example.com/hls/1080p-high/index.m3u8", role: "video", videoWidth: 1920, videoHeight: 1080, bandwidth: 4500000, mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028,mp4a.40.2"' },
    { url: "https://cdn.example.com/hls/1080p-low/index.m3u8", role: "video", videoWidth: 1080, videoHeight: 1920, bandwidth: 2800000, mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028,mp4a.40.2"' },
    { url: "https://cdn.example.com/hls/360p/index.m3u8", role: "video", videoWidth: 640, videoHeight: 360, bandwidth: 800000, mime: 'application/vnd.apple.mpegurl; codecs="avc1.4d401e,mp4a.40.2"' },
    { url: "https://cdn.example.com/hls/audio/en.m3u8", role: "audio", label: "English" },
    { url: "https://cdn.example.com/hls/audio/ja.m3u8", role: "audio", label: "ja" },
  ]);
});

test("parse_hls_master_manifest_handles_audio_only_stream_inf_and_missing_uri", () => {
  const master = [
    "#EXTM3U",
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,CODECS="avc1.64001f"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Original",URI="audio/orig.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"',
    "audio/aac.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
    "video/1080p.m3u8",
  ].join("\n");

  const probe = parseMediaBytes(toUtf8(master), "https://cdn.example.com/hls/master.m3u8");
  assert.deepEqual(probe.patch?.variants, [
    { url: "https://cdn.example.com/hls/video/1080p.m3u8", role: "video", videoWidth: 1920, videoHeight: 1080, bandwidth: 2500000, mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028,mp4a.40.2"' },
    { url: "https://cdn.example.com/hls/audio/aac.m3u8", role: "audio", bandwidth: 128000, mime: 'application/vnd.apple.mpegurl; codecs="mp4a.40.2"' },
    { url: "https://cdn.example.com/hls/audio/orig.m3u8", role: "audio", label: "Original" },
  ]);
});

test("parse_hls_vod_manifest_extracts_duration_and_stream_part_urls", () => {
  const vod = [
    "#EXTM3U", '#EXT-X-MAP:URI="init.mp4"', "#EXTINF:6.0,", "seg1.m4s",
    "#EXTINF:4.5,", "#EXT-X-BYTERANGE:1024@0", "seg2.m4s", "#EXTINF:2.0,", "seg1.m4s", "#EXT-X-ENDLIST",
  ].join("\n");

  const probe = parseMediaBytes(toUtf8(vod), "https://cdn.example.com/hls/1080p/index.m3u8");
  assert.equal(probe.done, true);
  assert.equal(probe.patch?.isMaster, false);
  assert.equal(probe.patch?.duration, 12.5);
  assert.equal(probe.patch?.durationRank, 2);
  assert.deepEqual(probe.patch?.partUrls, [
    "https://cdn.example.com/hls/1080p/init.mp4", "https://cdn.example.com/hls/1080p/seg1.m4s", "https://cdn.example.com/hls/1080p/seg2.m4s",
  ]);
});

test("parse_hls_manifest_distinguishes_live_from_declared_or_truncated_vod", () => {
  const liveProbe = parseMediaBytes(toUtf8("#EXTM3U\n#EXTINF:4.0,\nseg1.ts\n#EXTINF:4.0,\nseg2.ts\n"), "https://cdn.example.com/live/index.m3u8");
  assert.equal(liveProbe.patch?.duration, LIVE_DURATION);
  assert.equal(liveProbe.patch?.durationRank, 2);

  const declaredVod = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6.0,\nseg1.m4s\n";
  assert.equal(parseMediaBytes(toUtf8(declaredVod), "https://cdn.example.com/vod/index.m3u8").patch?.duration, undefined);

  const longVodLines = ["#EXTM3U"];
  for (let i = 0; i < 1200; i += 1) {
    longVodLines.push("#EXTINF:3.0,", `https://cdn.example.com/amplify_video/long_segment_path_${String(i).padStart(4, "0")}.m4s`);
  }
  const truncatedProbe = parseMediaBytes(toUtf8(longVodLines.join("\n")).subarray(0, 64 * 1024), "https://cdn.example.com/vod/index.m3u8");
  assert.equal(truncatedProbe.done, true);
  assert.equal(truncatedProbe.patch?.duration, undefined);
});

test("parse_dash_manifest_extracts_variants_duration_and_init_stream_parts", () => {
  const mpd = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT1M47.5S" type="static">
  <Period>
    <AdaptationSet>
      <Representation width="1280" height="720" bandwidth="1500000" codecs="avc1.4d401f" mimeType="video/mp4">
        <BaseURL>video_720.m4s</BaseURL><SegmentBase><Initialization sourceURL="init_720.mp4"/></SegmentBase>
      </Representation>
      <Representation width="1920" height="1080" bandwidth="3200000" codecs="av01.0.08M.08" mimeType="video/mp4">
        <BaseURL>video_1080.m4s</BaseURL><SegmentBase><Initialization sourceURL="init_1080.mp4"/></SegmentBase>
      </Representation>
    </AdaptationSet>
    <AdaptationSet>
      <Representation bandwidth="128000" codecs="mp4a.40.2" mimeType="audio/mp4">
        <BaseURL>audio_128.m4s</BaseURL><SegmentBase><Initialization sourceURL="init_audio.mp4"/></SegmentBase>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

  const probe = parseMediaBytes(toUtf8(mpd), "https://cdn.example.com/dash/manifest.mpd");
  assert.equal(probe.done, true);
  assert.equal(probe.patch?.duration, 107.5);
  assert.equal(probe.patch?.width, 1920);
  assert.equal(probe.patch?.height, 1080);
  assert.equal(probe.patch?.codec, "AV1");
  assert.deepEqual(probe.patch?.variants, [
    { url: "https://cdn.example.com/dash/video_1080.m4s", role: "video", videoWidth: 1920, videoHeight: 1080, bandwidth: 3200000, mime: 'video/mp4; codecs="av01.0.08M.08"' },
    { url: "https://cdn.example.com/dash/video_720.m4s", role: "video", videoWidth: 1280, videoHeight: 720, bandwidth: 1500000, mime: 'video/mp4; codecs="avc1.4d401f"' },
    { url: "https://cdn.example.com/dash/audio_128.m4s", role: "audio", bandwidth: 128000, mime: 'audio/mp4; codecs="mp4a.40.2"' },
  ]);
  assert.deepEqual(probe.patch?.partUrls, [
    "https://cdn.example.com/dash/init_720.mp4", "https://cdn.example.com/dash/init_1080.mp4", "https://cdn.example.com/dash/init_audio.mp4",
  ]);
});

test("parse_dash_manifest_waits_for_closing_tag_on_partial_chunk", () => {
  const partialMpd = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT30S" type="static"><Period><AdaptationSet mimeType="video/mp4" codecs="avc1.640028">
  <BaseURL>streams/</BaseURL><Representation width="1920" height="1080" bandwidth="3000000"/>`;

  const probe = parseMediaBytes(toUtf8(partialMpd), "https://cdn.example.com/dash/manifest.mpd");
  assert.equal(probe.done, false);
  assert.equal(probe.patch?.duration, 30);
  assert.equal(probe.patch?.width, 1920);
});

test("parse_dash_manifest_inherits_adaptation_attributes_decodes_entities_and_skips_non_media", () => {
  const mpd = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT30S" type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4" codecs="avc1.640028">
      <BaseURL>streams/</BaseURL>
      <Representation width="1280" height="720" bandwidth="1500000"/>
      <Representation width="1920" height="1080" bandwidth="3000000">
        <BaseURL>1080p.m4s?token=abc&amp;exp=99</BaseURL>
        <SegmentBase><Initialization sourceURL="init_1080.mp4?k=1&amp;v=2"/></SegmentBase>
      </Representation>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4" codecs="mp4a.40.2">
      <Representation bandwidth="128000"><BaseURL>audio.m4s?a=1&amp;b=2</BaseURL></Representation>
    </AdaptationSet>
    <AdaptationSet contentType="text" mimeType="text/vtt">
      <Representation bandwidth="1000"><BaseURL>subs_en.vtt</BaseURL></Representation>
    </AdaptationSet>
    <AdaptationSet mimeType="image/jpeg">
      <Representation width="320" height="180" bandwidth="5000"><BaseURL>sprite.jpg</BaseURL></Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

  const probe = parseMediaBytes(toUtf8(mpd), "https://cdn.example.com/dash/manifest.mpd");
  assert.equal(probe.done, true);
  assert.equal(probe.patch?.mime, "application/dash+xml");
  assert.equal(probe.patch?.codec, "AVC");
  assert.deepEqual(probe.patch?.variants, [
    { url: "https://cdn.example.com/dash/streams/1080p.m4s?token=abc&exp=99", role: "video", videoWidth: 1920, videoHeight: 1080, bandwidth: 3000000, mime: 'video/mp4; codecs="avc1.640028"' },
    { url: "https://cdn.example.com/dash/audio.m4s?a=1&b=2", role: "audio", bandwidth: 128000, mime: 'audio/mp4; codecs="mp4a.40.2"' },
  ]);
  assert.deepEqual(probe.patch?.partUrls, ["https://cdn.example.com/dash/streams/init_1080.mp4?k=1&v=2"]);
});

test("parse_media_bytes_rejects_non_media_and_waits_for_tiny_chunks", () => {
  const jsonProbe = parseMediaBytes(toUtf8('{"hello":"world"}'));
  assert.equal(jsonProbe.done, true);
  assert.equal(jsonProbe.unsupported, true);
  assert.equal(parseMediaBytes(new Uint8Array([1, 2, 3])).done, false);
});

test("parse_mp4_head_reports_track_flags_only_when_complete_or_muxed", () => {
  const videoTrak = buildTrak("vide", "avc1", 1920, 1080);
  const audioTrak = buildTrak("soun", "mp4a");

  const completeVideo = concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 10_000), videoTrak));
  assert.equal(parseMediaBytes(completeVideo).patch?.hasVideo, true);
  assert.equal(parseMediaBytes(completeVideo).patch?.hasAudio, false);

  const completeAudio = concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 10_000), audioTrak));
  assert.equal(parseMediaBytes(completeAudio).patch?.hasVideo, false);
  assert.equal(parseMediaBytes(completeAudio).patch?.hasAudio, true);

  const completeMuxed = concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 10_000), videoTrak, audioTrak));
  assert.equal(parseMediaBytes(completeMuxed).patch?.hasVideo, true);
  assert.equal(parseMediaBytes(completeMuxed).patch?.hasAudio, true);

  const truncatedProbe = parseMediaBytes(completeMuxed.subarray(0, completeVideo.length));
  assert.equal(truncatedProbe.patch?.hasVideo, undefined);
  assert.equal(truncatedProbe.patch?.hasAudio, undefined);
  assert.equal(truncatedProbe.patch?.mime, "video/mp4");

  // Open-ended moov (size === 0) on a truncated buffer must not be treated as complete.
  const openEndedMoov = buildBox("moov", buildMvhdV0(1000, 10_000), videoTrak);
  new DataView(openEndedMoov.buffer).setUint32(0, 0);
  const openEndedProbe = parseMediaBytes(concatBytes(FTYP, openEndedMoov));
  assert.equal(openEndedProbe.patch?.hasVideo, undefined);
  assert.equal(openEndedProbe.patch?.hasAudio, undefined);
});

test("parse_webm_head_reports_track_flags_and_waits_for_complete_tracks", () => {
  const videoTrack = buildWebmTrack(1, "V_VP9");
  const audioTrack = buildWebmTrack(2, "A_OPUS");

  const videoOnly = buildWebmSegment(videoTrack);
  assert.equal(parseMediaBytes(videoOnly).patch?.hasVideo, true);
  assert.equal(parseMediaBytes(videoOnly).patch?.hasAudio, false);

  const muxed = buildWebmSegment(videoTrack, audioTrack);
  assert.equal(parseMediaBytes(muxed).done, true);
  assert.equal(parseMediaBytes(muxed).patch?.hasVideo, true);
  assert.equal(parseMediaBytes(muxed).patch?.hasAudio, true);

  const truncatedWebmProbe = parseMediaBytes(muxed.subarray(0, muxed.length - audioTrack.length));
  assert.equal(truncatedWebmProbe.done, false);
  assert.equal(truncatedWebmProbe.patch?.hasVideo, undefined);
  assert.equal(truncatedWebmProbe.patch?.hasAudio, undefined);
  assert.equal(truncatedWebmProbe.patch?.mime, "video/webm");
});

test("parse_media_bytes_omits_audio_mime_for_truncated_audio_first_headers", () => {
  const audioTrak = buildTrak("soun", "mp4a");
  const completeAudio = concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 10_000), audioTrak));
  const audioFirstMuxed = concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 10_000), audioTrak, buildTrak("vide", "avc1", 1920, 1080)));

  const mp4Probe = parseMediaBytes(audioFirstMuxed.subarray(0, completeAudio.length));
  assert.equal(mp4Probe.patch?.mime, undefined);
  assert.equal(mp4Probe.patch?.hasVideo, undefined);
  assert.equal(mp4Probe.patch?.hasAudio, undefined);

  const videoTrack = buildWebmTrack(1, "V_VP9");
  const audioFirstWebm = buildWebmSegment(buildWebmTrack(2, "A_OPUS"), videoTrack);
  const webmProbe = parseMediaBytes(audioFirstWebm.subarray(0, audioFirstWebm.length - videoTrack.length));
  assert.equal(webmProbe.done, false);
  assert.equal(webmProbe.patch?.mime, undefined);
  assert.equal(webmProbe.patch?.hasVideo, undefined);
  assert.equal(webmProbe.patch?.hasAudio, undefined);
});

test("parse_mp4_head_omits_codec_on_truncated_muxed_moov_before_second_stsd", () => {
  const audioMinf = buildBox("minf", buildBox("stbl", buildStsd("mp4a")));
  const audioTrak = buildBox("trak", buildTkhdV0(0, 0), buildBox("mdia", buildHdlr("soun"), audioMinf));
  const completeMuxed = concatBytes(FTYP, buildBox("moov", buildMvhdV0(1000, 10_000), buildTrak("vide", "avc1", 1920, 1080), audioTrak));

  const probe = parseMediaBytes(completeMuxed.subarray(0, completeMuxed.length - audioMinf.length));
  assert.deepEqual(probe.patch, {
    duration: 10, durationRank: 2, width: 1920, height: 1080, mime: "video/mp4", hasVideo: true, hasAudio: true,
  });
});

test("read_media_head_streams_mp4_until_sample_span_cancels_reader_and_marks_init_only_parts", async () => {
  const moov = buildBox("moov", buildMvhdV0(1000, 45_000), buildTrak("vide", "avc1", 1920, 1080));
  const fullMp4 = concatBytes(FTYP, moov, buildBox("mdat", new Uint8Array(MP4_HEAD_LIMIT + 32_768).fill(0x5a)));

  let pulls = 0;
  let isCancelled = false;
  let cursor = 0;
  const chunkSize = 1024;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (cursor >= fullMp4.length) {
        controller.close();
        return;
      }
      const next = fullMp4.subarray(cursor, Math.min(fullMp4.length, cursor + chunkSize));
      cursor += next.length;
      controller.enqueue(next);
    },
    cancel() { isCancelled = true; },
  });

  const observedSlices: Array<{ len: number; hasMoov: boolean }> = [];
  const streamedPatch = await readMediaHead(stream, {
    status: 200,
    onMp4Bytes: (slice, hasMoov) => observedSlices.push({ len: slice.length, hasMoov }),
  });

  assert.equal(isCancelled, true);
  assert.ok(pulls * chunkSize < MP4_HEAD_LIMIT, "stops reading once moov + 4 KiB mdat span is buffered");
  assert.ok(observedSlices.some((s) => s.hasMoov && s.len >= 4096));
  assert.equal(streamedPatch?.duration, 45);
  assert.equal(streamedPatch?.width, 1920);
  assert.equal(streamedPatch?.codec, "AVC");
  assert.equal(streamedPatch?.isStreamPart, undefined);

  const initOnly = concatBytes(FTYP, moov).slice();
  assert.equal((await readMediaHead(new Response(initOnly, { status: 200 }), { status: 200 }))?.isStreamPart, true);
  assert.equal((await readMediaHead(new Response(initOnly, { status: 206 }), { status: 206 }))?.isStreamPart, undefined);
  assert.equal(await readMediaHead(new Response('{"not":"media"}', { status: 200 }), { status: 200 }), undefined);
  assert.equal(parseMediaBytes(toUtf8('<MPD type="dynamic" mediaPresentationDuration="PT2H"></MPD>')).patch?.duration, LIVE_DURATION);

  const xmlChunks = [
    toUtf8('<?xml version="1.0" encoding="UTF-8"?>\n'),
    toUtf8('<MPD type="static" mediaPresentationDuration="PT30S"><Period><AdaptationSet mimeType="video/mp4"><Representation width="1280" height="720" codecs="avc1.4d401f"><BaseURL>v.m4s</BaseURL></Representation></AdaptationSet></Period></MPD>'),
  ];
  let idx = 0;
  const mpdStream = new ReadableStream<Uint8Array>({
    pull(c) { if (idx < xmlChunks.length) { c.enqueue(xmlChunks[idx++]); } else { c.close(); } },
  });
  const chunkedMpd = await readMediaHead(mpdStream, { url: "https://cdn.example.com/dash/manifest.mpd", status: 200 });
  assert.equal(chunkedMpd?.duration, 30);
  assert.equal(chunkedMpd?.width, 1280);
  assert.equal(chunkedMpd?.hasVideo, true);
});
