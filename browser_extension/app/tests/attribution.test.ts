import assert from "node:assert/strict";
import test from "node:test";

import {postMediaSignal} from "../src/page-media/attribution/attribution-signal";
import type {Resolution} from "../src/page-media/types";

type Listener = (event: unknown) => void;

class FakeVideoElement {
  tagName = "VIDEO";
  src = "";
  currentSrc = "";
  srcObject: unknown = null;
  readyState = 0;
  duration = NaN;
  videoWidth = 0;
  videoHeight = 0;
  poster = "";
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(init: Partial<FakeVideoElement> = {}) {
    Object.assign(this, init);
    if (this.src && !init.currentSrc) { this.currentSrc = this.src; }
  }

  getAttribute(): string | null { return null; }
  closest(): null { return null; }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? new Set<Listener>();
    list.add(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ type, target: this, currentTarget: this });
    }
  }
}

class FakeXHR {
  readyState = 0;
  status = 200;
  responseURL = "";
  responseType = "";
  responseText = "";
  private readonly listeners: Listener[] = [];

  open(_method: string, url: string): void { this.responseURL = url; }

  addEventListener(type: string, listener: Listener): void {
    if (type === "readystatechange") { this.listeners.push(listener); }
  }

  getResponseHeader(name: string): string | null {
    return name.toLowerCase() === "content-type" ? "video/x-flv" : null;
  }

  triggerDone(): void {
    this.readyState = 4;
    for (const listener of this.listeners) { listener({}); }
  }
}

const docListeners = new Map<string, Listener[]>();
const winListeners = new Map<string, Listener[]>();
const postedSignals: unknown[] = [];
const runtimeMessages: Array<Record<string, unknown>> = [];
let backgroundUrls: Array<{ url: string; mime: string; capturedAt: number }> = [];

const fakeWindow = {
  __gdPageMedia: undefined as Window["__gdPageMedia"],
  fetch: undefined as unknown,
  addEventListener(type: string, listener: Listener): void {
    winListeners.set(type, [...(winListeners.get(type) ?? []), listener]);
  },
  postMessage(data: unknown): void {
    postedSignals.push(data);
    for (const listener of winListeners.get("message") ?? []) { listener({ data }); }
  },
};

const globals = globalThis as Record<string, unknown>;
globals.HTMLMediaElement = FakeVideoElement;
globals.HTMLVideoElement = FakeVideoElement;
globals.window = fakeWindow;
globals.location = { href: "https://live.example.com/room/1" };
globals.document = {
  querySelectorAll: () => [],
  addEventListener(type: string, listener: Listener): void {
    docListeners.set(type, [...(docListeners.get(type) ?? []), listener]);
  },
};
globals.chrome = {
  i18n: { getMessage: (key: string) => key },
  runtime: {
    sendMessage: async (message: Record<string, unknown>) => {
      runtimeMessages.push(message);
      return message?.type === "request_tab_video_resources" ? { urls: backgroundUrls } : { ok: true };
    },
  },
};

function setPageState(href: string, urls: Array<{ url: string; mime: string; capturedAt: number }> = []): void {
  globals.location = { href };
  backgroundUrls = urls;
}

function dispatchDocEvent(type: string, target: FakeVideoElement): void {
  for (const listener of docListeners.get(type) ?? []) { listener({ type, target }); }
  target.dispatch(type);
}

function selectMedia(video: FakeVideoElement): Promise<Resolution> {
  return fakeWindow.__gdPageMedia!.selectMediaForElement(video as unknown as HTMLMediaElement, { poster: "", linkUrl: "" });
}

const { startMediaAttribution } = await import("../src/page-media/attribution/attribution");
startMediaAttribution();

