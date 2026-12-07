from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import wreq
from loguru import logger

from app.client import buildClient
from app.models.task import Task, TaskError
from http_pack.task import HttpTaskStep

from .config import douyinConfig

MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1"
)
SHARE_PAGE_URL = "https://www.iesdouyin.com/share/video/{videoId}/"
PLAY_API_URL = "https://aweme.snssdk.com/aweme/v1/play/?line=0&ratio={ratio}&video_id={uri}"
REFERER = "https://www.douyin.com/"
QUALITY_RATIOS = ("1080p", "720p", "540p")
ROUTER_DATA_PATTERN = re.compile(r"_ROUTER_DATA\s*=\s*(\{.*?\})\s*</script>", re.S)
CONTENT_RANGE_TOTAL_PATTERN = re.compile(r"/(\d+)\s*$")


def parseCookieText(text: str) -> dict[str, str]:
    cookies: dict[str, str] = {}
    for pair in text.replace("\r", ";").replace("\n", ";").split(";"):
        name, sep, value = pair.strip().partition("=")
        if sep and name.strip():
            cookies[name.strip()] = value.strip()
    return cookies


def currentCookie(headers: dict[str, str]) -> str:
    """请求头里的 Cookie 往往只有 down_ip 之类的小字段，必须和设置里导入的完整 Cookie 合并。"""
    headerCookie = next((v for k, v in headers.items() if k.lower() == "cookie" and v), "")
    cookies = parseCookieText(headerCookie)
    cookies.update(parseCookieText(douyinConfig.userCookie.value))
    return "; ".join(f"{name}={value}" for name, value in cookies.items())


def buildShareHeaders(cookie: str) -> dict[str, str]:
    headers = {"User-Agent": MOBILE_UA, "Referer": REFERER, "Accept-Language": "zh-CN,zh;q=0.9"}
    if cookie:
        headers["Cookie"] = cookie
    return headers


def parseSharePage(html: str) -> dict | None:
    """分享页把作品数据放在 _ROUTER_DATA 里，取第一条作品。"""
    match = ROUTER_DATA_PATTERN.search(html)
    if match is None:
        return None
    try:
        payload = json.loads(match.group(1))
    except json.JSONDecodeError:
        return None
    for page in (payload.get("loaderData") or {}).values():
        if not isinstance(page, dict):
            continue
        items = ((page.get("videoInfoRes") or {}).get("item_list") or [])
        if items and isinstance(items[0], dict):
            return items[0]
    return None


async def fetchAweme(client: wreq.Client, videoId: str, cookie: str) -> dict:
    response = await client.get(SHARE_PAGE_URL.format(videoId=videoId), headers=buildShareHeaders(cookie))
    try:
        response.raise_for_status()
        html = await response.text()
    finally:
        response.close()

    item = parseSharePage(html)
    if item is None:
        raise TaskError("抖音没有返回视频数据：Cookie 可能已失效，请在设置 -> 抖音下载 中重新导入")
    return item


def buildPlayUrl(item: dict, ratio: str) -> str:
    uri = str(((item.get("video") or {}).get("play_addr") or {}).get("uri") or "")
    if not uri:
        if item.get("images") or item.get("image_infos"):
            raise TaskError("暂不支持抖音图文作品，请分享视频链接")
        raise TaskError("未找到可用的视频地址")
    return PLAY_API_URL.format(ratio=ratio, uri=uri)


async def probeSize(client: wreq.Client, url: str) -> int:
    """用 Range 请求拿总大小，同时验证直链是否可用。"""
    response = await client.get(url, headers={
        "User-Agent": MOBILE_UA, "Referer": REFERER, "Range": "bytes=0-0",
    })
    try:
        if response.status.as_int() >= 400:
            return 0
        contentRange = bytes(response.headers.get("content-range") or b"").decode()
        match = CONTENT_RANGE_TOTAL_PATTERN.search(contentRange)
        return int(match.group(1)) if match else 0
    finally:
        response.close()


async def resolvePlayUrl(client: wreq.Client, item: dict, maxVideoHeight: int) -> tuple[str, str, int]:
    preferred = f"{maxVideoHeight}p" if maxVideoHeight else QUALITY_RATIOS[0]
    ratios = [preferred, *(ratio for ratio in QUALITY_RATIOS if ratio != preferred)]
    for ratio in ratios:
        url = buildPlayUrl(item, ratio)
        size = await probeSize(client, url)
        if size > 0:
            return url, ratio, size
    raise TaskError("抖音视频地址不可用，请稍后重试")


@dataclass(kw_only=True)
class DouyinTaskStep(HttpTaskStep):
    canUseRangeRequests: bool = True

    async def run(
        self,
        reportSpeed: Callable[[int], None],
        waitForSpeedLimit: Callable[[], Awaitable[None]],
    ) -> None:
        client = buildClient(emulation=None)
        try:
            item = await fetchAweme(client, self.task.videoId, currentCookie(self.headers))
            url, ratio, size = await resolvePlayUrl(client, item, self.task.maxVideoHeight)
        finally:
            client.close()

        self.url = url
        self.headers = {"User-Agent": MOBILE_UA, "Referer": REFERER}
        self.fileSize = size
        self.task.fileSize = size
        logger.info("douyin selected {} for {} ({:.1f} MB)", ratio, self.task.videoId, size / 1024 / 1024)
        await super().run(reportSpeed, waitForSpeedLimit)


@dataclass(kw_only=True, eq=False)
class DouyinTask(Task):
    packId: str = "douyin"
    maxVideoHeight: int = 0
    videoId: str = ""
