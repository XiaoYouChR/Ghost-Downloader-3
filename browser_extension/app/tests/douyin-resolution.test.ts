import test from "node:test";
import assert from "node:assert/strict";
import {selectMergePair} from "../src/page-media/resolution/strategy";
import {classifyTrackRole} from "../src/page-media/resolution/url-classify";
import {selectDouyin} from "../src/page-media/resolution/strategies/douyin";
import {taskNameForResource} from "../src/background/download-spec";
import {mergeDouyinWork} from "../src/page-media/attribution/attribution";

(globalThis as any).chrome = {i18n: {getMessage: (key: string) => key}};

const view = (url: string, clickedVideo: "same" | "other" | "unknown" = "same") => ({url, contentType: "video/mp4", capturedAt: Date.now(), isLockedByMse: true, clickedVideo});
const base = {clicked: {formKind: "dash" as const, lastBoundAt: 0, tracks: [], attributedUrls: [] as any[]}, formKind: "dash" as const, lastBoundAt: 0, tracks: [], attributedUrls: [] as any[], clickedVideoUrls: [] as any[], pageUrl: new URL("https://www.douyin.com/user/x"), hints: {poster: "", linkUrl: ""}};

test("DASH 不跨 __vid 串台", () => {
  const pair = selectMergePair([
    view("https://v.douyin.com/media-video-a.m4s?__vid=A"),
    {...view("https://v.douyin.com/media-audio-a.m4s?__vid=B"), contentType: "audio/mp4"},
  ], classifyTrackRole);
  assert.equal(pair, null);
});

test("DASH 同 __vid 成对合并", () => {
  const pair = selectMergePair([
    view("https://v.douyin.com/media-video-a.m4s?__vid=A"),
    {...view("https://v.douyin.com/media-audio-a.m4s?__vid=A"), contentType: "audio/mp4"},
  ], classifyTrackRole);
  assert.deepEqual(pair, {video: "https://v.douyin.com/media-video-a.m4s?__vid=A", audio: "https://v.douyin.com/media-audio-a.m4s?__vid=A"});
});

test("作者主页通过 linkUrl 命中高清合流与作品名", () => {
  const result = selectDouyin({...base, hints: {poster: "", linkUrl: "https://www.douyin.com/video/123456789012345"}, douyinWorks: [{awemeId: "123456789012345", title: "作者 - 文案", coverHints: [], videoUriHints: [], muxedCandidates: [{url: "http://douyinvod.com/a.mp4", width: 1920, height: 1080, codec: "h264"}]}]});
  assert.equal(result.kind, "selection");
  if (result.kind === "selection" && result.selection.kind === "single") { assert.equal(result.selection.title, "作者 - 文案"); assert.match(result.selection.url, /^https:/); }
});

test("详情页 ID 命中并带 referer", () => {
  const result = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/video/123456789012345"), douyinWorks: [{awemeId: "123456789012345", title: "x", coverHints: [], videoUriHints: [], muxedCandidates: [{url: "https://douyinvod.com/a.mp4", width: 1280, height: 720}]}]});
  assert.equal(result.kind, "selection");
  if (result.kind === "selection" && result.selection.kind === "single") { assert.equal(result.selection.headers?.referer, "https://www.douyin.com/"); }
});

test("同分辨率优先 H264", () => {
  const result = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/video/123456789012345"), douyinWorks: [{awemeId: "123456789012345", title: "x", coverHints: [], videoUriHints: [], muxedCandidates: [{url: "https://douyinvod.com/hevc.mp4", width: 1920, height: 1080, isH265: true}, {url: "https://douyinvod.com/avc.mp4", width: 1920, height: 1080, codec: "h264"}]}]});
  assert.equal(result.kind, "selection");
  if (result.kind === "selection" && result.selection.kind === "single") { assert.match(result.selection.url, /avc/); }
});

test("无接口数据回退 generic", () => {
  const result = selectDouyin({...base, clicked: {...base.clicked, formKind: "muxed", attributedUrls: [view("https://cdn.example/a.mp4")]}});
  assert.equal(result.kind, "selection");
});

test("sec_uid 不会遮蔽悬浮卡片作品 ID", () => {
  const result = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/user/MS4wLjABAAAAUMN9Lu0Uk3BIQLGhZ4PYeTaJukAUD8o69z6j12IgQwo"), hints: {poster: "", linkUrl: "https://www.douyin.com/video/7712106774283421798"}, douyinWorks: [{awemeId: "7712106774283421798", title: "target", coverHints: [], videoUriHints: [], muxedCandidates: [{url: "https://douyinvod.com/a"}]}]});
  assert.equal(result.kind, "selection");
});

