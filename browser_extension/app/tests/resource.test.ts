import assert from "node:assert/strict";
import test from "node:test";

import {RESOURCE_LIMIT} from "../src/background/constants";
import {
  buildInvertedSelection, buildResourceView, hydratePopupResources, mergeBlockReason, primaryResourceCount,
  Resource, type ResourceInput, sortResourcesForMerge, TabResources, taskTitleForResources,
  toCaptureFilename, toTaskTitle, updateSelection,
} from "../src/models/resource";
import {LIVE_DURATION, type StreamVariant} from "../src/shared/types";

type ResourceOverrides = Partial<ResourceInput> & Partial<Pick<
  Resource,
  "width" | "height" | "duration" | "thumbnailId" | "isStreamPart" | "isProbed" | "isSent" | "hasVideo" | "hasAudio" | "pairedAudio"
>>;

function buildInput(overrides: Partial<ResourceInput> = {}): ResourceInput {
  return {
    tabId: 1,
    url: "https://cdn.example.com/video.mp4",
    pageUrl: "https://example.com/watch",
    pageTitle: "Demo Page",
    filename: "video.mp4",
    mime: "video/mp4",
    size: 1024 * 1024,
    canUseRange: true,
    requestHeaders: { referer: "https://example.com/", cookie: "sid=secret" },
    capturedAt: 1000,
    ...overrides,
  };
}

function buildResource(overrides: ResourceOverrides = {}): Resource {
  const resource = new Resource(buildInput({ pageTitle: "Sample Video", size: 5_000_000, ...overrides }));
  const { width, height, duration, thumbnailId, isStreamPart, isProbed, isSent, hasVideo, hasAudio, pairedAudio } = overrides;
  Object.assign(
    resource,
    Object.fromEntries(Object.entries({ width, height, duration, thumbnailId, isStreamPart, isProbed, isSent, hasVideo, hasAudio, pairedAudio }).filter(([, v]) => v !== undefined)),
  );
  return resource;
}

test("to_task_title_strips_illegal_characters_and_caps_at_80_code_points_without_splitting_emoji", () => {
  assert.equal(toTaskTitle('  foo:bar/baz?*"<>|  '), "foo bar baz");
  assert.equal(toTaskTitle("视频标题截断..."), "视频标题截断");
  assert.equal(toTaskTitle(`${"a".repeat(78)} .${"b".repeat(30)}`), "a".repeat(78));

  const truncated = toTaskTitle(`${"a".repeat(79)}🎬视频`);
  assert.equal(truncated, `${"a".repeat(79)}🎬`);
  assert.equal(Buffer.from(truncated, "utf8").toString("utf8"), truncated);
  assert.equal(toTaskTitle("标题\uD83D结尾"), "标题结尾");
});

test("to_task_name_prefers_media_label_over_page_title_and_filename_and_falls_back_to_audio_label", () => {
  assert.equal(taskTitleForResources([buildResource({ mediaLabel: "实拍视频标题", pageTitle: "抖音精选" })]), "实拍视频标题");
  assert.equal(taskTitleForResources([buildResource({ mediaLabel: "", pageTitle: "页面标题" })]), "页面标题");
  assert.equal(taskTitleForResources([buildResource({ mediaLabel: "", pageTitle: "", filename: "clip_01.mp4" })]), "clip_01");
  assert.equal(
    taskTitleForResources([buildResource({ mediaLabel: "", pageTitle: "", filename: "resource", url: "https://cdn.example.com/" })], "merged-media"),
    "merged-media",
  );

  const video = buildResource({ mediaLabel: "", pageTitle: "抖音精选" });
  const audio = buildResource({ url: "https://cdn.example.com/a.m4a", mediaLabel: "音轨带的真实标题...", pageTitle: "抖音精选", mime: "audio/mp4" });
  assert.equal(taskTitleForResources([video, audio], "merged-media"), "音轨带的真实标题");
});

