import assert from "node:assert/strict";
import test, {type TestContext} from "node:test";

import {BRIDGE_HEADER_SNAPSHOTS_KEY, HEADER_SNAPSHOT_LIMIT, MEDIA_ACCESS_RULE_ID_BASE, THUMBNAIL_LIMIT} from "../src/background/constants";
import type {CreateTaskRequest} from "../src/background/desktop-bridge";
import {createResourceBridge} from "../src/background/resource-bridge";

class FakeChrome {
  readonly session = new Map<string, unknown>();
  readonly tabsById = new Map<number, chrome.tabs.Tab>([
    [1, { id: 1, url: "https://example.com/watch?v=1", title: "Watch Page", active: true } as chrome.tabs.Tab],
    [2, { id: 2, url: "https://other.example.com/post", title: "Other Tab", active: false } as chrome.tabs.Tab],
  ]);
  readonly downloads: Array<{ url: string; filename?: string }> = [];
  readonly dnrRules = new Map<number, chrome.declarativeNetRequest.Rule>();
  private nextDownloadId = 500;

  tabSender(tabId: number): chrome.runtime.MessageSender {
    return { tab: this.tabsById.get(tabId) };
  }

  install(): () => void {
    const globals = globalThis as Record<string, unknown>;
    const previous = globals.chrome;
    const storageArea = {
      get: async (defaults: Record<string, unknown>) => {
        const out: Record<string, unknown> = { ...defaults };
        for (const key of Object.keys(defaults)) {
          if (this.session.has(key)) { out[key] = structuredClone(this.session.get(key)); }
        }
        return out;
      },
      set: async (values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) { this.session.set(key, structuredClone(value)); }
      },
    };

    globals.chrome = {
      runtime: {
        lastError: undefined,
        getURL: (path: string) => `https://gd-test-ext.invalid/${path.replace(/^\//, "")}`,
      },
      i18n: {
        getMessage: (key: string, substitutions?: string | string[]) => {
          if (!substitutions) { return key; }
          const list = Array.isArray(substitutions) ? substitutions : [substitutions];
          return `${key}:${list.join(",")}`;
        },
      },
      storage: { local: storageArea, session: storageArea },
      tabs: {
        get: async (tabId: number) => {
          const hit = this.tabsById.get(tabId);
          if (!hit) { throw new Error(`No tab with id: ${tabId}`); }
          return hit;
        },
        query: async (queryInfo: chrome.tabs.QueryInfo) => {
          const all = [...this.tabsById.values()];
          return queryInfo.active ? all.filter((tab) => tab.active) : all;
        },
      },
      downloads: {
        download: (options: { url: string; filename?: string }, callback?: (downloadId?: number) => void) => {
          this.downloads.push(options);
          callback?.(this.nextDownloadId++);
        },
      },
      declarativeNetRequest: {
        updateSessionRules: async (options: chrome.declarativeNetRequest.UpdateRuleOptions) => {
          for (const id of options.removeRuleIds ?? []) { this.dnrRules.delete(id); }
          for (const rule of options.addRules ?? []) { this.dnrRules.set(rule.id, structuredClone(rule)); }
        },
      },
    };

    return () => { globals.chrome = previous; };
  }
}

function createTestBridge(t: TestContext): {
  fakeChrome: FakeChrome;
  bridge: ReturnType<typeof createResourceBridge>;
  desktopRequests: CreateTaskRequest[];
  addedThumbnails: Array<{ id: string; dataUrl: string }>;
} {
  const fakeChrome = new FakeChrome();
  const restoreChrome = fakeChrome.install();
  const desktopRequests: CreateTaskRequest[] = [];
  const addedThumbnails: Array<{ id: string; dataUrl: string }> = [];

  const bridge = createResourceBridge({
    sendDesktopRequest: async (req) => {
      desktopRequests.push(req);
      return { ok: true, taskId: `task-${desktopRequests.length}` };
    },
    onThumbnailAdded: (id, dataUrl) => addedThumbnails.push({ id, dataUrl }),
  });

  t.after(async () => {
    await bridge.closeMediaAccess();
    await bridge.flush();
    restoreChrome();
  });

  return { fakeChrome, bridge, desktopRequests, addedThumbnails };
}

