from __future__ import annotations

import pytest

from app.models.task import TaskError
from tests.ffmpeg_pack.test_container import buildFragmentedMp4Header
from tests.helpers import buildFileContent, buildRangeHandler


async def test_run_without_cover_saves_no_cover_file(tmp_path, startServer):
    from yt_dlp_pack.task import YouTubeCoverStep, YouTubeTask

    url = await startServer(buildRangeHandler(buildFileContent(8)))
    task = YouTubeTask(name="片.mp4", url="https://www.youtube.com/watch?v=x", outputFolder=tmp_path)
    task.setCoverUrl(url)
    cover = next(s for s in task.steps if isinstance(s, YouTubeCoverStep))

    async def waitForSpeedLimit():
        pass

    await cover.run(lambda n: None, waitForSpeedLimit)

    assert not list(tmp_path.glob("*.jpg"))


async def test_update_segment_range_supports_large_sidx_beyond_64kb(tmp_path, startServer):
    from yt_dlp_pack.task import YouTubeResourceStep, YouTubeTask

    header = buildFragmentedMp4Header(segmentCount=6000, segmentSize=100, segmentDuration=2000)
    assert len(header) > 65536
    url = await startServer(buildRangeHandler(header + b"\x00" * 1024))

    task = YouTubeTask(name="live.mp4", url="https://www.youtube.com/watch?v=live", outputFolder=tmp_path)
    task.updateSteps()
    videoStep = next(s for s in task.steps if isinstance(s, YouTubeResourceStep) and s.role == "video")
    videoStep.url = url
    videoStep.rawFileSize = len(header) + 6000 * 100
    videoStep.fileSize = videoStep.rawFileSize
    videoStep.startTime = 3600
    videoStep.endTime = 3660

    await videoStep.updateSegmentRange()

    assert videoStep.httpByteOffset > 0
    assert videoStep.fileSize == 30 * 100
    assert videoStep.segStartTime == pytest.approx(3600.0)
    assert len(videoStep._patchedHeader) > 0


async def test_update_segment_range_raises_when_index_invalid_on_trimmed_task(tmp_path, startServer):
    from yt_dlp_pack.task import YouTubeResourceStep, YouTubeTask

    url = await startServer(buildRangeHandler(b"invalid media stream" * 500))
    task = YouTubeTask(name="broken.mp4", url="https://www.youtube.com/watch?v=broken", outputFolder=tmp_path)
    task.updateSteps()
    videoStep = next(s for s in task.steps if isinstance(s, YouTubeResourceStep) and s.role == "video")
    videoStep.url = url
    videoStep.rawFileSize = 10_000
    videoStep.fileSize = 10_000
    videoStep.startTime = 10
    videoStep.endTime = 30

    with pytest.raises(TaskError, match="无法解析媒体索引"):
        await videoStep.updateSegmentRange()


def test_merge_step_builds_per_source_trim_args(tmp_path):
    from yt_dlp_pack.task import YouTubeMergeStep, YouTubeResourceStep, YouTubeTask

    task = YouTubeTask(name="dual.mp4", url="https://www.youtube.com/watch?v=dual", outputFolder=tmp_path)
    task.updateSteps()
    videoStep = next(s for s in task.steps if isinstance(s, YouTubeResourceStep) and s.role == "video")
    audioStep = next(s for s in task.steps if isinstance(s, YouTubeResourceStep) and s.role == "audio")
    mergeStep = next(s for s in task.steps if isinstance(s, YouTubeMergeStep))

    videoStep.extension = "mp4"
    audioStep.extension = "m4a"
    mergeStep.videoExtension = "mp4"
    mergeStep.audioExtension = "m4a"
    mergeStep.startTime = 15
    mergeStep.endTime = 45
    videoStep.segStartTime = 12.0
    audioStep.segStartTime = 14.5

    assert mergeStep._buildTrimArgs(mergeStep._videoPath) == (["-ss", "3.0"], ["-t", "30"])
    assert mergeStep._buildTrimArgs(mergeStep._audioPath) == (["-ss", "0.5"], ["-t", "30"])


