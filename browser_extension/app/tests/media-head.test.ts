import assert from "node:assert/strict";
import test from "node:test";

import {isInitSegment, parseMdatTail, parseMediaHead} from "../src/page-media/attribution/media-head";

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const payloadLen = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(8 + payloadLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  let offset = 8;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function mvhdV0(timescale: number, duration: number): Uint8Array {
  const buf = new Uint8Array(24);
  const view = new DataView(buf.buffer);
  view.setUint32(12, timescale);
  view.setUint32(16, duration);
  return box("mvhd", buf);
}

function mvhdV1(timescale: number, durationHi: number, durationLo: number): Uint8Array {
  const buf = new Uint8Array(32);
  const view = new DataView(buf.buffer);
  view.setUint8(0, 1);
  view.setUint32(20, timescale);
  view.setUint32(24, durationHi);
  view.setUint32(28, durationLo);
  return box("mvhd", buf);
}

function tkhdV0(width: number, height: number, rotated90 = false): Uint8Array {
  const buf = new Uint8Array(84);
  const view = new DataView(buf.buffer);
  if (rotated90) {
    view.setInt32(40, 0);
    view.setInt32(44, 0x00010000);
    view.setInt32(52, -0x00010000);
    view.setInt32(56, 0);
  } else {
    view.setInt32(40, 0x00010000);
    view.setInt32(56, 0x00010000);
  }
  view.setUint32(76, width << 16);
  view.setUint32(80, height << 16);
  return box("tkhd", buf);
}

function hdlr(handler: string): Uint8Array {
  const buf = new Uint8Array(16);
  for (let i = 0; i < 4; i += 1) {
    buf[8 + i] = handler.charCodeAt(i);
  }
  return box("hdlr", buf);
}

function stsd(codec: string): Uint8Array {
  const buf = new Uint8Array(20);
  const view = new DataView(buf.buffer);
  view.setUint32(4, 1);
  view.setUint32(8, 12);
  for (let i = 0; i < 4; i += 1) {
    buf[12 + i] = codec.charCodeAt(i);
  }
  return box("stsd", buf);
}

function ebmlEl(idBytes: number[], payload: Uint8Array): Uint8Array {
  const size = payload.length;
  assert.ok(size < 127);
  return concat(new Uint8Array([...idBytes, 0x80 | size]), payload);
}

test("parse_mp4_head_extracts_duration_rotated_dimensions_and_codec", () => {
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));
  const videoTrak = box(
    "trak",
    tkhdV0(1920, 1080, true),
    box("mdia", hdlr("vide"), box("minf", box("stbl", stsd("hev1")))),
  );
  const file = concat(ftyp, box("moov", mvhdV0(1000, 107_000), videoTrak), box("mdat", new Uint8Array(4096).fill(0x5a)));

  const probe = parseMediaHead(file);
  assert.equal(probe.status, "done");
  assert.equal(probe.meta?.duration, 107);
  assert.equal(probe.meta?.videoWidth, 1080);
  assert.equal(probe.meta?.videoHeight, 1920);
  assert.equal(probe.meta?.mime, 'video/mp4; codecs="hev1"');
});

test("parse_mp4_head_matches_init_segment_and_reads_mdat_sample_tail", () => {
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));
  const moov = box("moov", mvhdV0(1000, 10_000));
  const mdat = box("mdat", new Uint8Array(512).fill(0x5a));
  const file = concat(ftyp, moov, mdat);

  assert.equal(isInitSegment(file), true);
  assert.equal(parseMdatTail(file, 32)?.length, 32);
});

