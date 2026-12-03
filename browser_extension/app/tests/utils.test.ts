import assert from "node:assert/strict";
import test from "node:test";

import type {PopupResource} from "../src/shared/types";
import {
  canPreviewResource,
  canProbeResource,
  codecLabelOf,
  hasMuxedCodecs,
  mergeBlockReason,
  normalizeMediaMime,
  sortResourcesForOnlineMerge,
  trackRoleOf,
} from "../src/shared/utils";

function makePopupResource(overrides: Partial<PopupResource> = {}): PopupResource {
  const url = overrides.url ?? "https://cdn.example.com/video.mp4";
  return {
    id: overrides.id ?? `1:${url}`,
    tabId: 1,
    url,
    pageTitle: "Sample Video",
    pageUrl: "https://example.com/watch",
    filename: "video.mp4",
    mime: "video/mp4",
    size: 5_000_000,
    supportsRange: true,
    capturedAt: 1000,
    ...overrides,
  };
}

test("normalize_audio_codec_under_video_mime_identifies_audio_track", () => {
  assert.equal(normalizeMediaMime('video/mp4; codecs="mp4a.40.2"'), 'audio/mp4; codecs="mp4a.40.2"');
  assert.equal(normalizeMediaMime('video/mp4; codecs="avc1.640028, mp4a.40.2"'), 'video/mp4; codecs="avc1.640028, mp4a.40.2"');

  const tiktokAudio = makePopupResource({ url: "https://cdn.example.com/a.m4s", filename: "a.m4s", mime: 'video/mp4; codecs="mp4a.40.2"' });
  assert.equal(trackRoleOf(tiktokAudio), "audio");
});

test("format_codec_label_maps_common_video_and_audio_codecs", () => {
  assert.equal(codecLabelOf('video/mp4; codecs="hev1.1.6.L120.90"'), "HEVC");
  assert.equal(codecLabelOf('video/mp4; codecs="av01.0.08M.08"'), "AV1");
  assert.equal(codecLabelOf('video/mp4; codecs="dvh1.05.06"'), "DV");
  assert.equal(codecLabelOf('video/mp4; codecs="dvhe.08.06"'), "DV");
  assert.equal(codecLabelOf('video/mp4; codecs="dva1.05.06"'), "DV");
  assert.equal(codecLabelOf('video/mp4; codecs="dvav.05.06"'), "DV");
  assert.equal(codecLabelOf('audio/mp4; codecs="mp4a.40.2"'), "AAC");
  assert.equal(codecLabelOf('audio/webm; codecs="opus"'), "Opus");
});

test("resolve_track_role_treats_muxed_m4s_as_video_even_with_audio_in_url", () => {
  const muxed = makePopupResource({
    url: "https://cdn.example.com/audio/clip.m4s",
    filename: "audio-clip.m4s",
    mime: "video/mp4",
    trackComposition: "muxed",
  });
  assert.equal(trackRoleOf(muxed), "video");
});

test("check_resource_probe_eligibility_skips_complete_probed_and_failed_items", () => {
  assert.equal(canProbeResource(makePopupResource({ url: "https://cdn.example.com/1.mp4", filename: "1.mp4" })), true);
  assert.equal(canProbeResource(makePopupResource({ thumbnailId: "t1", videoWidth: 1920, videoHeight: 1080, duration: 90 })), false);
  assert.equal(canProbeResource(makePopupResource({ isProbed: true, videoWidth: 1920, videoHeight: 1080, duration: 90 })), false);
  assert.equal(canProbeResource(makePopupResource({ probeError: "HTTP 403" })), false);
  assert.equal(canProbeResource(makePopupResource({ thumbnailId: "t2", videoWidth: 0, videoHeight: 1080, duration: 90 })), true);

  const m3u8 = makePopupResource({ url: "https://cdn.example.com/master.m3u8", filename: "master.m3u8", mime: "application/vnd.apple.mpegurl" });
  assert.equal(canProbeResource(m3u8), true);
  assert.equal(canPreviewResource(m3u8), false);
  assert.equal(canProbeResource({ ...m3u8, isProbed: true }), false);

  const hugeUnseekable = makePopupResource({ supportsRange: false, size: 60 * 1024 * 1024 });
  assert.equal(canProbeResource(hugeUnseekable), false);
});

