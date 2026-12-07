from __future__ import annotations

import pytest

from app.config.cfg import cfg
from app.models.task import TaskError
from douyin_pack import task as douyinTask
from douyin_pack.config import douyinConfig
from douyin_pack.task import (
    DouyinTask, DouyinTaskStep, buildPlayUrl, currentCookie, parseSharePage, resolvePlayUrl,
)
from tests.helpers import buildFileContent, buildRangeHandler

SAMPLE_HTML = (
    '<html><script>window._ROUTER_DATA = {"loaderData": {"video_(id)/page": {"videoInfoRes": '
    '{"item_list": [{"aweme_id": "123", "desc": "测试标题", "video": {"play_addr": '
    '{"uri": "v0300test", "url_list": ["https://cdn.example/wm.mp4"]}, "duration": 12000}}]}}}}'
    '</script></html>'
)
SAMPLE_ITEM = {
    "aweme_id": "123",
    "desc": "测试标题",
    "video": {"play_addr": {"uri": "v0300test", "url_list": ["https://cdn.example/wm.mp4"]}},
}


def test_current_cookie_merges_config_and_overrides_header(config):
    cfg.set(douyinConfig.userCookie, "ttwid=from_config; s_v_web_id=verify_x")

    cookie = currentCookie({"cookie": "down_ip=1; ttwid=from_header"})

    assert "down_ip=1" in cookie
    assert "ttwid=from_config" in cookie
    assert "ttwid=from_header" not in cookie
    assert "s_v_web_id=verify_x" in cookie


def test_parse_share_page_extracts_item():
    item = parseSharePage(SAMPLE_HTML)

    assert item is not None
    assert item["desc"] == "测试标题"
    assert item["video"]["play_addr"]["uri"] == "v0300test"


def test_parse_share_page_returns_none_without_data():
    assert parseSharePage("<html>nothing here</html>") is None
    assert parseSharePage('<script>window._ROUTER_DATA = {"loaderData": {}}</script>') is None


def test_build_play_url_uses_ratio():
    url = buildPlayUrl(SAMPLE_ITEM, "1080p")

    assert url == "https://aweme.snssdk.com/aweme/v1/play/?line=0&ratio=1080p&video_id=v0300test"


def test_build_play_url_rejects_image_post():
    with pytest.raises(TaskError, match="图文"):
        buildPlayUrl({"images": [{"url_list": ["https://cdn.example/1.jpg"]}]}, "1080p")


async def test_resolve_play_url_falls_back_to_lower_ratio(monkeypatch):
    async def fakeProbe(client, url):
        return 0 if "1080p" in url else 1024

    monkeypatch.setattr(douyinTask, "probeSize", fakeProbe)

    url, ratio, size = await resolvePlayUrl(None, SAMPLE_ITEM, 0)

    assert ratio == "720p"
    assert size == 1024
    assert "ratio=720p" in url


async def test_step_downloads_resolved_url(tmp_path, startServer, monkeypatch):
    content = buildFileContent(4096)
    serverUrl = await startServer(buildRangeHandler(content))

    async def fakeFetchAweme(client, videoId, cookie):
        return SAMPLE_ITEM

    monkeypatch.setattr(douyinTask, "fetchAweme", fakeFetchAweme)

    async def fakeResolvePlayUrl(client, item, maxVideoHeight):
        return serverUrl, "720p", len(content)

    monkeypatch.setattr(douyinTask, "resolvePlayUrl", fakeResolvePlayUrl)

    async def waitForSpeedLimit():
        pass

    step = DouyinTaskStep(stepIndex=0, subworkerCount=1, headers={})
    task = DouyinTask(name="视频.mp4", url="https://www.douyin.com/video/123",
                      fileSize=0, videoId="123", outputFolder=tmp_path, steps=[step])

    await step.run(lambda n: None, waitForSpeedLimit)

    assert (tmp_path / "视频.mp4").read_bytes() == content
    assert step.fileSize == len(content)
    assert task.fileSize == len(content)
