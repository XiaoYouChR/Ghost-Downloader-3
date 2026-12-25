"""Android View adapter for BilibiliPack."""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from app.i18n import N

from .account import (
    QR_EXPIRED,
    QR_GOT_URL,
    QR_LOGIN_FAILED,
    QR_LOGIN_SUCCESS,
    QR_SCANNED,
    QR_UNSCANNED,
)

if TYPE_CHECKING:
    from .account import BilibiliAccount
    from app.signal import Signal
    from .pack import BilibiliPack
    from .task import BilibiliTask

UI_CLASS = "com.xychr.ghostdownloader.features.bili_pack.BilibiliUi"


def settingOptions() -> dict[str, list[dict[str, int | str]]]:
    from .config import AUDIO_QUALITY_LABELS, AUDIO_QUALITY_VALUES, QUALITY_LABELS, QUALITY_VALUES
    return {
        "qualities": [{"value": v, "label": l} for v, l in zip(QUALITY_VALUES, QUALITY_LABELS)],
        "audioQualities": [{"value": v, "label": l} for v, l in zip(AUDIO_QUALITY_VALUES, AUDIO_QUALITY_LABELS)],
    }


QR_STATUS = {
    QR_GOT_URL: "ready",
    QR_UNSCANNED: "waiting",
    QR_SCANNED: "scanned",
    QR_EXPIRED: "expired",
    QR_LOGIN_SUCCESS: "success",
    QR_LOGIN_FAILED: "failed",
}


@dataclass(frozen=True)
class QrState:
    status: str = "loading"
    message: str = ""


_account: BilibiliAccount | None = None
_qr = QrState()
_loginUrl = ""


def init(pack: BilibiliPack) -> dict[str, Signal]:
    global _account
    _account = pack.account
    _account.qrStateChanged.connect(_onQrStateChanged)
    return {"accountState": _account.accountChanged, "qrState": _account.qrStateChanged}


def taskFields(task: BilibiliTask) -> dict[str, Any]:
    fields: dict[str, Any] = {
        "fileSelectLabel": N("BilibiliDraftCard", "选择视频") if task.hasManyVideos else N("BilibiliDraftCard", "选择分P"),
        "canSelectFiles": task.canSelectFiles,
    }
    if task.hasManyVideos and task.files and len(task.files) > 1:
        selected, total = task.videoCounts()
        fields["packFields"] = {"selectedVideos": selected, "totalVideos": total}
    return fields


def fileFields(task: BilibiliTask) -> dict[int, dict[str, int]]:
    return {
        page.index: {
            "duration": int(getattr(page, "_duration", 0)),
            "startTime": page.startTime,
            "endTime": page.endTime,
        }
        for page in task.files or []
    }


def applyFileEdits(task: BilibiliTask, edits: dict) -> None:
    from .task import setTimeRanges

    trim = {
        int(i): (int(fields.get("startTime") or 0), int(fields.get("endTime") or 0))
        for i, fields in (edits.get("packFields") or {}).items()
        if "startTime" in fields or "endTime" in fields
    }
    if trim:
        setTimeRanges(task.files or [], trim)
    for index, name in (edits.get("titles") or {}).items():
        setFileName(task, int(index), name)


def fileGroups(task: BilibiliTask) -> dict[int, list[str]]:
    if not task.hasManyVideos:
        return {}
    return {
        page.index: [group[0].episodeTitle or group[0].bvid or f"#{group[0].index}"]
        for group in task.videoGroups() for page in group
    }


def toDraftOptions(pairs: list[tuple[str, str]], **params: Any) -> list[dict]:
    return [{"key": key, "label": label, "params": params} for key, label in pairs]


def activeTracks(task: BilibiliTask) -> set[str]:
    return {
        name for name, on in (
            ("video", task.isVideoEnabled),
            ("audio", task.isAudioEnabled),
            ("danmaku", bool(task.danmakuFormat)),
            ("cover", task.isCoverEnabled),
        ) if on
    }


def draftFields(task: BilibiliTask) -> dict:
    from .task import (
        DANMAKU_OPTIONS, audioTiers, currentAudioTier, currentVideoTier, subtitleChoices, videoTiers,
    )

    tracks = activeTracks(task)
    page = task.files[0] if task.canSelectFiles and task.files and len(task.files) == 1 else None
    controls: list[dict] = [
        {
            "id": "video",
            "title": N("TrackBar", "视频"),
            "value": currentVideoTier(task) if task.isVideoEnabled else "",
            "options": toDraftOptions(videoTiers(task)),
            "isOptional": bool(tracks - {"video"}),
        },
        {
            "id": "audio",
            "title": N("TrackBar", "音频"),
            "value": currentAudioTier(task) if task.isAudioEnabled else "",
            "options": toDraftOptions(audioTiers(task)),
            "isOptional": bool(tracks - {"audio"}),
        },
        {
            "id": "danmaku",
            "title": N("BilibiliDraftCard", "弹幕"),
            "value": task.danmakuFormat,
            "options": toDraftOptions(DANMAKU_OPTIONS),
            "isOptional": bool(tracks - {"danmaku"}),
        },
    ]
    subtitles = subtitleChoices(task, "{auto}") if task.hasMedia else []
    if subtitles:
        controls.append({
            "id": "subtitles",
            "title": N("TrackBar", "字幕"),
            "values": list(task.subtitleLanguages),
            "options": toDraftOptions(subtitles, auto=N("BilibiliDraftCard", "（自动生成）")),
            "isMultiple": True,
            "isOptional": True,
        })
    if task.coverUrl:
        controls.append({
            "id": "cover",
            "title": N("TrackBar", "封面"),
            "value": "1" if task.isCoverEnabled else "",
            "isToggle": True,
            "isOptional": bool(tracks - {"cover"}),
        })
    return {
        "canSelectFiles": task.canSelectFiles,
        "packFields": {
            "controls": controls,
            "duration": page._duration if page else 0,
            "startTime": page.startTime if page else 0,
            "endTime": page.endTime if page else 0,
            "hasPreview": bool(page and page.cid),
        },
    }