test("select_media_for_element_resolves_hls_on_detached_video_bound_at_canplay", async () => {
  setPageState("https://live.bilibili.com/blanc/23612045?liteVersion=true");
  const blobUrl = "blob:https://live.bilibili.com/detached-stream-1";
  const m3u8Url = "https://cn-hbwh.bilivideo.com/live-bvc/room/index.m3u8?order=1";

  postMediaSignal({ kind: "mse_objecturl", mediaSourceId: "ms-101", objectUrl: blobUrl });
  postMediaSignal({ kind: "mse_source_buffer_added", mediaSourceId: "ms-101", mimeType: 'video/mp4; codecs="hev1.1.6.L93.B0"' });

  // loadstart / loadedmetadata / loadeddata all fired while detached and never reached document.
  const video = new FakeVideoElement({ src: blobUrl, readyState: 4, duration: Infinity, videoWidth: 1280, videoHeight: 720 });
  dispatchDocEvent("canplay", video);
  postMediaSignal({ kind: "request_completed", url: m3u8Url, contentType: "application/vnd.apple.mpegurl" });

  const resolution = await selectMedia(video);
  dispatchDocEvent("emptied", video);

  assert.deepEqual(resolution, { kind: "selection", selection: { kind: "stream", url: m3u8Url }, mediaLabel: undefined });
});

test("select_media_for_element_bootstraps_paused_detached_video_from_background_urls", async () => {
  const blobUrl = "blob:https://live.bilibili.com/detached-paused-2";
  const m3u8Url = "https://cn-hbwh.bilivideo.com/live-bvc/room/paused.m3u8?order=1";
  setPageState("https://live.bilibili.com/blanc/23612045?liteVersion=true", [
    { url: m3u8Url, mime: "application/vnd.apple.mpegurl", capturedAt: Date.now() - 500 },
  ]);

  postMediaSignal({ kind: "mse_objecturl", mediaSourceId: "ms-102", objectUrl: blobUrl });
  const video = new FakeVideoElement({ src: blobUrl, readyState: 4, duration: Infinity });

  const resolution = await selectMedia(video);
  dispatchDocEvent("emptied", video);

  assert.deepEqual(resolution, { kind: "selection", selection: { kind: "stream", url: m3u8Url }, mediaLabel: undefined });
});

test("select_media_for_element_keeps_attributed_flv_unpolluted_by_background_mp4_probes", async () => {
  const flvUrl = "https://pull-flv-t1.douyincdn.com/thirdgame/stream-1.flv?_session_id=abc&rsi=0";
  const probeMp4Url = "https://lf-douyin-pc-web.douyinstatic.com/obj/douyin-pc-web/uuu_265.mp4";
  setPageState("https://live.douyin.com/221438426151", [
    { url: flvUrl, mime: "video/x-flv", capturedAt: Date.now() - 3000 },
    { url: probeMp4Url, mime: "video/mp4", capturedAt: Date.now() },
  ]);

  const video = new FakeVideoElement({ srcObject: {}, duration: Infinity });
  dispatchDocEvent("loadstart", video);
  postMediaSignal({ kind: "request_completed", url: flvUrl, contentType: "video/x-flv" });
  dispatchDocEvent("loadedmetadata", video);

  const resolution = await selectMedia(video);
  dispatchDocEvent("emptied", video);

  assert.deepEqual(resolution, { kind: "selection", selection: { kind: "single", url: flvUrl, formKind: "unknown" }, mediaLabel: undefined });
});

test("select_media_for_element_imports_background_manifest_when_session_only_saw_segments", async () => {
  const segmentUrl = "https://cdn.example.com/live/seg001.m4s";
  const manifestUrl = "https://cdn.example.com/live/index.m3u8";
  setPageState("https://video.example.com/watch/1", [
    { url: manifestUrl, mime: "application/vnd.apple.mpegurl", capturedAt: Date.now() - 100 },
  ]);

  const video = new FakeVideoElement({ src: "blob:https://video.example.com/hls-1", duration: Infinity });
  dispatchDocEvent("loadstart", video);
  postMediaSignal({ kind: "request_completed", url: segmentUrl, contentType: "video/iso.segment" });

  const resolution = await selectMedia(video);
  dispatchDocEvent("emptied", video);

  assert.deepEqual(resolution, { kind: "selection", selection: { kind: "stream", url: manifestUrl }, mediaLabel: undefined });
});