function buildSendHeaders(
  url: string,
  headers: Record<string, string>,
  tabId = 1,
  initiator = "https://example.com",
): chrome.webRequest.OnSendHeadersDetails {
  return {
    requestId: "req-1", url, method: "GET", tabId, type: "media", timeStamp: Date.now(), initiator,
    requestHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
  } as chrome.webRequest.OnSendHeadersDetails;
}

function buildResponseDetails(
  url: string,
  headers: Record<string, string>,
  overrides: Partial<chrome.webRequest.OnResponseStartedDetails> = {},
): chrome.webRequest.OnResponseStartedDetails {
  return {
    requestId: "req-1", url, method: "GET", tabId: 1, type: "media", timeStamp: Date.now(), statusCode: 200,
    initiator: "https://example.com",
    responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
    ...overrides,
  } as chrome.webRequest.OnResponseStartedDetails;
}

function buildRedirectDetails(url: string, redirectUrl: string, tabId = 1): chrome.webRequest.OnBeforeRedirectDetails {
  return {
    requestId: "redir-1", url, redirectUrl, method: "GET", tabId, type: "media", timeStamp: Date.now(), statusCode: 302,
  } as chrome.webRequest.OnBeforeRedirectDetails;
}

function toFetchUrl(input: string | URL | Request): string {
  if (typeof input === "string") { return input; }
  if (input instanceof URL) { return input.toString(); }
  return input.url;
}

test("on_request_headers_caps_snapshots_merges_freshest_same_host_cookies_and_updates_observed_resources", async (t) => {
  const { bridge, fakeChrome } = createTestBridge(t);
  const videoUrl = "https://cdn.example.com/media/1080p.mp4";
  const siblingUrl = "https://cdn.example.com/auth/refresh";

  await bridge.addFromPage(fakeChrome.tabSender(1), {
    url: videoUrl, href: "https://example.com/watch?v=1", mime: "video/mp4", requestHeaders: { "x-page": "fallback" },
  });
  assert.equal(bridge.resourceByUrl(videoUrl)?.requestHeaders.referer, "https://example.com/watch?v=1");

  bridge.onRequestHeaders(buildSendHeaders(videoUrl, { "x-ignored": "1" }, 1, "https://gd-test-ext.invalid"));
  assert.equal(bridge.resourceByUrl(videoUrl)?.requestHeaders["x-ignored"], undefined);

  bridge.onRequestHeaders(buildSendHeaders(videoUrl, {
    Referer: "https://example.com/player",
    Cookie: "sid=old; theme=dark",
    "X-Nd-Auth": "token-123",
    Range: "bytes=0-1023",
    Host: "cdn.example.com",
    "Accept-Encoding": "gzip",
  }));
  const resource = bridge.resourceByUrl(videoUrl)!;
  assert.equal(resource.canUseRange, true);
  assert.deepEqual(resource.requestHeaders, {
    referer: "https://example.com/player",
    cookie: "sid=old; theme=dark",
    "x-nd-auth": "token-123",
  });

  // Newer cookie on a sibling URL on the same host merges into headersByUrl and updates observed resource cookies.
  bridge.onRequestHeaders(buildSendHeaders(siblingUrl, { Referer: "https://example.com/other", Cookie: "sid=fresh; waf=ok" }));
  const merged = bridge.headersByUrl(videoUrl);
  assert.equal(merged.referer, "https://example.com/player");
  assert.equal(merged.cookie, "sid=fresh; theme=dark; waf=ok");

  for (let i = 0; i < HEADER_SNAPSHOT_LIMIT + 15; i += 1) {
    bridge.onRequestHeaders(buildSendHeaders(`https://cdn.example.com/seg-${i}.m4s`, { referer: "https://example.com/" }));
  }
  await bridge.flush();
  assert.equal((fakeChrome.session.get(BRIDGE_HEADER_SNAPSHOTS_KEY) as unknown[]).length, HEADER_SNAPSHOT_LIMIT);
});

