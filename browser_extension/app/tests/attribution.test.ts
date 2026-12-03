import assert from "node:assert/strict";
import test from "node:test";

import {postMediaSignal} from "../src/page-media/attribution/attribution-signal";
import type {MseAttributionSignal} from "../src/page-media/types";

type Listener = (event: unknown) => void;

class FakeMediaElement {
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

  getAttribute(): string | null {
    return null;
  }

  closest(): null {
    return null;
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? new Set<Listener>();
    list.add(listener);
    this.listeners.set(type, list);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ type, target: this, currentTarget: this });
    }
  }
}

class FakeVideoElement extends FakeMediaElement {}

function createHarness() {
  const docListeners = new Map<string, Listener[]>();
  const winListeners = new Map<string, Listener[]>();
  let backgroundUrls: Array<{ url: string; mime: string; capturedAt: number }> = [];

  const fakeDocument = {
    querySelectorAll: () => [],
    addEventListener: (type: string, listener: Listener) => {
      const list = docListeners.get(type) ?? [];
      list.push(listener);
      docListeners.set(type, list);
    },
  };

  const postedSignals: unknown[] = [];
  const fakeWindow: Record<string, unknown> = {
    addEventListener: (type: string, listener: Listener) => {
      const list = winListeners.get(type) ?? [];
      list.push(listener);
      winListeners.set(type, list);
    },
    postMessage: (data: unknown) => {
      postedSignals.push(data);
      for (const listener of winListeners.get("message") ?? []) {
        listener({ data });
      }
    },
  };

  const fakeChrome = {
    i18n: {
      getMessage: (key: string) => key,
    },
    runtime: {
      sendMessage: async (message: { type?: string }) => {
        if (message?.type === "request_tab_video_resources") {
          return { urls: backgroundUrls };
        }
        return { ok: true };
      },
    },
  };

  const globals = globalThis as Record<string, unknown>;
  globals.HTMLMediaElement = FakeMediaElement;
  globals.HTMLVideoElement = FakeVideoElement;
  globals.document = fakeDocument;
  globals.window = fakeWindow;
  globals.location = { href: "https://live.example.com/room/1" };
  globals.chrome = fakeChrome;

  return {
    setPageUrl(href: string) {
      globals.location = { href };
    },
    setBackgroundUrls(urls: Array<{ url: string; mime: string; capturedAt: number }>) {
      backgroundUrls = urls;
    },
    dispatchDoc(type: string, target: FakeMediaElement) {
      for (const listener of docListeners.get(type) ?? []) {
        listener({ type, target });
      }
      target.dispatch(type);
    },
    postSignal(signal: MseAttributionSignal) {
      postMediaSignal(signal);
    },
    postedSignals,
    window: fakeWindow as { __gdPageMedia?: Window["__gdPageMedia"] },
  };
}

const harness = createHarness();
const { startMediaAttribution } = await import("../src/page-media/attribution/attribution");
startMediaAttribution();

test("detached video inserted before canplay binds its MSE stream and resolves HLS", async () => {
  harness.setPageUrl("https://live.bilibili.com/blanc/23612045?liteVersion=true");
  harness.setBackgroundUrls([]);

  const blobUrl = "blob:https://live.bilibili.com/detached-stream-1";
  const m3u8Url = "https://cn-hbwh.bilivideo.com/live-bvc/room/index.m3u8?order=1";

  harness.postSignal({ kind: "mse_objecturl", mediaSourceId: "ms-101", objectUrl: blobUrl });
  harness.postSignal({ kind: "mse_source_buffer_added", mediaSourceId: "ms-101", mimeType: 'video/mp4; codecs="hev1.1.6.L93.B0"' });

  // loadstart / loadedmetadata / loadeddata all fired while detached and never reached document.
  const video = new FakeVideoElement();
  video.src = blobUrl;
  video.currentSrc = blobUrl;
  video.readyState = 4;
  video.duration = Infinity;
  video.videoWidth = 1280;
  video.videoHeight = 720;

  harness.dispatchDoc("canplay", video);
  harness.postSignal({ kind: "request_completed", url: m3u8Url, contentType: "application/vnd.apple.mpegurl" });

  const resolution = await harness.window.__gdPageMedia!.selectMediaForElement(
    video as unknown as HTMLMediaElement,
    { poster: "", linkUrl: "" },
  );

  harness.dispatchDoc("emptied", video);

  assert.deepEqual(resolution, {
    kind: "selection",
    selection: { kind: "stream", url: m3u8Url },
    mediaLabel: undefined,
  });
});