test("probe_mse_ignores_head_requests_and_reports_get_media_fetches", async () => {
  const flvHeadUrl = "https://pull-flv-t1.douyincdn.com/thirdgame/stream-head.flv?biz_protocol=flv";
  const flvGetUrl = "https://pull-flv-t1.douyincdn.com/thirdgame/stream-head.flv?biz_protocol=flv&_session_id=1";

  fakeWindow.fetch = async (input: string | { url: string }) => ({
    ok: true,
    status: 200,
    type: "cors",
    url: typeof input === "string" ? input : input.url,
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "video/x-flv" : null) },
    body: null,
  });
  globals.XMLHttpRequest = FakeXHR;

  await import("../src/page-media/attribution/mse-probe");
  postedSignals.length = 0;

  const patchedFetch = fakeWindow.fetch as (input: string, init?: { method?: string }) => Promise<unknown>;
  await patchedFetch(flvHeadUrl, { method: "HEAD" });
  await patchedFetch(flvGetUrl, { method: "GET" });
  await new Promise((r) => setTimeout(r, 0));

  const xhrHead = new FakeXHR();
  xhrHead.open("HEAD", flvHeadUrl);
  xhrHead.triggerDone();

  const xhrGet = new FakeXHR();
  xhrGet.open("GET", flvGetUrl);
  xhrGet.triggerDone();

  const reportedUrls = postedSignals
    .filter((s): s is { kind: string; url: string } => typeof s === "object" && s !== null && (s as { kind?: string }).kind === "request_completed")
    .map((s) => s.url);

  assert.deepEqual(reportedUrls, [flvGetUrl, flvGetUrl]);
});

test("select_media_for_element_resolves_late_bound_detached_flv_via_background_fallback", async () => {
  const blobUrl = "blob:https://live.example.com/detached-flv-1";
  const flvUrl = "https://cdn.example.com/live/stream-late.flv";
  setPageState("https://live.example.com/room/late-flv", [
    { url: flvUrl, mime: "video/x-flv", capturedAt: Date.now() - 5000 },
  ]);

  postMediaSignal({ kind: "mse_objecturl", mediaSourceId: "ms-late-1", objectUrl: blobUrl });
  const video = new FakeVideoElement({ src: blobUrl, readyState: 4, duration: Infinity });

  const resolution = await selectMedia(video);
  video.dispatch("emptied");

  assert.deepEqual(resolution, { kind: "selection", selection: { kind: "single", url: flvUrl, formKind: "unknown" }, mediaLabel: undefined });
});

test("select_media_for_element_merges_partial_dash_track_with_background_audio", async () => {
  const videoUrl = "https://cdn.example.com/dash/video-1080p.m4s";
  const audioUrl = "https://cdn.example.com/dash/audio-128k.m4s";
  setPageState("https://video.example.com/watch/dash-partial", [
    { url: audioUrl, mime: "audio/mp4", capturedAt: Date.now() - 500 },
  ]);

  const video = new FakeVideoElement({ src: "blob:https://video.example.com/dash-partial-1", duration: 60 });
  dispatchDocEvent("loadstart", video);
  postMediaSignal({ kind: "request_completed", url: videoUrl, contentType: "video/mp4" });

  const resolution = await selectMedia(video);
  video.dispatch("emptied");

  assert.deepEqual(resolution, { kind: "selection", selection: { kind: "merge", video: videoUrl, audio: audioUrl }, mediaLabel: undefined });
});

test("on_emptied_releases_session_for_detached_video", () => {
  setPageState("https://video.example.com/watch/detached-emptied");
  const video = new FakeVideoElement({ src: "https://cdn.example.com/clip-detached.mp4" });

  dispatchDocEvent("loadstart", video);
  assert.deepEqual(fakeWindow.__gdPageMedia!.attributedUrlsForElement(video as unknown as HTMLMediaElement), [video.src]);

  video.dispatch("emptied");
  assert.deepEqual(fakeWindow.__gdPageMedia!.attributedUrlsForElement(video as unknown as HTMLMediaElement), []);
});