def test_probe_formats_retries_without_cookies(config):
    import json
    from app.config.cfg import cfg
    from app.config.paths import APP_DATA_DIR
    import yt_dlp_pack.config  # noqa: F401
    from yt_dlp_pack.task import probeFormats

    calls: list[bool] = []

    def fakeExtract(url: str, opts: dict) -> dict:
        hasCookies = "cookiefile" in opts
        calls.append(hasCookies)
        if hasCookies:
            opts["logger"].warning("The provided YouTube account cookies are no longer valid.")
            raise RuntimeError("ERROR: [youtube] wYSncx9zLIU: Requested format is not available.")
        return {"id": "wYSncx9zLIU", "formats": [{"format_id": "18"}]}

    configFile = APP_DATA_DIR / "UserConfig.json"
    data = json.loads(configFile.read_text(encoding="utf-8"))
    data["YtDlp"] = {"UserCookie": "SID=1"}
    configFile.write_text(json.dumps(data), encoding="utf-8")
    cfg.load(configFile)

    info = probeFormats("https://www.youtube.com/watch?v=wYSncx9zLIU", extract=fakeExtract)

    assert calls == [True, False]
    assert info["id"] == "wYSncx9zLIU"


def test_probe_formats_keeps_auth_error_with_cookies(config):
    import json
    from app.config.cfg import cfg
    from app.config.paths import APP_DATA_DIR
    import yt_dlp_pack.config  # noqa: F401
    from yt_dlp_pack.task import probeFormats

    calls: list[bool] = []

    def fakeExtract(url: str, opts: dict) -> dict:
        calls.append("cookiefile" in opts)
        raise RuntimeError("ERROR: [youtube] abc: Private video. Sign in if you've been granted access")

    configFile = APP_DATA_DIR / "UserConfig.json"
    data = json.loads(configFile.read_text(encoding="utf-8"))
    data["YtDlp"] = {"UserCookie": "SID=1"}
    configFile.write_text(json.dumps(data), encoding="utf-8")
    cfg.load(configFile)

    with pytest.raises(TaskError, match="私密视频"):
        probeFormats("https://www.youtube.com/watch?v=abc", extract=fakeExtract)

    assert calls == [True]


@pytest.mark.parametrize(
    ("warning", "expectedMatch"),
    [
        ("No supported JavaScript runtime could be found.", "QuickJS"),
        ("Remote component challenge solver script (quickjs) was skipped.", "解密组件"),
        ("n challenge solving failed: Some formats may be missing.", "解密组件"),
        ("The provided YouTube account cookies are no longer valid.", "Cookie"),
        ("", "更新 yt-dlp"),
    ],
)
def test_probe_formats_reports_root_cause_from_warnings(config, warning, expectedMatch):
    import yt_dlp_pack.config  # noqa: F401
    from yt_dlp_pack.task import probeFormats

    def fakeExtract(url: str, opts: dict) -> dict:
        if warning:
            opts["logger"].warning(warning)
        raise RuntimeError("ERROR: [youtube] wYSncx9zLIU: Requested format is not available.")

    with pytest.raises(TaskError, match=expectedMatch):
        probeFormats("https://www.youtube.com/watch?v=wYSncx9zLIU", extract=fakeExtract)


def test_trim_single_video_keeps_extract_url_after_subtitle_change(tmp_path):
    from yt_dlp_pack.task import YouTubeExtractStep, YouTubeTask

    task = YouTubeTask(
        name="clip.mp4",
        url="https://www.youtube.com/watch?v=0ynU5eQhJEA",
        outputFolder=tmp_path,
    )
    task.startTime = 10
    task.endTime = 60
    task.setSubtitleLanguages("en", False)

    extractSteps = [s for s in task.steps if isinstance(s, YouTubeExtractStep)]
    assert len(extractSteps) == 1
    assert extractSteps[0].videoUrl == ""
    assert task.files is None
    assert task.timeRange(0) == (10, 60)


def test_trim_playlist_reads_per_video_range(tmp_path):
    from yt_dlp_pack.task import YouTubeExtractStep, YouTubeTask

    task = YouTubeTask(
        name="list.mp4",
        url="https://www.youtube.com/playlist?list=PL123",
        outputFolder=tmp_path,
        isPlaylist=True,
    )
    task.setVideos([
        {"id": "vidA", "title": "First", "duration": 120},
        {"id": "vidB", "title": "Second", "duration": 200},
    ])
    task.files[1].startTime = 30
    task.files[1].endTime = 90

    extractSteps = [s for s in task.steps if isinstance(s, YouTubeExtractStep)]
    assert [s.videoUrl for s in extractSteps] == [
        "https://www.youtube.com/watch?v=vidA",
        "https://www.youtube.com/watch?v=vidB",
    ]
    assert task.timeRange(0) == (0, 0)
    assert task.timeRange(1) == (30, 90)


