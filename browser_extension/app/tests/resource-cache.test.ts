import assert from "node:assert/strict";
import test from "node:test";

import {HEADER_SNAPSHOT_LIMIT, RESOURCE_LIMIT, THUMBNAIL_LIMIT} from "../src/background/constants";
import {ResourceCache} from "../src/background/resource-cache";
import type {Resource, StreamVariant} from "../src/shared/types";

function makeResource(overrides: Partial<Resource> = {}): Resource {
  const url = overrides.url ?? "https://cdn.example.com/video.mp4";
  const tabId = overrides.tabId ?? 1;
  return {
    id: overrides.id ?? `${tabId}:${url}`,
    tabId,
    url,
    pageTitle: "Demo Page",
    pageUrl: "https://example.com/watch",
    filename: "video.mp4",
    mime: "video/mp4",
    size: 1024 * 1024,
    supportsRange: true,
    requestHeaders: { referer: "https://example.com/", cookie: "sid=secret" },
    capturedAt: 1000,
    ...overrides,
  };
}

test("enrich_before_capture_applies_metadata_and_thumbnail_when_resource_arrives", () => {
  const thumbnails: Array<{ id: string; dataUrl: string }> = [];
  const cache = new ResourceCache({
    onThumbnailAdded: (id, dataUrl) => thumbnails.push({ id, dataUrl }),
  });

  const url = "https://cdn.example.com/clip.m4s";
  cache.enrich([{ url, mime: 'video/mp4; codecs="hev1.1.6"' }], {
    duration: 107,
    videoWidth: 1920,
    videoHeight: 1080,
    sessionId: "v-1",
    thumbnailDataUrl: "data:image/webp;base64,AAAA",
  });
  cache.add(makeResource({ url, filename: "clip.m4s", mime: "video/mp4" }));

  const saved = cache.resourceByUrl(url);
  assert.ok(saved);
  assert.equal(saved.mime, 'video/mp4; codecs="hev1.1.6"');
  assert.equal(saved.videoWidth, 1920);
  assert.equal(saved.videoHeight, 1080);
  assert.equal(saved.duration, 107);
  assert.equal(saved.sessionId, "v-1");
  assert.ok(saved.thumbnailId);
  assert.equal(thumbnails.length, 1);
  assert.equal(cache.thumbnailSnapshot()[saved.thumbnailId!], "data:image/webp;base64,AAAA");
});

test("enrich_with_tab_id_keeps_other_tabs_media_label_isolated", () => {
  const cache = new ResourceCache();
  const sharedUrl = "https://cdn.example.com/shared.mp4";
  cache.add(makeResource({ tabId: 1, url: sharedUrl, mediaLabel: "Article A" }));
  cache.add(makeResource({ tabId: 2, url: sharedUrl }));

  cache.enrich([{ url: sharedUrl }], { mediaLabel: "Article B", tabId: 2 });

  assert.equal(cache.resourceById(`1:${sharedUrl}`)?.mediaLabel, "Article A");
  assert.equal(cache.resourceById(`2:${sharedUrl}`)?.mediaLabel, "Article B");
});

test("enrich_audio_track_clears_stale_video_dimensions_and_thumbnail", () => {
  const cache = new ResourceCache();
  const url = "https://cdn.example.com/audio.m4s";
  cache.add(makeResource({ url, filename: "audio.m4s", mime: "video/mp4" }));
  cache.enrich([{ url }], { videoWidth: 1280, videoHeight: 720, thumbnailDataUrl: "data:image/webp;base64,STALE" });

  cache.enrich([{ url, mime: 'video/mp4; codecs="mp4a.40.2"' }], { duration: 60 });

  const saved = cache.resourceByUrl(url);
  assert.equal(saved?.mime, 'audio/mp4; codecs="mp4a.40.2"');
  assert.equal(saved?.duration, 60);
  assert.equal(saved?.videoWidth, undefined);
  assert.equal(saved?.videoHeight, undefined);
  assert.equal(saved?.thumbnailId, undefined);
});