test("parse_mp4_head_identifies_init_only_audio_and_video_stream_parts", () => {
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));

  const audioInit = concat(
    ftyp,
    box("moov", mvhdV0(1000, 62_500), box("trak", tkhdV0(0, 0), box("mdia", hdlr("soun"), box("minf", box("stbl", stsd("mp4a")))))),
  );
  const audioProbe = parseMediaHead(audioInit);
  assert.equal(audioProbe.status, "need_more");
  assert.deepEqual(audioProbe.mp4, { hasMoov: true, hasMdat: false });
  assert.equal(audioProbe.meta?.duration, 62.5);
  assert.equal(audioProbe.meta?.videoWidth, undefined);
  assert.equal(audioProbe.meta?.mime, 'audio/mp4; codecs="mp4a"');

  const videoInit = concat(
    ftyp,
    box("moov", mvhdV0(1000, 30_000), box("trak", tkhdV0(1280, 720), box("mdia", hdlr("vide"), box("minf", box("stbl", stsd("avc1")))))),
  );
  const videoProbe = parseMediaHead(videoInit);
  assert.equal(videoProbe.status, "need_more");
  assert.deepEqual(videoProbe.mp4, { hasMoov: true, hasMdat: false });
  assert.equal(videoProbe.meta?.videoWidth, 1280);
  assert.equal(videoProbe.meta?.videoHeight, 720);
  assert.equal(videoProbe.meta?.mime, 'video/mp4; codecs="avc1"');
});

test("parse_mp4_head_ignores_64bit_unknown_duration_sentinel", () => {
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));
  const videoTrak = box(
    "trak",
    tkhdV0(1280, 720),
    box("mdia", hdlr("vide"), box("minf", box("stbl", stsd("avc1")))),
  );

  const unknownProbe = parseMediaHead(concat(ftyp, box("moov", mvhdV1(1000, 0xffffffff, 0xffffffff), videoTrak)));
  assert.equal(unknownProbe.meta?.duration, undefined);
  assert.equal(unknownProbe.meta?.videoWidth, 1280);

  const knownProbe = parseMediaHead(concat(ftyp, box("moov", mvhdV1(1000, 0, 90_000), videoTrak)));
  assert.equal(knownProbe.meta?.duration, 90);
});

test("parse_webm_head_extracts_duration_dimensions_and_codec", () => {
  const ebml = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], new Uint8Array([0x42, 0x86, 0x81, 0x01]));
  const durBytes = new Uint8Array(8);
  new DataView(durBytes.buffer).setFloat64(0, 12_500);
  const info = ebmlEl([0x15, 0x49, 0xa9, 0x66], concat(
    ebmlEl([0x2a, 0xd7, 0xb1], new Uint8Array([0x0f, 0x42, 0x40])),
    ebmlEl([0x44, 0x89], durBytes),
  ));
  const videoEl = ebmlEl([0xe0], concat(
    ebmlEl([0xb0], new Uint8Array([0x05, 0x00])),
    ebmlEl([0xba], new Uint8Array([0x02, 0xd0])),
  ));
  const trackEntry = ebmlEl([0xae], concat(
    ebmlEl([0x83], new Uint8Array([1])),
    ebmlEl([0x86], new TextEncoder().encode("V_VP9")),
    videoEl,
  ));
  const webm = concat(ebml, ebmlEl([0x18, 0x53, 0x80, 0x67], concat(info, ebmlEl([0x16, 0x54, 0xae, 0x6b], trackEntry))));

  const probe = parseMediaHead(webm);
  assert.equal(probe.status, "done");
  assert.equal(probe.meta?.duration, 12.5);
  assert.equal(probe.meta?.videoWidth, 1280);
  assert.equal(probe.meta?.videoHeight, 720);
  assert.equal(probe.meta?.mime, 'video/webm; codecs="vp09"');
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

  const probe = parseMediaHead(new TextEncoder().encode(master), "https://cdn.example.com/hls/master.m3u8");
  assert.equal(probe.meta?.isMaster, true);
  assert.equal(probe.meta?.videoWidth, 1080);
  assert.equal(probe.meta?.videoHeight, 1920);
  assert.deepEqual(probe.meta?.variants, [
    {
      url: "https://cdn.example.com/hls/1080p-high/index.m3u8",
      role: "video",
      videoWidth: 1920,
      videoHeight: 1080,
      bandwidth: 4500000,
      mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028,mp4a.40.2"',
    },
    {
      url: "https://cdn.example.com/hls/1080p-low/index.m3u8",
      role: "video",
      videoWidth: 1080,
      videoHeight: 1920,
      bandwidth: 2800000,
      mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028,mp4a.40.2"',
    },
    {
      url: "https://cdn.example.com/hls/360p/index.m3u8",
      role: "video",
      videoWidth: 640,
      videoHeight: 360,
      bandwidth: 800000,
      mime: 'application/vnd.apple.mpegurl; codecs="avc1.4d401e,mp4a.40.2"',
    },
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

  const probe = parseMediaHead(new TextEncoder().encode(master), "https://cdn.example.com/hls/master.m3u8");
  assert.deepEqual(probe.meta?.variants, [
    {
      url: "https://cdn.example.com/hls/video/1080p.m3u8",
      role: "video",
      videoWidth: 1920,
      videoHeight: 1080,
      bandwidth: 2500000,
      mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028,mp4a.40.2"',
    },
    {
      url: "https://cdn.example.com/hls/audio/aac.m3u8",
      role: "audio",
      bandwidth: 128000,
      mime: 'application/vnd.apple.mpegurl; codecs="mp4a.40.2"',
    },
    { url: "https://cdn.example.com/hls/audio/orig.m3u8", role: "audio", label: "Original" },
  ]);
});