test("post_media_signal_prefers_parsed_master_manifest_and_forwards_head_patch", async () => {
  setPageState("https://video.example.com/watch/master-head");
  runtimeMessages.length = 0;

  const masterUrl = "https://cdn.example.com/hls/playlist-endpoint";
  const childUrl = "https://cdn.example.com/hls/720p/index.m3u8";
  const video = new FakeVideoElement({ src: "blob:https://video.example.com/master-head-1", duration: 120 });

  dispatchDocEvent("loadstart", video);
  postMediaSignal({ kind: "request_completed", url: childUrl, contentType: "application/vnd.apple.mpegurl" });
  postMediaSignal({
    kind: "media_head_parsed",
    url: masterUrl,
    patch: { isMaster: true, width: 1920, height: 1080, variants: [{ url: childUrl, role: "video", videoWidth: 1280, videoHeight: 720 }] },
  });

  const resolution = await selectMedia(video);
  video.dispatch("emptied");

  assert.deepEqual(resolution, { kind: "selection", selection: { kind: "stream", url: masterUrl }, mediaLabel: undefined });
  assert.ok(
    runtimeMessages.some(
      (msg) => msg.type === "media_metadata" && Array.isArray(msg.tracks) && (msg.tracks as Array<{ url: string }>).some((t) => t.url === masterUrl),
    ),
  );
});

test("mse_reuses_blob_url_across_emptied_and_keeps_locked_track_from_stealing_audio_under_video_mime", async () => {
  setPageState("https://video.example.com/watch/polyv-dash");
  const blobUrl = "blob:https://video.example.com/reused-ms-1";
  const videoUrl = "https://cdn.example.com/dash/track-v.m4s";
  const audioUrl = "https://cdn.example.com/dash/track-a.m4s";

  postMediaSignal({ kind: "mse_objecturl", mediaSourceId: "ms-reuse-1", objectUrl: blobUrl });
  const video = new FakeVideoElement({ src: blobUrl, duration: 45 });
  dispatchDocEvent("loadstart", video);
  video.dispatch("emptied");

  // Re-binding the same blob URL after emptied re-attaches the MediaSource feed (a082e330).
  dispatchDocEvent("loadedmetadata", video);
  postMediaSignal({ kind: "mse_source_buffer_added", mediaSourceId: "ms-reuse-1", mimeType: 'video/mp4; codecs="avc1.64001f"' });
  postMediaSignal({ kind: "mse_source_buffer_added", mediaSourceId: "ms-reuse-1", mimeType: 'video/mp4; codecs="mp4a.40.2"' });

  postMediaSignal({ kind: "request_completed", url: videoUrl, contentType: "application/octet-stream" });
  postMediaSignal({ kind: "media_head_parsed", url: videoUrl, patch: { mime: "video/mp4", hasVideo: true, hasAudio: false, codec: "AVC" } });
  postMediaSignal({ kind: "mse_buffer_appended", mediaSourceId: "ms-reuse-1", mimeType: 'video/mp4; codecs="avc1.64001f"' });

  // Unlocked audio segment arrives before a subsequent video segment; video append must consume videoUrl, not steal audioUrl (bfd4c3fa).
  postMediaSignal({ kind: "request_completed", url: audioUrl, contentType: "video/mp4" });
  postMediaSignal({ kind: "media_head_parsed", url: audioUrl, patch: { mime: "audio/mp4", hasVideo: false, hasAudio: true, codec: "AAC" } });
  postMediaSignal({ kind: "request_completed", url: videoUrl, contentType: "application/octet-stream" });
  postMediaSignal({ kind: "mse_buffer_appended", mediaSourceId: "ms-reuse-1", mimeType: 'video/mp4; codecs="avc1.64001f"' });
  postMediaSignal({ kind: "mse_buffer_appended", mediaSourceId: "ms-reuse-1", mimeType: 'video/mp4; codecs="mp4a.40.2"' });

  const resolution = await selectMedia(video);
  video.dispatch("emptied");
  assert.deepEqual(resolution, { kind: "selection", selection: { kind: "merge", video: videoUrl, audio: audioUrl }, mediaLabel: undefined });
});