test("project_popup_resources_strips_headers_and_pairs_largest_dash_audio", () => {
  const cache = new ResourceCache();
  const videoUrl = "https://cdn.example.com/1080.m4s";
  const audioSmallUrl = "https://cdn.example.com/64k.m4s";
  const audioLargeUrl = "https://cdn.example.com/192k.m4s";
  const otherUrl = "https://other.example.com/doc.pdf";

  cache.add(makeResource({ tabId: 1, url: videoUrl, filename: "1080.m4s", mime: 'video/mp4; codecs="avc1"', sessionId: "v-1", capturedAt: 300 }));
  cache.add(makeResource({ tabId: 1, url: audioSmallUrl, filename: "64k.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 500_000, sessionId: "v-1", capturedAt: 200 }));
  cache.add(makeResource({ tabId: 1, url: audioLargeUrl, filename: "192k.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 2_000_000, sessionId: "v-1", capturedAt: 100 }));
  cache.add(makeResource({ tabId: 2, url: otherUrl, filename: "doc.pdf", mime: "application/pdf", capturedAt: 400 }));

  const { current, other } = cache.popupResources(1);
  assert.equal(current.length, 3);
  assert.equal(other.length, 1);

  const video = current.find((r) => r.url === videoUrl);
  assert.equal(video?.pairedAudioId, `1:${audioLargeUrl}`);
  assert.equal(video != null && "requestHeaders" in video, false);
  assert.equal(video != null && "sessionId" in video, false);
});

test("project_popup_resources_skips_pairing_for_already_muxed_video", () => {
  const cache = new ResourceCache();
  const muxedUrl = "https://cdn.example.com/muxed.mp4";
  cache.add(makeResource({
    url: muxedUrl,
    filename: "muxed.mp4",
    mime: 'video/mp4; codecs="avc1.640028,mp4a.40.2"',
    sessionId: "0:v-1",
    capturedAt: 200,
  }));
  cache.add(makeResource({
    url: "https://cdn.example.com/bgm.m4a",
    filename: "bgm.m4a",
    mime: 'audio/mp4; codecs="mp4a.40.2"',
    sessionId: "0:v-1",
    capturedAt: 100,
  }));

  const { current } = cache.popupResources(1);
  assert.equal(current.find((r) => r.url === muxedUrl)?.pairedAudioId, undefined);
});

test("save_resource_probe_result_clears_previous_error_on_success", () => {
  const cache = new ResourceCache();
  const url = "https://cdn.example.com/clip.mp4";
  cache.add(makeResource({ url }));
  const id = `1:${url}`;

  assert.equal(cache.setProbeResult(id, { error: "HTTP 403" }), true);
  assert.equal(cache.resourceById(id)?.probeError, "HTTP 403");
  assert.equal(cache.resourceById(id)?.isProbed, undefined);

  assert.equal(
    cache.setProbeResult(id, {
      patch: { videoWidth: 1280, videoHeight: 720, duration: 42, thumbnailDataUrl: "data:image/webp;base64,CCCC" },
    }),
    true,
  );
  const updated = cache.resourceById(id);
  assert.equal(updated?.isProbed, true);
  assert.equal(updated?.probeError, undefined);
  assert.equal(updated?.videoHeight, 720);
  assert.ok(updated?.thumbnailId);
});

test("store_thumbnails_evicts_oldest_entries_at_cap", () => {
  const cache = new ResourceCache();
  for (let i = 0; i < THUMBNAIL_LIMIT + 10; i += 1) {
    const url = `https://cdn.example.com/v-${i}.mp4`;
    cache.add(makeResource({ url, capturedAt: i }));
    cache.setProbeResult(`1:${url}`, { patch: { thumbnailDataUrl: `data:image/webp;base64,IMG_${i}` } });
  }
  assert.equal(Object.keys(cache.thumbnailSnapshot()).length, THUMBNAIL_LIMIT);
});

test("remove_and_clear_resources_only_affect_targeted_items_and_tab", () => {
  const cache = new ResourceCache();
  cache.add(makeResource({ tabId: 1, url: "https://cdn.example.com/a.mp4" }));
  cache.add(makeResource({ tabId: 1, url: "https://cdn.example.com/b.mp4" }));
  cache.add(makeResource({ tabId: 2, url: "https://cdn.example.com/c.mp4" }));

  assert.equal(cache.remove(["1:https://cdn.example.com/a.mp4"]), 1);
  assert.equal(cache.resourcesForTab(1).length, 1);
  assert.equal(cache.clear({ tabId: 1 }), 1);
  assert.equal(cache.resourcesForTab(1).length, 0);
  assert.equal(cache.resourcesForTab(2).length, 1);
});

test("store_header_snapshots_evicts_oldest_entries_at_cap", () => {
  const cache = new ResourceCache();
  for (let i = 0; i < HEADER_SNAPSHOT_LIMIT + 15; i += 1) {
    cache.setHeaderSnapshot(`https://cdn.example.com/f-${i}.mp4`, { referer: "https://example.com/" }, 1, true);
  }
  assert.equal(cache.headersSnapshot().length, HEADER_SNAPSHOT_LIMIT);
});

test("absorb_master_manifest_sub_playlists_folds_duration_and_restores_on_remove", () => {
  const cache = new ResourceCache();
  const masterUrl = "https://cdn.example.com/master.m3u8";
  const videoSubUrl = "https://cdn.example.com/1080p.m3u8";
  const audioSubUrl = "https://cdn.example.com/audio.m3u8";
  const variants: StreamVariant[] = [
    { url: videoSubUrl, role: "video", videoWidth: 1920, videoHeight: 1080, mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028"' },
    { url: audioSubUrl, role: "audio", mime: "audio/mpegurl", label: "English" },
  ];

  cache.add(makeResource({ url: masterUrl, filename: "master.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 300 }));
  cache.add(makeResource({ url: videoSubUrl, filename: "1080p.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 200 }));
  cache.add(makeResource({ url: audioSubUrl, filename: "audio.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 100 }));
  cache.enrich([{ url: masterUrl }], { videoWidth: 1920, videoHeight: 1080, variants });
  cache.enrich([{ url: videoSubUrl }], { duration: 185, isLive: false });
  cache.enrich([{ url: audioSubUrl, mime: "audio/mpegurl" }], { duration: 185 });

  const beforeRemove = cache.popupResources(1);
  assert.equal(beforeRemove.current.length, 1);
  assert.equal(beforeRemove.current[0].url, masterUrl);
  assert.equal(beforeRemove.current[0].duration, 185);
  assert.equal(beforeRemove.current[0].isLive, false);

  cache.remove([`1:${masterUrl}`]);
  const afterRemove = cache.popupResources(1);
  assert.deepEqual(afterRemove.current.map((r) => r.url), [videoSubUrl, audioSubUrl]);
  assert.equal(cache.resourceByUrl(audioSubUrl)?.mime, "audio/mpegurl");
});

test("fold_master_manifest_avoids_contradictory_duration_and_live_flags", () => {
  const cache = new ResourceCache();

  const masterA = "https://cdn.example.com/master-a.m3u8";
  const liveChild = "https://cdn.example.com/live-child.m3u8";
  const vodChild = "https://cdn.example.com/vod-child.m3u8";
  cache.add(makeResource({ url: masterA, filename: "master-a.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 500 }));
  cache.add(makeResource({ url: liveChild, filename: "live-child.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 400 }));
  cache.add(makeResource({ url: vodChild, filename: "vod-child.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 300 }));
  cache.enrich([{ url: masterA }], { variants: [{ url: liveChild, role: "video" }, { url: vodChild, role: "video" }] });
  cache.enrich([{ url: liveChild }], { isLive: true });
  cache.enrich([{ url: vodChild }], { duration: 120 });

  const masterB = "https://cdn.example.com/master-b.m3u8";
  const liveChildB = "https://cdn.example.com/live-b.m3u8";
  cache.add(makeResource({ url: masterB, filename: "master-b.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 200 }));
  cache.add(makeResource({ url: liveChildB, filename: "live-b.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 100 }));
  cache.enrich([{ url: masterB }], { duration: 90, variants: [{ url: liveChildB, role: "video" }] });
  cache.enrich([{ url: liveChildB }], { isLive: true });

  const masterC = "https://cdn.example.com/master-c.m3u8";
  const vodChildC = "https://cdn.example.com/vod-c.m3u8";
  cache.add(makeResource({ url: masterC, filename: "master-c.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 90 }));
  cache.add(makeResource({ url: vodChildC, filename: "vod-c.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 80 }));
  cache.enrich([{ url: masterC }], { isLive: true, variants: [{ url: vodChildC, role: "video" }] });
  cache.enrich([{ url: vodChildC }], { duration: 75 });

  const { current } = cache.popupResources(1);
  const projA = current.find((r) => r.url === masterA);
  assert.equal(projA?.duration, 120);
  assert.notEqual(projA?.isLive, true);

  const projB = current.find((r) => r.url === masterB);
  assert.equal(projB?.duration, 90);
  assert.notEqual(projB?.isLive, true);

  const projC = current.find((r) => r.url === masterC);
  assert.equal(projC?.isLive, true);
  assert.equal(projC?.duration, undefined);
});

test("enrich_master_manifest_preserves_max_resolution_against_lower_abr_broadcast", () => {
  const cache = new ResourceCache();
  const masterUrl = "https://cdn.example.com/master.m3u8";
  cache.add(makeResource({ url: masterUrl, filename: "master.m3u8", mime: "application/vnd.apple.mpegurl" }));
  cache.enrich([{ url: masterUrl }], {
    videoWidth: 1920,
    videoHeight: 1080,
    variants: [{ url: "https://cdn.example.com/1080.m3u8", role: "video", videoWidth: 1920, videoHeight: 1080 }],
  });

  cache.enrich([{ url: masterUrl }], {
    sessionId: "v-1",
    videoWidth: 854,
    videoHeight: 480,
    thumbnailDataUrl: "data:image/webp;base64,MASTER",
    mediaLabel: "@author: Great clip",
  });

  const master = cache.resourceByUrl(masterUrl);
  assert.equal(master?.videoWidth, 1920);
  assert.equal(master?.videoHeight, 1080);
  assert.ok(master?.thumbnailId);
  assert.equal(master?.mediaLabel, "@author: Great clip");
});

test("mark_manifest_stream_parts_excludes_existing_and_late_segments_from_dash_pairing", () => {
  const cache = new ResourceCache();
  const playlistUrl = "https://cdn.example.com/live.m3u8";
  const existingPartUrl = "https://cdn.example.com/init.mp4";
  const latePartUrl = "https://cdn.example.com/seg-1.m4s";

  cache.add(makeResource({ url: playlistUrl, filename: "live.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 300 }));
  cache.add(makeResource({ url: existingPartUrl, filename: "init.mp4", mime: 'video/mp4; codecs="avc1"', sessionId: "v-1", capturedAt: 200 }));
  cache.enrich([{ url: playlistUrl }], { isLive: true, partUrls: [existingPartUrl, latePartUrl] });
  cache.add(makeResource({ url: latePartUrl, filename: "seg-1.m4s", mime: 'audio/mp4; codecs="mp4a"', sessionId: "v-1", capturedAt: 100 }));

  const { current } = cache.popupResources(1);
  assert.equal(current.find((r) => r.url === existingPartUrl)?.isStreamPart, true);
  assert.equal(current.find((r) => r.url === existingPartUrl)?.pairedAudioId, undefined);
  assert.equal(current.find((r) => r.url === latePartUrl)?.isStreamPart, true);
});

test("classify_hls_m4s_as_stream_part_without_breaking_standalone_dash_track_pairing", () => {
  const cache = new ResourceCache();
  const hlsVideoSeg = "https://x.example.com/seg-v.m4s";
  const hlsAudioSeg = "https://x.example.com/seg-a.m4s";
  cache.add(makeResource({ url: "https://x.example.com/pl.m3u8", filename: "pl.m3u8", mime: "application/vnd.apple.mpegurl", sessionId: "v-hls", capturedAt: 500 }));
  cache.add(makeResource({ url: hlsVideoSeg, filename: "seg-v.m4s", mime: 'video/mp4; codecs="avc1"', sessionId: "v-hls", capturedAt: 400 }));
  cache.add(makeResource({ url: hlsAudioSeg, filename: "seg-a.m4s", mime: 'audio/mp4; codecs="mp4a"', sessionId: "v-hls", capturedAt: 300 }));

  const dashVideoUrl = "https://bili.example.com/video-1080.m4s";
  const dashAudioUrl = "https://bili.example.com/audio-192k.m4s";
  cache.add(makeResource({ url: dashVideoUrl, filename: "video-1080.m4s", mime: 'video/mp4; codecs="hev1"', sessionId: "v-dash", capturedAt: 200 }));
  cache.add(makeResource({ url: dashAudioUrl, filename: "audio-192k.m4s", mime: 'audio/mp4; codecs="mp4a"', sessionId: "v-dash", capturedAt: 100 }));

  const { current } = cache.popupResources(1);
  assert.equal(current.find((r) => r.url === hlsVideoSeg)?.isStreamPart, true);
  assert.equal(current.find((r) => r.url === hlsAudioSeg)?.isStreamPart, true);
  assert.equal(current.find((r) => r.url === hlsVideoSeg)?.pairedAudioId, undefined);

  assert.equal(current.find((r) => r.url === dashVideoUrl)?.isStreamPart, undefined);
  assert.equal(current.find((r) => r.url === dashVideoUrl)?.pairedAudioId, `1:${dashAudioUrl}`);
});

test("classify_ts_as_stream_part_only_in_tabs_with_manifest", () => {
  const cache = new ResourceCache();
  const tab1Ts = "https://cdn.example.com/seg-1.ts";
  const tab2Ts = "https://direct.example.com/recording.ts";

  cache.add(makeResource({ tabId: 1, url: "https://cdn.example.com/stream.m3u8", filename: "stream.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 300 }));
  cache.add(makeResource({ tabId: 1, url: tab1Ts, filename: "seg-1.ts", mime: "video/mp2t", capturedAt: 200 }));
  cache.add(makeResource({ tabId: 2, url: tab2Ts, filename: "recording.ts", mime: "video/mp2t", capturedAt: 100 }));

  const { current, other } = cache.popupResources(1);
  assert.equal(current.find((r) => r.url === tab1Ts)?.isStreamPart, true);
  assert.equal(other.find((r) => r.url === tab2Ts)?.isStreamPart, undefined);
});

test("evict_overflow_drops_stream_parts_before_master_manifest", () => {
  const cache = new ResourceCache();
  const masterUrl = "https://cdn.example.com/master.m3u8";
  cache.add(makeResource({ url: masterUrl, filename: "master.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 100 }));

  for (let i = 0; i < RESOURCE_LIMIT + 30; i += 1) {
    cache.add(makeResource({
      url: `https://cdn.example.com/seg-${i}.ts`,
      filename: `seg-${i}.ts`,
      mime: "video/mp2t",
      isStreamPart: true,
      capturedAt: 200 + i,
    }));
  }

  assert.ok(cache.resourceByUrl(masterUrl));
  assert.equal(cache.resourcesForTab(1).length, RESOURCE_LIMIT);
});

test("queue_many_stream_parts_does_not_evict_pending_track_metadata", () => {
  const cache = new ResourceCache();
  const primaryUrl = "https://cdn.example.com/main.m4s";
  const initMapUrl = "https://cdn.example.com/init.mp4";
  const partUrls = [initMapUrl];
  for (let i = 0; i < 650; i += 1) {
    partUrls.push(`https://cdn.example.com/chunk-${i}.m4s`);
  }

  cache.enrich([{ url: primaryUrl, mime: 'video/mp4; codecs="avc1.640028"' }], {
    duration: 240,
    videoWidth: 1920,
    videoHeight: 1080,
    mediaLabel: "Main Track",
  });
  cache.enrich([], { partUrls });

  cache.add(makeResource({ url: primaryUrl, filename: "main.m4s", mime: "video/mp4" }));
  cache.add(makeResource({ url: initMapUrl, filename: "init.mp4", mime: "video/mp4" }));

  const primary = cache.resourceByUrl(primaryUrl);
  assert.equal(primary?.duration, 240);
  assert.equal(primary?.mediaLabel, "Main Track");
  assert.equal(cache.resourceByUrl(initMapUrl)?.isStreamPart, true);
});

test("redirect_migrates_pending_metadata_and_stream_part_marks", () => {
  const cache = new ResourceCache();
  const fromUrl = "https://cdn.example.com/short";
  const toUrl = "https://cdn.example.com/final.mp4";
  const partFrom = "https://cdn.example.com/part-short";
  const partTo = "https://cdn.example.com/part-final.m4s";

  cache.enrich([{ url: fromUrl, mime: 'video/mp4; codecs="avc1.640028"' }], { duration: 90, mediaLabel: "Clip" });
  cache.enrich([{ url: toUrl }], { videoWidth: 1280, videoHeight: 720 });
  cache.enrich([], { partUrls: [partFrom] });

  cache.setRedirect(fromUrl, toUrl);
  cache.setRedirect(partFrom, partTo);
  cache.add(makeResource({ url: toUrl, filename: "final.mp4", mime: "video/mp4" }));
  cache.add(makeResource({ url: partTo, filename: "part-final.m4s", mime: "video/mp4" }));

  const merged = cache.resourceByUrl(toUrl);
  assert.equal(merged?.mime, 'video/mp4; codecs="avc1.640028"');
  assert.equal(merged?.duration, 90);
  assert.equal(merged?.videoWidth, 1280);
  assert.equal(merged?.mediaLabel, "Clip");
  assert.equal(cache.resourceByUrl(partTo)?.isStreamPart, true);
});

test("load_snapshot_merges_inflight_captures_and_replays_pending_metadata", () => {
  const cache = new ResourceCache();
  const masterUrl = "https://cdn.example.com/master.m3u8";
  const pendingUrl = "https://cdn.example.com/restored.mp4";
  const partUrl = "https://cdn.example.com/restored-seg.m4s";

  cache.add(makeResource({ url: masterUrl, filename: "master.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 5000 }));
  cache.enrich([{ url: pendingUrl, mime: 'video/mp4; codecs="hev1"' }], { duration: 55 });
  cache.enrich([], { partUrls: [partUrl] });

  cache.load({
    resources: {
      "1": [
        makeResource({
          url: masterUrl,
          filename: "master.m3u8",
          mime: 'application/vnd.apple.mpegurl; codecs="avc1"',
          duration: 180,
          videoWidth: 1920,
          videoHeight: 1080,
          thumbnailId: "thumb-1",
          mediaLabel: "Saved Title",
          variants: [{ url: "https://cdn.example.com/1080.m3u8", role: "video", videoWidth: 1920, videoHeight: 1080 }],
          isProbed: true,
          sentToDesktopAt: 4000,
          capturedAt: 3000,
        }),
        makeResource({ url: pendingUrl, filename: "restored.mp4", mime: "video/mp4", capturedAt: 2000 }),
        makeResource({ url: partUrl, filename: "restored-seg.m4s", mime: "video/mp4", capturedAt: 1000 }),
      ],
    },
    headers: [],
    thumbnails: { "thumb-1": "data:image/webp;base64,SAVED" },
  });

  const master = cache.resourceByUrl(masterUrl);
  assert.equal(master?.thumbnailId, "thumb-1");
  assert.equal(master?.mediaLabel, "Saved Title");
  assert.equal(master?.duration, 180);
  assert.equal(master?.isProbed, true);
  assert.equal(master?.sentToDesktopAt, 4000);
  assert.equal(master?.capturedAt, 5000);

  const restored = cache.resourceByUrl(pendingUrl);
  assert.equal(restored?.mime, 'video/mp4; codecs="hev1"');
  assert.equal(restored?.duration, 55);
  assert.equal(cache.resourceByUrl(partUrl)?.isStreamPart, true);
});

test("project_popup_resources_skips_pairing_bare_mp4_with_unrelated_ui_audio", () => {
  const cache = new ResourceCache();
  const progressiveVideo = "https://vdn3.vzuu.com/HD/demo.mp4";
  const uiSound = "https://static.example.com/1632738186715.wav";

  cache.add(makeResource({ url: progressiveVideo, filename: "demo.mp4", mime: "video/mp4", duration: 30.6, sessionId: "0:v-1", capturedAt: 200 }));
  cache.add(makeResource({ url: uiSound, filename: "1632738186715.wav", mime: "audio/x-wav", size: 85_000, sessionId: "0:v-1", capturedAt: 100 }));

  const { current } = cache.popupResources(1);
  assert.equal(current.find((r) => r.url === progressiveVideo)?.pairedAudioId, undefined);
});

test("enrich_preserves_muxed_composition_and_single_file_duration_against_element_broadcast", () => {
  const cache = new ResourceCache();
  const url = "https://cdn.example.com/movie.mp4";
  cache.add(makeResource({ url, filename: "movie.mp4", mime: "video/mp4" }));

  cache.enrich([{ url, mime: 'video/mp4; codecs="avc1,mp4a"' }], { trackComposition: "muxed", duration: 42.5 });
  cache.enrich([{ url, mime: 'video/mp4; codecs="avc1"' }], { trackComposition: "video_only", duration: 99, sessionId: "0:v-1" });

  const saved = cache.resourceByUrl(url);
  assert.equal(saved?.mime, 'video/mp4; codecs="avc1,mp4a"');
  assert.equal(saved?.trackComposition, "muxed");
  assert.equal(saved?.duration, 42.5);
});

test("project_popup_resources_pairs_dash_tracks_by_asset_key_when_session_missing_and_rejects_duration_mismatch", () => {
  const cache = new ResourceCache();
  const douyinVideo = "https://v3-web.douyinvod.com/media-video-hvc1/clip.mp4?__vid=7360c8a0&webid=browser-1";
  const douyinAudio = "https://v3-web.douyinvod.com/media-audio-und-mp4a/clip.mp4?__vid=7360c8a0&webid=browser-1";
  const otherDouyinVideo = "https://v3-web.douyinvod.com/media-video-hvc1/other.mp4?__vid=9999aaaa&webid=browser-1";
  const mismatchedVideo = "https://cdn.bilivideo.com/upgcxcode/1/2/998877/30080.m4s";
  const mismatchedAudio = "https://cdn.bilivideo.com/upgcxcode/1/2/998877/30280.m4s";
  const probedVideo = "https://cdn.bilivideo.com/upgcxcode/1/2/112233/30080.m4s";
  const probedAudio = "https://cdn.bilivideo.com/upgcxcode/1/2/112233/30280.m4s";

  cache.add(makeResource({ url: douyinVideo, filename: "clip.mp4", mime: 'video/mp4; codecs="hvc1"', duration: 15, capturedAt: 500 }));
  cache.add(makeResource({ url: douyinAudio, filename: "clip.mp4", mime: 'audio/mp4; codecs="mp4a"', duration: 15.2, size: 300_000, capturedAt: 400 }));
  cache.add(makeResource({ url: otherDouyinVideo, filename: "other.mp4", mime: 'video/mp4; codecs="hvc1"', duration: 15, capturedAt: 350 }));
  cache.add(makeResource({ url: mismatchedVideo, filename: "30080.m4s", mime: 'video/mp4; codecs="avc1"', duration: 120, capturedAt: 300 }));
  cache.add(makeResource({ url: mismatchedAudio, filename: "30280.m4s", mime: 'audio/mp4; codecs="mp4a"', duration: 5, size: 100_000, capturedAt: 250 }));
  cache.add(makeResource({ url: probedVideo, filename: "30080.m4s", mime: "video/mp4", trackComposition: "video_only", duration: 60, capturedAt: 200 }));
  cache.add(makeResource({ url: probedAudio, filename: "30280.m4s", mime: "audio/mp4", duration: 60, size: 200_000, capturedAt: 100 }));

  const { current } = cache.popupResources(1);
  assert.equal(current.find((r) => r.url === douyinVideo)?.pairedAudioId, `1:${douyinAudio}`);
  assert.equal(current.find((r) => r.url === otherDouyinVideo)?.pairedAudioId, undefined);
  assert.equal(current.find((r) => r.url === mismatchedVideo)?.pairedAudioId, undefined);
  assert.equal(current.find((r) => r.url === probedVideo)?.pairedAudioId, `1:${probedAudio}`);
});

test("enrich_pending_muxed_video_keeps_dimensions_and_thumbnail_when_conflicting_audio_arrives", () => {
  const cache = new ResourceCache();
  const url = "https://cdn.example.com/pending-muxed.mp4";
  cache.enrich([{ url, mime: 'video/mp4; codecs="avc1,mp4a"' }], {
    trackComposition: "muxed",
    videoWidth: 1920,
    videoHeight: 1080,
    thumbnailDataUrl: "data:image/webp;base64,KEEP",
  });
  cache.enrich([{ url, mime: 'audio/mp4; codecs="mp4a"' }], { trackComposition: "audio_only" });
  cache.add(makeResource({ url, filename: "pending-muxed.mp4", mime: "video/mp4" }));

  const saved = cache.resourceByUrl(url);
  assert.equal(saved?.trackComposition, "muxed");
  assert.equal(saved?.videoWidth, 1920);
  assert.equal(saved?.videoHeight, 1080);
  assert.ok(saved?.thumbnailId);
});

test("enrich_updates_same_session_mse_duration_while_protecting_file_sourced_duration", () => {
  const cache = new ResourceCache();
  const videoUrl = "https://cdn.example.com/dash-v.m4s";
  const audioUrl = "https://cdn.example.com/dash-a.m4s";
  cache.add(makeResource({ url: videoUrl, filename: "dash-v.m4s", mime: 'video/mp4; codecs="avc1"', capturedAt: 200 }));
  cache.add(makeResource({ url: audioUrl, filename: "dash-a.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 500_000, capturedAt: 100 }));

  cache.enrich([{ url: videoUrl }], { duration: 4, sessionId: "0:v-1" });
  cache.enrich([{ url: videoUrl }, { url: audioUrl }], { duration: 600, sessionId: "0:v-1" });

  assert.equal(cache.resourceByUrl(videoUrl)?.duration, 600);
  assert.equal(cache.resourceByUrl(audioUrl)?.duration, 600);
  assert.equal(cache.popupResources(1).current.find((r) => r.url === videoUrl)?.pairedAudioId, `1:${audioUrl}`);

  const fileUrl = "https://cdn.example.com/standalone.mp4";
  cache.add(makeResource({ url: fileUrl, filename: "standalone.mp4", mime: "video/mp4", capturedAt: 50 }));
  cache.enrich([{ url: fileUrl }], { duration: 42 });
  cache.enrich([{ url: fileUrl }], { duration: 99, sessionId: "0:v-2" });
  assert.equal(cache.resourceByUrl(fileUrl)?.duration, 42);
});

test("add_and_enrich_preserve_confirmed_audio_mime_and_upgrade_muxed_composition", () => {
  const cache = new ResourceCache();
  const audioUrl = "https://cdn.example.com/range-audio.m4s";
  cache.add(makeResource({ url: audioUrl, filename: "range-audio.m4s", mime: "audio/mp4", capturedAt: 100 }));
  cache.add(makeResource({ url: audioUrl, filename: "range-audio.m4s", mime: "video/mp4", size: 2_000_000, capturedAt: 200 }));
  assert.equal(cache.resourceByUrl(audioUrl)?.mime, "audio/mp4");

  const muxedUrl = "https://cdn.example.com/upgraded.mp4";
  cache.add(makeResource({ url: muxedUrl, filename: "upgraded.mp4", mime: "audio/mp4", trackComposition: "audio_only", capturedAt: 100 }));
  cache.enrich([{ url: muxedUrl, mime: 'video/mp4; codecs="avc1.640028,mp4a.40.2"' }], {});
  assert.equal(cache.resourceByUrl(muxedUrl)?.trackComposition, "muxed");
});

test("project_popup_resources_prefers_keyed_asset_audio_over_unkeyed_session_audio", () => {
  const cache = new ResourceCache();
  const videoUrl = "https://cdn.bilivideo.com/upgcxcode/1/2/556677/30080.m4s";
  const matchedAudioUrl = "https://cdn.bilivideo.com/upgcxcode/1/2/556677/30280.m4s";
  const unkeyedAudioUrl = "https://cdn.example.com/bgm-huge.m4a";

  cache.add(makeResource({ url: videoUrl, filename: "30080.m4s", mime: 'video/mp4; codecs="avc1"', sessionId: "0:v-1", capturedAt: 300 }));
  cache.add(makeResource({ url: matchedAudioUrl, filename: "30280.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 500_000, sessionId: "0:v-1", capturedAt: 200 }));
  cache.add(makeResource({ url: unkeyedAudioUrl, filename: "bgm-huge.m4a", mime: 'audio/mp4; codecs="mp4a"', size: 5_000_000, sessionId: "0:v-1", capturedAt: 100 }));

  const { current } = cache.popupResources(1);
  assert.equal(current.find((r) => r.url === videoUrl)?.pairedAudioId, `1:${matchedAudioUrl}`);
});