test("detached video inserted paused still resolves on click via lazy session bootstrap", async () => {
  harness.setPageUrl("https://live.bilibili.com/blanc/23612045?liteVersion=true");
  const blobUrl = "blob:https://live.bilibili.com/detached-paused-2";
  const m3u8Url = "https://cn-hbwh.bilivideo.com/live-bvc/room/paused.m3u8?order=1";
  harness.setBackgroundUrls([
    { url: m3u8Url, mime: "application/vnd.apple.mpegurl", capturedAt: Date.now() - 500 },
  ]);

  harness.postSignal({ kind: "mse_objecturl", mediaSourceId: "ms-102", objectUrl: blobUrl });

  const video = new FakeVideoElement();
  video.src = blobUrl;
  video.currentSrc = blobUrl;
  video.readyState = 4;
  video.duration = Infinity;

  const resolution = await harness.window.__gdPageMedia!.selectMediaForElement(
    video as unknown as HTMLMediaElement,
    { poster: "", linkUrl: "" },
  );

  harness.dispatchDoc("emptied", video);

  assert.deepEqual(resolution, {
    kind: "selection",
    selection: { kind: "stream", url: m3u8Url },
    mediaLabel: undefined,
  });
});

test("single attributed FLV stream is not polluted by unrelated background MP4 probe videos", async () => {
  harness.setPageUrl("https://live.douyin.com/221438426151");
  const flvUrl = "https://pull-flv-t1.douyincdn.com/thirdgame/stream-1.flv?_session_id=abc&rsi=0";
  const probeMp4Url = "https://lf-douyin-pc-web.douyinstatic.com/obj/douyin-pc-web/uuu_265.mp4";
  harness.setBackgroundUrls([
    { url: flvUrl, mime: "video/x-flv", capturedAt: Date.now() - 3000 },
    { url: probeMp4Url, mime: "video/mp4", capturedAt: Date.now() },
  ]);

  const video = new FakeVideoElement();
  video.srcObject = {};
  video.duration = Infinity;

  harness.dispatchDoc("loadstart", video);
  harness.postSignal({ kind: "request_completed", url: flvUrl, contentType: "video/x-flv" });
  harness.dispatchDoc("loadedmetadata", video);

  const resolution = await harness.window.__gdPageMedia!.selectMediaForElement(
    video as unknown as HTMLMediaElement,
    { poster: "", linkUrl: "" },
  );

  harness.dispatchDoc("emptied", video);

  assert.deepEqual(resolution, {
    kind: "selection",
    selection: { kind: "single", url: flvUrl, formKind: "unknown" },
    mediaLabel: undefined,
  });
});

test("background stream manifest is still imported when session only captured non-stream segments", async () => {
  harness.setPageUrl("https://video.example.com/watch/1");
  const segmentUrl = "https://cdn.example.com/live/seg001.m4s";
  const manifestUrl = "https://cdn.example.com/live/index.m3u8";
  harness.setBackgroundUrls([
    { url: manifestUrl, mime: "application/vnd.apple.mpegurl", capturedAt: Date.now() - 100 },
  ]);

  const video = new FakeVideoElement();
  video.src = "blob:https://video.example.com/hls-1";
  video.currentSrc = video.src;
  video.duration = Infinity;

  harness.dispatchDoc("loadstart", video);
  harness.postSignal({ kind: "request_completed", url: segmentUrl, contentType: "video/iso.segment" });

  const resolution = await harness.window.__gdPageMedia!.selectMediaForElement(
    video as unknown as HTMLMediaElement,
    { poster: "", linkUrl: "" },
  );

  harness.dispatchDoc("emptied", video);

  assert.deepEqual(resolution, {
    kind: "selection",
    selection: { kind: "stream", url: manifestUrl },
    mediaLabel: undefined,
  });
});

