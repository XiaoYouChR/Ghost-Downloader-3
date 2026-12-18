import assert from "node:assert/strict";
import test from "node:test";

import {buildFolderPath, folderCategoryOf, withTypeFolder} from "../src/background/type-folders";
import type {CreateTaskRequest} from "../src/background/desktop-bridge";
import {selectMeta} from "../src/page-media/resolution/strategies/instagram";
import type {AttributedUrlView, ResolveContext} from "../src/page-media/resolution/strategy";
import {fbCdnVideoId} from "../src/page-media/resolution/url-classify";
import {toTaskIcon} from "../src/popup/task-view";
import type {TaskSummary} from "../src/shared/types";

const globals = globalThis as Record<string, unknown>;
let storedSettings: Record<string, unknown> = {};
globals.chrome = {
  i18n: { getMessage: (key: string) => key },
  storage: {
    local: {
      get: async (defaults: Record<string, unknown>) => ({ ...defaults, ...storedSettings }),
    },
  },
};

function metaUrl(asset: number, kind: "video" | "audio" | "muxed", options: { duration?: number; bitrate?: number; videoId?: string } = {}): string {
  const efg = {
    vencode_tag: kind === "audio" ? "dash_ln_heaac_vbr3_audio" : kind === "video" ? "dash_r2evevp_q50" : "xpv_progressive",
    xpv_asset_id: asset,
    duration_s: options.duration ?? 23,
    bitrate: options.bitrate ?? 100,
    ...(options.videoId ? { video_id: options.videoId } : {}),
  };
  return `https://scontent.cdninstagram.com/o1/v/t16/${asset}-${kind}.mp4?efg=${encodeURIComponent(btoa(JSON.stringify(efg)))}&bytestart=0&byteend=999`;
}

function view(url: string, overrides: Partial<AttributedUrlView> = {}): AttributedUrlView {
  return { url, contentType: "", capturedAt: 0, isLockedByMse: false, clickedVideo: "unknown", duration: 0, isFetchedInSession: false, ...overrides };
}

function context(urls: AttributedUrlView[], overrides: { duration?: number; videoId?: string; pageUrl?: string; sourceUrls?: string[] } = {}): ResolveContext {
  return {
    clicked: {
      directSrc: "",
      formKind: "dash",
      duration: overrides.duration ?? 23.337,
      lastBoundAt: 0,
      attributedUrls: urls,
      tracks: overrides.sourceUrls ? [{ mimeType: 'video/mp4; codecs="avc1"', sourceUrls: overrides.sourceUrls }] : [],
    },
    pageUrl: new URL(overrides.pageUrl ?? "https://www.instagram.com/reels/abc/"),
    hints: { poster: "", linkUrl: "", videoId: overrides.videoId ?? "" },
    clickedVideoUrls: [],
  };
}

function stripped(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("bytestart");
  parsed.searchParams.delete("byteend");
  return parsed.toString();
}

function assetPair(asset: number, overrides: Partial<AttributedUrlView> = {}, options: { duration?: number; videoId?: string } = {}): AttributedUrlView[] {
  return [view(metaUrl(asset, "video", options), overrides), view(metaUrl(asset, "audio", options), overrides)];
}

test("meta_picks_the_asset_whose_urls_name_the_clicked_facebook_video", () => {
  const urls = [...assetPair(1, {}, { videoId: "111" }), ...assetPair(2, {}, { videoId: "222" })];
  const result = selectMeta(context(urls, { videoId: "222" }), () => []);
  assert.deepEqual(result, { kind: "selection", selection: { kind: "merge", video: stripped(metaUrl(2, "video", { videoId: "222" })), audio: stripped(metaUrl(2, "audio", { videoId: "222" })) } });
});

test("meta_prefers_the_locked_asset_of_the_same_duration", () => {
  const urls = [...assetPair(1), ...assetPair(2, { isLockedByMse: true })];
  const result = selectMeta(context(urls), () => []);
  assert.equal(result.kind === "selection" && result.selection.kind === "merge" && result.selection.video, stripped(metaUrl(2, "video")));
});

test("meta_ignores_a_lock_on_an_asset_whose_duration_contradicts_the_element", () => {
  const urls = [...assetPair(1, { isLockedByMse: true }, { duration: 9 }), ...assetPair(2)];
  const result = selectMeta(context(urls), () => []);
  assert.equal(result.kind === "selection" && result.selection.kind === "merge" && result.selection.video, stripped(metaUrl(2, "video")));
});

test("meta_tells_same_second_assets_apart_by_their_exact_length", () => {
  const urls = [...assetPair(1, { duration: 22.6 }), ...assetPair(2, { duration: 23.3 })];
  const result = selectMeta(context(urls), () => []);
  assert.equal(result.kind === "selection" && result.selection.kind === "merge" && result.selection.video, stripped(metaUrl(2, "video")));
});

test("meta_picks_the_same_length_asset_fetched_since_the_player_started", () => {
  const urls = [...assetPair(1, { duration: 23.3 }), ...assetPair(2, { duration: 23.3, isFetchedInSession: true })];
  const result = selectMeta(context(urls), () => []);
  assert.equal(result.kind === "selection" && result.selection.kind === "merge" && result.selection.video, stripped(metaUrl(2, "video")));
});

