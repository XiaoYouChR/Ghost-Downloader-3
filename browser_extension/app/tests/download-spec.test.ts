import assert from "node:assert/strict";
import test from "node:test";

import {
  resourceNameFromCapture,
  taskNameForResource,
  taskTitleForResources,
  toTaskTitle,
} from "../src/background/download-spec";
import type {Resource} from "../src/shared/types";

function makeResource(overrides: Partial<Resource> = {}): Resource {
  return {
    id: "1:https://cdn.example.com/v.mp4",
    tabId: 1,
    url: "https://cdn.example.com/v.mp4",
    pageTitle: "Page Title - Site",
    pageUrl: "https://example.com/feed",
    filename: "abc123.mp4",
    mime: "video/mp4",
    size: 1024,
    supportsRange: true,
    requestHeaders: {},
    capturedAt: 1000,
    ...overrides,
  };
}

test("sanitize_title_strips_illegal_characters_and_trailing_dots", () => {
  assert.equal(toTaskTitle('  foo:bar/baz?*"<>|  '), "foo bar baz");
  assert.equal(toTaskTitle("视频标题截断..."), "视频标题截断");
});

test("sanitize_title_caps_at_80_code_points_without_splitting_emoji", () => {
  const padded = `${"a".repeat(78)} .${"b".repeat(30)}`;
  assert.equal(toTaskTitle(padded), "a".repeat(78));

  const withEmoji = `${"a".repeat(79)}🎬视频`;
  const truncated = toTaskTitle(withEmoji);
  assert.equal(truncated, `${"a".repeat(79)}🎬`);
  assert.equal(Buffer.from(truncated, "utf8").toString("utf8"), truncated);
});

test("name_task_prefers_media_label_over_page_title_and_filename", () => {
  assert.equal(
    taskTitleForResources([makeResource({ mediaLabel: "实拍视频标题", pageTitle: "抖音精选" })]),
    "实拍视频标题",
  );
  assert.equal(
    taskTitleForResources([makeResource({ mediaLabel: undefined, pageTitle: "页面标题" })]),
    "页面标题",
  );
  assert.equal(
    taskTitleForResources([makeResource({ mediaLabel: undefined, pageTitle: "", filename: "clip_01.mp4" })]),
    "clip_01",
  );
  assert.equal(
    taskTitleForResources(
      [makeResource({ mediaLabel: undefined, pageTitle: "", filename: "resource", url: "https://cdn.example.com/" })],
      "merged-media",
    ),
    "merged-media",
  );
});

test("name_merge_task_falls_back_to_audio_media_label", () => {
  const video = makeResource({ mediaLabel: undefined, pageTitle: "抖音精选" });
  const audio = makeResource({
    id: "1:https://cdn.example.com/a.m4a",
    url: "https://cdn.example.com/a.m4a",
    mediaLabel: "音轨带的真实标题...",
    pageTitle: "抖音精选",
    mime: "audio/mp4",
  });
  assert.equal(taskTitleForResources([video, audio], "merged-media"), "音轨带的真实标题");
});

test("name_manifest_drops_manifest_extension_from_title_and_keeps_it_in_filename", () => {
  const hls = makeResource({
    url: "https://cdn.example.com/master.m3u8?token=1",
    filename: "master.m3u8",
    mime: 'application/vnd.apple.mpegurl; codecs="avc1.640028"',
    mediaLabel: "直播回放 v2.0",
  });
  assert.equal(taskTitleForResources([hls]), "直播回放 v2.0");
  assert.equal(taskNameForResource(hls), "直播回放 v2.0.m3u8");

  const mpd = makeResource({
    url: "https://cdn.example.com/stream",
    filename: "stream",
    mime: 'application/dash+xml; codecs="avc1.640028,mp4a.40.2"',
    mediaLabel: "DASH 视频",
  });
  assert.equal(taskTitleForResources([mpd]), "DASH 视频");
  assert.equal(taskNameForResource(mpd), "DASH 视频.mpd");
});

test("name_resource_ignores_script_and_numeric_extensions_in_favor_of_mime", () => {
  const phpServedMp4 = makeResource({
    url: "https://cdn.example.com/video.php?id=123",
    filename: "video.php",
    mime: "video/mp4",
    mediaLabel: "演示视频",
  });
  assert.equal(taskNameForResource(phpServedMp4), "演示视频.mp4");

  const dottedVersion = makeResource({
    url: "https://cdn.example.com/stream",
    filename: "stream.5",
    mime: "video/mp4",
    mediaLabel: "Ghost Downloader 3.5 发布",
  });
  assert.equal(taskNameForResource(dottedVersion), "Ghost Downloader 3.5 发布.mp4");
});

test("name_resource_derives_pdf_and_mkv_extensions_from_mime", () => {
  const pdf = makeResource({
    url: "https://cdn.example.com/download?id=1",
    filename: "download",
    mime: "application/pdf",
    pageTitle: "Annual Report",
  });
  assert.equal(taskNameForResource(pdf), "Annual Report.pdf");

  const mkv = makeResource({
    url: "https://cdn.example.com/play?id=2",
    filename: "play",
    mime: "video/x-matroska",
    mediaLabel: "电影片段",
  });
  assert.equal(taskNameForResource(mkv), "电影片段.mkv");
});

test("capture_name_appends_extension_when_explicit_name_lacks_real_extension", () => {
  assert.equal(
    resourceNameFromCapture({ url: "https://cdn.example.com/play", filename: "clip", mime: "video/mp4" }),
    "clip.mp4",
  );
  assert.equal(
    resourceNameFromCapture({ url: "https://cdn.example.com/play", filename: "Release v2.0", ext: "mkv" }),
    "Release v2.0.mkv",
  );
  assert.equal(
    resourceNameFromCapture({ url: "https://cdn.example.com/index.m3u8", mime: "application/vnd.apple.mpegurl" }),
    "index.m3u8",
  );
});
