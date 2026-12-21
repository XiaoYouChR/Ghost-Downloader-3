"""Android View adapter for M3U8Pack."""
from __future__ import annotations

import json
from typing import TYPE_CHECKING

from app.i18n import N
from app.models.task import TaskStatus

if TYPE_CHECKING:
    from .task import M3U8Task

UI_CLASS = "com.xychr.ghostdownloader.features.m3u8_pack.M3u8Ui"


def _drmFields(task: M3U8Task) -> dict:
    drmStatus = "ready" if task.hasDecryptionKey else ("missing" if task.drm.systems else "")
    return {
        "drmStatus": drmStatus,
        "drmSystems": list(task.drm.systems),
        "drmKids": list(task.drm.kids),
    }


def toVideoOptions(task: M3U8Task, *, includeNone: bool = False) -> list[dict]:
    options = [
        {"key": "best", "label": N("M3U8DraftCard", "最佳画质")},
        *({"key": t.selector, "label": t.label} for t in task.streams),
    ]
    if includeNone and task.audioTracks:
        options.append({"key": "none", "label": N("M3U8Pack", "不下载")})
    return options


def toAudioOptions(task: M3U8Task, *, includeNone: bool = False) -> list[dict]:
    options = [
        {"key": "all", "label": N("M3U8DraftCard", "全部音轨")},
        {"key": "best", "label": N("M3U8DraftCard", "最佳音轨")},
        *({"key": t.selector, "label": t.label} for t in task.audioTracks),
    ]
    if includeNone:
        options.append({"key": "none", "label": N("M3U8Pack", "不下载")})
    return options


def withCurrentOption(options: list[dict], current: str) -> list[dict]:
    if current and all(option["key"] != current for option in options):
        return [*options, {"key": current, "label": current}]
    return options


def buildEditFields(task: M3U8Task, *, includeTracks: bool) -> dict:
    from .task import subtitleChoices

    step = task.mainStep
    if step is None:
        return {}
    packFields: dict = {
        **({"recordLimit": step.recordLimit} if task.isLive else {}),
        "decryptionKeys": list(step.decryptionKeys),
        "decryptionKeyFile": step.decryptionKeyFile,
        "muxImports": list(step.muxImports),
        **_drmFields(task),
    }
    if includeTracks:
        if step.status != TaskStatus.COMPLETED:
            if len(task.streams) > 1 or task.audioTracks:
                selectVideo = step.selectVideo or "best"
                packFields["selectVideo"] = selectVideo
                packFields["videoOptions"] = withCurrentOption(toVideoOptions(task, includeNone=True), selectVideo)
            if task.audioTracks:
                selectAudio = step.selectAudio or "all"
                packFields["selectAudio"] = selectAudio
                packFields["audioOptions"] = withCurrentOption(toAudioOptions(task, includeNone=True), selectAudio)
        subtitles = subtitleChoices(task)
        if subtitles:
            packFields["subtitleLanguages"] = list(task.subtitleLanguages)
            packFields["subtitleOptions"] = [{"key": key, "label": label} for key, label in subtitles]
    return {
        "headers": dict(step.headers),
        "packFields": packFields,
    }


def draftEditFields(task: M3U8Task) -> dict:
    return buildEditFields(task, includeTracks=False)


def editFields(task: M3U8Task) -> dict:
    return buildEditFields(task, includeTracks=True)


def draftFields(task: M3U8Task) -> dict:
    from .task import subtitleChoices, toDraftSummary

    step = task.mainStep
    selectVideo = step.selectVideo if step is not None else "best"
    selectAudio = step.selectAudio if step is not None else "all"

    controls: list[dict] = []
    if len(task.streams) > 1 or task.audioTracks:
        controls.append({
            "id": "video",
            "title": N("TrackBar", "视频"),
            "value": "" if selectVideo == "none" else (selectVideo or "best"),
            "options": toVideoOptions(task),
            "isOptional": bool(task.audioTracks) and selectAudio != "none",
        })
    if task.audioTracks:
        controls.append({
            "id": "audio",
            "title": N("TrackBar", "音频"),
            "value": "" if selectAudio == "none" else (selectAudio or "all"),
            "options": toAudioOptions(task),
            "isOptional": selectVideo != "none",
        })

    subtitles = subtitleChoices(task)
    if subtitles:
        controls.append({
            "id": "subtitles",
            "title": N("TrackBar", "字幕"),
            "values": list(task.subtitleLanguages),
            "options": [{"key": key, "label": label} for key, label in subtitles],
            "isMultiple": True,
            "isOptional": True,
        })

    return {
        "sizeText": toDraftSummary(task, N("M3U8DraftCard", "直播")),
        "packFields": {
            "controls": controls,
            "duration": task.duration,
            "startTime": task.startTime,
            "endTime": task.endTime,
            **_drmFields(task),
        },
    }


def setControl(task: M3U8Task, controlId: str, value: str) -> None:
    if controlId == "video":
        task.setOptions({"selectVideo": value or "none"})
    elif controlId == "audio":
        task.setOptions({"selectAudio": value or "none"})
    elif controlId == "subtitles":
        task.setOptions({"subtitleLanguages": json.loads(value)})
    else:
        raise ValueError(f"Unknown control: {controlId}")


def setTrim(task: M3U8Task, startTime: int, endTime: int) -> None:
    task.setTimeRange(int(startTime), int(endTime))


def taskFields(task: M3U8Task) -> dict:
    fileSize = task.fileSize if task.fileSize > 1 else 0
    if not task.isLive:
        return {"fileSize": fileSize}
    step = task.mainStep
    isRunning = task.status == TaskStatus.RUNNING
    waiting = step is not None and step.liveStatus == "Waiting"
    if isRunning:
        statusText = N("TaskState", "等待中") if waiting else N("TaskState", "录制中")
    elif task.status == TaskStatus.COMPLETED:
        statusText = N("M3U8LiveTaskCard", "录制已结束")
    else:
        statusText = ""
    packFields: dict[str, str] = {}
    if step is not None and step.liveElapsed:
        packFields["liveElapsed"] = step.liveElapsed
    if step is not None and step.recordLimit:
        packFields["recordLimit"] = step.recordLimit
    return {
        "fileSize": fileSize,
        "progressMode": "indeterminate" if isRunning else "determinate",
        "statusText": statusText,
        "canFinish": isRunning and step is not None,
        "packFields": packFields,
    }


def finish(task: M3U8Task) -> None:
    if task.isLive and task.status == TaskStatus.RUNNING and (step := task.mainStep):
        step.terminate()