test("meta_waits_when_nothing_tells_same_length_assets_apart", () => {
  const urls = [...assetPair(1, { duration: 23.3 }), ...assetPair(2, { duration: 23.3 })];
  assert.equal(selectMeta(context(urls), () => []).kind, "pending");
});

test("meta_trusts_a_tracks_sole_source_file", () => {
  const urls = [...assetPair(1, { isLockedByMse: true }), ...assetPair(2)];
  const result = selectMeta(context(urls, { sourceUrls: [metaUrl(2, "video")] }), () => []);
  assert.equal(result.kind === "selection" && result.selection.kind === "merge" && result.selection.video, stripped(metaUrl(2, "video")));
});

test("meta_names_the_watch_page_video_among_same_duration_assets", () => {
  const urls = [...assetPair(1, {}, { videoId: "111" }), ...assetPair(2, {}, { videoId: "222" })];
  const result = selectMeta(context(urls, { pageUrl: "https://www.facebook.com/watch/?v=111" }), () => []);
  assert.equal(result.kind === "selection" && result.selection.kind === "merge" && result.selection.video, stripped(metaUrl(1, "video", { videoId: "111" })));
});

test("meta_sends_a_progressive_mp4_as_one_file", () => {
  const urls = [view(metaUrl(3, "muxed"))];
  const result = selectMeta(context(urls), () => []);
  assert.deepEqual(result, { kind: "selection", selection: { kind: "single", url: stripped(metaUrl(3, "muxed")), formKind: "muxed" } });
});

test("fb_cdn_video_id_keeps_ids_past_2_pow_53", () => {
  assert.equal(fbCdnVideoId(metaUrl(1, "video", { videoId: "12345678901234567890" })), "12345678901234567890");
  assert.equal(fbCdnVideoId("https://scontent.cdninstagram.com/v.mp4"), "");
});

test("folder_category_follows_the_file_type", () => {
  assert.equal(folderCategoryOf("resource", "clip.mp4"), "video");
  assert.equal(folderCategoryOf("download", "list.m3u8"), "video");
  assert.equal(folderCategoryOf("download", "song.mp3"), "music");
  assert.equal(folderCategoryOf("download", "photo.png"), "pictures");
  assert.equal(folderCategoryOf("download", "paper.pdf"), "pdf");
  assert.equal(folderCategoryOf("download", "sheet.xlsx"), "documents");
  assert.equal(folderCategoryOf("download", "notes.docx"), "documents");
  assert.equal(folderCategoryOf("download", "bundle.zip"), "compressed");
  assert.equal(folderCategoryOf("download", "setup.exe"), "programs");
  assert.equal(folderCategoryOf("download", "data.bin"), "other");
  assert.equal(folderCategoryOf("page_media", ""), "video");
  assert.equal(folderCategoryOf("resource_merge", ""), "video");
});

test("folder_path_joins_a_name_to_the_main_folder_and_keeps_full_paths", () => {
  assert.equal(buildFolderPath("C:\\Users\\me\\Downloads", "Video"), "C:\\Users\\me\\Downloads\\Video");
  assert.equal(buildFolderPath("C:/Users/me/Downloads/", "PDF"), "C:/Users/me/Downloads/PDF");
  assert.equal(buildFolderPath("C:/Users/me/Downloads", "D:/Videos"), "D:/Videos");
  assert.equal(buildFolderPath("", "Video"), "");
  assert.equal(buildFolderPath("C:/Users/me/Downloads", " "), "C:/Users/me/Downloads");
});

function pdfTask(payload: Record<string, unknown> = {}): CreateTaskRequest {
  return { type: "create_task", source: "download", title: "", payload: { url: "https://example.com/files/paper.pdf", filename: "", ...payload } };
}

test("type_folder_is_added_only_when_sorting_is_on", async () => {
  storedSettings = {};
  assert.deepEqual(await withTypeFolder(pdfTask()), pdfTask());

  storedSettings = { shouldSortByType: true, downloadFolder: "C:/Users/me/Downloads" };
  assert.equal((await withTypeFolder(pdfTask())).payload.path, "C:/Users/me/Downloads/PDF");

  storedSettings = { shouldSortByType: true, downloadFolder: "C:/Users/me/Downloads", typeFolders: { pdf: "E:/Papers" } };
  assert.equal((await withTypeFolder(pdfTask())).payload.path, "E:/Papers");
  assert.equal((await withTypeFolder(pdfTask({ path: "F:/Chosen" }))).payload.path, "F:/Chosen");

  const action = { type: "task_action", taskId: "t1", action: "pause" };
  assert.deepEqual(await withTypeFolder(action), action);
  storedSettings = {};
});

test("task_icon_reads_the_bare_file_extension_the_desktop_sends", () => {
  const task = { fileExt: "mp4", name: "Some video", packName: "" } as TaskSummary;
  assert.equal(toTaskIcon(task).kind, "video");
  assert.equal(toTaskIcon({ ...task, fileExt: "", name: "paper.pdf" }).kind, "pdf");
});