test("parse_hls_vod_manifest_extracts_duration_and_stream_part_urls", () => {
  const vod = [
    "#EXTM3U",
    '#EXT-X-MAP:URI="init.mp4"',
    "#EXTINF:6.0,",
    "seg1.m4s",
    "#EXTINF:4.5,",
    "#EXT-X-BYTERANGE:1024@0",
    "seg2.m4s",
    "#EXTINF:2.0,",
    "seg1.m4s",
    "#EXT-X-ENDLIST",
  ].join("\n");

  const probe = parseMediaHead(new TextEncoder().encode(vod), "https://cdn.example.com/hls/1080p/index.m3u8");
  assert.equal(probe.status, "done");
  assert.equal(probe.meta?.isMaster, false);
  assert.equal(probe.meta?.duration, 12.5);
  assert.equal(probe.meta?.isLive, undefined);
  assert.deepEqual(probe.meta?.partUrls, [
    "https://cdn.example.com/hls/1080p/init.mp4",
    "https://cdn.example.com/hls/1080p/seg1.m4s",
    "https://cdn.example.com/hls/1080p/seg2.m4s",
  ]);
});

test("parse_hls_manifest_distinguishes_live_from_declared_or_truncated_vod", () => {
  const live = "#EXTM3U\n#EXTINF:4.0,\nseg1.ts\n#EXTINF:4.0,\nseg2.ts\n";
  const liveProbe = parseMediaHead(new TextEncoder().encode(live), "https://cdn.example.com/live/index.m3u8");
  assert.equal(liveProbe.meta?.isLive, true);
  assert.equal(liveProbe.meta?.duration, undefined);

  const declaredVod = "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6.0,\nseg1.m4s\n";
  assert.equal(
    parseMediaHead(new TextEncoder().encode(declaredVod), "https://cdn.example.com/vod/index.m3u8").meta?.isLive,
    undefined,
  );

  const longVodLines = ["#EXTM3U"];
  for (let i = 0; i < 1200; i += 1) {
    longVodLines.push("#EXTINF:3.0,", `https://cdn.example.com/amplify_video/long_segment_path_${String(i).padStart(4, "0")}.m4s`);
  }
  const truncated = new TextEncoder().encode(longVodLines.join("\n")).subarray(0, 64 * 1024);
  const truncatedProbe = parseMediaHead(truncated, "https://cdn.example.com/vod/index.m3u8");
  assert.equal(truncatedProbe.status, "done");
  assert.equal(truncatedProbe.meta?.isLive, undefined);
});

