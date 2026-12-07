from __future__ import annotations

import pytest

from app.models.task import TaskError, TaskOptions
from douyin_pack import pack as douyinPack
from douyin_pack.pack import DouyinParser, findDouyinUrl, isShortUrl, isVideoUrl

SAMPLE_ITEM = {
    "aweme_id": "7704362161551740198",
    "desc": "#测试 抖音视频",
    "video": {"play_addr": {"uri": "v0300test", "url_list": ["https://cdn.example/wm.mp4"]}, "duration": 12000},
}
SHARE_TEXT = (
    "7.43 fXt:/ 复制打开抖音，看看【某某的作品】好看  https://v.douyin.com/iRNBho4/ 复制此链接"
)


def test_find_url_in_share_text():
    assert findDouyinUrl(SHARE_TEXT) == "https://v.douyin.com/iRNBho4/"
    assert findDouyinUrl("https://www.douyin.com/video/6961737553342991651") == (
        "https://www.douyin.com/video/6961737553342991651")
    assert findDouyinUrl("https://example.com/video/1") == ""


def test_short_and_video_url_detection():
    assert isShortUrl("https://v.douyin.com/iRNBho4/")
    assert not isShortUrl("https://www.douyin.com/video/1")
    assert isVideoUrl("https://www.iesdouyin.com/share/video/6961737553342991651/?region=CN")
    assert not isVideoUrl("https://www.douyin.com/")


def test_match_accepts_share_text_and_rejects_homepage():
    parser = DouyinParser()

    assert parser.match(TaskOptions(url=SHARE_TEXT))
    assert parser.match(TaskOptions(url="https://www.douyin.com/video/6961737553342991651"))
    assert not parser.match(TaskOptions(url="https://www.douyin.com/"))
    assert not parser.match(TaskOptions(url="https://example.com/video/1"))


async def test_parse_builds_single_step_task(tmp_path, monkeypatch):
    parser = DouyinParser()
    monkeypatch.setattr(douyinPack, "currentCookie", lambda headers: "s_v_web_id=verify_x")

    async def fakeFetchAweme(client, videoId, cookie):
        return SAMPLE_ITEM

    monkeypatch.setattr(douyinPack, "fetchAweme", fakeFetchAweme)

    async def fakeResolvePlayUrl(client, item, maxVideoHeight):
        return "https://cdn.example/play-1080p.mp4", "1080p", 3_000_000

    async def fakeResolve(client, url):
        return "https://www.iesdouyin.com/share/video/6961737553342991651/?region=CN"

    monkeypatch.setattr(douyinPack, "resolvePlayUrl", fakeResolvePlayUrl)
    monkeypatch.setattr(douyinPack, "resolveUrl", fakeResolve)

    task = await parser.parse(TaskOptions(url=SHARE_TEXT, outputFolder=tmp_path, headers={}))

    assert task.packId == "douyin"
    assert task.videoId == "6961737553342991651"
    assert task.url == "https://www.douyin.com/video/6961737553342991651"
    assert task.name.endswith(".mp4")
    assert "测试" in task.name
    assert task.maxVideoHeight == 0
    assert task.fileSize == 3_000_000
    assert len(task.steps) == 1
    assert task.steps[0].stepIndex == 0


async def test_parse_requires_cookie(tmp_path, monkeypatch):
    parser = DouyinParser()
    monkeypatch.setattr(douyinPack, "currentCookie", lambda headers: "")

    with pytest.raises(TaskError, match="Cookie"):
        await parser.parse(TaskOptions(url="https://www.douyin.com/video/1", outputFolder=tmp_path))


async def test_parse_rejects_note(tmp_path, monkeypatch):
    parser = DouyinParser()
    monkeypatch.setattr(douyinPack, "currentCookie", lambda headers: "s_v_web_id=verify_x")

    with pytest.raises(TaskError, match="图文"):
        await parser.parse(TaskOptions(url="https://www.douyin.com/note/123", outputFolder=tmp_path))
