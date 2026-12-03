import assert from "node:assert/strict";
import test from "node:test";

import {buildResourceView, displayTitleOf, primaryResourceCount} from "../src/popup/resource-view";
import type {PopupResource} from "../src/shared/types";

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

test("sort_by_resolution_and_duration_places_unknowns_last", () => {
  const r720Portrait = makePopupResource({ id: "720p-portrait", videoWidth: 720, videoHeight: 1280, duration: 120, capturedAt: 10 });
  const r1080Landscape = makePopupResource({ id: "1080p", videoWidth: 1920, videoHeight: 1080, duration: 60, capturedAt: 20 });
  const rUnknown = makePopupResource({ id: "unk", capturedAt: 30 });
  const rZeroWidth = makePopupResource({ id: "zero-w", videoWidth: 0, videoHeight: 1080, duration: 45, capturedAt: 25 });

  const descRes = buildResourceView([r720Portrait, rUnknown, rZeroWidth, r1080Landscape], {
    kind: "all",
    text: "",
    sort: { field: "resolution", direction: "desc" },
  });
  assert.deepEqual(descRes.resources.map((r) => r.id), ["1080p", "720p-portrait", "unk", "zero-w"]);

  const ascRes = buildResourceView([r720Portrait, rUnknown, rZeroWidth, r1080Landscape], {
    kind: "all",
    text: "",
    sort: { field: "resolution", direction: "asc" },
  });
  assert.deepEqual(ascRes.resources.map((r) => r.id), ["720p-portrait", "1080p", "unk", "zero-w"]);

  const ascDur = buildResourceView([r720Portrait, rUnknown, r1080Landscape], {
    kind: "all",
    text: "",
    sort: { field: "duration", direction: "asc" },
  });
  assert.deepEqual(ascDur.resources.map((r) => r.id), ["1080p", "720p-portrait", "unk"]);
});

test("filter_hides_paired_dash_audio_in_all_and_video_but_keeps_it_in_audio_and_search", () => {
  const dashVideo = makePopupResource({
    id: "v1",
    url: "https://cdn.example.com/30080.m4s",
    filename: "30080.m4s",
    mime: 'video/mp4; codecs="avc1.640028"',
    pairedAudioId: "a1",
    capturedAt: 200,
  });
  const dashAudio = makePopupResource({
    id: "a1",
    url: "https://cdn.example.com/30280.m4s",
    filename: "30280.m4s",
    mime: 'audio/mp4; codecs="mp4a.40.2"',
    capturedAt: 100,
  });
  const standaloneAudio = makePopupResource({
    id: "a2",
    url: "https://cdn.example.com/bgm.mp3",
    filename: "bgm.mp3",
    mime: "audio/mpeg",
    capturedAt: 50,
  });
  const items = [dashVideo, dashAudio, standaloneAudio];

  const allView = buildResourceView(items, { kind: "all", text: "", sort: { field: "time", direction: "desc" } });
  assert.equal(allView.primaryCount, 2);
  assert.equal(primaryResourceCount(items), 2);
  assert.deepEqual(allView.resources.map((r) => r.id), ["v1", "a2"]);
  assert.deepEqual(allView.kindCounts, [
    { kind: "all", count: 2 },
    { kind: "video", count: 1 },
    { kind: "audio", count: 2 },
  ]);

  const videoView = buildResourceView(items, { kind: "video", text: "", sort: { field: "time", direction: "desc" } });
  assert.deepEqual(videoView.resources.map((r) => r.id), ["v1"]);

  const audioView = buildResourceView(items, { kind: "audio", text: "", sort: { field: "time", direction: "desc" } });
  assert.deepEqual(audioView.resources.map((r) => r.id), ["a1", "a2"]);
  assert.equal(audioView.absorbedAudioIds.has("a1"), true);
  assert.equal(audioView.absorbedAudioIds.has("a2"), false);

  const audioSearchView = buildResourceView(items, { kind: "all", text: "30280", sort: { field: "time", direction: "desc" } });
  assert.deepEqual(audioSearchView.kindCounts, [
    { kind: "all", count: 1 },
    { kind: "audio", count: 1 },
  ]);
  assert.deepEqual(audioSearchView.resources.map((r) => r.id), ["a1"]);
});

