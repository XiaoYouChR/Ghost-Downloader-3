from __future__ import annotations

from typing import TYPE_CHECKING
from urllib.parse import urlparse, parse_qs, quote

from app.i18n import N
from app.models.pack import FeaturePack, TaskParser
from app.models.task import Task, TaskOptions, SpecialFileSize
from app.platform.filesystem import toSafeFilename
from loguru import logger

from .config import ytDlpConfig, youTubeRuntime
from .task import PROXY_SCHEMES, YouTubeTask

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from app.view.cards.draft_cards import DraftCard
    from app.view.cards.task_cards import TaskCard
    from app.view.components.option_cards import OptionCard
    from app.models.pack import BinaryRuntime, PackServices

YOUTUBE_HOSTS = ("youtube.com", "youtu.be")
OEMBED_URL = "https://www.youtube.com/oembed"
AUTH_COOKIE_NAMES = ("LOGIN_INFO", "SAPISID", "__Secure-1PAPISID", "__Secure-3PAPISID")


class YouTubeParser(TaskParser):
    priority = 70

    def match(self, options: TaskOptions) -> bool:
        host = (urlparse(options.url).hostname or "").lower()
        return any(host == h or host.endswith(f".{h}") for h in YOUTUBE_HOSTS)

    async def parse(self, options: TaskOptions) -> Task:
        url = options.url.strip()
        isPlaylist = bool(parse_qs(urlparse(url).query).get("list"))

        rawCookie = next((v for k, v in options.headers.items() if k.lower() == "cookie" and v), "")
        cleaned = " ".join(rawCookie.splitlines()).strip()
        if cleaned and any(
            name.strip() in AUTH_COOKIE_NAMES and sep and value.strip()
            for pair in cleaned.split(";")
            for name, sep, value in (pair.strip().partition("="),)
        ):
            from app.config.cfg import cfg
            services = getattr(self.pack, "_services", None)
            runner = getattr(services, "coroutineRunner", None)
            if runner is not None:
                runner.post(cfg.set, ytDlpConfig.userCookie, cleaned)
            else:
                cfg.set(ytDlpConfig.userCookie, cleaned)

        title = await self._fetchTitle(url)
        name = toSafeFilename(title) if title else "YouTube 视频"

        task = YouTubeTask(
            name=f"{name}.mp4",
            url=url,
            fileSize=SpecialFileSize.UNKNOWN,
            outputFolder=options.outputFolder,
            maxVideoHeight=ytDlpConfig.defaultQuality.value,
            videoCodec=ytDlpConfig.videoCodec.value,
            maxAudioBitrate=ytDlpConfig.defaultAudioQuality.value,
            isPlaylist=isPlaylist,
            subworkerCount=options.subworkerCount,
        )
        task.updateSteps()
        return task

    async def _fetchTitle(self, url: str) -> str:
        from app.client import buildClient
        baseUrl = getattr(self.pack, "oembedUrl", OEMBED_URL)
        oembedUrl = f"{baseUrl}?url={quote(url, safe='')}&format=json"
        client = buildClient(timeout=5)
        try:
            response = await client.get(oembedUrl)
            data = await response.json()
            return str(data.get("title") or "")
        except Exception:
            logger.opt(exception=True).debug("_fetchTitle failed for {}", url)
            return ""
        finally:
            client.close()


class YouTubePack(FeaturePack):
    packId = "ytdlp"
    proxySchemes = PROXY_SCHEMES
    capturedLinks = N("YouTubePack", "YouTube 视频")
    parsers = [YouTubeParser]

    def taskCardClass(self, task: Task) -> type[TaskCard] | None:
        from .cards import YtDlpTaskCard
        return YtDlpTaskCard

    def draftCardClass(self, task: Task) -> type[DraftCard] | None:
        from .cards import YtDlpDraftCard
        return YtDlpDraftCard

    def __init__(self, services: PackServices, *, oembedUrl: str = OEMBED_URL) -> None:
        self.config = ytDlpConfig
        self.oembedUrl = oembedUrl
        super().__init__(services)

    def runtimes(self) -> list[BinaryRuntime]:
        return [youTubeRuntime]

    def optionCards(self, task: Task, parent: QWidget | None = None) -> list[OptionCard]:
        from app.view.components.option_cards import OutputFolderCard
        return [
            OutputFolderCard(parent, initial=task.outputFolder),
        ]
