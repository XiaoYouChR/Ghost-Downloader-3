from __future__ import annotations

import re
from typing import TYPE_CHECKING
from urllib.parse import urljoin, urlparse

from wreq.redirect import Policy

from app.client import buildClient
from app.i18n import N
from app.models.pack import FeaturePack, TaskParser
from app.models.task import Task, TaskError, TaskOptions
from app.platform.filesystem import toSafeFilename

from .config import douyinConfig
from .task import DouyinTask, DouyinTaskStep, currentCookie, fetchAweme, resolvePlayUrl

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from app.view.components.option_cards import OptionCard

DOUYIN_HOSTS = ("douyin.com", "iesdouyin.com")
SHORT_HOSTS = ("v.douyin.com",)
URL_PATTERN = re.compile(r"https?://[^\s\"'<>，。；;！!？?、]+")
VIDEO_PATH_PATTERN = re.compile(r"/(?:share/)?video/(\d+)")
NOTE_PATH_PATTERN = re.compile(r"/(?:share/)?note/(\d+)")
TITLE_MAX_LENGTH = 80


def findDouyinUrl(text: str) -> str:
    """分享口令里正文和链接混在一行，取第一个抖音链接。"""
    for candidate in URL_PATTERN.findall(text):
        host = (urlparse(candidate).hostname or "").lower()
        if any(host == h or host.endswith(f".{h}") for h in DOUYIN_HOSTS):
            return candidate
    return ""


def isShortUrl(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return any(host == h or host.endswith(f".{h}") for h in SHORT_HOSTS)


def isVideoUrl(url: str) -> bool:
    return bool(VIDEO_PATH_PATTERN.search(urlparse(url).path))


async def resolveUrl(client, url: str) -> str:
    for _ in range(5):
        response = await client.get(url, redirect=Policy.none())
        try:
            location = bytes(response.headers.get("location") or b"").decode()
        finally:
            response.close()
        if not location:
            return url
        url = urljoin(url, location)
        if not isShortUrl(url):
            return url
    return url


class DouyinParser(TaskParser):
    priority = 60

    def match(self, options: TaskOptions) -> bool:
        url = findDouyinUrl(options.url)
        if not url:
            return False
        if isShortUrl(url):
            return bool(urlparse(url).path.strip("/"))
        return isVideoUrl(url) or bool(NOTE_PATH_PATTERN.search(urlparse(url).path))

    def matchPassive(self, options: TaskOptions) -> bool:
        return self.match(options)

    async def parse(self, options: TaskOptions) -> Task:
        url = findDouyinUrl(options.url)
        if not url:
            raise TaskError("不是有效的抖音视频链接")

        client = buildClient(emulation=None)
        try:
            if isShortUrl(url):
                url = await resolveUrl(client, url)

            path = urlparse(url).path
            videoMatch = VIDEO_PATH_PATTERN.search(path)
            if not videoMatch:
                if NOTE_PATH_PATTERN.search(path):
                    raise TaskError("暂不支持抖音图文作品，请分享视频链接")
                raise TaskError("不是有效的抖音视频链接")
            videoId = videoMatch.group(1)

            headers = dict(options.headers)
            cookie = currentCookie(headers)
            if not cookie:
                raise TaskError("抖音解析需要 Cookie：请在设置 -> 抖音下载 中导入浏览器 Cookie")

            maxVideoHeight = douyinConfig.defaultQuality.value
            item = await fetchAweme(client, videoId, cookie)
            _, _, fileSize = await resolvePlayUrl(client, item, maxVideoHeight)
        finally:
            client.close()

        title = str(item.get("desc") or "").strip()[:TITLE_MAX_LENGTH]
        name = f"{toSafeFilename(title, fallback=f'抖音视频-{videoId}')}.mp4"
        task = DouyinTask(
            name=name,
            url=f"https://www.douyin.com/video/{videoId}",
            fileSize=fileSize,
            outputFolder=options.outputFolder,
            maxVideoHeight=maxVideoHeight,
            videoId=videoId,
            steps=[DouyinTaskStep(
                stepIndex=0,
                subworkerCount=options.subworkerCount,
                headers=headers,
            )],
        )
        return task


class DouyinPack(FeaturePack):
    packId = "douyin"
    capturedLinks = N("DouyinPack", "抖音视频")
    config = douyinConfig
    parsers = [DouyinParser]

    def optionCards(self, task: Task, parent: QWidget | None = None) -> list[OptionCard]:
        from app.view.components.option_cards import OutputFolderCard
        return [OutputFolderCard(parent, initial=task.outputFolder)]