def test_load_legacy_trimmed_single_video_preserves_time_range(tmp_path):
    from app.models.serialization import fromDict, toDict
    from app.models.task import Task
    from yt_dlp_pack.task import YouTubeTask

    legacy = {
        "type": "yt_dlp_pack.task.YouTubeTask",
        "name": "legacy.mp4",
        "url": "https://www.youtube.com/watch?v=abc",
        "packId": "ytdlp",
        "outputFolder": str(tmp_path),
        "files": [{"index": 0, "relativePath": "", "videoId": "", "startTime": 15, "endTime": 75}],
        "steps": [],
    }
    restored = fromDict(legacy, Task)
    assert isinstance(restored, YouTubeTask)
    assert restored.timeRange(0) == (15, 75)

    current = YouTubeTask(
        name="new.mp4",
        url="https://www.youtube.com/watch?v=xyz",
        outputFolder=tmp_path,
        startTime=20,
        endTime=80,
    )
    roundTripped = fromDict(toDict(current), Task)
    assert roundTripped.timeRange(0) == (20, 80)
    assert roundTripped.files is None


@pytest.mark.parametrize("platform", ["desktop", "android"])
async def test_parse_applies_default_quality_settings(platform, startEngine, startServer, downloadFolder):
    import json
    from aiohttp import web
    from app.config.cfg import cfg
    from app.config.paths import APP_DATA_DIR
    from app.models.pack import PackServices
    from app.models.task import TaskOptions
    from tests.yt_dlp_pack.test_choices import SAMPLE_INFO
    from yt_dlp_pack.pack import YouTubePack
    from yt_dlp_pack.task import YouTubeTask, buildFormatPair

    async def oembed(request: web.Request) -> web.Response:
        return web.json_response({"title": "Demo"})

    oembedUrl = await startServer(oembed)
    engine = startEngine(platform)
    configFile = APP_DATA_DIR / "UserConfig.json"
    data = json.loads(configFile.read_text(encoding="utf-8"))
    data["YtDlp"] = {"DefaultQuality": 1080, "VideoCodec": "h264", "DefaultAudioQuality": 128}
    configFile.write_text(json.dumps(data), encoding="utf-8")
    cfg.load(configFile)

    services = PackServices(coroutineRunner=engine.coroutineRunner, speedMeter=engine.speedMeter)
    engine.featureService.register(YouTubePack(services, oembedUrl=oembedUrl))

    task = await engine.featureService.parse(
        TaskOptions(url="https://www.youtube.com/watch?v=abc", outputFolder=downloadFolder)
    )

    assert isinstance(task, YouTubeTask)
    assert task.name == "Demo.mp4"
    video, audio = buildFormatPair(SAMPLE_INFO, task)
    assert video["format_id"] == "299"
    assert audio["format_id"] == "140"


def test_load_legacy_record_preserves_quality_selection(tmp_path):
    from app.models.serialization import fromDict, toDict
    from app.models.task import Task
    from tests.yt_dlp_pack.test_choices import SAMPLE_INFO
    from yt_dlp_pack.task import YouTubeTask, buildFormatPair

    legacy = {
        "type": "yt_dlp_pack.task.YouTubeTask",
        "name": "old.mp4",
        "url": "https://www.youtube.com/watch?v=abc",
        "packId": "ytdlp",
        "outputFolder": str(tmp_path),
        "maxVideoHeight": 1080,
        "maxAudioBitrate": 128,
        "steps": [],
    }
    restored = fromDict(legacy, Task)
    assert isinstance(restored, YouTubeTask)
    video, audio = buildFormatPair(SAMPLE_INFO, restored)
    assert video["height"] == 1080
    assert audio["format_id"] == "251"

    restored.setVideoFormat("315", SAMPLE_INFO)
    roundTripped = fromDict(toDict(restored), Task)
    video, _ = buildFormatPair(SAMPLE_INFO, roundTripped)
    assert video["format_id"] == "315"