def setControl(task: BilibiliTask, controlId: str, value: str) -> None:
    if controlId not in {"video", "audio", "danmaku", "cover", "subtitles"}:
        raise ValueError(f"Unknown control: {controlId}")
    if controlId == "subtitles":
        task.setSubtitleLanguages(json.loads(value))
        return
    if not value and not (activeTracks(task) - {controlId}):
        return
    if controlId == "video":
        task.isVideoEnabled = bool(value)
        if value:
            task.setVideoQuality(*map(int, value.split("-")))
            return
    elif controlId == "audio":
        task.isAudioEnabled = bool(value)
        if value:
            task.setAudioQuality(int(value))
            return
    elif controlId == "danmaku":
        task.setDanmakuFormat(value)
        return
    elif controlId == "cover":
        task.isCoverEnabled = bool(value)
    task.update()


def setTrim(task: BilibiliTask, startTime: int, endTime: int) -> None:
    if not task.files:
        return
    duration = task.files[0]._duration
    if len(task.files) != 1 or not (0 <= startTime < (endTime or duration) <= duration):
        raise ValueError("Invalid trim range")
    task.files[0].startTime = startTime
    task.files[0].endTime = endTime
    task.update()


def setFileName(task: BilibiliTask, index: int, name: str) -> None:
    from .task import setFileName as _setFileName
    _setFileName(task, index, name)


async def probePreview(task: BilibiliTask) -> dict:
    import re
    from urllib.parse import urlparse
    from app.client import buildClient

    page = task.files[0] if task.files and len(task.files) == 1 else None
    match = re.match(r"/video/(BV[a-zA-Z0-9]+|av\d+)", urlparse(task.url).path)
    if not page or not page.cid or not match:
        return {"sheets": []}
    videoId = match.group(1)
    key, value = ("aid", videoId[2:]) if videoId.startswith("av") else ("bvid", videoId)
    headers = {"Referer": "https://www.bilibili.com/"}
    cookie = page.headers.get("cookie") or page.headers.get("Cookie")
    client = buildClient(headers={**headers, **({"Cookie": cookie} if cookie else {})})
    try:
        response = await client.get(f"https://api.bilibili.com/x/player/videoshot?{key}={value}&cid={page.cid}&index=1")
        try:
            response.raise_for_status()
            payload = await response.json()
        finally:
            response.close()
        if payload.get("code") != 0:
            raise ValueError("Preview request failed")
        data = payload.get("data") or {}
        columns, rows = int(data.get("img_x_len") or 10), int(data.get("img_y_len") or 10)
        count = columns * rows
        timestamps = data.get("index") or []
        if len(timestamps) > 1 and timestamps[0] == 0 and timestamps[1] == 0:
            timestamps = timestamps[1:]
        return {"sheets": [
            {"url": "https:" + url if url.startswith("//") else url,
             "columns": columns, "rows": rows, "times": timestamps[index * count:(index + 1) * count]}
            for index, url in enumerate(data.get("image") or [])
        ], "headers": headers}
    finally:
        client.close()


# ---- account state (called by Kotlin via packState/requestPack) ----

def accountState() -> dict[str, bool | str]:
    return {
        "isLoggedIn": _account.isLoggedIn,
        "username": _account.username,
        "mid": _account.mid,
        "vip": _account.vip,
        "cookie": _account.cookie,
    }


def qrState() -> dict[str, str]:
    return {"status": _qr.status, "url": _loginUrl, "message": _qr.message}


def setCookie(cookie: str) -> None:
    _account.setCookie(cookie)


async def logout() -> None:
    shouldClear = await _account._logout()
    _account._onLogoutDone(shouldClear)


def startQrLogin() -> None:
    global _qr, _loginUrl
    _qr, _loginUrl = QrState(), ""
    _account.startQrLogin()


def cancelQrLogin() -> None:
    _account.cancelQrLogin()


async def fetchCaptcha() -> dict[str, str]:
    return await _account.fetchCaptcha()


async def fetchCountries() -> dict:
    return await _account.fetchCountries()


async def sendSmsCode(cid: int, tel: str, captcha: str) -> None:
    await _account.sendSmsCode(cid, tel, json.loads(captcha))


async def loginSms(cid: int, tel: str, code: str) -> None:
    await _account.loginSms(cid, tel, code)


def _onQrStateChanged(code: int, text: str):
    global _qr, _loginUrl
    status = QR_STATUS.get(code, "failed")
    if status == "ready":
        _loginUrl = text
    _qr = QrState(status, message=text if status == "failed" else "")
