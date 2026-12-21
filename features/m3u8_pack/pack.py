from __future__ import annotations

import asyncio
import re
from email.message import Message
from email.utils import collapse_rfc2231_value
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import parse_qs, parse_qsl, unquote, urlparse, urlsplit, urlunsplit

from loguru import logger

from app.client import buildClient, toEmulation
from app.config.cfg import cfg
from app.i18n import N
from app.models.pack import FeaturePack, FileType, TaskParser
from app.models.task import PageTaskOptions, ResourceTaskOptions, Task, TaskOptions, TaskStatus
from app.platform.filesystem import localFilePath, toSafeFilename
from .config import m3u8Config, m3u8Runtime
from .manifest import parseManifest, updateManifest
from .task import MANIFEST_SUFFIXES, M3U8SubtitleStep, M3U8Task, M3U8TaskStep
from .vimeo import buildVimeoFiles, matchVimeoPlaylist

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from app.models.pack import BinaryRuntime, PackServices
    from app.view.cards.draft_cards import DraftCard
    from app.view.cards.task_cards import TaskCard
    from app.view.components.option_cards import OptionCard


MEDIA_SUFFIXES = {
    ".m3u8", ".m3u", ".mpd", ".ismc", ".mp4", ".mkv",
    ".ts", ".webm", ".m4a", ".m4v", ".vtt", ".srt",
}
MANIFEST_CONTENT_TYPES = {
    "application/vnd.apple.mpegurl",
    "application/x-mpegurl",
    "application/mpegurl",
    "audio/mpegurl",
    "audio/x-mpegurl",
    "application/dash+xml",
    "application/vnd.ms-sstr+xml",
}
XML_NS_ATTR_RE = re.compile(
    r'\b(?:xmlns(?::[\w.-]+)?|xsi:schemaLocation)\s*=\s*(?:"[^"]*"|\'[^\']*\')',
    re.IGNORECASE,
)
DEFAULT_PORTS = {"http": 80, "https": 443}


def toUrlWithQuery(targetUrl: str, sourceUrl: str) -> str:
    source = urlsplit(sourceUrl)
    if not source.query:
        return targetUrl
    target = urlsplit(targetUrl)
    sourceScheme = source.scheme.lower()
    targetScheme = target.scheme.lower()
    sourceOrigin = (sourceScheme, (source.hostname or "").lower(), source.port or DEFAULT_PORTS.get(sourceScheme))
    targetOrigin = (targetScheme, (target.hostname or "").lower(), target.port or DEFAULT_PORTS.get(targetScheme))
    if sourceOrigin != targetOrigin:
        return targetUrl
    if not target.query:
        return urlunsplit(target._replace(query=source.query))
    existingKeys = {key for key, _ in parse_qsl(target.query, keep_blank_values=True)}
    extraParts = [
        part for part in source.query.split("&")
        if part and parse_qsl(part, keep_blank_values=True)[0][0] not in existingKeys
    ]
    if not extraParts:
        return targetUrl
    return urlunsplit(target._replace(query=f"{target.query}&{'&'.join(extraParts)}"))


def matchDefaultSubtitles(configured: str, steps: list[M3U8SubtitleStep]) -> list[str]:
    wanted = [item.strip().lower() for item in configured.replace(";", ",").split(",") if item.strip()]
    if not wanted:
        return []
    selected: list[str] = []
    for step in steps:
        lang = step.language.lower()
        key = step.key.lower()
        if any(lang == w or lang.startswith(f"{w}-") or lang.startswith(f"{w}_") or key == w for w in wanted):
            selected.append(step.key)
    return selected


