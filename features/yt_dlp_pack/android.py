"""Android draft adapter. No Qt imports; extraction uses the same functions as Desktop."""
from __future__ import annotations

from collections.abc import Callable
import json
from typing import TYPE_CHECKING, Any

from app.i18n import N
from app.models.task import TaskStatus
from app.platform.filesystem import toSafeFilename

from .choices import buildAudioLanguageChoices, buildAudioTiers, buildSubtitleChoices, buildVideoTiers
from .task import (
    YouTubeExtractStep, YouTubeMergeStep, YouTubeResourceStep, YouTubeSubtitleStep,
    buildFormatPair, parseLanguages, probeFormats, probePlaylist,
)

if TYPE_CHECKING:
    from app.models.task import TaskStep
    from .task import YouTubeTask

UI_CLASS = "com.xychr.ghostdownloader.features.yt_dlp_pack.YtDlpUi"
AUTO_PROBE = "media"


def toStepLabel(step: TaskStep) -> str:
    if isinstance(step, YouTubeExtractStep):
        return N("YtDlpTaskCard", "提取信息")
    if isinstance(step, YouTubeResourceStep):
        return N("YtDlpTaskCard", "下载视频") if step.role == "video" else N("YtDlpTaskCard", "下载音频")
    if isinstance(step, YouTubeMergeStep):
        return N("YtDlpTaskCard", "合并")
    if isinstance(step, YouTubeSubtitleStep):
        return N("YtDlpTaskCard", "下载字幕")
    return ""


def taskFields(task: YouTubeTask) -> dict:
    fields: dict[str, Any] = {
        "fileSelectLabel": N("YtDlpDraftCard", "选择视频"),
        "canSelectFiles": task.isVideoEnabled or task.isAudioEnabled,
    }
    packFields: dict[str, Any] = {}
    if task.status == TaskStatus.RUNNING:
        currentStep = next((s for s in task.steps if s.status == TaskStatus.RUNNING), None)
        if currentStep is not None:
            if label := toStepLabel(currentStep):
                fields["statusText"] = label
            if task.isPlaylist and task.files:
                fileIndex = currentStep.fileIndex or 0
                packFields["currentVideo"] = task.toFilePath(fileIndex).name
                packFields["currentIndex"] = fileIndex + 1
                packFields["totalVideos"] = len(task.files)
    elif task.status == TaskStatus.COMPLETED and task.isPlaylist:
        totalReceived = sum(s.receivedBytes for s in task.steps)
        if totalReceived > 0:
            fields["fileSize"] = totalReceived
        if task.files:
            packFields["videoCount"] = len(task.files)
    if packFields:
        fields["packFields"] = packFields
    return fields


def toDraftOptions(pairs: list[tuple[str, str]], **params: Any) -> list[dict]:
    return [{"key": key, "label": label, "params": params} for key, label in pairs]


def draftFields(task: YouTubeTask) -> dict:
    info = getattr(task, "_mediaInfo", {})
    hasInfo = bool(info.get("formats"))
    hasMedia = task.isVideoEnabled or task.isAudioEnabled
    subtitles, _ = buildSubtitleChoices(info, "{auto}")
    videoLabel = f"{task.maxVideoHeight}P" if task.maxVideoHeight > 0 else "{best}"
    audioLabel = f"{task.maxAudioBitrate}K" if task.maxAudioBitrate > 0 else "{best}"
    videoOptions = toDraftOptions([("0", videoLabel)], best=N("YtDlpDraftCard", "最佳画质"))
    audioOptions = toDraftOptions([("0", audioLabel)], best=N("YtDlpDraftCard", "最佳音质"))
    videoValue = "0"
    audioValue = "0"
    if hasInfo:
        videoFmt, audioFmt = buildFormatPair(info, task)
        videoTiers = buildVideoTiers(info, task)
        audioTiers = buildAudioTiers(info, task)
        if videoTiers:
            videoOptions = toDraftOptions(videoTiers)
            videoValue = str(videoFmt.get("format_id") or "") if videoFmt else ""
        if audioTiers:
            audioOptions = toDraftOptions(audioTiers)
            audioValue = str(audioFmt.get("format_id") or "") if audioFmt else ""
    controls: list[dict] = [
        {
            "id": "video",
            "title": N("TrackBar", "视频"),
            "value": videoValue if task.isVideoEnabled else "",
            "options": videoOptions,
            "isOptional": task.isAudioEnabled or task.isCoverEnabled,
        },
        {
            "id": "audio",
            "title": N("TrackBar", "音频"),
            "value": audioValue if task.isAudioEnabled else "",
            "options": audioOptions,
            "isOptional": task.isVideoEnabled or task.isCoverEnabled,
        },
    ]
    audioLangOptions = toDraftOptions(buildAudioLanguageChoices(info)) if task.isAudioEnabled else []
    if audioLangOptions:
        controls.append({
            "id": "language",
            "title": N("YtDlpDraftCard", "音频语言"),
            "values": parseLanguages(task.audioLanguages),
            "options": audioLangOptions,
            "isMultiple": True,
            "isOptional": True,
        })
    if hasMedia and subtitles:
        controls.append({
            "id": "subtitles",
            "title": N("TrackBar", "字幕"),
            "values": parseLanguages(task.subtitleLanguages),
            "options": toDraftOptions(subtitles, auto=N("YtDlpDraftCard", "自动")),
            "isMultiple": True,
            "isOptional": True,
        })
    if task.coverUrl:
        controls.append({
            "id": "cover",
            "title": N("TrackBar", "封面"),
            "value": "1" if task.isCoverEnabled else "",
            "isToggle": True,
            "isOptional": hasMedia,
        })
    return {
        "canSelectFiles": hasMedia,
        "packFields": {
            "canProbePlaylist": task.isPlaylist and hasMedia and not task.files,
            "controls": controls,
            "duration": int(info.get("duration") or 0) if not task.isPlaylist else 0,
            "startTime": task.startTime,
            "endTime": task.endTime,
            "hasPreview": any(f.get("format_note") == "storyboard" for f in info.get("formats") or []),
        },
    }