test("browser download preserves the original request cookie including duplicate names", async (t) => {
  const { bridge, desktopRequests } = createTestBridge(t);
  const url = "https://example.com/files/admission.pdf";
  const item = { id: 1, url, finalUrl: url, filename: "admission.pdf" } as chrome.downloads.DownloadItem;

  bridge.onRequestHeaders(buildSendHeaders(url, { Cookie: "session=folder; session=root; theme=dark" }));
  await bridge.onResponseStarted(buildResponseDetails(url, { "Set-Cookie": "token=updated; Path=/" }));
  bridge.onRequestHeaders(buildSendHeaders("https://example.com/other", { Cookie: "session=other" }));
  await bridge.routeBrowserDownload(item);
  assert.equal(
    (desktopRequests.at(-1)?.payload.headers as Record<string, string>).cookie,
    "session=folder; session=root; theme=dark",
  );

  bridge.onRequestHeaders(buildSendHeaders(url, { Referer: "https://example.com/" }));
  await bridge.routeBrowserDownload(item);
  assert.equal((desktopRequests.at(-1)?.payload.headers as Record<string, string>).cookie, undefined);
});

test("on_redirected_and_on_response_started_migrate_pending_metadata_and_capture_media_and_pdf", async (t) => {
  const { bridge } = createTestBridge(t);
  const [shortUrl, finalUrl] = ["https://cdn.example.com/short-video", "https://cdn.example.com/final-video.mp4"];
  const [partShort, partFinal] = ["https://cdn.example.com/short-part", "https://cdn.example.com/final-part.m4s"];

  bridge.update(1, [{ url: shortUrl, mime: 'video/mp4; codecs="hev1.1.6"' }], {
    duration: 95, width: 1920, height: 1080, mediaLabel: "Redirected Clip", partUrls: [partShort],
  });
  bridge.onRedirected(buildRedirectDetails(shortUrl, finalUrl));
  bridge.onRedirected(buildRedirectDetails(partShort, partFinal));

  await bridge.onResponseStarted(buildResponseDetails(finalUrl, {
    "Content-Type": "video/mp4",
    "Content-Range": "bytes 0-1023/8388608",
    "Content-Disposition": "attachment; filename*=UTF-8''%E6%BC%94%E7%A4%BA.mp4",
    "Set-Cookie": "cdn_token=xyz; Path=/; HttpOnly",
  }, { statusCode: 206 }));
  await bridge.onResponseStarted(buildResponseDetails(partFinal, { "Content-Type": "video/mp4" }, { type: "xmlhttprequest" }));

  const pdfUrl = "https://cdn.example.com/files/paper?id=42";
  await bridge.onResponseStarted(buildResponseDetails(pdfUrl, { "Content-Type": "application/pdf", "Content-Length": "40960" }, { type: "xmlhttprequest" }));
  await bridge.onResponseStarted(buildResponseDetails("https://cdn.example.com/missing.mp4", { "Content-Type": "video/mp4" }, { statusCode: 404 }));
  await bridge.onResponseStarted(buildResponseDetails("https://cdn.example.com/page.mp4", { "Content-Type": "text/html; charset=utf-8" }));

  const captured = bridge.resourceById(`1:${shortUrl}`)!;
  assert.deepEqual(
    {
      url: captured.url, filename: captured.filename, size: captured.size, canUseRange: captured.canUseRange,
      codec: captured.codec, duration: captured.duration, mediaLabel: captured.mediaLabel, cookie: captured.requestHeaders.cookie,
    },
    {
      url: finalUrl, filename: "演示.mp4", size: 8_388_608, canUseRange: true,
      codec: "HEVC", duration: 95, mediaLabel: "Redirected Clip", cookie: "cdn_token=xyz",
    },
  );
  assert.equal(bridge.resourceByUrl(partFinal, 1)?.isStreamPart, true);
  assert.equal(bridge.resourceByUrl(pdfUrl, 1)?.kind, "pdf");
  assert.equal(bridge.resourceByUrl("https://cdn.example.com/missing.mp4"), null);
  assert.equal(bridge.resourceByUrl("https://cdn.example.com/page.mp4"), null);
});

