import test from "node:test";
import assert from "node:assert/strict";
import {selectMergePair} from "../src/page-media/resolution/strategy";
import {classifyTrackRole} from "../src/page-media/resolution/url-classify";
import {selectDouyin} from "../src/page-media/resolution/strategies/douyin";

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