test("parse_dash_manifest_extracts_variants_duration_and_init_stream_parts", () => {
  const mpd = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT1M47.5S" type="static">
  <Period>
    <AdaptationSet>
      <Representation width="1280" height="720" bandwidth="1500000" codecs="avc1.4d401f" mimeType="video/mp4">
        <BaseURL>video_720.m4s</BaseURL>
        <SegmentBase><Initialization sourceURL="init_720.mp4"/></SegmentBase>
      </Representation>
      <Representation width="1920" height="1080" bandwidth="3200000" codecs="av01.0.08M.08" mimeType="video/mp4">
        <BaseURL>video_1080.m4s</BaseURL>
        <SegmentBase><Initialization sourceURL="init_1080.mp4"/></SegmentBase>
      </Representation>
    </AdaptationSet>
    <AdaptationSet>
      <Representation bandwidth="128000" codecs="mp4a.40.2" mimeType="audio/mp4">
        <BaseURL>audio_128.m4s</BaseURL>
        <SegmentBase><Initialization sourceURL="init_audio.mp4"/></SegmentBase>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

  const probe = parseMediaHead(new TextEncoder().encode(mpd), "https://cdn.example.com/dash/manifest.mpd");
  assert.equal(probe.status, "done");
  assert.equal(probe.meta?.duration, 107.5);
  assert.equal(probe.meta?.videoWidth, 1920);
  assert.equal(probe.meta?.videoHeight, 1080);
  assert.deepEqual(probe.meta?.variants, [
    {
      url: "https://cdn.example.com/dash/video_1080.m4s",
      role: "video",
      videoWidth: 1920,
      videoHeight: 1080,
      bandwidth: 3200000,
      mime: 'video/mp4; codecs="av01.0.08M.08"',
    },
    {
      url: "https://cdn.example.com/dash/video_720.m4s",
      role: "video",
      videoWidth: 1280,
      videoHeight: 720,
      bandwidth: 1500000,
      mime: 'video/mp4; codecs="avc1.4d401f"',
    },
    {
      url: "https://cdn.example.com/dash/audio_128.m4s",
      role: "audio",
      bandwidth: 128000,
      mime: 'audio/mp4; codecs="mp4a.40.2"',
    },
  ]);
  assert.deepEqual(probe.meta?.partUrls, [
    "https://cdn.example.com/dash/init_720.mp4",
    "https://cdn.example.com/dash/init_1080.mp4",
    "https://cdn.example.com/dash/init_audio.mp4",
  ]);
});