test("validate_online_merge_blocks_confirmed_same_role_and_manifests_while_allowing_unconfirmed_and_stream_parts", () => {
  const v1 = makePopupResource({ id: "v1", url: "https://cdn.example.com/v1.m4s", filename: "v1.m4s", mime: 'video/mp4; codecs="avc1"', size: 12_000_000 });
  const v2 = makePopupResource({ id: "v2", url: "https://cdn.example.com/v2.m4s", filename: "v2.m4s", mime: 'video/mp4; codecs="hev1"', size: 8_000_000 });
  const a1 = makePopupResource({ id: "a1", url: "https://cdn.example.com/a1.m4s", filename: "a1.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 1_500_000 });
  const a2 = makePopupResource({ id: "a2", url: "https://cdn.example.com/a2.mp3", filename: "a2.mp3", mime: "audio/mpeg", size: 1_000_000 });
  const bareAudioAsMp4 = makePopupResource({ id: "bare", url: "https://cdn.example.com/track.mp4", filename: "track.mp4", mime: "video/mp4", size: 800_000 });
  const partVideo = makePopupResource({ id: "part", url: "https://cdn.example.com/seg.m4s", filename: "seg.m4s", mime: 'video/mp4; codecs="avc1"', isStreamPart: true, size: 4_000_000 });
  const m3u8 = makePopupResource({ id: "hls", url: "https://cdn.example.com/master.m3u8", filename: "master.m3u8", mime: "application/vnd.apple.mpegurl" });
  const pdf = makePopupResource({ id: "p1", url: "https://cdn.example.com/doc.pdf", filename: "doc.pdf", mime: "application/pdf" });
  const pdfOctet = makePopupResource({ id: "p2", url: "https://cdn.example.com/report.pdf", filename: "report.pdf", mime: "application/octet-stream" });
  const douyinVideo = makePopupResource({
    id: "dy-v",
    url: "https://v3-web.douyinvod.com/media-video-hvc1/stream?__vid=abc",
    filename: "stream",
    mime: "application/octet-stream",
    size: 10_000_000,
  });
  const douyinAudio = makePopupResource({
    id: "dy-a",
    url: "https://v3-web.douyinvod.com/media-audio-und-mp4a/stream?__vid=abc",
    filename: "stream",
    mime: "application/octet-stream",
    size: 1_000_000,
  });

  assert.equal(hasMuxedCodecs('video/mp4; codecs="avc1,mp4a"'), true);
  assert.equal(hasMuxedCodecs('video/mp4; codecs="dvh1.05.06,mp4a.40.2"'), true);
  assert.equal(hasMuxedCodecs('video/mp4; codecs="avc1"'), false);
  assert.equal(mergeBlockReason([v1]), "count");
  assert.equal(mergeBlockReason([v1, pdf]), "unsupported");
  assert.equal(mergeBlockReason([v1, pdfOctet]), "unsupported");
  assert.equal(mergeBlockReason([v1, m3u8]), "unsupported");
  assert.equal(mergeBlockReason([v1, v2]), "same_role");
  assert.equal(mergeBlockReason([a1, a2]), "same_role");
  assert.equal(mergeBlockReason([v1, a1]), null);
  assert.equal(mergeBlockReason([v1, bareAudioAsMp4]), null);
  assert.equal(mergeBlockReason([partVideo, a1]), null);
  assert.equal(mergeBlockReason([douyinVideo, douyinAudio]), null);

  assert.deepEqual(sortResourcesForOnlineMerge([a1, v1]).map((r) => r.id), ["v1", "a1"]);
  assert.deepEqual(
    sortResourcesForOnlineMerge([
      bareAudioAsMp4,
      makePopupResource({ id: "big-bare", url: "https://cdn.example.com/big.mp4", filename: "big.mp4", mime: "video/mp4", size: 9_000_000 }),
    ]).map((r) => r.id),
    ["big-bare", "bare"],
  );
});