test("to_task_name_resolves_manifest_pdf_and_mkv_extensions_and_ignores_script_or_numeric_suffixes", () => {
  const hls = buildResource({ url: "https://cdn.example.com/master.m3u8?token=1", filename: "master.m3u8", mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028"', mediaLabel: "直播回放 v2.0" });
  assert.equal(taskTitleForResources([hls]), "直播回放 v2.0");
  assert.equal(hls.toTaskName(), "直播回放 v2.0.m3u8");

  const mpd = buildResource({ url: "https://cdn.example.com/stream", filename: "stream", mime: 'application/dash+xml; codecs="avc1.640028,mp4a.40.2"', mediaLabel: "DASH 视频" });
  assert.equal(taskTitleForResources([mpd]), "DASH 视频");
  assert.equal(mpd.toTaskName(), "DASH 视频.mpd");

  assert.equal(buildResource({ url: "https://cdn.example.com/video.php?id=123", filename: "video.php", mime: "video/mp4", mediaLabel: "演示视频" }).toTaskName(), "演示视频.mp4");
  assert.equal(buildResource({ url: "https://cdn.example.com/stream", filename: "stream.5", mime: "video/mp4", mediaLabel: "Ghost Downloader 3.5 发布" }).toTaskName(), "Ghost Downloader 3.5 发布.mp4");
  assert.equal(buildResource({ url: "https://cdn.example.com/download?id=1", filename: "download", mime: "application/pdf", pageTitle: "Annual Report" }).toTaskName(), "Annual Report.pdf");
  assert.equal(buildResource({ url: "https://cdn.example.com/play?id=2", filename: "play", mime: "video/x-matroska", mediaLabel: "电影片段" }).toTaskName(), "电影片段.mkv");

  assert.equal(toCaptureFilename({ url: "https://cdn.example.com/play", filename: "clip", mime: "video/mp4" }), "clip.mp4");
  assert.equal(toCaptureFilename({ url: "https://cdn.example.com/play", filename: "Release v2.0", ext: "mkv" }), "Release v2.0.mkv");
  assert.equal(toCaptureFilename({ url: "https://cdn.example.com/index.m3u8", mime: "application/vnd.apple.mpegurl" }), "index.m3u8");
});

test("build_resource_identifies_audio_codec_under_video_mime_and_keeps_muxed_m4s_as_video", () => {
  const tiktokAudio = buildResource({ url: "https://cdn.example.com/a.m4s", filename: "a.m4s", mime: 'video/mp4; codecs="mp4a.40.2"' });
  assert.equal(tiktokAudio.mime, "audio/mp4");
  assert.equal(tiktokAudio.kind, "audio");
  assert.equal(tiktokAudio.confirmedRole, "audio");

  const muxedM4s = buildResource({ url: "https://cdn.example.com/audio/clip.m4s", filename: "audio-clip.m4s", mime: 'video/mp4; codecs="avc1.640028,mp4a.40.2"' });
  assert.equal(muxedM4s.isMuxed, true);
  assert.equal(muxedM4s.kind, "video");
  assert.equal(muxedM4s.confirmedRole, "video");
});

test("can_probe_and_can_preview_skip_complete_probed_manifest_blob_and_huge_unseekable_resources", () => {
  assert.equal(buildResource({ url: "https://cdn.example.com/1.mp4", filename: "1.mp4" }).canProbe, true);
  assert.equal(buildResource({ thumbnailId: "t1", width: 1920, height: 1080, duration: 90 }).canProbe, false);
  assert.equal(buildResource({ isProbed: true, width: 1920, height: 1080, duration: 90 }).canProbe, false);
  assert.equal(buildResource({ isProbed: true }).canProbe, false);
  assert.equal(buildResource({ thumbnailId: "t2", width: 0, height: 1080, duration: 90 }).canProbe, true);

  const m3u8 = buildResource({ url: "https://cdn.example.com/master.m3u8", filename: "master.m3u8", mime: "application/vnd.apple.mpegurl" });
  assert.equal(m3u8.canProbe, true);
  assert.equal(m3u8.canPreview, false);
  m3u8.isProbed = true;
  assert.equal(m3u8.canProbe, false);

  const blobVideo = buildResource({ url: "blob:https://example.com/id-1", filename: "video.mp4" });
  assert.equal(blobVideo.canProbe, false);
  assert.equal(blobVideo.canPreview, false);

  const hugeUnseekable = buildResource({ canUseRange: false, size: 60 * 1024 * 1024 });
  assert.equal(hugeUnseekable.canProbe, false);
  assert.equal(hugeUnseekable.canPreview, true);
});

test("match_and_sort_for_merge_blocks_same_role_and_manifests_while_ordering_video_before_audio", () => {
  const v1 = buildResource({ url: "https://cdn.example.com/v1.m4s", filename: "v1.m4s", mime: 'video/mp4; codecs="avc1"', size: 12_000_000 });
  const v2 = buildResource({ url: "https://cdn.example.com/v2.m4s", filename: "v2.m4s", mime: 'video/mp4; codecs="hev1"', size: 8_000_000 });
  const a1 = buildResource({ url: "https://cdn.example.com/a1.m4s", filename: "a1.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 1_500_000 });
  const a2 = buildResource({ url: "https://cdn.example.com/a2.mp3", filename: "a2.mp3", mime: "audio/mpeg", size: 1_000_000 });
  const bareTrack = buildResource({ url: "https://cdn.example.com/track.mp4", filename: "track.mp4", mime: "video/mp4", size: 800_000 });
  const bigBareTrack = buildResource({ url: "https://cdn.example.com/big.mp4", filename: "big.mp4", mime: "video/mp4", size: 9_000_000 });
  const partVideo = buildResource({ url: "https://cdn.example.com/seg.m4s", filename: "seg.m4s", mime: 'video/mp4; codecs="avc1"', isStreamPart: true, size: 4_000_000 });
  const m3u8 = buildResource({ url: "https://cdn.example.com/master.m3u8", filename: "master.m3u8", mime: "application/vnd.apple.mpegurl" });
  const pdf = buildResource({ url: "https://cdn.example.com/doc.pdf", filename: "doc.pdf", mime: "application/pdf" });
  const pdfOctet = buildResource({ url: "https://cdn.example.com/report.pdf", filename: "report.pdf", mime: "application/octet-stream" });
  const douyinVideo = buildResource({ url: "https://v3-web.douyinvod.com/media-video-hvc1/stream?__vid=abc", filename: "stream", mime: "application/octet-stream", size: 10_000_000 });
  const douyinAudio = buildResource({ url: "https://v3-web.douyinvod.com/media-audio-und-mp4a/stream?__vid=abc", filename: "stream", mime: "application/octet-stream", size: 1_000_000 });

  assert.equal(mergeBlockReason([v1]), "count");
  assert.equal(mergeBlockReason([v1, pdf]), "unsupported");
  assert.equal(mergeBlockReason([v1, pdfOctet]), "unsupported");
  assert.equal(mergeBlockReason([v1, m3u8]), "unsupported");
  assert.equal(mergeBlockReason([v1, v2]), "same_role");
  assert.equal(mergeBlockReason([a1, a2]), "same_role");
  assert.equal(mergeBlockReason([v1, a1]), null);
  assert.equal(mergeBlockReason([v1, bareTrack]), null);
  assert.equal(mergeBlockReason([partVideo, a1]), null);
  assert.equal(mergeBlockReason([douyinVideo, douyinAudio]), null);

  assert.deepEqual(sortResourcesForMerge([a1, v1]).map((r) => r.url), [v1.url, a1.url]);
  assert.deepEqual(sortResourcesForMerge([bareTrack, bigBareTrack]).map((r) => r.url), [bigBareTrack.url, bareTrack.url]);
  assert.deepEqual(sortResourcesForMerge([douyinAudio, douyinVideo]).map((r) => r.url), [douyinVideo.url, douyinAudio.url]);
});

test("build_resource_view_sorts_by_resolution_and_duration_with_unknowns_last", () => {
  const r720Portrait = buildResource({ url: "https://cdn.example.com/720p.mp4", width: 720, height: 1280, duration: 120, capturedAt: 10 });
  const r1080Landscape = buildResource({ url: "https://cdn.example.com/1080p.mp4", width: 1920, height: 1080, duration: 60, capturedAt: 20 });
  const rUnknown = buildResource({ url: "https://cdn.example.com/unk.mp4", capturedAt: 30 });
  const rZeroWidth = buildResource({ url: "https://cdn.example.com/zero-w.mp4", width: 0, height: 1080, duration: 45, capturedAt: 25 });
  const liveStream = buildResource({ url: "https://cdn.example.com/live.m3u8", filename: "live.m3u8", mime: "application/vnd.apple.mpegurl", duration: LIVE_DURATION, capturedAt: 15 });

  const descRes = buildResourceView([r720Portrait, rUnknown, rZeroWidth, r1080Landscape], { kind: "all", text: "", sort: { field: "resolution", direction: "desc" } });
  assert.deepEqual(descRes.resources.map((r) => r.url), [r1080Landscape.url, r720Portrait.url, rUnknown.url, rZeroWidth.url]);

  const ascRes = buildResourceView([r720Portrait, rUnknown, rZeroWidth, r1080Landscape], { kind: "all", text: "", sort: { field: "resolution", direction: "asc" } });
  assert.deepEqual(ascRes.resources.map((r) => r.url), [r720Portrait.url, r1080Landscape.url, rUnknown.url, rZeroWidth.url]);

  const ascDur = buildResourceView([r720Portrait, rUnknown, liveStream, r1080Landscape], { kind: "all", text: "", sort: { field: "duration", direction: "asc" } });
  assert.deepEqual(ascDur.resources.map((r) => r.url), [r1080Landscape.url, r720Portrait.url, rUnknown.url, liveStream.url]);
});

test("build_resource_view_hides_paired_dash_audio_in_all_and_video_while_keeping_it_in_audio_and_search", () => {
  const tab = new TabResources(1);
  const [vUrl, a1Url, a2Url] = ["https://cdn.example.com/30080.m4s", "https://cdn.example.com/30280.m4s", "https://cdn.example.com/bgm.mp3"];
  tab.add(buildInput({ url: vUrl, filename: "30080.m4s", mime: 'video/mp4; codecs="avc1.640028"', capturedAt: 200 }));
  tab.add(buildInput({ url: a1Url, filename: "30280.m4s", mime: 'audio/mp4; codecs="mp4a.40.2"', capturedAt: 100 }));
  tab.add(buildInput({ url: a2Url, filename: "bgm.mp3", mime: "audio/mpeg", capturedAt: 50 }));
  tab.update([{ url: vUrl }, { url: a1Url }], { sessionId: "v-1" });

  const items = hydratePopupResources(tab.toPopupData());
  const [vId, a1Id, a2Id] = [`1:${vUrl}`, `1:${a1Url}`, `1:${a2Url}`];

  const allView = buildResourceView(items, { kind: "all", text: "", sort: { field: "time", direction: "desc" } });
  assert.equal(allView.primaryCount, 2);
  assert.equal(primaryResourceCount(items), 2);
  assert.deepEqual(allView.resources.map((r) => r.id), [vId, a2Id]);
  assert.deepEqual(allView.kindCounts, [{ kind: "all", count: 2 }, { kind: "video", count: 1 }, { kind: "audio", count: 2 }]);

  const videoView = buildResourceView(items, { kind: "video", text: "", sort: { field: "time", direction: "desc" } });
  assert.deepEqual(videoView.resources.map((r) => r.id), [vId]);

  const audioView = buildResourceView(items, { kind: "audio", text: "", sort: { field: "time", direction: "desc" } });
  assert.deepEqual(audioView.resources.map((r) => r.id), [a1Id, a2Id]);
  assert.equal(audioView.absorbedAudioIds.has(a1Id), true);
  assert.equal(audioView.absorbedAudioIds.has(a2Id), false);

  const audioSearchView = buildResourceView(items, { kind: "all", text: "30280", sort: { field: "time", direction: "desc" } });
  assert.deepEqual(audioSearchView.kindCounts, [{ kind: "all", count: 1 }, { kind: "audio", count: 1 }]);
  assert.deepEqual(audioSearchView.resources.map((r) => r.id), [a1Id]);
});

test("build_resource_view_separates_stream_parts_matches_media_label_and_disambiguates_duplicates", () => {
  const items = [
    buildResource({ url: "https://video.twimg.com/ext_tw_video/12345/pl/master.m3u8", filename: "master.m3u8", mime: "application/vnd.apple.mpegurl", pageTitle: "X / Home", mediaLabel: "@alice: Launching the new rocket today!", capturedAt: 300 }),
    buildResource({ url: "https://cdn.example.com/720p.m3u8", filename: "720p.m3u8", mime: "application/vnd.apple.mpegurl", pageTitle: "Concert Live", isStreamPart: true, capturedAt: 250 }),
    buildResource({ url: "https://cdn.example.com/init.mp4", filename: "init.mp4", mime: "video/mp4", isStreamPart: true, capturedAt: 200 }),
    buildResource({ url: "https://cdn.example.com/seg001.ts", filename: "seg001.ts", mime: "video/mp2t", isStreamPart: true, capturedAt: 150 }),
    buildResource({ tabId: 2, url: "https://other.example.com/clip.ts", filename: "clip.ts", mime: "video/mp2t", pageTitle: "Concert Live", capturedAt: 100 }),
  ];

  assert.equal(items[0].displayTitle, "@alice: Launching the new rocket today!");
  const plainManifest = buildResource({ url: "https://cdn.example.com/playlist.m3u8", filename: "playlist.m3u8", mime: "application/vnd.apple.mpegurl", pageTitle: "Concert Live" });
  assert.equal(plainManifest.displayTitle, "Concert Live");

  const view = buildResourceView(items, { kind: "all", text: "", sort: { field: "time", direction: "desc" } });
  assert.equal(view.primaryCount, 2);
  assert.deepEqual(view.resources.map((r) => r.filename), ["master.m3u8", "clip.ts"]);
  assert.deepEqual(view.streamParts.map((r) => r.filename), ["720p.m3u8", "init.mp4", "seg001.ts"]);

  const searched = buildResourceView([items[0], plainManifest], { kind: "all", text: "rocket alice", sort: { field: "time", direction: "desc" } });
  assert.deepEqual(searched.resources.map((r) => r.id), [items[0].id]);

  const byNameA = buildResource({ url: "https://cdn1.example.com/30080.m4s", filename: "30080.m4s", pageTitle: "Same Title" });
  const byNameB = buildResource({ url: "https://cdn2.example.com/30064.m4s", filename: "30064.m4s", pageTitle: "Same Title" });
  const viewByName = buildResourceView([byNameA, byNameB], { kind: "all", text: "", sort: { field: "time", direction: "desc" } });
  assert.equal(viewByName.disambiguatorById.get(byNameA.id), "30080.m4s");
  assert.equal(viewByName.disambiguatorById.get(byNameB.id), "30064.m4s");

  const byHostA = buildResource({ url: "https://mirror1.bilivideo.com/100028.m4s", filename: "100028.m4s", pageTitle: "Mirror Title" });
  const byHostB = buildResource({ url: "https://mirror2.bilivideo.cn/100028.m4s", filename: "100028.m4s", pageTitle: "Mirror Title" });
  const viewByHost = buildResourceView([byHostA, byHostB], { kind: "all", text: "", sort: { field: "time", direction: "desc" } });
  assert.equal(viewByHost.disambiguatorById.get(byHostA.id), "mirror1.bilivideo.com");
  assert.equal(viewByHost.disambiguatorById.get(byHostB.id), "mirror2.bilivideo.cn");
});

test("update_before_add_applies_pending_patch_keeps_part_queue_separate_and_clears_stale_audio_dimensions", () => {
  const tab = new TabResources(1);
  const clipUrl = "https://cdn.example.com/clip.m4s";
  const initMapUrl = "https://cdn.example.com/init.mp4";
  const partUrls = [initMapUrl, ...Array.from({ length: 650 }, (_, i) => `https://cdn.example.com/chunk-${i}.m4s`)];

  tab.update([{ url: clipUrl, mime: 'video/mp4; codecs="hev1.1.6"' }], {
    duration: 107, width: 1920, height: 1080, sessionId: "v-1", thumbnailId: "thumb-1", mediaLabel: "Main Track",
  });
  tab.update([], { partUrls });

  const clip = tab.add(buildInput({ url: clipUrl, filename: "clip.m4s", mime: "video/mp4" }));
  const initPart = tab.add(buildInput({ url: initMapUrl, filename: "init.mp4", mime: "video/mp4" }));
  const { mime, codec, width, height, duration, sessionId, thumbnailId, mediaLabel } = clip;
  assert.deepEqual(
    { mime, codec, width, height, duration, sessionId, thumbnailId, mediaLabel },
    { mime: "video/mp4", codec: "HEVC", width: 1920, height: 1080, duration: 107, sessionId: "v-1", thumbnailId: "thumb-1", mediaLabel: "Main Track" },
  );
  assert.equal(initPart.isStreamPart, true);

  const audioUrl = "https://cdn.example.com/audio.m4s";
  tab.add(buildInput({ url: audioUrl, filename: "audio.m4s", mime: "video/mp4" }));
  tab.update([{ url: audioUrl }], { width: 1280, height: 720, thumbnailId: "stale-thumb" });
  tab.update([{ url: audioUrl, mime: 'video/mp4; codecs="mp4a.40.2"' }], { duration: 60 });

  const audio = tab.resourceByUrl(audioUrl)!;
  assert.deepEqual(
    { mime: audio.mime, duration: audio.duration, width: audio.width, height: audio.height, thumbnailId: audio.thumbnailId },
    { mime: "audio/mp4", duration: 60, width: 0, height: 0, thumbnailId: "" },
  );
});

test("update_protects_muxed_flags_confirmed_audio_mime_and_file_duration_rank", () => {
  const tab = new TabResources(1);
  const pendingMuxedUrl = "https://cdn.example.com/pending-muxed.mp4";
  tab.update([{ url: pendingMuxedUrl, mime: 'video/mp4; codecs="avc1,mp4a"' }], {
    hasVideo: true, hasAudio: true, width: 1920, height: 1080, thumbnailId: "thumb-keep", duration: 42.5, durationRank: 2,
  });
  tab.update([{ url: pendingMuxedUrl, mime: 'audio/mp4; codecs="mp4a"' }], {
    hasVideo: false, hasAudio: true, duration: 99, durationRank: 1, sessionId: "0:v-1",
  });
  const pending = tab.add(buildInput({ url: pendingMuxedUrl, filename: "pending-muxed.mp4", mime: "video/mp4" }));
  assert.deepEqual(
    { isMuxed: pending.isMuxed, width: pending.width, height: pending.height, thumbnailId: pending.thumbnailId, duration: pending.duration },
    { isMuxed: true, width: 1920, height: 1080, thumbnailId: "thumb-keep", duration: 42.5 },
  );

  const [dashVideoUrl, dashAudioUrl] = ["https://cdn.example.com/dash-v.m4s", "https://cdn.example.com/dash-a.m4s"];
  tab.add(buildInput({ url: dashVideoUrl, filename: "dash-v.m4s", mime: 'video/mp4; codecs="avc1"', capturedAt: 200 }));
  tab.add(buildInput({ url: dashAudioUrl, filename: "dash-a.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 500_000, capturedAt: 100 }));
  tab.update([{ url: dashVideoUrl }], { duration: 4, durationRank: 1, sessionId: "0:v-1" });
  tab.update([{ url: dashVideoUrl }, { url: dashAudioUrl }], { duration: 600, durationRank: 1, sessionId: "0:v-1" });
  assert.equal(tab.resourceByUrl(dashVideoUrl)?.duration, 600);
  assert.equal(tab.resourceByUrl(dashAudioUrl)?.duration, 600);
  assert.equal(tab.toPopupData().find((r) => r.url === dashVideoUrl)?.pairedAudioId, `1:${dashAudioUrl}`);

  const fileUrl = "https://cdn.example.com/standalone.mp4";
  tab.add(buildInput({ url: fileUrl, filename: "standalone.mp4", mime: "video/mp4", capturedAt: 50 }));
  tab.update([{ url: fileUrl }], { duration: 42, durationRank: 2 });
  tab.update([{ url: fileUrl }], { duration: 99, durationRank: 1, sessionId: "0:v-2" });
  assert.equal(tab.resourceByUrl(fileUrl)?.duration, 42);

  const rangeAudioUrl = "https://cdn.example.com/range-audio.m4s";
  tab.add(buildInput({ url: rangeAudioUrl, filename: "range-audio.m4s", mime: "audio/mp4", capturedAt: 100 }));
  tab.add(buildInput({ url: rangeAudioUrl, filename: "range-audio.m4s", mime: "video/mp4", size: 2_000_000, capturedAt: 200 }));
  assert.equal(tab.resourceByUrl(rangeAudioUrl)?.mime, "audio/mp4");

  const upgradedUrl = "https://cdn.example.com/upgraded.mp4";
  tab.add(buildInput({ url: upgradedUrl, filename: "upgraded.mp4", mime: "audio/mp4", capturedAt: 100 }));
  tab.update([{ url: upgradedUrl, mime: 'video/mp4; codecs="avc1.640028,mp4a.40.2"' }], {});
  assert.equal(tab.resourceByUrl(upgradedUrl)?.isMuxed, true);
  assert.equal(tab.resourceByUrl(upgradedUrl)?.mime, "video/mp4");
});

test("to_popup_data_folds_master_manifest_sub_manifests_restores_on_remove_and_avoids_live_vod_contradictions", () => {
  const tab = new TabResources(1);
  const [masterUrl, videoSubUrl, audioSubUrl] = ["https://cdn.example.com/master.m3u8", "https://cdn.example.com/1080p.m3u8", "https://cdn.example.com/audio.m3u8"];
  const variants: StreamVariant[] = [
    { url: videoSubUrl, role: "video", videoWidth: 1920, videoHeight: 1080, mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028"' },
    { url: audioSubUrl, role: "audio", mime: "audio/mpegurl", label: "English" },
  ];

  tab.add(buildInput({ url: masterUrl, filename: "master.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 300 }));
  tab.add(buildInput({ url: videoSubUrl, filename: "1080p.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 200 }));
  tab.add(buildInput({ url: audioSubUrl, filename: "audio.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 100 }));
  tab.update([{ url: masterUrl }], { width: 1920, height: 1080, variants });
  tab.update([{ url: videoSubUrl }], { duration: 185 });
  tab.update([{ url: audioSubUrl, mime: "audio/mpegurl" }], { duration: 185 });

  // Lower ABR element dimensions must not overwrite master's parsed max resolution.
  tab.update([{ url: masterUrl }], { sessionId: "v-1", width: 854, height: 480, thumbnailId: "thumb-m", mediaLabel: "@author: Great clip" });

  const beforeRemove = tab.toPopupData();
  assert.equal(beforeRemove.length, 1);
  const { url, duration, width, height, thumbnailId, mediaLabel } = beforeRemove[0];
  assert.deepEqual(
    { url, duration, width, height, thumbnailId, mediaLabel },
    { url: masterUrl, duration: 185, width: 1920, height: 1080, thumbnailId: "thumb-m", mediaLabel: "@author: Great clip" },
  );

  tab.remove([`1:${masterUrl}`]);
  assert.deepEqual(tab.toPopupData().map((r) => r.url), [videoSubUrl, audioSubUrl]);
  assert.equal(tab.resourceByUrl(audioSubUrl)?.mime, "audio/mpegurl");

  // Mixed live + VOD children, VOD master + live child, and live master + VOD child never contradict.
  const tabMixed = new TabResources(2);
  const [masterA, liveChildA, vodChildA] = ["https://cdn.example.com/master-a.m3u8", "https://cdn.example.com/live-child.m3u8", "https://cdn.example.com/vod-child.m3u8"];
  tabMixed.add(buildInput({ tabId: 2, url: masterA, filename: "master-a.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 500 }));
  tabMixed.add(buildInput({ tabId: 2, url: liveChildA, filename: "live-child.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 400 }));
  tabMixed.add(buildInput({ tabId: 2, url: vodChildA, filename: "vod-child.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 300 }));
  tabMixed.update([{ url: masterA }], { variants: [{ url: liveChildA, role: "video" }, { url: vodChildA, role: "video" }] });
  tabMixed.update([{ url: liveChildA }], { duration: LIVE_DURATION });
  tabMixed.update([{ url: vodChildA }], { duration: 120 });

  const [masterB, liveChildB] = ["https://cdn.example.com/master-b.m3u8", "https://cdn.example.com/live-b.m3u8"];
  tabMixed.add(buildInput({ tabId: 2, url: masterB, filename: "master-b.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 200 }));
  tabMixed.add(buildInput({ tabId: 2, url: liveChildB, filename: "live-b.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 100 }));
  tabMixed.update([{ url: masterB }], { duration: 90, variants: [{ url: liveChildB, role: "video" }] });
  tabMixed.update([{ url: liveChildB }], { duration: LIVE_DURATION });

  const [masterC, vodChildC] = ["https://cdn.example.com/master-c.m3u8", "https://cdn.example.com/vod-c.m3u8"];
  tabMixed.add(buildInput({ tabId: 2, url: masterC, filename: "master-c.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 90 }));
  tabMixed.add(buildInput({ tabId: 2, url: vodChildC, filename: "vod-c.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 80 }));
  tabMixed.update([{ url: masterC }], { duration: LIVE_DURATION, variants: [{ url: vodChildC, role: "video" }] });
  tabMixed.update([{ url: vodChildC }], { duration: 75 });

  const hydrated = hydratePopupResources(tabMixed.toPopupData());
  const byUrl = (u: string) => hydrated.find((r) => r.url === u)!;
  assert.deepEqual({ duration: byUrl(masterA).duration, isLive: byUrl(masterA).isLive }, { duration: 120, isLive: false });
  assert.deepEqual({ duration: byUrl(masterB).duration, isLive: byUrl(masterB).isLive }, { duration: 90, isLive: false });
  assert.deepEqual({ duration: byUrl(masterC).duration, isLive: byUrl(masterC).isLive }, { duration: LIVE_DURATION, isLive: true });
});

test("to_popup_data_classifies_stream_parts_and_evicts_parts_before_master_manifest", () => {
  const tab = new TabResources(1);
  const playlistUrl = "https://cdn.example.com/live.m3u8";
  const existingPartUrl = "https://cdn.example.com/init.mp4";
  const latePartUrl = "https://cdn.example.com/seg-1.m4s";
  const hlsVideoSeg = "https://cdn.example.com/seg-v.m4s";
  const hlsAudioSeg = "https://cdn.example.com/seg-a.m4s";
  const tab1Ts = "https://cdn.example.com/seg-1.ts";
  const [dashVideoUrl, dashAudioUrl] = ["https://bili.example.com/video-1080.m4s", "https://bili.example.com/audio-192k.m4s"];

  tab.add(buildInput({ url: playlistUrl, filename: "live.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 600 }));
  tab.update([{ url: playlistUrl }], { sessionId: "v-hls", duration: LIVE_DURATION, partUrls: [existingPartUrl, latePartUrl] });
  tab.add(buildInput({ url: existingPartUrl, filename: "init.mp4", mime: 'video/mp4; codecs="avc1"', capturedAt: 550 }));
  tab.add(buildInput({ url: latePartUrl, filename: "seg-1.m4s", mime: 'audio/mp4; codecs="mp4a"', capturedAt: 500 }));
  tab.add(buildInput({ url: hlsVideoSeg, filename: "seg-v.m4s", mime: 'video/mp4; codecs="avc1"', capturedAt: 450 }));
  tab.add(buildInput({ url: hlsAudioSeg, filename: "seg-a.m4s", mime: 'audio/mp4; codecs="mp4a"', capturedAt: 400 }));
  tab.update([existingPartUrl, latePartUrl, hlsVideoSeg, hlsAudioSeg].map((url) => ({ url })), { sessionId: "v-hls" });
  tab.add(buildInput({ url: tab1Ts, filename: "seg-1.ts", mime: "video/mp2t", capturedAt: 350 }));

  tab.add(buildInput({ url: dashVideoUrl, filename: "video-1080.m4s", mime: 'video/mp4; codecs="hev1"', capturedAt: 200 }));
  tab.add(buildInput({ url: dashAudioUrl, filename: "audio-192k.m4s", mime: 'audio/mp4; codecs="mp4a"', capturedAt: 100 }));
  tab.update([{ url: dashVideoUrl }, { url: dashAudioUrl }], { sessionId: "v-dash" });

  const popup = tab.toPopupData();
  const byUrl = (url: string) => popup.find((r) => r.url === url);
  for (const partUrl of [existingPartUrl, latePartUrl, hlsVideoSeg, hlsAudioSeg, tab1Ts]) {
    assert.equal(byUrl(partUrl)?.isStreamPart, true);
  }
  assert.equal(byUrl(existingPartUrl)?.pairedAudioId, undefined);
  assert.equal(byUrl(hlsVideoSeg)?.pairedAudioId, undefined);
  assert.equal(byUrl(dashVideoUrl)?.isStreamPart, false);
  assert.equal(byUrl(dashVideoUrl)?.pairedAudioId, `1:${dashAudioUrl}`);

  const standaloneTsTab = new TabResources(2);
  standaloneTsTab.add(buildInput({ tabId: 2, url: "https://direct.example.com/recording.ts", filename: "recording.ts", mime: "video/mp2t" }));
  assert.equal(standaloneTsTab.toPopupData()[0].isStreamPart, false);

  const overflowTab = new TabResources(3);
  const masterUrl = "https://cdn.example.com/master.m3u8";
  overflowTab.add(buildInput({ tabId: 3, url: masterUrl, filename: "master.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 100 }));
  for (let i = 0; i < RESOURCE_LIMIT + 30; i += 1) {
    overflowTab.add(buildInput({ tabId: 3, url: `https://cdn.example.com/seg-${i}.ts`, filename: `seg-${i}.ts`, mime: "video/mp2t", capturedAt: 200 + i })).isStreamPart = true;
  }
  assert.ok(overflowTab.resourceByUrl(masterUrl));
  assert.equal(overflowTab.size, RESOURCE_LIMIT);
});

test("add_and_update_pairs_largest_dash_audio_by_asset_key_or_session_and_strips_headers", () => {
  const tab = new TabResources(1);
  const videoUrl = "https://cdn.bilivideo.com/upgcxcode/1/2/556677/30080.m4s";
  const smallMatchedAudio = "https://cdn.bilivideo.com/upgcxcode/1/2/556677/30216.m4s";
  const largeMatchedAudio = "https://cdn.bilivideo.com/upgcxcode/1/2/556677/30280.m4s";
  const unkeyedHugeAudio = "https://cdn.example.com/bgm-huge.m4a";
  const muxedUrl = "https://cdn.example.com/muxed.mp4";
  const bareMp4Url = "https://vdn3.vzuu.com/HD/demo.mp4";
  const uiWavUrl = "https://static.example.com/click.wav";
  const douyinVideo = "https://v3-web.douyinvod.com/media-video-hvc1/clip.mp4?__vid=7360c8a0&webid=browser-1";
  const douyinAudio = "https://v3-web.douyinvod.com/media-audio-und-mp4a/clip.mp4?__vid=7360c8a0&webid=browser-1";
  const otherDouyinVideo = "https://v3-web.douyinvod.com/media-video-hvc1/other.mp4?__vid=9999aaaa&webid=browser-1";
  const mismatchedVideo = "https://cdn.bilivideo.com/upgcxcode/1/2/998877/30080.m4s";
  const mismatchedAudio = "https://cdn.bilivideo.com/upgcxcode/1/2/998877/30280.m4s";

  tab.add(buildInput({ url: videoUrl, filename: "30080.m4s", mime: 'video/mp4; codecs="avc1"', capturedAt: 600 }));
  tab.add(buildInput({ url: smallMatchedAudio, filename: "30216.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 400_000, capturedAt: 580 }));
  tab.add(buildInput({ url: largeMatchedAudio, filename: "30280.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 1_800_000, capturedAt: 560 }));
  tab.add(buildInput({ url: unkeyedHugeAudio, filename: "bgm-huge.m4a", mime: 'audio/mp4; codecs="mp4a"', size: 5_000_000, capturedAt: 540 }));
  tab.add(buildInput({ url: muxedUrl, filename: "muxed.mp4", mime: 'video/mp4; codecs="avc1.640028,mp4a.40.2"', capturedAt: 520 }));
  tab.add(buildInput({ url: bareMp4Url, filename: "demo.mp4", mime: "video/mp4", capturedAt: 500 }));
  tab.add(buildInput({ url: uiWavUrl, filename: "click.wav", mime: "audio/x-wav", size: 85_000, capturedAt: 480 }));
  tab.update(
    [videoUrl, smallMatchedAudio, largeMatchedAudio, unkeyedHugeAudio, muxedUrl, bareMp4Url, uiWavUrl].map((url) => ({ url })),
    { sessionId: "0:v-1", duration: 30, durationRank: 1, width: 1920, height: 1080 },
  );

  tab.add(buildInput({ url: douyinVideo, filename: "clip.mp4", mime: 'video/mp4; codecs="hvc1"', capturedAt: 450 }));
  tab.add(buildInput({ url: douyinAudio, filename: "clip.mp4", mime: 'audio/mp4; codecs="mp4a"', size: 300_000, capturedAt: 400 }));
  tab.update([{ url: douyinVideo }], { duration: 15 });
  tab.update([{ url: douyinAudio }], { duration: 15.2 });
  tab.add(buildInput({ url: otherDouyinVideo, filename: "other.mp4", mime: 'video/mp4; codecs="hvc1"', capturedAt: 350 }));

  tab.add(buildInput({ url: mismatchedVideo, filename: "30080.m4s", mime: 'video/mp4; codecs="avc1"', capturedAt: 300 }));
  tab.add(buildInput({ url: mismatchedAudio, filename: "30280.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 100_000, capturedAt: 250 }));
  tab.update([{ url: mismatchedVideo }], { duration: 120 });
  tab.update([{ url: mismatchedAudio }], { duration: 5 });

  const popup = tab.toPopupData();
  const projectedVideo = popup.find((r) => r.url === videoUrl)!;
  assert.equal(projectedVideo.pairedAudioId, `1:${largeMatchedAudio}`);
  assert.equal("requestHeaders" in projectedVideo, false);
  assert.equal("sessionId" in projectedVideo, false);

  for (const unmerged of [muxedUrl, bareMp4Url, otherDouyinVideo, mismatchedVideo]) {
    assert.equal(popup.find((r) => r.url === unmerged)?.pairedAudioId, undefined);
  }
  assert.equal(popup.find((r) => r.url === douyinVideo)?.pairedAudioId, `1:${douyinAudio}`);
});

test("on_redirect_and_from_data_preserve_pending_patches_stream_parts_and_decryption_keys", () => {
  const redirects = new Map<string, string>();
  const toFinalUrl = (url: string) => redirects.get(url) ?? url;
  const tab = new TabResources(1, toFinalUrl);

  const [fromUrl, toUrl] = ["https://cdn.example.com/short", "https://cdn.example.com/final.mp4"];
  const [partFrom, partTo] = ["https://cdn.example.com/part-short", "https://cdn.example.com/part-final.m4s"];

  tab.update([{ url: fromUrl, mime: 'video/mp4; codecs="avc1.640028"' }], { duration: 90, mediaLabel: "Clip" });
  tab.update([{ url: toUrl }], { width: 1280, height: 720 });
  tab.update([], { partUrls: [partFrom] });

  redirects.set(fromUrl, toUrl);
  redirects.set(partFrom, partTo);
  tab.onRedirect(fromUrl, toUrl);
  tab.onRedirect(partFrom, partTo);

  tab.add(buildInput({ url: toUrl, filename: "final.mp4", mime: "video/mp4", requestHeaders: { referer: "https://cdn.example.com/" } }));
  tab.setHeaders(fromUrl, { referer: "https://origin.example.com/" }, false);
  assert.equal(tab.resourceByUrl(toUrl)?.requestHeaders.referer, "https://cdn.example.com/");
  tab.add(buildInput({ url: partTo, filename: "part-final.m4s", mime: "video/mp4" }));
  tab.setProbed(`1:${toUrl}`);
  tab.setSent([`1:${toUrl}`]);
  tab.addKey("00112233445566778899aabbccddeeff");

  const restored = TabResources.fromData(tab.toData(), toFinalUrl);
  const merged = restored.resourceById(`1:${fromUrl}`)!;
  assert.deepEqual(
    { url: merged.url, codec: merged.codec, duration: merged.duration, width: merged.width, mediaLabel: merged.mediaLabel, isProbed: merged.isProbed, isSent: merged.isSent },
    { url: toUrl, codec: "AVC", duration: 90, width: 1280, mediaLabel: "Clip", isProbed: true, isSent: true },
  );
  assert.equal(restored.resourceByUrl(partTo)?.isStreamPart, true);
  assert.deepEqual(restored.keys(), ["00112233445566778899aabbccddeeff"]);
});

test("update_selection_and_build_inverted_selection_preserve_shared_paired_audio_until_last_video_is_unchecked", () => {
  const sharedAudio = buildResource({ url: "https://cdn.example.com/30280.m4s", filename: "30280.m4s", mime: 'audio/mp4; codecs="mp4a"' });
  const v1080 = buildResource({ url: "https://cdn.example.com/30080.m4s", filename: "30080.m4s", mime: 'video/mp4; codecs="avc1"', pairedAudio: sharedAudio });
  const v720 = buildResource({ url: "https://cdn.example.com/30064.m4s", filename: "30064.m4s", mime: 'video/mp4; codecs="avc1"', pairedAudio: sharedAudio });
  const scoped = [v1080, v720, sharedAudio];

  let selected = new Set<string>();
  selected = updateSelection(selected, scoped, [v1080.id, sharedAudio.id], true);
  selected = updateSelection(selected, scoped, [v720.id, sharedAudio.id], true);
  assert.deepEqual([...selected].sort(), [sharedAudio.id, v720.id, v1080.id].sort());

  selected = updateSelection(selected, scoped, [v1080.id, sharedAudio.id], false);
  assert.deepEqual([...selected].sort(), [sharedAudio.id, v720.id].sort());

  selected = updateSelection(selected, scoped, [v720.id, sharedAudio.id], false);
  assert.equal(selected.size, 0);

  // Inverting visible [v1080] while v720 remains selected outside the current filter keeps sharedAudio.
  const bothSelected = new Set([v1080.id, v720.id, sharedAudio.id]);
  const invertedFiltered = buildInvertedSelection(bothSelected, [v1080], scoped);
  assert.deepEqual([...invertedFiltered].sort(), [sharedAudio.id, v720.id].sort());
  assert.equal(buildInvertedSelection(bothSelected, [v1080, v720], scoped).size, 0);
});

test("update_and_remove_keep_unconfirmed_m4s_unpaired_restore_contextual_parts_and_allow_mse_duration_after_failed_probe", () => {
  const tab = new TabResources(1);
  const unconfirmedM4s = "https://cdn.bilivideo.com/upgcxcode/1/2/556677/30216.m4s";
  const confirmedAudio = "https://cdn.bilivideo.com/upgcxcode/1/2/556677/30280.m4s";
  tab.add(buildInput({ url: unconfirmedM4s, filename: "30216.m4s", mime: "video/mp4", capturedAt: 300 }));
  tab.add(buildInput({ url: confirmedAudio, filename: "30280.m4s", mime: 'audio/mp4; codecs="mp4a"', size: 500_000, capturedAt: 200 }));
  assert.equal(tab.toPopupData().find((r) => r.url === unconfirmedM4s)?.pairedAudioId, undefined);

  tab.setProbed(`1:${unconfirmedM4s}`, {});
  tab.update([{ url: unconfirmedM4s }], { duration: 4, sessionId: "0:v-1" });
  tab.update([{ url: unconfirmedM4s }], { duration: 180, sessionId: "0:v-1" });
  assert.equal(tab.resourceByUrl(unconfirmedM4s)?.duration, 180);

  const manifestUrl = "https://cdn.example.com/ad.m3u8";
  const recordingTs = "https://cdn.example.com/recording.ts";
  tab.add(buildInput({ url: manifestUrl, filename: "ad.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 150 }));
  tab.add(buildInput({ url: recordingTs, filename: "recording.ts", mime: "video/mp2t", capturedAt: 100 }));
  assert.equal(tab.toPopupData().find((r) => r.url === recordingTs)?.isStreamPart, true);
  tab.remove([`1:${manifestUrl}`]);
  assert.equal(tab.toPopupData().find((r) => r.url === recordingTs)?.isStreamPart, false);

  // Legacy audio/x-mpegurl video manifest preserves dimensions, confirmed video ignores bare audio/mp4, and non-observed cookies merge.
  const legacyHls = "https://cdn.example.com/legacy-master.m3u8";
  tab.add(buildInput({ url: legacyHls, filename: "legacy-master.m3u8", mime: "audio/x-mpegurl", requestHeaders: { cookie: "a=1; b=1" } }));
  tab.add(buildInput({ url: legacyHls, filename: "legacy-master.m3u8", mime: "audio/x-mpegurl", requestHeaders: { cookie: "b=2; c=3" } }), false);
  tab.update([{ url: legacyHls }], { hasVideo: true, width: 1920, height: 1080, thumbnailId: "th-hls" });
  assert.equal(tab.resourceByUrl(legacyHls)?.width, 1920);
  assert.equal(tab.resourceByUrl(legacyHls)?.thumbnailId, "th-hls");
  assert.equal(tab.resourceByUrl(legacyHls)?.requestHeaders.cookie, "a=1; b=2; c=3");

  const confirmedVideo = "https://cdn.example.com/v-only.m4s";
  tab.add(buildInput({ url: confirmedVideo, filename: "v-only.m4s", mime: 'video/mp4; codecs="avc1.640028"' }));
  tab.update([{ url: confirmedVideo }], { width: 1920, height: 1080 });
  tab.add(buildInput({ url: confirmedVideo, filename: "v-only.m4s", mime: "audio/mp4" }));
  assert.equal(tab.resourceByUrl(confirmedVideo)?.hasVideo, true);
  assert.equal(tab.resourceByUrl(confirmedVideo)?.width, 1920);
});