test("parse_dash_manifest_waits_for_closing_tag_on_partial_chunk", () => {
  const partialMpd = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT30S" type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4" codecs="avc1.640028">
      <BaseURL>streams/</BaseURL>
      <Representation width="1920" height="1080" bandwidth="3000000"/>`;

  const probe = parseMediaHead(new TextEncoder().encode(partialMpd), "https://cdn.example.com/dash/manifest.mpd");
  assert.equal(probe.status, "need_more");
  assert.equal(probe.meta?.duration, 30);
  assert.equal(probe.meta?.videoWidth, 1920);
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
      <Representation bandwidth="128000">
        <BaseURL>audio.m4s?a=1&amp;b=2</BaseURL>
      </Representation>
    </AdaptationSet>
    <AdaptationSet contentType="text" mimeType="text/vtt">
      <Representation bandwidth="1000"><BaseURL>subs_en.vtt</BaseURL></Representation>
    </AdaptationSet>
    <AdaptationSet mimeType="image/jpeg">
      <Representation width="320" height="180" bandwidth="5000"><BaseURL>sprite.jpg</BaseURL></Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

  const probe = parseMediaHead(new TextEncoder().encode(mpd), "https://cdn.example.com/dash/manifest.mpd");
  assert.equal(probe.status, "done");
  assert.equal(probe.meta?.mime, 'application/dash+xml; codecs="avc1.640028"');
  assert.deepEqual(probe.meta?.variants, [
    {
      url: "https://cdn.example.com/dash/streams/1080p.m4s?token=abc&exp=99",
      role: "video",
      videoWidth: 1920,
      videoHeight: 1080,
      bandwidth: 3000000,
      mime: 'video/mp4; codecs="avc1.640028"',
    },
    {
      url: "https://cdn.example.com/dash/audio.m4s?a=1&b=2",
      role: "audio",
      bandwidth: 128000,
      mime: 'audio/mp4; codecs="mp4a.40.2"',
    },
  ]);
  assert.deepEqual(probe.meta?.partUrls, ["https://cdn.example.com/dash/streams/init_1080.mp4?k=1&v=2"]);
});

test("parse_media_head_rejects_non_media_and_waits_for_tiny_chunks", () => {
  assert.equal(parseMediaHead(new TextEncoder().encode('{"hello":"world"}')).status, "unsupported");
  assert.equal(parseMediaHead(new Uint8Array([1, 2, 3])).status, "need_more");
});

test("parse_mp4_head_reports_track_composition_only_when_complete_or_muxed", () => {
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));
  const videoTrak = box("trak", tkhdV0(1920, 1080), box("mdia", hdlr("vide"), box("minf", box("stbl", stsd("avc1")))));
  const audioTrak = box("trak", tkhdV0(0, 0), box("mdia", hdlr("soun"), box("minf", box("stbl", stsd("mp4a")))));

  const completeVideo = concat(ftyp, box("moov", mvhdV0(1000, 10_000), videoTrak));
  assert.equal(parseMediaHead(completeVideo).meta?.trackComposition, "video_only");

  const completeAudio = concat(ftyp, box("moov", mvhdV0(1000, 10_000), audioTrak));
  assert.equal(parseMediaHead(completeAudio).meta?.trackComposition, "audio_only");

  const completeMuxed = concat(ftyp, box("moov", mvhdV0(1000, 10_000), videoTrak, audioTrak));
  assert.equal(parseMediaHead(completeMuxed).meta?.trackComposition, "muxed");

  // Truncate inside the second trak so moov is incomplete and audio track is cut off.
  const truncatedMuxed = completeMuxed.subarray(0, completeVideo.length);
  const truncatedProbe = parseMediaHead(truncatedMuxed);
  assert.equal(truncatedProbe.meta?.trackComposition, undefined);
  assert.equal(truncatedProbe.meta?.mime, "video/mp4");

  // Open-ended moov (size === 0) on a truncated buffer must not be treated as complete.
  const openEndedMoov = concat(box("moov", mvhdV0(1000, 10_000), videoTrak));
  new DataView(openEndedMoov.buffer).setUint32(0, 0);
  const openEndedProbe = parseMediaHead(concat(ftyp, openEndedMoov));
  assert.equal(openEndedProbe.meta?.trackComposition, undefined);
});

test("parse_webm_head_reports_track_composition_and_waits_for_complete_tracks", () => {
  const ebml = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], new Uint8Array([0x42, 0x86, 0x81, 0x01]));
  const durBytes = new Uint8Array(8);
  new DataView(durBytes.buffer).setFloat64(0, 12_500);
  const info = ebmlEl([0x15, 0x49, 0xa9, 0x66], concat(
    ebmlEl([0x2a, 0xd7, 0xb1], new Uint8Array([0x0f, 0x42, 0x40])),
    ebmlEl([0x44, 0x89], durBytes),
  ));
  const videoTrack = ebmlEl([0xae], concat(ebmlEl([0x83], new Uint8Array([1])), ebmlEl([0x86], new TextEncoder().encode("V_VP9"))));
  const audioTrack = ebmlEl([0xae], concat(ebmlEl([0x83], new Uint8Array([2])), ebmlEl([0x86], new TextEncoder().encode("A_OPUS"))));

  const videoOnly = concat(ebml, ebmlEl([0x18, 0x53, 0x80, 0x67], concat(info, ebmlEl([0x16, 0x54, 0xae, 0x6b], videoTrack))));
  assert.equal(parseMediaHead(videoOnly).meta?.trackComposition, "video_only");

  const muxed = concat(ebml, ebmlEl([0x18, 0x53, 0x80, 0x67], concat(info, ebmlEl([0x16, 0x54, 0xae, 0x6b], concat(videoTrack, audioTrack)))));
  assert.equal(parseMediaHead(muxed).status, "done");
  assert.equal(parseMediaHead(muxed).meta?.trackComposition, "muxed");

  // Truncate inside Tracks before audioTrack starts: must wait and avoid false video_only.
  const truncatedBeforeAudio = muxed.subarray(0, muxed.length - audioTrack.length);
  const truncatedWebmProbe = parseMediaHead(truncatedBeforeAudio);
  assert.equal(truncatedWebmProbe.status, "need_more");
  assert.equal(truncatedWebmProbe.meta?.trackComposition, undefined);
  assert.equal(truncatedWebmProbe.meta?.mime, "video/webm");
});

test("parse_media_head_omits_audio_mime_for_truncated_audio_first_headers", () => {
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));
  const audioTrak = box("trak", tkhdV0(0, 0), box("mdia", hdlr("soun"), box("minf", box("stbl", stsd("mp4a")))));
  const videoTrak = box("trak", tkhdV0(1920, 1080), box("mdia", hdlr("vide"), box("minf", box("stbl", stsd("avc1")))));
  const completeAudio = concat(ftyp, box("moov", mvhdV0(1000, 10_000), audioTrak));
  const audioFirstMuxed = concat(ftyp, box("moov", mvhdV0(1000, 10_000), audioTrak, videoTrak));

  const mp4Probe = parseMediaHead(audioFirstMuxed.subarray(0, completeAudio.length));
  assert.equal(mp4Probe.meta?.mime, undefined);
  assert.equal(mp4Probe.meta?.trackComposition, undefined);

  const ebml = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], new Uint8Array([0x42, 0x86, 0x81, 0x01]));
  const durBytes = new Uint8Array(8);
  new DataView(durBytes.buffer).setFloat64(0, 12_500);
  const info = ebmlEl([0x15, 0x49, 0xa9, 0x66], concat(
    ebmlEl([0x2a, 0xd7, 0xb1], new Uint8Array([0x0f, 0x42, 0x40])),
    ebmlEl([0x44, 0x89], durBytes),
  ));
  const audioTrack = ebmlEl([0xae], concat(ebmlEl([0x83], new Uint8Array([2])), ebmlEl([0x86], new TextEncoder().encode("A_OPUS"))));
  const videoTrack = ebmlEl([0xae], concat(ebmlEl([0x83], new Uint8Array([1])), ebmlEl([0x86], new TextEncoder().encode("V_VP9"))));
  const audioFirstWebm = concat(
    ebml,
    ebmlEl([0x18, 0x53, 0x80, 0x67], concat(info, ebmlEl([0x16, 0x54, 0xae, 0x6b], concat(audioTrack, videoTrack)))),
  );

  const webmProbe = parseMediaHead(audioFirstWebm.subarray(0, audioFirstWebm.length - videoTrack.length));
  assert.equal(webmProbe.status, "need_more");
  assert.equal(webmProbe.meta?.mime, undefined);
  assert.equal(webmProbe.meta?.trackComposition, undefined);
});

test("parse_mp4_head_omits_codecs_on_truncated_muxed_moov_before_second_stsd", () => {
  const ftyp = box("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d]));
  const videoTrak = box("trak", tkhdV0(1920, 1080), box("mdia", hdlr("vide"), box("minf", box("stbl", stsd("avc1")))));
  const audioMinf = box("minf", box("stbl", stsd("mp4a")));
  const audioTrak = box("trak", tkhdV0(0, 0), box("mdia", hdlr("soun"), audioMinf));
  const completeMuxed = concat(ftyp, box("moov", mvhdV0(1000, 10_000), videoTrak, audioTrak));

  const truncatedBeforeSecondStsd = completeMuxed.subarray(0, completeMuxed.length - audioMinf.length);
  const probe = parseMediaHead(truncatedBeforeSecondStsd);
  assert.equal(probe.meta?.trackComposition, "muxed");
  assert.equal(probe.meta?.mime, "video/mp4");
});
