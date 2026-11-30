from __future__ import annotations

import pytest

from yt_dlp_pack.choices import buildAudioTiers, buildVideoTiers, toCodecLabel
from yt_dlp_pack.task import YouTubeTask, buildFormatPair

SAMPLE_INFO = {
    "formats": [
        # HLS、缺 url、缺编码/分辨率的异常项均不应击败有效流
        {"format_id": "96", "protocol": "m3u8_native", "url": "https://cdn.example/96", "ext": "mp4", "height": 2160, "fps": 60, "vcodec": "vp9", "acodec": "none", "vbr": 25000},
        {"format_id": "no-url", "protocol": "https", "ext": "mp4", "height": 2160, "fps": 60, "vcodec": "vp9", "acodec": "none", "vbr": 30000},
        {"format_id": "no-height", "protocol": "https", "url": "https://cdn.example/nh", "ext": "mp4", "height": None, "vcodec": "avc1", "acodec": "none"},
        # 4K 档：HDR VP9、SDR VP9、SDR AV1（封装在 mp4 容器中）、Dolby Vision
        {"format_id": "337", "protocol": "https", "url": "https://cdn.example/337", "ext": "webm", "height": 2160, "fps": 60, "dynamic_range": "HDR10", "vcodec": "vp09.02.51", "acodec": "none", "vbr": 21400},
        {"format_id": "315", "protocol": "https", "url": "https://cdn.example/315", "ext": "webm", "height": 2160, "fps": 60, "dynamic_range": "SDR", "vcodec": "vp9", "acodec": "none", "vbr": 18500},
        {"format_id": "401", "protocol": "https", "url": "https://cdn.example/401", "ext": "mp4", "height": 2160, "fps": 60, "dynamic_range": "SDR", "vcodec": "av01.0.13M.08", "acodec": "none", "vbr": 12100},
        {"format_id": "701", "protocol": "https", "url": "https://cdn.example/701", "ext": "mp4", "height": 2160, "fps": 60, "dynamic_range": "DV", "vcodec": "av01.0.13M.10", "acodec": "none", "vbr": 19000},
        # 1080p 档：VP9、AV1、H.264
        {"format_id": "303", "protocol": "https", "url": "https://cdn.example/303", "ext": "webm", "height": 1080, "fps": 60, "dynamic_range": "SDR", "vcodec": "vp9", "acodec": "none", "vbr": 4800},
        {"format_id": "399", "protocol": "https", "url": "https://cdn.example/399", "ext": "mp4", "height": 1080, "fps": 60, "dynamic_range": "SDR", "vcodec": "av01.0.09M.08", "acodec": "none", "vbr": 3100},
        {"format_id": "299", "protocol": "https", "url": "https://cdn.example/299", "ext": "mp4", "height": 1080, "fps": 60, "dynamic_range": "SDR", "vcodec": "avc1.64002a", "acodec": "none", "vbr": 4200},
        # 720p 档
        {"format_id": "136", "protocol": "https", "url": "https://cdn.example/136", "ext": "mp4", "height": 720, "fps": 30, "dynamic_range": "SDR", "vcodec": "avc1.4d401f", "acodec": "none", "vbr": 1500},
        # 音频档（包含真实 VBR 波动：129.5K AAC 与 132K Opus，以及缺 abr 的异常项）
        {"format_id": "no-abr", "protocol": "https", "url": "https://cdn.example/na", "ext": "webm", "vcodec": None, "acodec": "opus", "abr": None},
        {"format_id": "141", "protocol": "https", "url": "https://cdn.example/141", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 256.0},
        {"format_id": "251", "protocol": "https", "url": "https://cdn.example/251", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 132.0},
        {"format_id": "140", "protocol": "https", "url": "https://cdn.example/140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 129.5},
        {"format_id": "250", "protocol": "https", "url": "https://cdn.example/250", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 69.0},
        {"format_id": "139", "protocol": "https", "url": "https://cdn.example/139", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 49.0},
    ],
}
SDR_ONLY_INFO = {"formats": [f for f in SAMPLE_INFO["formats"] if f["format_id"] != "337"]}


def buildTask(**kwargs) -> YouTubeTask:
    return YouTubeTask(name="demo.mp4", url="https://www.youtube.com/watch?v=demo", **kwargs)


@pytest.mark.parametrize(
    ("info", "taskKwargs", "expectedVideoId", "expectedAudioId"),
    [
        (SAMPLE_INFO, {"videoCodec": "vp9"}, "337", "141"),
        (SDR_ONLY_INFO, {"videoCodec": "vp9"}, "315", "141"),
        (SDR_ONLY_INFO, {"videoCodec": "h264"}, "401", "141"),
        (SAMPLE_INFO, {"maxVideoHeight": 1080, "videoCodec": "h264", "maxAudioBitrate": 128}, "299", "140"),
        (SAMPLE_INFO, {"maxVideoHeight": 1440, "videoCodec": "auto"}, "399", "141"),
        (SAMPLE_INFO, {"maxAudioBitrate": 128, "videoCodec": "auto"}, "337", "251"),
        (SAMPLE_INFO, {"maxAudioBitrate": 64, "videoCodec": "auto"}, "337", "250"),
    ],
)
def test_build_format_pair_picks_streams_for_preference(info, taskKwargs, expectedVideoId, expectedAudioId):
    video, audio = buildFormatPair(info, buildTask(**taskKwargs))

    assert video["format_id"] == expectedVideoId
    assert audio["format_id"] == expectedAudioId


def test_build_format_pair_falls_back_above_height_cap_and_ignores_missing_metrics():
    highOnly = {
        "formats": [
            {"format_id": "bad", "protocol": "https", "url": "https://cdn.example/bad", "ext": "mp4", "height": None, "vcodec": "avc1", "acodec": "none"},
            {"format_id": "401", "protocol": "https", "url": "https://cdn.example/401", "ext": "mp4", "height": 2160, "fps": 60, "vcodec": "av01", "acodec": "none", "vbr": 12000},
            {"format_id": "400", "protocol": "https", "url": "https://cdn.example/400", "ext": "mp4", "height": 1440, "fps": 60, "vcodec": "av01", "acodec": "none", "vbr": 6400},
            {"format_id": "bad-a", "protocol": "https", "url": "https://cdn.example/ba", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": None},
            {"format_id": "251", "protocol": "https", "url": "https://cdn.example/251", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 128.0},
        ],
    }

    video, audio = buildFormatPair(highOnly, buildTask(maxVideoHeight=1080, maxAudioBitrate=64))

    assert video["format_id"] == "400"
    assert audio["format_id"] == "251"


def test_build_format_pair_prefers_higher_audio_tier_over_low_aac_in_h264_mode():
    info = {
        "formats": [
            {"format_id": "774", "protocol": "https", "url": "https://cdn.example/774", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 256.0},
            {"format_id": "139", "protocol": "https", "url": "https://cdn.example/139", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 48.0},
        ],
    }

    _, audio = buildFormatPair(info, buildTask(videoCodec="h264", isVideoEnabled=False))
    assert audio["format_id"] == "774"


def test_build_format_pair_falls_back_to_combined_for_audio_only():
    combinedOnly = {
        "formats": [
            {"format_id": "18", "protocol": "https", "url": "https://cdn.example/18", "ext": "mp4", "height": 360, "vcodec": "avc1.42001E", "acodec": "mp4a.40.2", "abr": 96, "tbr": 450},
        ],
    }

    _, audio = buildFormatPair(combinedOnly, buildTask(isVideoEnabled=False))
    assert audio["format_id"] == "18"
    assert toCodecLabel(combinedOnly["formats"][0]) == "H.264, 450Kbps"


def test_build_format_pair_locks_selected_format_or_falls_back():
    task = buildTask()
    task.setVideoFormat("315", SAMPLE_INFO)
    task.setAudioFormat("140", SAMPLE_INFO)

    video, audio = buildFormatPair(SAMPLE_INFO, task)
    assert (video["format_id"], audio["format_id"]) == ("315", "140")

    otherVideo = {
        "formats": [
            {"format_id": "313", "protocol": "https", "url": "https://cdn.example/313", "ext": "webm", "height": 2160, "fps": 30, "vcodec": "vp9", "acodec": "none", "vbr": 14000},
            {"format_id": "401", "protocol": "https", "url": "https://cdn.example/401", "ext": "mp4", "height": 2160, "fps": 60, "vcodec": "av01", "acodec": "none", "vbr": 12000},
        ],
    }
    fallback, _ = buildFormatPair(otherVideo, task)
    assert fallback["format_id"] == "313"


def test_build_format_pair_keeps_audio_codec_across_languages():
    multiLang = {
        "formats": [
            {"format_id": "140-0", "protocol": "https", "url": "https://cdn.example/140-0", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 129.0, "language": "en", "language_preference": 10},
            {"format_id": "251-0", "protocol": "https", "url": "https://cdn.example/251-0", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 132.0, "language": "en", "language_preference": 10},
            {"format_id": "140-1", "protocol": "https", "url": "https://cdn.example/140-1", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 129.0, "language": "ja", "language_preference": 0},
            {"format_id": "251-1", "protocol": "https", "url": "https://cdn.example/251-1", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 132.0, "language": "ja", "language_preference": 0},
        ],
    }
    task = buildTask(audioFormatId="140-0", audioLanguages="ja", isVideoEnabled=False)

    _, audio = buildFormatPair(multiLang, task)
    assert audio["format_id"] == "140-1"


def test_build_tiers_exclude_invalid_and_align_with_matched_formats():
    task = buildTask(maxVideoHeight=1080, videoCodec="h264", maxAudioBitrate=128)
    video, audio = buildFormatPair(SAMPLE_INFO, task)
    videoTiers = buildVideoTiers(SAMPLE_INFO, task)
    audioTiers = buildAudioTiers(SAMPLE_INFO, task)
    videoMap = dict(videoTiers)

    assert video["format_id"] in videoMap
    assert audio["format_id"] in dict(audioTiers)
    assert "96" not in videoMap
    assert "no-url" not in videoMap
    assert "HDR" in videoMap["337"]
    assert "DV" in videoMap["701"] and "HDR" not in videoMap["701"]

    # 目标语言缺失时，菜单与选流一致回退到原声轨，不混入配音轨
    dubbed = {
        "formats": [
            {"format_id": "140-en", "protocol": "https", "url": "https://cdn.example/en", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 128.0, "language": "en", "language_preference": 10},
            {"format_id": "141-es", "protocol": "https", "url": "https://cdn.example/es", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 256.0, "language": "es", "language_preference": -1},
        ],
    }
    fallbackTask = buildTask(audioLanguages="ja", isVideoEnabled=False)
    assert [k for k, _ in buildAudioTiers(dubbed, fallbackTask)] == ["140-en"]

    # 同一 16K 分桶内存在超出与未超出上限的音频流时，菜单必须包含实际命中的流
    closeBucket = {
        "formats": [
            {"format_id": "251-hi", "protocol": "https", "url": "https://cdn.example/hi", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 145.0},
            {"format_id": "251-lo", "protocol": "https", "url": "https://cdn.example/lo", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 138.0},
        ],
    }
    audioTask = buildTask(maxAudioBitrate=128, isVideoEnabled=False)
    _, matched = buildFormatPair(closeBucket, audioTask)
    assert matched["format_id"] == "251-lo"
    assert matched["format_id"] in [k for k, _ in buildAudioTiers(closeBucket, audioTask)]