class M3U8Parser(TaskParser):
    priority = 80

    def match(self, options: TaskOptions) -> bool:
        if localFilePath(options.url, MANIFEST_SUFFIXES) is not None or matchVimeoPlaylist(options.url):
            return True
        lowered = options.url.lower()
        if ".m3u" in lowered or ".mpd" in lowered or ".ism/manifest" in lowered or ".ismc" in lowered:
            return True
        if isinstance(options, ResourceTaskOptions) and Path(options.name).suffix.lower() in MANIFEST_SUFFIXES:
            return True
        if not options.isProbed:
            return False
        # The MIME alone is enough: parseManifest checks the body and falls back to a plain file.
        return (
            Path(options.file.name).suffix.lower() in MANIFEST_SUFFIXES
            or options.file.contentType in MANIFEST_CONTENT_TYPES
        )

    async def parse(self, options: TaskOptions) -> Task:
        url = options.url.strip()
        headers = dict(options.headers)
        outputFolder = options.outputFolder

        localPath = localFilePath(url, MANIFEST_SUFFIXES)
        needsUrlParams = False
        if localPath is not None:
            url = str(localPath.resolve())
            body = await asyncio.to_thread(localPath.read_text, encoding="utf-8", errors="ignore")
            strippedBody = XML_NS_ATTR_RE.sub("", body).lower()
            if "http://" not in strippedBody and "https://" not in strippedBody:
                raise ValueError("该本地清单只含相对段路径, 缺少 base URL 无法下载, 请改用原始在线链接")
            manifestUrl = url
            responseHeaders: dict[str, str] = {}
            isVimeo = False
            manifest = parseManifest(body, uri=manifestUrl)
        else:
            isVimeo = matchVimeoPlaylist(url)
            emulation = toEmulation(
                options.clientProfile or cfg.clientProfile.value,
                options.sourceUserAgent,
            )
            client = buildClient(
                emulation=emulation,
                headers=headers,
                userAgent=options.userAgent or None,
                sourceUserAgent=options.sourceUserAgent,
            )
            try:
                response = await client.get(url)
                response.raise_for_status()
                body = await response.text()
                responseHeaders = {bytes(k).decode().lower(): bytes(v).decode() for k, v in response.headers}
                manifestUrl = str(response.url)

                if isVimeo:
                    vimeoFiles = buildVimeoFiles(body, manifestUrl)
                    manifest = parseManifest(vimeoFiles["master.m3u8"].decode())
                    if manifest.variantUri in vimeoFiles:
                        manifest = updateManifest(manifest, vimeoFiles[manifest.variantUri].decode())
                else:
                    manifest = parseManifest(body, uri=manifestUrl)
                    if manifest.variantUri.lower().startswith(("http://", "https://")):
                        try:
                            variantResponse = await client.get(manifest.variantUri)
                            if variantResponse.status.as_int() in (401, 403):
                                withQuery = toUrlWithQuery(manifest.variantUri, manifestUrl)
                                if withQuery != manifest.variantUri:
                                    variantResponse.close()
                                    variantResponse = await client.get(withQuery)
                                    needsUrlParams = variantResponse.status.as_int() < 400
                            variantResponse.raise_for_status()
                            variantBody = await variantResponse.text()
                            manifest = updateManifest(manifest, variantBody)
                        except Exception as e:
                            logger.warning("取变体清单判活失败, 按点播处理: {}", repr(e))
            finally:
                client.close()

        extension = "ts" if manifest.isLive else m3u8Config.outputFormat.value
        name = ""
        if isinstance(options, PageTaskOptions) and options.pageTitle:
            name = toSafeFilename(options.pageTitle, fallback="")
        elif isinstance(options, ResourceTaskOptions) and options.name:
            name = options.name

        if not name:
            cd = responseHeaders.get("content-disposition", "")
            if cd:
                msg = Message()
                msg["Content-Disposition"] = cd
                params = msg.get_params(header="Content-Disposition")
                paramDict = {k.lower(): v for k, v in params}
                name = collapse_rfc2231_value(
                    paramDict.get("filename") or paramDict.get("filename*") or ""
                ).strip("\"' ")

        if not name:
            if localPath is not None:
                name = localPath.name
            else:
                parsedManifest = urlparse(manifestUrl)
                query = parse_qs(parsedManifest.query)
                for key in ("filename", "file", "name", "title"):
                    if values := query.get(key):
                        name = values[0]
                        break

                if not name and parsedManifest.path:
                    path = Path(parsedManifest.path)
                    rawName = path.parent.name if path.name.lower() == "manifest" and path.parent.name.lower().endswith(".ism") else path.name
                    name = unquote(rawName)
                    if name.lower().endswith(".ism"):
                        name = name[:-4]

        if name:
            suffix = Path(name).suffix
            stem = name[:-len(suffix)] if suffix.lower() in MEDIA_SUFFIXES else name
            name = toSafeFilename(stem, fallback="stream")
        name = f"{name or 'stream'}.{extension}"

        task = M3U8Task(
            name=name,
            url=url,
            fileSize=1,
            outputFolder=outputFolder,
            isLive=manifest.isLive,
            duration=manifest.duration,
            streams=list(manifest.videos),
            audioTracks=list(manifest.audios),
            drm=manifest.drm,
        )

        stepOptions = dict(
            headers=headers,
            subtitleFormat=m3u8Config.subtitleFormat.value,
            selectVideo="best",
            selectAudio=m3u8Config.defaultAudioSelection.value,
            decryptionKeyFile=m3u8Config.decryptionKeyFile.value,
            shouldAppendUrlParams=needsUrlParams,
        )
        task.addStep(M3U8TaskStep(stepIndex=1, **stepOptions))
        if not manifest.isLive:
            subtitleSteps: list[M3U8SubtitleStep] = []
            for index, sub in enumerate(manifest.subtitles, start=2):
                subStep = M3U8SubtitleStep(
                    stepIndex=index,
                    language=sub.language,
                    name=sub.name,
                    selector=sub.selector,
                    **stepOptions,
                )
                task.addStep(subStep)
                subtitleSteps.append(subStep)
            task.subtitleLanguages = matchDefaultSubtitles(m3u8Config.subtitleLanguages.value, subtitleSteps)
        return task


