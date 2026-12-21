"""Android View adapter for BittorrentPack."""
from __future__ import annotations

from typing import TYPE_CHECKING

from app.i18n import N
from app.models.task import TaskStatus

if TYPE_CHECKING:
    from app.signal import Signal
    from .pack import BitTorrentPack
    from .task import BTTask

UI_CLASS = "com.xychr.ghostdownloader.features.bittorrent_pack.BitTorrentUi"


def init(pack: BitTorrentPack) -> dict[str, Signal]:
    from .session import btSession
    return {"sessionState": btSession.stateChanged}


def sessionState() -> str:
    from .session import btSession
    return btSession.state.value


async def stop() -> None:
    from .session import btSession
    await btSession.stop()

STATE_TEXT = {
    "checking_files": N("TaskState", "校验已有文件"),
    "checking_resume_data": N("TaskState", "检查续传状态"),
    "downloading_metadata": N("TaskState", "获取元数据"),
    "allocating": N("TaskState", "分配文件中"),
    "queued_for_checking": N("TaskState", "等待校验"),
    "paused_downloading": N("BTTaskCard", "已暂停下载"),
}

HIDDEN_PROGRESS_STATES = frozenset({
    "checking_files",
    "checking_resume_data",
    "downloading_metadata",
    "allocating",
    "queued_for_checking",
})


def toStatusText(task: BTTask) -> str:
    if task.isSeeding:
        return N("TaskState", "做种中")
    if task.status == TaskStatus.COMPLETED:
        return ""
    if task.status == TaskStatus.RUNNING:
        return STATE_TEXT[task.stateText] if task.stateText in HIDDEN_PROGRESS_STATES else ""
    if task.stateText == "paused_downloading":
        return STATE_TEXT["paused_downloading"]
    return ""


def taskFields(task: BTTask) -> dict:
    isActive = task.status == TaskStatus.RUNNING or task.isSeeding
    isHiddenProgress = task.isSeeding or (
        task.status == TaskStatus.RUNNING and task.stateText in HIDDEN_PROGRESS_STATES
    )
    packFields: dict = {}
    if isActive:
        packFields["peers"] = {"active": task.peerCount, "total": task.totalPeerCount}
    if task.shareRatioPercent > 0:
        packFields["shareRatio"] = task.shareRatioPercent
    if task.seedingTimeSeconds > 0:
        packFields["seedingSeconds"] = task.seedingTimeSeconds
    return {
        "progressMode": "hidden" if isHiddenProgress else "determinate",
        "statusText": toStatusText(task),
        "uploadSpeed": task.uploadRate if isActive else 0,
        "packFields": packFields,
    }


def filePath(task: BTTask, file) -> str:
    return task.toRelativePath(file)


def detailFields(task: BTTask) -> dict:
    from base64 import b64decode
    from dataclasses import asdict
    from .swarm import toTorrentMeta

    if not task.torrentData:
        return {}
    return asdict(toTorrentMeta(b64decode(task.torrentData)))


def swarm(task: BTTask) -> dict | None:
    from dataclasses import asdict
    from .session import btSession

    info = btSession.swarmInfo(task.taskId)
    return asdict(info) if info is not None else None


def trackers(task: BTTask) -> list[dict]:
    from dataclasses import asdict
    from .session import btSession

    return [asdict(tracker) for tracker in btSession.trackers(task.taskId)]


def peers(task: BTTask) -> list[dict]:
    from dataclasses import asdict
    from .session import btSession

    return [
        asdict(peer)
        for peer in sorted(
            btSession.peers(task.taskId),
            key=lambda p: (p.downloadRate, p.uploadRate),
            reverse=True,
        )
    ]


async def trackerListState() -> dict:
    from dataclasses import asdict
    from .config import bittorrentConfig
    from .trackers import trackerList

    networkText, networkParams = await bittorrentConfig._probeDhtText()
    return {
        "sources": list(bittorrentConfig.webTrackerSources.value),
        "defaults": list(bittorrentConfig.webTrackerSources.defaultValue),
        "custom": bittorrentConfig.webTrackerCustomList.value,
        "statuses": [asdict(status) for status in trackerList.statuses()],
        "entryCount": trackerList.entryCount(),
        "isRefreshing": trackerList.isRefreshing,
        "networkText": networkText,
        "networkParams": {k: str(v) for k, v in networkParams.items()},
    }


def setTrackerList(sources: str, custom: str) -> None:
    from app.config.cfg import cfg
    from .config import bittorrentConfig

    cfg.set(bittorrentConfig.webTrackerSources, list(dict.fromkeys(sources.split())))
    cfg.set(bittorrentConfig.webTrackerCustomList, custom)


async def refreshTrackerList() -> dict:
    from .trackers import trackerList

    await trackerList.refresh()
    return await trackerListState()
