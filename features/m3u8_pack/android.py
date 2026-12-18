"""Android View adapter for M3U8Pack."""
from __future__ import annotations

import json
from typing import TYPE_CHECKING

from app.i18n import N
from app.models.task import TaskStatus

if TYPE_CHECKING:
    from .task import M3U8Task

UI_CLASS = "com.xychr.ghostdownloader.features.m3u8_pack.M3u8Ui"


def editFields(task: M3U8Task) -> dict:
    step = task.mainStep
    if step is None:
        return {}
    return {
        "headers": dict(step.headers),
        "packFields": {
            **({"recordLimit": step.recordLimit} if task.isLive else {}),
            "decryptionKeys": list(step.decryptionKeys),
            "decryptionKeyFile": step.decryptionKeyFile,
            "muxImports": list(step.muxImports),
        },
    }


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
            "options": [
                {"key": "best", "label": N("M3U8DraftCard", "最佳画质")},
                *({"key": t.selector, "label": t.label} for t in task.streams),
            ],
            "isOptional": bool(task.audioTracks) and selectAudio != "none",
        })
    if task.audioTracks:
        controls.append({
            "id": "audio",
            "title": N("TrackBar", "音频"),
            "value": "" if selectAudio == "none" else (selectAudio or "all"),
            "options": [
                {"key": "all", "label": N("M3U8DraftCard", "全部音轨")},
                {"key": "best", "label": N("M3U8DraftCard", "最佳音轨")},
                *({"key": t.selector, "label": t.label} for t in task.audioTracks),
            ],
            "isOptional": selectVideo != "none",
        })

    drmStatus = "ready" if task.hasDecryptionKey else ("missing" if task.drm.systems else "")
    return {
        "controls": controls,
        "subtitles": [{"key": key, "label": label} for key, label in subtitleChoices(task)],
        "subtitleLanguages": list(task.subtitleLanguages),
        "duration": task.duration,
        "startTime": task.startTime,
        "endTime": task.endTime,
        "summary": toDraftSummary(task, N("M3U8DraftCard", "直播")),
        "drmStatus": drmStatus,
        "drmSystems": list(task.drm.systems),
        "drmKids": list(task.drm.kids),
    }


def setControl(task: M3U8Task, controlId: str, value: str) -> None:
    if controlId == "video":
        task.setOptions({"selectVideo": value or "none"})
    elif controlId == "audio":
        task.setOptions({"selectAudio": value or "none"})
    else:
        raise ValueError(f"Unknown control: {controlId}")


def setTrim(task: M3U8Task, startTime: int, endTime: int) -> None:
    task.setTimeRange(int(startTime), int(endTime))


def setSubtitles(task: M3U8Task, languages: str) -> None:
    if languages.startswith("["):
        try:
            parsed = json.loads(languages)
        except json.JSONDecodeError:
            selected = [language for language in languages.split(",") if language]
        else:
            selected = [str(language) for language in parsed if language] if isinstance(parsed, list) else []
    else:
        selected = [language for language in languages.split(",") if language]
    task.setOptions({"subtitleLanguages": selected})


def taskFields(task: M3U8Task) -> dict:
    if not task.isLive:
        return {}
    step = task.mainStep
    isRunning = task.status == TaskStatus.RUNNING
    waiting = step is not None and step.liveStatus == "Waiting"
    return {
        "progressMode": "indeterminate" if isRunning else "determinate",
        "statusText": (N("TaskState", "等待中") if waiting else N("TaskState", "录制中"))
                      if isRunning else "",
        "canFinish": isRunning and step is not None,
        "packFields": {
            "liveElapsed": step.liveElapsed if step else "",
            "recordLimit": step.recordLimit if step else "",
        },
    }


def finish(task: M3U8Task) -> None:
    if task.isLive and task.status == TaskStatus.RUNNING and (step := task.mainStep):
        step.terminate()