def test_pending_steps_skips_extract_for_completed_playlist_entries(tmp_path):
    from app.models.task import TaskStatus
    from yt_dlp_pack.task import YouTubeExtractStep, YouTubeTask

    task = YouTubeTask(
        name="list.mp4",
        url="https://www.youtube.com/playlist?list=PL123",
        outputFolder=tmp_path,
        isPlaylist=True,
    )
    task.setVideos([
        {"id": "vidA", "title": "First", "duration": 120},
        {"id": "vidB", "title": "Second", "duration": 200},
    ])
    assert task.name == "list"

    for step in task.steps:
        if step.fileIndex == 0:
            step.status = TaskStatus.COMPLETED
    task.status = TaskStatus.RUNNING

    pendingExtracts = [s.fileIndex for s in task.pendingSteps() if isinstance(s, YouTubeExtractStep)]
    assert pendingExtracts == [1]


def test_build_yt_dlp_options_ignores_blank_cookies_and_strips_newlines(config):
    import json
    from app.config.cfg import cfg
    from app.config.paths import APP_DATA_DIR
    import yt_dlp_pack.config  # noqa: F401
    from yt_dlp_pack.task import buildYtDlpOptions

    configFile = APP_DATA_DIR / "UserConfig.json"
    data = json.loads(configFile.read_text(encoding="utf-8"))
    data["YtDlp"] = {"UserCookie": "   ;;;  "}
    configFile.write_text(json.dumps(data), encoding="utf-8")
    cfg.load(configFile)
    assert "cookiefile" not in buildYtDlpOptions()

    data["YtDlp"] = {"UserCookie": "SID=abc\r\n; HSID=xyz"}
    configFile.write_text(json.dumps(data), encoding="utf-8")
    cfg.load(configFile)
    netscape = buildYtDlpOptions()["cookiefile"].read()
    assert "\r" not in netscape
    assert "\tSID\tabc\n" in netscape
    assert "\tHSID\txyz\n" in netscape


async def test_parse_ignores_empty_auth_cookie_and_captures_valid_cookie(startEngine, startServer, downloadFolder):
    import asyncio
    import json
    from aiohttp import web
    from app.config.cfg import cfg
    from app.config.paths import APP_DATA_DIR
    from app.models.pack import PackServices
    from app.models.task import TaskOptions
    from yt_dlp_pack.config import ytDlpConfig
    from yt_dlp_pack.pack import YouTubePack

    async def oembed(request: web.Request) -> web.Response:
        return web.json_response({"title": "Demo"})

    oembedUrl = await startServer(oembed)
    engine = startEngine("desktop")
    configFile = APP_DATA_DIR / "UserConfig.json"
    data = json.loads(configFile.read_text(encoding="utf-8"))
    data["YtDlp"] = {"UserCookie": "SAPISID=original"}
    configFile.write_text(json.dumps(data), encoding="utf-8")
    cfg.load(configFile)

    services = PackServices(coroutineRunner=engine.coroutineRunner, speedMeter=engine.speedMeter)
    engine.featureService.register(YouTubePack(services, oembedUrl=oembedUrl))

    # 空值 LOGIN_INFO= 不得覆盖已保存的有效 Cookie
    await engine.featureService.parse(
        TaskOptions(
            url="https://www.youtube.com/watch?v=abc",
            outputFolder=downloadFolder,
            headers={"COOKIE": "LOGIN_INFO=; VISITOR_INFO1_LIVE=SAPISID_fake"},
        )
    )
    await asyncio.sleep(0.05)
    assert ytDlpConfig.userCookie.value == "SAPISID=original"

    # 有效登录态 Cookie（大小写无关）通过主线程更新
    await engine.featureService.parse(
        TaskOptions(
            url="https://www.youtube.com/watch?v=abc",
            outputFolder=downloadFolder,
            headers={"COOKIE": "SAPISID=fresh_token;\nPREF=tz=UTC"},
        )
    )
    await asyncio.sleep(0.05)
    assert ytDlpConfig.userCookie.value == "SAPISID=fresh_token; PREF=tz=UTC"


@pytest.mark.parametrize(
    ("setting", "expected"),
    [
        ("Off", ""),
        ("https://127.0.0.1:8443", ""),
        ("http://127.0.0.1:7890", "http://127.0.0.1:7890"),
        ("socks5h://127.0.0.1:7890", "socks5h://127.0.0.1:7890"),
    ],
)
def test_build_options_respects_proxy_setting(config, setting, expected):
    from app.config.cfg import cfg
    from yt_dlp_pack.task import buildYtDlpOptions

    cfg.set(cfg.proxyServer, setting)
    assert buildYtDlpOptions()["proxy"] == expected




