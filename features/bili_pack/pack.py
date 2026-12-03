from __future__ import annotations

from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse

from wreq.redirect import Policy

from app.client import buildClient
from app.i18n import N
from app.models.pack import FeaturePack, TaskParser
from app.models.task import Task, TaskOptions
from app.platform.filesystem import toSafeFilename
from .account import BilibiliAccount
from .config import bilibiliConfig
from .parse import (
    BILI_QUERY_KEYS, buildFavoritePages, buildPages, matchFavoriteVideo,
    matchShortUrl, parseBiliUrl, toHttps,
)
from .stream import buildSize, fetchPlayurl, toStreamUrl
from .task import BiliPage, BilibiliTask

if TYPE_CHECKING:
    import wreq
    from app.models.pack import PackServices
    from .parse import BiliUrl
    from PySide6.QtWidgets import QWidget
    from app.view.cards.draft_cards import DraftCard
    from app.view.cards.task_cards import TaskCard
    from app.view.components.option_cards import OptionCard


class BilibiliParser(TaskParser):
    priority = 50

    def match(self, options: TaskOptions) -> bool:
        hostname = (urlparse(options.url).hostname or "").lower()
        # API hosts serve data such as stream manifests, not pages.
        if hostname.startswith("api."):
            return False
        return hostname == "bilibili.com" or hostname.endswith(".bilibili.com") or matchShortUrl(options.url)

    def matchPassive(self, options: TaskOptions) -> bool:
        if not self.match(options):
            return False
        if matchShortUrl(options.url):
            return bool(urlparse(options.url).path.strip("/"))
        try:
            biliUrl = parseBiliUrl(options.url)
        except ValueError:
            return False
        return bool(biliUrl.videoId or biliUrl.seasonId or biliUrl.favoriteId)

    async def parse(self, options: TaskOptions) -> Task:
        url = options.url
        subworkerCount = options.subworkerCount
        outputFolder = options.outputFolder

        await self.pack.account.fetchWbiKeys()

        apiHeaders = {}
        cookie = self.pack.account.cookie
        if cookie:
            apiHeaders["cookie"] = cookie

        client = buildClient(emulation=None, headers=apiHeaders)

        try:
            if matchShortUrl(url):
                url = await fetchRedirectUrl(client, url)
            biliUrl = parseBiliUrl(url)
            if biliUrl.favoriteId:
                parsedPages, title, coverUrl = await fetchFavorite(client, biliUrl.favoriteId)
            elif biliUrl.videoId or biliUrl.seasonId:
                viewData = await fetchView(client, biliUrl)
                parsedPages, title, coverUrl = buildPages(viewData, biliUrl)
            else:
                raise ValueError("不是有效的 Bilibili 视频链接")
            if not parsedPages:
                raise ValueError("未获取到视频分P信息")

            parsed = urlparse(url)
            referer = parsed._replace(netloc="www.bilibili.com").geturl() if (
                (parsed.hostname or "").lower() != "bilibili.com"
            ) else url
            downloadHeaders = {
                **dict(options.headers),
                "referer": referer,
            }
            if cookie:
                downloadHeaders["cookie"] = cookie

            requestedQuality = bilibiliConfig.defaultQuality.value
            requestedAudioQuality = bilibiliConfig.defaultAudioQuality.value
            defaultDanmaku = bilibiliConfig.defaultDanmaku.value
            danmakuFormat = "" if defaultDanmaku == "none" else defaultDanmaku
            baseName = toSafeFilename(title, fallback="bilibili_video")
            for page in parsedPages:
                page.headers = dict(downloadHeaders)
                page.subworkerCount = subworkerCount
            template = next((p for p in parsedPages if p.selected), parsedPages[0])
            acceptQuality, acceptDescription, requestedQuality = await fetchPlayurl(
                template,
                qn=requestedQuality,
                signParams=self.pack.account.signParams,
                headers=template.headers,
                audioQn=requestedAudioQuality,
            )
            for page in parsedPages:
                page.headers["cookie"] = template.headers.get("cookie", "")

            videoStream = next(
                (s for s in template._videoStreams if toStreamUrl(s) == template.videoUrl), None
            )
            audioStream = next(
                (s for s in template._audioStreams if toStreamUrl(s) == template.audioUrl), None
            )
            for page in parsedPages:
                if page is template:
                    continue
                page.videoSize = buildSize(videoStream, page._duration)
                page.audioSize = buildSize(audioStream, page._duration)

            coverSize = 0
            if coverUrl:
                try:
                    headResponse = await client.head(coverUrl)
                    cl = headResponse.headers.get("content-length")
                    if cl:
                        coverSize = int(cl)
                except Exception:
                    pass

            task = BilibiliTask(
                name=f"{baseName}.mp4",
                url=url,
                fileSize=0,
                outputFolder=outputFolder,
                coverUrl=coverUrl,
                coverSize=coverSize,
                files=parsedPages,
                danmakuFormat=danmakuFormat,
                requestedQn=requestedQuality,
                requestedAudioQn=requestedAudioQuality,
                _baseName=baseName,
                _acceptQualities=acceptQuality,
                _qualityLabels=acceptDescription,
            )
            task.update()

            return task
        finally:
            client.close()


