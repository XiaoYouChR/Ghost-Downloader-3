"""Android View adapter for ED2kPack."""
from __future__ import annotations

import time
from dataclasses import asdict
from typing import TYPE_CHECKING

from app.config.cfg import cfg
from app.i18n import N
from .config import ed2kConfig
from .lists import nodeList, serverList
from .session import ed2kSession, toHeldMinutes

if TYPE_CHECKING:
    from app.services.bootstrap_list import BootstrapList
    from app.signal import Signal
    from .pack import ED2kPack
    from .task import ED2kTask
    from app.config.cfg import ConfigItem

UI_CLASS = "com.xychr.ghostdownloader.features.ed2k_pack.Ed2kUi"


def init(pack: ED2kPack) -> dict[str, Signal]:
    return {"network": ed2kSession.networkChanged, "isIdle": ed2kSession.runsChanged}


def network() -> dict | None:
    network = ed2kSession.network
    return None if network is None else asdict(network)


def isIdle() -> bool:
    return ed2kSession.isIdle


async def stop() -> None:
    await ed2kSession.stop()


def taskFields(task: ED2kTask) -> dict:
    progress = ed2kSession.progressOf(task)
    heldMinutes = toHeldMinutes(progress, int(time.time() * 1000))
    uploadRate = progress.uploadRate if progress is not None else 0
    return {
        "progressMode": "hidden" if task.isSeeding else "determinate",
        "statusText": N("TaskState", "做种中") if task.isSeeding else "",
        "secondarySpeed": uploadRate,
        "packFields": {
            "peers": None if progress is None else {"active": progress.activePeers, "total": progress.peers},
            "held": None if heldMinutes is None else {"sources": progress.heldSources, "minutes": heldMinutes},
            "shareRatio": task.shareRatioPercent,
            "seedingSeconds": task.seedingTimeSeconds,
            "uploadSpeed": uploadRate,
            "uploadedBytes": task.uploadedBytes,
        },
    }


PART_SIZE = 9728000


def detailFields(task: ED2kTask) -> dict:
    from .kelpie import Link

    fileHash = Link.parse(task.url).hash
    aichHash = next((field[2:] for field in task.url.split("|") if field.startswith("h=")), "")
    partCount = -(-task.fileSize // PART_SIZE) if task.fileSize > 0 else 0
    return {
        "hash": fileHash,
        "aichHash": aichHash,
        "partCount": partCount,
        "partSize": PART_SIZE,
    }


def sources(task: ED2kTask) -> list[dict]:
    progress = ed2kSession.progressOf(task)
    return [asdict(source) for source in progress.sources] if progress is not None else []


def bootstrapListByName(name: str) -> BootstrapList:
    return {"servers": serverList, "nodes": nodeList}[name]


def sourcesItemByName(name: str) -> ConfigItem:
    return {"servers": ed2kConfig.serverListSources, "nodes": ed2kConfig.nodeListSources}[name]


async def bootstrapListState(name: str) -> dict:
    bootstrapList = bootstrapListByName(name)
    sourcesItem = sourcesItemByName(name)
    return {
        "sources": list(sourcesItem.value),
        "defaults": list(sourcesItem.defaultValue),
        "statuses": [asdict(status) for status in bootstrapList.statuses()],
        "entryCount": bootstrapList.entryCount(),
        "isRefreshing": bootstrapList.isRefreshing,
    }


def setBootstrapListSources(name: str, sources: str) -> None:
    cfg.set(sourcesItemByName(name), list(dict.fromkeys(sources.split())))


async def refreshBootstrapList(name: str) -> dict:
    await bootstrapListByName(name).refresh()
    return await bootstrapListState(name)