class M3U8Pack(FeaturePack):
    packId = "m3u8"
    capturedLinks = N("M3U8Pack", "M3U8 / DASH 流媒体")
    parsers = [M3U8Parser]

    def taskCardClass(self, task: Task) -> type[TaskCard] | None:
        from .cards import M3U8LiveTaskCard, M3U8TaskCard
        return M3U8LiveTaskCard if getattr(task, "isLive", False) else M3U8TaskCard

    def draftCardClass(self, task: Task) -> type[DraftCard] | None:
        from .cards import M3U8DraftCard
        return M3U8DraftCard

    def __init__(self, services: PackServices) -> None:
        self.config = m3u8Config
        super().__init__(services)

    def runtimes(self) -> list[BinaryRuntime]:
        return [m3u8Runtime]

    def _buildCards(self, task: Task, parent: QWidget | None, *, includeTrackEdit: bool) -> list[OptionCard]:
        from PySide6.QtCore import QCoreApplication
        from app.view.components.option_cards import HeadersEditCard, OutputFolderCard
        from .cards import DecryptionKeyCard, MuxImportCard, RecordLimitCard, SubtitleCard, TrackSelectCard
        from .task import subtitleChoices

        if not isinstance(task, M3U8Task) or task.mainStep is None:
            return []
        step = task.mainStep

        cards: list[OptionCard] = [
            OutputFolderCard(parent, initial=task.outputFolder),
            HeadersEditCard(parent, initial=step.headers),
        ]
        if includeTrackEdit and step.status != TaskStatus.COMPLETED:
            if len(task.streams) > 1 or task.audioTracks:
                videoChoices = [
                    ("best", QCoreApplication.translate("M3U8Pack", "最佳画质")),
                    *((t.selector, t.label) for t in task.streams),
                ]
                if task.audioTracks:
                    videoChoices.append(("none", QCoreApplication.translate("M3U8Pack", "不下载")))
                cards.append(TrackSelectCard(
                    parent,
                    title=QCoreApplication.translate("M3U8Pack", "视频轨"),
                    optionKey="selectVideo",
                    choices=videoChoices,
                    initial=step.selectVideo or "best",
                ))
            if task.audioTracks:
                audioChoices = [
                    ("all", QCoreApplication.translate("M3U8Pack", "全部音轨")),
                    ("best", QCoreApplication.translate("M3U8Pack", "最佳音轨")),
                    *((t.selector, t.label) for t in task.audioTracks),
                    ("none", QCoreApplication.translate("M3U8Pack", "不下载")),
                ]
                cards.append(TrackSelectCard(
                    parent,
                    title=QCoreApplication.translate("M3U8Pack", "音轨"),
                    optionKey="selectAudio",
                    choices=audioChoices,
                    initial=step.selectAudio or "all",
                ))
        if task.isLive:
            cards.append(RecordLimitCard(parent, initial=step.recordLimit))
        if includeTrackEdit and subtitleChoices(task):
            cards.append(SubtitleCard(parent, task=task))
        cards.append(DecryptionKeyCard(
            parent, keys=step.decryptionKeys, keyTextFile=step.decryptionKeyFile, drm=task.drm,
        ))
        cards.append(MuxImportCard(parent, initial=step.muxImports))
        return cards

    def optionCards(self, task: Task, parent: QWidget | None = None) -> list[OptionCard]:
        return self._buildCards(task, parent, includeTrackEdit=False)

    def editCards(self, task: Task, parent: QWidget | None = None) -> list[OptionCard]:
        return self._buildCards(task, parent, includeTrackEdit=True)

    def fileTypes(self) -> list[FileType]:
        return [
            FileType(
                extensions=(".m3u8", ".m3u"),
                displayName=N("M3U8Pack", "M3U8 播放列表"),
                mimeType="application/vnd.apple.mpegurl",
                icon="m3u8",
            ),
            FileType(
                extensions=(".mpd",),
                displayName=N("M3U8Pack", "DASH 清单"),
                mimeType="application/dash+xml",
                icon="m3u8",
            ),
            FileType(
                extensions=(".ismc",),
                displayName=N("M3U8Pack", "Smooth Streaming 清单"),
                mimeType="application/vnd.ms-sstr+xml",
                icon="m3u8",
            ),
        ]