test("显式作品不存在时不误配其他作品", () => {
  const result = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/video/7712106774283421798"), clicked: {...base.clicked, attributedUrls: [{...view("https://cdn.example/other"), clickedVideo: "same"}]}, douyinWorks: [{awemeId: "999999999999999", title: "wrong", coverHints: [], videoUriHints: ["cdn.example/other"], muxedCandidates: [{url: "https://douyinvod.com/a"}]}]});
  assert.notEqual(result.kind, "selection");
});

test("推荐流无显式 ID 时按 videoUriHints 命中", () => {
  const result = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/"), clicked: {...base.clicked, attributedUrls: [{...view("https://v.douyin.com/x?__vid=7712106774283421798")}]}, douyinWorks: [{awemeId: "7712106774283421798", title: "target", coverHints: [], videoUriHints: ["__vid=7712106774283421798"], muxedCandidates: [{url: "https://douyinvod.com/a"}]}]});
  assert.equal(result.kind, "selection");
});

test("解析同级作品列表与嵌套 bit_rate", async () => {
  const fakeWindow = {__gdMseAttributionInstalled: true, postMessage: () => {}, URL: {}, MediaSource: undefined, fetch: undefined};
  (globalThis as any).window = fakeWindow;
  (globalThis as any).location = {hostname: "www.douyin.com", href: "https://www.douyin.com/"};
  (globalThis as any).document = {readyState: "complete", querySelectorAll: () => [], addEventListener: () => {}};
  const {parseDouyinWorks, extractDouyinWorkFromElement} = await import("../src/page-media/attribution/mse-probe");
  const value = {aweme_detail: {aweme_id: "7712106774283421798", video: {bit_rate: [{is_h265: true, bit_rate: 900, play_addr: {uri: "v0200-hevc", width: 1920, height: 1080, url_list: ["https://www.douyinvod.com/hevc"]}}, {is_h265: false, bit_rate: 800, play_addr: {uri: "v0200-avc", width: 1920, height: 1080, url_list: ["https://www.douyinvod.com/avc", "https://x/media-video-a.m4s"]}}]}}, aweme_list: [{aweme_id: "7712106774283421799", video: {play_addr: {uri: "v0200-two", url_list: ["https://www.douyinvod.com/two"]}}}]};
  const works = parseDouyinWorks(value);
  assert.equal(works.length, 2);
  assert.equal(works[0].muxedCandidates[0].isH265, true);
  assert.equal(works[0].muxedCandidates[1].url, "https://www.douyinvod.com/avc");
  assert.ok(works[0].videoUriHints.includes("__vid=7712106774283421798"));
  const video = {parentElement: null} as any;
  video["__reactFiber$test"] = {memoizedProps: {info: {awemeId: "7712106774283421798", awemeType: 0, authorInfo: {nickname: "作者"}, video: {bitRateList: [{playApi: "//v26-web.douyinvod.com/a", width: 1920, height: 1080}]}}}};
  const direct = extractDouyinWorkFromElement(video);
  assert.equal(direct?.awemeId, "7712106774283421798");
  assert.match(direct?.muxedCandidates[0].url || "", /^https:\/\//);
  const shellVideo = {parentElement: null} as any;
  shellVideo["__reactFiber$shell"] = {memoizedProps: {awemeInfo: {awemeId: "7712106774283421798"}}, return: {memoizedProps: {awemeInfo: {awemeId: "7712106774283421798", video: {bitRateList: [{playApi: "//v26-web.douyinvod.com/full"}]}}}}};
  const climbed = extractDouyinWorkFromElement(shellVideo);
  assert.equal(climbed?.muxedCandidates.length, 1);
});

test("directDouyinWork 优先于页面旧 ID且后台未锁定 URL 不参与匹配", () => {
  const result = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/video/999999999999999"), clicked: {...base.clicked, attributedUrls: [{...view("https://v.douyin.com/far?__vid=999999999999999"), isLockedByMse: false}]}, directDouyinWork: {awemeId: "7712106774283421798", title: "当前 A", coverHints: [], videoUriHints: [], muxedCandidates: [{url: "https://douyinvod.com/current"}]}, douyinWorks: [{awemeId: "999999999999999", title: "远方 B", coverHints: [], videoUriHints: ["__vid=999999999999999"], muxedCandidates: [{url: "https://douyinvod.com/far"}]}]});
  assert.equal(result.kind, "selection");
  if (result.kind === "selection" && result.selection.kind === "single") { assert.match(result.selection.url, /current/); }
});

test("2A 多清晰度去重", () => {
  const result = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/video/123456789012345"), douyinWorks: [{awemeId: "123456789012345", title: "x", coverHints: [], videoUriHints: [], muxedCandidates: [{url: "https://douyinvod.com/hevc", width: 1920, height: 1080, isH265: true}, {url: "https://douyinvod.com/avc", width: 1920, height: 1080, codec: "h264"}, {url: "https://douyinvod.com/720", width: 1280, height: 720}, {url: "https://douyinvod.com/576", width: 1024, height: 576}, {url: "https://douyinvod.com/fallback"}]}]});
  assert.equal(result.kind, "selection");
  if (result.kind === "selection") { assert.deepEqual(result.options?.map((option) => option.label), ["MP4 (1080p)", "MP4 (720p)", "MP4 (576p)"]); assert.match((result.selection as any).url, /avc/); }
});

test("2A API 与 Fiber 提取音频封面", async () => {
  const fakeWindow = {__gdMseAttributionInstalled: true, postMessage: () => {}, URL: {}, MediaSource: undefined, fetch: undefined};
  (globalThis as any).window = fakeWindow; (globalThis as any).location = {hostname: "www.douyin.com", href: "https://www.douyin.com/"}; (globalThis as any).document = {readyState: "complete", querySelectorAll: () => [], addEventListener: () => {}};
  const {parseDouyinWorks, extractDouyinWorkFromElement} = await import("../src/page-media/attribution/mse-probe");
  const api = parseDouyinWorks({aweme_detail: {aweme_id: "123456789012345", music: {play_url: {url_list: ["//audio.example/a.mp3"]}}, video: {origin_cover: {url_list: ["https://img.example/a.webp", "https://img.example/a.jpeg"]}, play_addr: {url_list: ["https://douyinvod.com/a"]}}}})[0];
  assert.equal(api.audioUrl, "https://audio.example/a.mp3"); assert.match(api.coverUrl || "", /\.jpeg$/);
  const element = {parentElement: null} as any; element["__reactFiber$test"] = {memoizedProps: {info: {awemeId: "123456789012345", music: {playUrl: {uri: "//audio.example/f.mp3"}}, video: {originCover: {urlList: []}, cover: {url: "https://img.example/f.jpeg"}, bitRateList: [{playApi: "//v26-web.douyinvod.com/a", width: 1920, height: 1080}]}}}};
  const fiber = extractDouyinWorkFromElement(element); assert.equal(fiber?.audioUrl, "https://audio.example/f.mp3"); assert.match(fiber?.coverUrl || "", /\.jpeg$/);
});

test("2A 显式 ID 和缓存音频", () => {
  const work = {awemeId: "123456789012345", title: "x", coverHints: ["https://img.example/poster"], videoUriHints: [], muxedCandidates: [{url: "https://douyinvod.com/a", width: 1920, height: 1080}]};
  const result = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/video/999999999999999"), hints: {poster: "https://img.example/poster", linkUrl: "https://www.douyin.com/video/999999999999999"}, directDouyinWork: {...work}, douyinWorks: [{...work, audioUrl: "https://audio.example/a.mp3"}]});
  assert.equal(result.kind, "selection"); assert.ok(result.kind === "selection" && result.options?.some((option) => option.id === "audio:mp3"));
  const miss = selectDouyin({...base, pageUrl: new URL("https://www.douyin.com/video/999999999999999"), hints: {poster: "https://img.example/poster", linkUrl: "https://www.douyin.com/video/999999999999999"}, douyinWorks: [{...work}]}); assert.notEqual(miss.kind, "selection");
});

test("2A 资源扩展名", () => {
  const make = (url: string, mime: string) => taskNameForResource({url, filename: "resource", pageTitle: "", mime, size: 0, id: "x", tabId: 1, pageUrl: "", supportsRange: false, referer: "", requestHeaders: {}, capturedAt: 0});
  assert.match(make("https://x/audio", "audio/mpeg"), /\.mp3$/); assert.match(make("https://x/video.image", "image/jpeg"), /\.jpg$/);
});

test("缓存作品合并保留音频封面和清晰度", () => {
  const existing = {awemeId: "123456789012345", title: "title", coverHints: ["cover-a"], videoUriHints: ["uri-a"], audioUrl: "https://audio.example/a.mp3", coverUrl: "https://img.example/a.jpeg", muxedCandidates: [{url: "https://video.example/1080", width: 1920, height: 1080, bitrate: 1000}, {url: "https://video.example/720", width: 1280, height: 720, bitrate: 700}]};
  const incoming = {awemeId: existing.awemeId, title: "", coverHints: ["cover-b"], videoUriHints: ["uri-b"], muxedCandidates: [{url: "https://video.example/1080", width: 1920, height: 1080}]};
  const merged = mergeDouyinWork(existing, incoming);
  assert.equal(merged.audioUrl, existing.audioUrl); assert.equal(merged.coverUrl, existing.coverUrl); assert.equal(merged.muxedCandidates.length, 2); assert.equal(merged.muxedCandidates[0].bitrate, 1000); assert.deepEqual(merged.coverHints, ["cover-a", "cover-b"]);
});