test("group_stream_parts_separately_while_keeping_standalone_ts_primary", () => {
  const items = [
    makePopupResource({ id: "master", url: "https://cdn.example.com/master.m3u8", filename: "master.m3u8", mime: "application/vnd.apple.mpegurl", capturedAt: 300 }),
    makePopupResource({ id: "variant", url: "https://cdn.example.com/720p.m3u8", filename: "720p.m3u8", mime: "application/vnd.apple.mpegurl", isStreamPart: true, capturedAt: 250 }),
    makePopupResource({ id: "init", url: "https://cdn.example.com/init.mp4", filename: "init.mp4", mime: "video/mp4", isStreamPart: true, capturedAt: 200 }),
    makePopupResource({ id: "seg1", url: "https://cdn.example.com/seg001.ts", filename: "seg001.ts", mime: "video/mp2t", isStreamPart: true, capturedAt: 150 }),
    makePopupResource({ id: "clip", tabId: 2, url: "https://other.example.com/clip.ts", filename: "clip.ts", mime: "video/mp2t", capturedAt: 100 }),
  ];

  const view = buildResourceView(items, { kind: "all", text: "", sort: { field: "time", direction: "desc" } });
  assert.equal(view.primaryCount, 2);
  assert.deepEqual(view.resources.map((r) => r.id), ["master", "clip"]);
  assert.deepEqual(view.streamParts.map((r) => r.id), ["variant", "init", "seg1"]);
});

test("display_and_search_prefer_media_label_over_page_title", () => {
  const tweetVideo = makePopupResource({
    id: "tw1",
    url: "https://video.twimg.com/ext_tw_video/12345/pl/master.m3u8",
    filename: "master.m3u8",
    mime: "application/vnd.apple.mpegurl",
    pageTitle: "X / Home",
    mediaLabel: "@alice: Launching the new rocket today!",
  });
  const plainManifest = makePopupResource({
    id: "m1",
    url: "https://cdn.example.com/playlist.m3u8",
    filename: "playlist.m3u8",
    mime: "application/vnd.apple.mpegurl",
    pageTitle: "Concert Live",
  });

  assert.equal(displayTitleOf(tweetVideo), "@alice: Launching the new rocket today!");
  assert.equal(displayTitleOf(plainManifest), "Concert Live");

  const searched = buildResourceView([tweetVideo, plainManifest], {
    kind: "all",
    text: "rocket alice",
    sort: { field: "time", direction: "desc" },
  });
  assert.deepEqual(searched.resources.map((r) => r.id), ["tw1"]);
});

test("disambiguate_same_title_dash_tracks_by_filename_then_host", () => {
  const byNameA = makePopupResource({ id: "a", url: "https://cdn1.example.com/30080.m4s", filename: "30080.m4s", pageTitle: "Same Title" });
  const byNameB = makePopupResource({ id: "b", url: "https://cdn2.example.com/30064.m4s", filename: "30064.m4s", pageTitle: "Same Title" });
  const view1 = buildResourceView([byNameA, byNameB], { kind: "all", text: "", sort: { field: "time", direction: "desc" } });
  assert.equal(view1.disambiguatorById.get("a"), "30080.m4s");
  assert.equal(view1.disambiguatorById.get("b"), "30064.m4s");

  const byHostA = makePopupResource({ id: "c", url: "https://mirror1.bilivideo.com/100028.m4s", filename: "100028.m4s", pageTitle: "Mirror Title" });
  const byHostB = makePopupResource({ id: "d", url: "https://mirror2.bilivideo.cn/100028.m4s", filename: "100028.m4s", pageTitle: "Mirror Title" });
  const view2 = buildResourceView([byHostA, byHostB], { kind: "all", text: "", sort: { field: "time", direction: "desc" } });
  assert.equal(view2.disambiguatorById.get("c"), "mirror1.bilivideo.com");
  assert.equal(view2.disambiguatorById.get("d"), "mirror2.bilivideo.cn");
});