test("add_from_page_and_update_isolate_tabs_capture_blob_and_evict_thumbnails_at_limit", async (t) => {
  const { bridge, fakeChrome, addedThumbnails } = createTestBridge(t);
  const sharedUrl = "https://cdn.example.com/shared.mp4";
  const blobUrl = "blob:https://example.com/9988-7766";

  await bridge.addFromPage(fakeChrome.tabSender(1), { url: sharedUrl, filename: "shared", mime: "video/mp4" });
  await bridge.addFromPage(fakeChrome.tabSender(2), { url: sharedUrl, filename: "shared", mime: "video/mp4" });
  await bridge.addFromPage(fakeChrome.tabSender(1), { url: blobUrl, filename: "recorded", ext: "webm" });
  await bridge.addFromPage(fakeChrome.tabSender(1), { url: "data:video/mp4;base64,AAAA" });

  bridge.update(1, [{ url: sharedUrl }], { mediaLabel: "Tab 1 Title" });
  bridge.update(2, [{ url: sharedUrl }], { mediaLabel: "Tab 2 Title" });

  assert.equal(bridge.resourceById(`1:${sharedUrl}`)?.mediaLabel, "Tab 1 Title");
  assert.equal(bridge.resourceById(`2:${sharedUrl}`)?.mediaLabel, "Tab 2 Title");
  assert.equal(bridge.resourceByUrl(blobUrl, 1)?.filename, "recorded.webm");
  assert.equal(bridge.resourceByUrl("data:video/mp4;base64,AAAA"), null);

  for (let i = 0; i < THUMBNAIL_LIMIT + 10; i += 1) {
    bridge.update(1, [{ url: `https://cdn.example.com/thumb-${i}.mp4` }], { thumbnailDataUrl: `data:image/webp;base64,IMG_${i}` });
  }
  assert.equal(addedThumbnails.length, THUMBNAIL_LIMIT + 10);
  assert.equal(Object.keys(bridge.thumbnails()).length, THUMBNAIL_LIMIT);
});

test("flush_and_load_restore_session_resources_redirects_thumbnails_and_decryption_keys", async (t) => {
  const { bridge, fakeChrome, desktopRequests } = createTestBridge(t);
  const tab1 = fakeChrome.tabsById.get(1)!;

  assert.equal(bridge.buildPopupStateData(1, tab1).resourceState, "restoring");
  await bridge.load();
  assert.equal(bridge.buildPopupStateData(1, tab1).resourceState, "ready");
  assert.equal(bridge.buildPopupStateData(1, { ...tab1, url: "chrome://extensions/" }).resourceState, "unavailable");

  const [shortHls, finalHls] = ["https://cdn.example.com/short.m3u8", "https://cdn.example.com/master.m3u8"];
  bridge.onRequestHeaders(buildSendHeaders(finalHls, { referer: "https://example.com/", authorization: "Bearer secret" }));
  bridge.onRedirected(buildRedirectDetails(shortHls, finalHls));
  await bridge.addFromPage(fakeChrome.tabSender(1), { url: finalHls, mime: "application/vnd.apple.mpegurl" });
  bridge.update(1, [{ url: finalHls }], { mediaLabel: "Encrypted Stream", thumbnailDataUrl: "data:image/webp;base64,SAVED_THUMB" });
  bridge.addKey(1, btoa("0123456789abcdef"));
  bridge.addKey(1, btoa("short"));
  await bridge.flush();

  const restoredBridge = createResourceBridge({
    sendDesktopRequest: async (req) => {
      desktopRequests.push(req);
      return { ok: true, taskId: "restored-task" };
    },
  });
  await restoredBridge.load();

  const restored = restoredBridge.resourceById(`1:${shortHls}`)!;
  assert.equal(restored.mediaLabel, "Encrypted Stream");
  assert.equal(restoredBridge.thumbnails()[restored.thumbnailId], "data:image/webp;base64,SAVED_THUMB");

  const sendResult = await restoredBridge.send([restored.id]);
  await restoredBridge.flush();
  assert.equal(sendResult.ok, true);
  assert.equal(desktopRequests.length, 1);
  assert.equal(desktopRequests[0].source, "resource");
  assert.deepEqual(desktopRequests[0].payload.decryptionKeys, ["30313233343536373839616263646566"]);
  assert.equal((desktopRequests[0].payload.headers as Record<string, string>).authorization, "Bearer secret");
});