test("mse-probe ignores HEAD fetch and XHR probes while reporting GET media fetches", async () => {
  const flvHeadUrl = "https://pull-flv-t1.douyincdn.com/thirdgame/stream-head.flv?biz_protocol=flv";
  const flvGetUrl = "https://pull-flv-t1.douyincdn.com/thirdgame/stream-head.flv?biz_protocol=flv&_session_id=1";

  const makeResponse = (url: string) => ({
    ok: true,
    status: 200,
    type: "cors",
    url,
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "video/x-flv" : null) },
    body: null,
  });

  const globals = globalThis as Record<string, unknown>;
  const win = globals.window as Record<string, unknown>;
  win.fetch = async (input: string | { url: string }) => {
    const url = typeof input === "string" ? input : input.url;
    return makeResponse(url);
  };

  class FakeXHR {
    readyState = 0;
    status = 200;
    responseURL = "";
    responseType = "";
    responseText = "";
    private listeners: Listener[] = [];

    open(_method: string, url: string) {
      this.responseURL = url;
    }

    addEventListener(type: string, listener: Listener) {
      if (type === "readystatechange") { this.listeners.push(listener); }
    }

    getResponseHeader(name: string) {
      return name.toLowerCase() === "content-type" ? "video/x-flv" : null;
    }

    triggerDone() {
      this.readyState = 4;
      for (const listener of this.listeners) { listener({}); }
    }
  }
  globals.XMLHttpRequest = FakeXHR;

  await import("../src/page-media/attribution/mse-probe");
  harness.postedSignals.length = 0;

  const patchedFetch = win.fetch as (input: string, init?: { method?: string }) => Promise<unknown>;
  await patchedFetch(flvHeadUrl, { method: "HEAD" });
  await patchedFetch(flvGetUrl, { method: "GET" });
  await new Promise((r) => setTimeout(r, 0));

  const xhrHead = new FakeXHR();
  xhrHead.open("HEAD", flvHeadUrl);
  xhrHead.triggerDone();

  const xhrGet = new FakeXHR();
  xhrGet.open("GET", flvGetUrl);
  xhrGet.triggerDone();

  const reportedUrls = harness.postedSignals
    .filter((s): s is { kind: string; url: string } => typeof s === "object" && s !== null && (s as { kind?: string }).kind === "request_completed")
    .map((s) => s.url);

  assert.deepEqual(reportedUrls, [flvGetUrl, flvGetUrl]);
});

test("detached MSE non-stream FLV with late bind resolves via background fallback", async () => {
  harness.setPageUrl("https://live.example.com/room/late-flv");
  const blobUrl = "blob:https://live.example.com/detached-flv-1";
  const flvUrl = "https://cdn.example.com/live/stream-late.flv";
  harness.setBackgroundUrls([
    { url: flvUrl, mime: "video/x-flv", capturedAt: Date.now() - 5000 },
  ]);

  harness.postSignal({ kind: "mse_objecturl", mediaSourceId: "ms-late-1", objectUrl: blobUrl });

  const video = new FakeVideoElement();
  video.src = blobUrl;
  video.currentSrc = blobUrl;
  video.readyState = 4;
  video.duration = Infinity;

  const resolution = await harness.window.__gdPageMedia!.selectMediaForElement(
    video as unknown as HTMLMediaElement,
    { poster: "", linkUrl: "" },
  );

  video.dispatch("emptied");

  assert.deepEqual(resolution, {
    kind: "selection",
    selection: { kind: "single", url: flvUrl, formKind: "unknown" },
    mediaLabel: undefined,
  });
});

test("partial-track DASH resolves to merge via phase-2 background fallback", async () => {
  harness.setPageUrl("https://video.example.com/watch/dash-partial");
  const videoUrl = "https://cdn.example.com/dash/video-1080p.m4s";
  const audioUrl = "https://cdn.example.com/dash/audio-128k.m4s";
  harness.setBackgroundUrls([
    { url: audioUrl, mime: "audio/mp4", capturedAt: Date.now() - 500 },
  ]);

  const video = new FakeVideoElement();
  video.src = "blob:https://video.example.com/dash-partial-1";
  video.currentSrc = video.src;
  video.duration = 60;

  harness.dispatchDoc("loadstart", video);
  harness.postSignal({ kind: "request_completed", url: videoUrl, contentType: "video/mp4" });

  const resolution = await harness.window.__gdPageMedia!.selectMediaForElement(
    video as unknown as HTMLMediaElement,
    { poster: "", linkUrl: "" },
  );

  video.dispatch("emptied");

  assert.deepEqual(resolution, {
    kind: "selection",
    selection: { kind: "merge", video: videoUrl, audio: audioUrl },
    mediaLabel: undefined,
  });
});

test("detached video emptied off-document releases its session cleanly", () => {
  harness.setPageUrl("https://video.example.com/watch/detached-emptied");
  harness.setBackgroundUrls([]);

  const video = new FakeVideoElement();
  video.src = "https://cdn.example.com/clip-detached.mp4";
  video.currentSrc = video.src;

  harness.dispatchDoc("loadstart", video);
  assert.deepEqual(
    harness.window.__gdPageMedia!.attributedUrlsForElement(video as unknown as HTMLMediaElement),
    [video.src],
  );

  video.dispatch("emptied");
  assert.deepEqual(
    harness.window.__gdPageMedia!.attributedUrlsForElement(video as unknown as HTMLMediaElement),
    [],
  );
});