async def fetchRedirectUrl(client: wreq.Client, url: str) -> str:
    for _ in range(5):
        response = await client.get(url, redirect=Policy.none())
        try:
            location = bytes(response.headers.get("location") or b"").decode()
        finally:
            response.close()
        if not location:
            raise ValueError("不是有效的 Bilibili 视频链接")
        nextUrl = urljoin(url, location)
        if urlparse(nextUrl).hostname != urlparse(url).hostname and not matchShortUrl(nextUrl):
            parsed = urlparse(nextUrl)
            query = urlencode([(k, v) for k, v in parse_qsl(parsed.query) if k in BILI_QUERY_KEYS])
            return parsed._replace(query=query, fragment="").geturl()
        url = nextUrl
    raise ValueError("不是有效的 Bilibili 视频链接")


async def fetchFavorite(client: wreq.Client, favoriteId: int) -> tuple[list[BiliPage], str, str]:
    medias: list[dict] = []
    info: dict = {}
    pageNumber = 1
    while True:
        data = await fetchApi(
            client,
            "https://api.bilibili.com/x/v3/fav/resource/list"
            f"?media_id={favoriteId}&ps=36&pn={pageNumber}&platform=web",
        )
        info = data.get("info") or info
        medias.extend(data.get("medias") or [])
        if not data.get("has_more"):
            break
        pageNumber += 1

    pageLists: dict[str, list[dict]] = {}
    for media in filter(matchFavoriteVideo, medias):
        hasFirstCid = bool((media.get("ugc") or {}).get("first_cid"))
        if int(media.get("page") or 1) > 1 or not hasFirstCid:
            bvid = str(media["bvid"])
            pageLists[bvid] = await fetchApi(client, f"https://api.bilibili.com/x/player/pagelist?bvid={bvid}")

    pages = buildFavoritePages(medias, pageLists)
    if not pages:
        raise ValueError("收藏夹中没有可下载的视频")
    title = str(info.get("title") or "").strip() or "bilibili_favorite"
    return pages, title, toHttps(info.get("cover") or "")


async def fetchApi(client: wreq.Client, url: str) -> Any:
    response = await client.get(url, headers={"referer": "https://www.bilibili.com"})
    if response.status.as_int() == 412:
        raise ValueError("Bilibili 拦截了请求（412 风控），请稍后再试")
    response.raise_for_status()
    payload = await response.json()
    if payload.get("code") not in {None, 0}:
        raise ValueError(payload.get("message") or "Bilibili 接口返回错误")
    return payload.get("data")


async def fetchView(client: wreq.Client, biliUrl: BiliUrl) -> dict:
    videoId = biliUrl.videoId
    if not videoId and biliUrl.seasonId:
        listUrl = (
            "https://api.bilibili.com/x/polymer/web-space/seasons_archives_list"
            f"?mid={biliUrl.mid}&season_id={biliUrl.seasonId}&page_num=1&page_size=1"
        )
        response = await client.get(listUrl, headers={"referer": "https://www.bilibili.com"})
        response.raise_for_status()
        payload = await response.json()
        archives = ((payload.get("data") or {}).get("archives") or [])
        if not archives:
            raise ValueError("未获取到合集信息")
        videoId = str(archives[0].get("bvid") or "")
        if not videoId:
            raise ValueError("未获取到合集信息")

    viewApiUrl = (
        f"https://api.bilibili.com/x/web-interface/view?aid={videoId[2:]}"
        if videoId.startswith("av")
        else f"https://api.bilibili.com/x/web-interface/view?bvid={videoId}"
    )
    response = await client.get(viewApiUrl)
    response.raise_for_status()
    viewPayload = await response.json()
    if viewPayload.get("code") not in {None, 0}:
        raise ValueError(viewPayload.get("message") or "获取 Bilibili 视频信息失败")
    return viewPayload.get("data") or {}


class BilibiliPack(FeaturePack):
    packId = "bili"
    capturedLinks = N("BilibiliPack", "哔哩哔哩视频、番剧")
    config = bilibiliConfig
    parsers = [BilibiliParser]

    def taskCardClass(self, task: Task) -> type[TaskCard] | None:
        from .cards import BilibiliTaskCard
        return BilibiliTaskCard

    def draftCardClass(self, task: Task) -> type[DraftCard] | None:
        from .cards import BilibiliDraftCard
        return BilibiliDraftCard

    def __init__(self, services: PackServices) -> None:
        super().__init__(services)
        self.account = BilibiliAccount(services.coroutineRunner)
        self.config._account = self.account

    def optionCards(self, task: Task, parent: QWidget | None = None) -> list[OptionCard]:
        from app.view.components.option_cards import OutputFolderCard
        return [OutputFolderCard(parent, initial=task.outputFolder)]

    async def activate(self) -> None:
        self.account.fetchAccountInfo()