test("send_dispatches_single_merge_auto_batch_variant_url_and_blob_browser_download", async (t) => {
  const { bridge, fakeChrome, desktopRequests } = createTestBridge(t);
  const sender = fakeChrome.tabSender(1);

  const [mpdUrl, mpdVariantUrl] = ["https://cdn.example.com/dash/manifest.mpd", "https://cdn.example.com/dash/video_1080.m4s"];
  const [dashVideoUrl, dashVideo720Url, dashAudioUrl] = [
    "https://cdn.bilivideo.com/upgcxcode/1/2/777/30080.m4s",
    "https://cdn.bilivideo.com/upgcxcode/1/2/777/30064.m4s",
    "https://cdn.bilivideo.com/upgcxcode/1/2/777/30280.m4s",
  ];
  const standaloneUrl = "https://cdn.example.com/clip.mp4";
  const blobUrl = "blob:https://example.com/live-rec-1";

  await bridge.addFromPage(sender, { url: mpdUrl, mime: "application/dash+xml", requestHeaders: { referer: "https://example.com/" } });
  bridge.update(1, [{ url: mpdUrl }], {
    mediaLabel: "DASH Title",
    variants: [{ url: mpdVariantUrl, role: "video", videoWidth: 1920, videoHeight: 1080, mime: 'video/mp4; codecs="avc1.640028"' }],
  });
  await bridge.addFromPage(sender, { url: dashVideoUrl, mime: 'video/mp4; codecs="avc1"' });
  await bridge.addFromPage(sender, { url: dashVideo720Url, mime: 'video/mp4; codecs="avc1"' });
  await bridge.addFromPage(sender, { url: dashAudioUrl, mime: 'audio/mp4; codecs="mp4a"' });
  await bridge.addFromPage(sender, { url: standaloneUrl, mime: "video/mp4" });
  await bridge.addFromPage(sender, { url: blobUrl, filename: "capture", ext: "webm" });

  // Variant send synthesizes a track task without inheriting the .mpd extension.
  const variantRes = await bridge.send([`1:${mpdUrl}`], { variantUrl: mpdVariantUrl });
  assert.equal(variantRes.ok, true);
  assert.equal(desktopRequests.at(-1)?.payload.url, mpdVariantUrl);
  assert.equal(desktopRequests.at(-1)?.payload.filename, "DASH Title.m4s");
  assert.equal(bridge.resourceByUrl(mpdUrl, 1)?.isSent, true);

  const badMerge = await bridge.send([`1:${mpdUrl}`, `1:${standaloneUrl}`], { mode: "merge" });
  assert.deepEqual(badMerge, { ok: false, message: "errorResourcesNotMergeable" });

  desktopRequests.length = 0;
  const batchRes = await bridge.send([`1:${dashAudioUrl}`, `1:${dashVideoUrl}`, `1:${dashVideo720Url}`, `1:${standaloneUrl}`], { mode: "auto" });
  assert.equal(batchRes.ok, true);
  assert.equal(desktopRequests.length, 3);
  const mergeReqs = desktopRequests.filter((r) => r.source === "resource_merge");
  const singleReq = desktopRequests.find((r) => r.source === "resource")!;
  assert.equal(mergeReqs.length, 2);
  assert.deepEqual((mergeReqs[0].payload.resources as Array<{ url: string }>).map((r) => r.url), [dashVideoUrl, dashAudioUrl]);
  assert.deepEqual((mergeReqs[1].payload.resources as Array<{ url: string }>).map((r) => r.url), [dashVideo720Url, dashAudioUrl]);
  assert.equal(singleReq.payload.url, standaloneUrl);
  assert.equal(bridge.resourceByUrl(dashVideoUrl, 1)?.isSent, true);
  assert.equal(bridge.resourceByUrl(dashVideo720Url, 1)?.isSent, true);
  assert.equal(bridge.resourceByUrl(dashAudioUrl, 1)?.isSent, true);

  const blobRes = await bridge.send([`1:${blobUrl}`]);
  assert.deepEqual(blobRes, { ok: true, message: "resourceSentToBrowser" });
  assert.equal(fakeChrome.downloads.length, 1);
  assert.equal(fakeChrome.downloads[0].url, blobUrl);
  assert.equal(bridge.resourceByUrl(blobUrl, 1)?.isSent, true);
});