def probe(url: str, kind: str) -> Callable[[YouTubeTask], None]:
    if kind == "media":
        info = probeFormats(url)
        if not info or not info.get("formats"):
            raise ValueError("No media formats found")

        def apply(task: YouTubeTask) -> None:
            task._mediaInfo = info
            if title := info.get("title") or "":
                ext = "mp4" if task.isVideoEnabled else "m4a" if task.isAudioEnabled else "jpg"
                task.setName(toSafeFilename(title if task.isOutputFolder else f"{title}.{ext}"))
            choices = buildAudioLanguageChoices(info)
            if choices and not task.audioLanguages:
                task.setAudioLanguages(choices[0][0])
            thumbnailUrl = info.get("thumbnail") or ""
            if thumbnailUrl:
                task.setCoverUrl(thumbnailUrl)
            updateSize(task)

        return apply
    if kind == "playlist":
        result = probePlaylist(url)
        if not result:
            raise ValueError("No playlist entries found")
        return lambda task: task.setVideos(result)
    raise ValueError(f"Unsupported probe kind: {kind}")


def updateSize(task: YouTubeTask) -> None:
    info = getattr(task, "_mediaInfo", None)
    if not info:
        return
    video, audio = buildFormatPair(info, task)
    task.fileSize = sum(int(f.get("filesize") or f.get("filesize_approx") or 0)
                        for f in (video, audio) if f)


def setControl(task: YouTubeTask, controlId: str, value: str) -> None:
    active = {
        name for name, on in (
            ("video", task.isVideoEnabled),
            ("audio", task.isAudioEnabled),
            ("cover", task.isCoverEnabled),
        ) if on
    }
    if controlId in {"video", "audio", "cover"} and not value and not (active - {controlId}):
        return
    if controlId == "video":
        if value and value != "0":
            task.setVideoFormat(value)
        task.setTracks(bool(value), task.isAudioEnabled, task.isCoverEnabled)
    elif controlId == "audio":
        if value and value != "0":
            task.setAudioFormat(value)
        task.setTracks(task.isVideoEnabled, bool(value), task.isCoverEnabled)
    elif controlId == "language":
        task.setAudioLanguages(",".join(json.loads(value)))
    elif controlId == "subtitles":
        langs = json.loads(value)
        _, auto = buildSubtitleChoices(getattr(task, "_mediaInfo", {}), "")
        task.setSubtitleLanguages(",".join(langs), bool(auto.intersection(langs)))
        return
    elif controlId == "cover":
        task.setTracks(task.isVideoEnabled, task.isAudioEnabled, bool(value))
    else:
        raise ValueError(f"Unknown control: {controlId}")
    updateSize(task)


def setTrim(task: YouTubeTask, start: int, end: int) -> None:
    task.startTime = start
    task.endTime = end


def fileFields(task: YouTubeTask) -> dict[int, dict[str, int]]:
    return {
        file.index: {
            "duration": int(file.duration or 0),
            "startTime": file.startTime,
            "endTime": file.endTime,
        }
        for file in task.files or []
    }


def applyFileEdits(task: YouTubeTask, edits: dict) -> None:
    packFields = {int(i): fields for i, fields in (edits.get("packFields") or {}).items()}
    for file in task.files or []:
        if fields := packFields.get(file.index):
            file.startTime = int(fields.get("startTime") or 0)
            file.endTime = int(fields.get("endTime") or 0)


def buildPreview(info: dict) -> dict:
    candidates = [f for f in info.get("formats") or []
                  if f.get("format_note") == "storyboard" and f.get("columns") and f.get("rows")]
    fmt = max(candidates, key=lambda f: f.get("width") or 0, default=None)
    if not fmt:
        return {"sheets": []}
    columns, rows = int(fmt["columns"]), int(fmt["rows"])
    count = columns * rows
    fps = float(fmt.get("fps") or 0)
    if fps <= 0:
        return {"sheets": []}
    sheets = []
    start = 0.0
    for fragment in fmt.get("fragments") or []:
        duration = float(fragment.get("duration") or 0)
        url = fragment.get("url") or fragment.get("path") or ""
        if url and duration > 0:
            sheets.append({
                "url": url, "columns": columns, "rows": rows,
                "times": [start + index / fps for index in range(count) if index / fps < duration],
            })
        start += duration
    return {"sheets": sheets, "headers": fmt.get("http_headers") or info.get("http_headers") or {}}


async def probePreview(task: YouTubeTask) -> dict:
    return buildPreview(getattr(task, "_mediaInfo", {}))


def cookieState() -> dict[str, bool]:
    from .config import ytDlpConfig

    return {"hasCookies": bool(ytDlpConfig.userCookie.value)}


def saveCookies(cookieText: str) -> None:
    from app.config.cfg import cfg
    from app.models.task import TaskError
    from .config import ytDlpConfig
    from .task import hasAuthCookies, parseCookies, toCookieHeader

    cookies = parseCookies(cookieText)
    if not hasAuthCookies(cookies):
        raise TaskError(
            N("YtDlpConfig", "未检测到有效的 YouTube 登录态（需包含 LOGIN_INFO 与 SAPISID），请重新复制后粘贴")
        )
    cfg.set(ytDlpConfig.userCookie, toCookieHeader(cookies))


def clearCookies() -> None:
    from app.config.cfg import cfg
    from .config import ytDlpConfig

    cfg.set(ytDlpConfig.userCookie, "")