test("send_page_media_and_route_browser_download_synthesize_tasks_immediately_with_captured_headers", async (t) => {
  const { bridge, fakeChrome, desktopRequests } = createTestBridge(t);
  const sender = fakeChrome.tabSender(1);

  const [uncapturedVideo, uncapturedAudio] = ["https://cdn.example.com/instant/video.m4s", "https://cdn.example.com/instant/audio.m4s"];
  bridge.onRequestHeaders(buildSendHeaders(uncapturedVideo, { referer: "https://example.com/watch?v=1", cookie: "uid=9" }));

  const mergeRes = await bridge.sendPageMedia(sender, {
    selection: { kind: "merge", video: uncapturedVideo, audio: uncapturedAudio },
    href: "https://example.com/watch?v=1",
    title: "Watch Page",
    mediaLabel: "Instant Merge Title",
  });
  assert.equal(mergeRes.ok, true);
  assert.equal(desktopRequests.at(-1)?.source, "resource_merge");
  assert.equal(desktopRequests.at(-1)?.title, "Instant Merge Title");
  assert.equal(bridge.resourceByUrl(uncapturedVideo, 1)?.isSent, true);

  const [shortUrl, redirectedVideo] = ["https://example.com/go/video", "https://cdn.example.com/instant/final.mp4"];
  bridge.onRedirected({ url: shortUrl, redirectUrl: redirectedVideo } as chrome.webRequest.OnBeforeRedirectDetails);
  bridge.onRequestHeaders(buildSendHeaders(redirectedVideo, { referer: "https://example.com/watch?v=1", cookie: "cdn=1", range: "bytes=0-1023" }));
  const redirectRes = await bridge.sendPageMedia(sender, {
    selection: { kind: "single", url: shortUrl, formKind: "unknown" }, href: "https://example.com/watch?v=1", title: "Redirected Page",
  });
  assert.equal(redirectRes.ok, true);
  assert.equal(desktopRequests.at(-1)?.payload.url, redirectedVideo);
  assert.equal(desktopRequests.at(-1)?.payload.supportsRange, true);
  assert.equal((desktopRequests.at(-1)?.payload.headers as Record<string, string>).cookie, "cdn=1");

  const externalPage = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  bridge.onRequestHeaders(buildSendHeaders(externalPage, { cookie: "VISITOR=1" }));
  const extRes = await bridge.sendPageMedia(sender, {
    selection: { kind: "external", pageUrl: externalPage }, href: externalPage, title: "External Video",
  });
  assert.equal(extRes.ok, true);
  assert.equal(desktopRequests.at(-1)?.source, "page_media");
  assert.equal((desktopRequests.at(-1)?.payload.headers as Record<string, string>).cookie, "VISITOR=1");

  const archiveUrl = "https://cdn.example.com/releases/app-macos.dmg";
  bridge.onRequestHeaders(buildSendHeaders(archiveUrl, { cookie: "auth=ok" }));
  const routed = await bridge.routeBrowserDownload({
    id: 77, url: archiveUrl, finalUrl: archiveUrl, referrer: "https://example.com/releases",
    filename: "/Users/test/Downloads/app-macos.dmg", totalBytes: 52_428_800, canResume: true,
  } as chrome.downloads.DownloadItem);
  assert.equal(routed?.ok, true);
  assert.equal(desktopRequests.at(-1)?.source, "download");
  assert.equal(desktopRequests.at(-1)?.payload.filename, "app-macos.dmg");
  assert.equal(desktopRequests.at(-1)?.payload.supportsRange, true);
  assert.equal((desktopRequests.at(-1)?.payload.headers as Record<string, string>).cookie, "auth=ok");
});

test("probe_fetches_manifest_head_propagates_session_and_marks_probed_even_on_http_error", async (t) => {
  const { bridge, fakeChrome } = createTestBridge(t);
  const globals = globalThis as Record<string, unknown>;
  const previousFetch = globals.fetch;
  t.after(() => { globals.fetch = previousFetch; });

  const sender = fakeChrome.tabSender(1);
  const [masterUrl, childUrl] = ["https://cdn.example.com/hls/master.m3u8", "https://cdn.example.com/hls/1080p.m3u8"];
  const [brokenUrl, audioUrl] = ["https://cdn.example.com/hls/forbidden.m3u8", "https://cdn.example.com/audio/track.m4a"];

  await bridge.addFromPage(sender, { url: masterUrl, mime: "application/vnd.apple.mpegurl" });
  await bridge.addFromPage(sender, { url: childUrl, mime: "application/vnd.apple.mpegurl" });
  await bridge.addFromPage(sender, { url: brokenUrl, mime: "application/vnd.apple.mpegurl" });
  await bridge.addFromPage(sender, { url: audioUrl, mime: "audio/mp4" });
  bridge.update(1, [{ url: masterUrl }], { sessionId: "v-hls" });

  let hasRuleDuringFetch = false;
  globals.fetch = async (input: string | URL | Request) => {
    if (toFetchUrl(input) === masterUrl) {
      hasRuleDuringFetch = fakeChrome.dnrRules.size === 1;
      const body = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"\n1080p.m3u8';
      return new Response(body, { status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" } });
    }
    return new Response("Forbidden", { status: 403 });
  };

  assert.equal((await bridge.probe(`1:${masterUrl}`)).ok, true);
  assert.equal(hasRuleDuringFetch, true);
  assert.equal(fakeChrome.dnrRules.size, 0);
  assert.equal(bridge.resourceByUrl(masterUrl, 1)?.isProbed, true);
  assert.equal(bridge.resourceByUrl(masterUrl, 1)?.width, 1920);
  assert.equal(bridge.resourceByUrl(childUrl, 1)?.sessionId, "v-hls");

  assert.deepEqual(await bridge.probe(`1:${brokenUrl}`), { ok: false, message: "HTTP 403" });
  assert.equal(bridge.resourceByUrl(brokenUrl, 1)?.isProbed, true);
  assert.equal(fakeChrome.dnrRules.size, 0);

  // Popup-supplied patch on an audio track strips accidental thumbnailDataUrl.
  assert.equal((await bridge.probe(`1:${audioUrl}`, { duration: 180, thumbnailDataUrl: "data:image/webp;base64,SHOULD_DROP" })).ok, true);
  assert.equal(bridge.resourceByUrl(audioUrl, 1)?.duration, 180);
  assert.equal(bridge.resourceByUrl(audioUrl, 1)?.thumbnailId, "");
  assert.equal(bridge.resourceByUrl(audioUrl, 1)?.isProbed, true);
});

test("open_and_close_media_access_reference_count_dnr_session_rules", async (t) => {
  const { bridge, fakeChrome } = createTestBridge(t);
  const [urlA, urlB] = ["https://cdn.example.com/video-a.mp4", "https://cdn.example.com/video-b.mp4"];

  bridge.onRequestHeaders(buildSendHeaders(urlA, { referer: "https://example.com/", cookie: "sid=1" }));
  await bridge.addFromPage(fakeChrome.tabSender(1), { url: urlA, mime: "video/mp4" });
  await bridge.addFromPage(fakeChrome.tabSender(1), { url: urlB, mime: "video/mp4" });

  const [idA, idB] = [`1:${urlA}`, `1:${urlB}`];
  assert.equal(await bridge.openMediaAccess([idA]), true);
  assert.equal(await bridge.openMediaAccess([idA, idB]), true);
  assert.equal(fakeChrome.dnrRules.size, 2);

  const ruleA = fakeChrome.dnrRules.get(MEDIA_ACCESS_RULE_ID_BASE)!;
  assert.equal(ruleA.condition.urlFilter, urlA);
  assert.deepEqual(ruleA.condition.initiatorDomains, ["gd-test-ext.invalid"]);
  assert.ok(ruleA.action.requestHeaders?.some((h) => h.header === "cookie" && h.value === "sid=1"));
  assert.ok(ruleA.action.responseHeaders?.some((h) => h.header === "Access-Control-Allow-Origin" && h.value === "*"));

  await bridge.closeMediaAccess([idA]);
  assert.equal(fakeChrome.dnrRules.has(MEDIA_ACCESS_RULE_ID_BASE), true);

  await bridge.closeMediaAccess([idA]);
  assert.equal(fakeChrome.dnrRules.has(MEDIA_ACCESS_RULE_ID_BASE), false);
  assert.equal(fakeChrome.dnrRules.size, 1);

  await bridge.closeMediaAccess();
  assert.equal(fakeChrome.dnrRules.size, 0);
});

test("remove_protects_shared_paired_audio_on_sent_cleanup_and_removes_unshared_audio_with_video", async (t) => {
  const { bridge, fakeChrome } = createTestBridge(t);
  const v1080 = "https://cdn.bilivideo.com/upgcxcode/1/2/888/30080.m4s";
  const v720 = "https://cdn.bilivideo.com/upgcxcode/1/2/888/30064.m4s";
  const sharedAudio = "https://cdn.bilivideo.com/upgcxcode/1/2/888/30280.m4s";
  const otherTabVideo = "https://other.example.com/keep.mp4";

  await bridge.addFromPage(fakeChrome.tabSender(1), { url: v1080, mime: 'video/mp4; codecs="avc1"' });
  await bridge.addFromPage(fakeChrome.tabSender(1), { url: v720, mime: 'video/mp4; codecs="avc1"' });
  await bridge.addFromPage(fakeChrome.tabSender(1), { url: sharedAudio, mime: 'audio/mp4; codecs="mp4a"' });
  await bridge.addFromPage(fakeChrome.tabSender(2), { url: otherTabVideo, mime: "video/mp4" });

  assert.equal((await bridge.send([`1:${v1080}`, `1:${sharedAudio}`], { mode: "merge" })).ok, true);

  // Clearing sent items in tab 1 removes 1080p ONLY and protects sharedAudio for unsent 720p.
  assert.equal(bridge.remove({ scope: "current", activeTabId: 1, isSentOnly: true }), 1);
  assert.equal(bridge.resourceByUrl(v1080, 1), null);
  assert.ok(bridge.resourceByUrl(v720, 1));
  assert.ok(bridge.resourceByUrl(sharedAudio, 1));

  assert.equal(bridge.remove({ ids: [`1:${v720}`] }), 2);
  assert.equal(bridge.resourceByUrl(sharedAudio, 1), null);
  assert.ok(bridge.resourceByUrl(otherTabVideo, 2));

  await bridge.setLastActiveTab(2);
  bridge.clear(2, true);
  bridge.onRequestHeaders(buildSendHeaders("https://worker.example.com/orphan.mp4", { cookie: "w=1" }, -1, ""));
  fakeChrome.tabsById.delete(1);
  fakeChrome.tabsById.delete(2);
  await bridge.onResponseStarted({
    url: "https://worker.example.com/orphan.mp4", tabId: -1, type: "media", statusCode: 200,
    responseHeaders: [{ name: "content-type", value: "video/mp4" }],
  } as unknown as chrome.webRequest.OnResponseStartedDetails);
  assert.equal(bridge.resourceByUrl("https://worker.example.com/orphan.mp4", 2), null);
});
