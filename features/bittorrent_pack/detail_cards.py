from __future__ import annotations

from base64 import b64decode
from datetime import datetime
from operator import attrgetter
from typing import TYPE_CHECKING

from PySide6.QtCore import Qt

from app.format import toDockSpeed, toReadableSize, toReadableTime
from app.view.components.table_view import TableColumn
from app.view.dialogs.task_drawer import DetailCard, InfoRow, TableTab

from .session import btSession
from .swarm import PeerInfo, SwarmInfo, TrackerInfo, TrackerStatus, toEndpointText, toTorrentMeta

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from app.services.coroutine_runner import CoroutineRunner
    from .task import BTTask


def toRateText(rate: int) -> str:
    return toDockSpeed(rate) if rate > 0 else ""


def toCountText(count: int) -> str:
    return str(count) if count >= 0 else ""


class TorrentCard(DetailCard):
    def __init__(self, task: BTTask, coroutineRunner: CoroutineRunner, parent: QWidget | None = None) -> None:
        super().__init__(self.tr("种子"), parent)
        self._task = task
        self._coroutineRunner = coroutineRunner
        self.hashV1Row = InfoRow(self.tr("Info Hash v1"), self.card)
        self.hashV2Row = InfoRow(self.tr("Info Hash v2"), self.card)
        self.commentRow = InfoRow(self.tr("注释"), self.card)
        self.creatorRow = InfoRow(self.tr("创建者"), self.card)
        self.createdRow = InfoRow(self.tr("创建时间"), self.card)
        self.piecesRow = InfoRow(self.tr("分块"), self.card)
        self.seedsRow = InfoRow(self.tr("做种"), self.card)
        self.peersRow = InfoRow(self.tr("下载者"), self.card)
        self.copiesRow = InfoRow(self.tr("可用副本"), self.card)
        self.uploadedRow = InfoRow(self.tr("已上传"), self.card)
        self.downloadedRow = InfoRow(self.tr("已下载"), self.card)
        self.ratioRow = InfoRow(self.tr("分享率"), self.card)
        self.announceRow = InfoRow(self.tr("下次汇报"), self.card)
        self._initWidget()
        self._initLayout()

    def _initWidget(self) -> None:
        self.hashV1Row.addCopyButton()
        self.hashV2Row.addCopyButton()
        meta = toTorrentMeta(b64decode(self._task.torrentData)) if self._task.torrentData else None
        self.hashV1Row.setValue(meta.infoHashV1 if meta else "")
        self.hashV2Row.setValue(meta.infoHashV2 if meta else "")
        self.commentRow.setValue(meta.comment if meta else "")
        self.creatorRow.setValue(meta.creator if meta else "")
        self.createdRow.setValue(datetime.fromtimestamp(meta.createdAt).strftime("%Y-%m-%d %H:%M:%S")
                                 if meta and meta.createdAt else "")
        self.piecesRow.setValue(f"{meta.pieceCount} × {toReadableSize(meta.pieceSize)}"
                                + (self.tr("（私有）") if meta.isPrivate else "") if meta else "")
        for row in (self.hashV1Row, self.hashV2Row, self.commentRow, self.creatorRow, self.createdRow, self.piecesRow):
            row.setVisible(bool(row.valueText.text()))
        self._setSwarm(None)

    def _initLayout(self) -> None:
        for row in (self.hashV1Row, self.hashV2Row, self.commentRow, self.creatorRow, self.createdRow,
                    self.piecesRow, self.seedsRow, self.peersRow, self.copiesRow, self.uploadedRow,
                    self.downloadedRow, self.ratioRow, self.announceRow):
            self.bodyLayout.addWidget(row)

    def refresh(self) -> None:
        taskId = self._task.taskId

        async def swarmInfo():
            return btSession.swarmInfo(taskId)

        self._coroutineRunner.submit(swarmInfo(), self._setSwarm, owner=self)

    def _setSwarm(self, swarm: SwarmInfo | None) -> None:
        for row in (self.seedsRow, self.peersRow, self.copiesRow, self.uploadedRow, self.downloadedRow, self.announceRow):
            row.setVisible(swarm is not None)
        task = self._task
        self.ratioRow.setValue(self.tr("{0}，已做种 {1}").format(
            f"{task.shareRatioPercent / 100:.2f}", toReadableTime(task.seedingTimeSeconds)))
        if swarm is None:
            return
        self.seedsRow.setValue(self.tr("已连接 {0}，共 {1}").format(swarm.seeds, toCountText(swarm.totalSeeds) or "?"))
        self.peersRow.setValue(self.tr("已连接 {0}，共 {1}").format(swarm.peers, toCountText(swarm.totalPeers) or "?"))
        self.copiesRow.setValue(f"{swarm.distributedCopies:.2f}")
        self.uploadedRow.setValue(toReadableSize(swarm.totalUpload))
        self.downloadedRow.setValue(toReadableSize(swarm.totalDownload))
        self.announceRow.setValue(toReadableTime(max(swarm.nextAnnounceSeconds, 0)))


class TrackerCard(TableTab[TrackerInfo]):
    def __init__(self, task: BTTask, coroutineRunner: CoroutineRunner, parent: QWidget | None = None) -> None:
        super().__init__(
            self.tr("Tracker"),
            [
                TableColumn(self.tr("地址"), attrgetter("url"), stretch=True),
                TableColumn(self.tr("状态"), self._toStatusText, stretch=True),
                TableColumn(self.tr("做种"), lambda t: toCountText(t.seeds), sortKey=attrgetter("seeds"), width=72),
                TableColumn(self.tr("下载"), lambda t: toCountText(t.leeches), sortKey=attrgetter("leeches"), width=72),
                TableColumn(self.tr("Peer"), lambda t: toCountText(t.peers), sortKey=attrgetter("peers"), width=72),
            ],
            rowKey=attrgetter("url"),
            elideMode=Qt.TextElideMode.ElideMiddle,
            idleText=self.tr("任务运行时显示"),
            parent=parent,
        )
        self._task = task
        self._coroutineRunner = coroutineRunner

    def refresh(self) -> None:
        taskId = self._task.taskId

        async def trackers():
            return btSession.trackers(taskId)

        self._coroutineRunner.submit(trackers(), self.setItems, owner=self)

    def _toStatusText(self, tracker: TrackerInfo) -> str:
        text = {
            TrackerStatus.WORKING: self.tr("工作中"),
            TrackerStatus.UPDATING: self.tr("更新中"),
            TrackerStatus.NOT_CONTACTED: self.tr("未联系"),
            TrackerStatus.ERROR: self.tr("出错"),
            TrackerStatus.DISABLED: self.tr("已禁用"),
        }[tracker.status]
        return self.tr("{0}：{1}").format(text, tracker.message) if tracker.message else text


class PeerCard(TableTab[PeerInfo]):
    def __init__(self, task: BTTask, coroutineRunner: CoroutineRunner, parent: QWidget | None = None) -> None:
        super().__init__(
            self.tr("Peer"),
            [
                TableColumn(self.tr("地址"), attrgetter("host"), sortKey=attrgetter("host", "port"), stretch=True),
                TableColumn(self.tr("客户端"), attrgetter("client"), stretch=True),
                TableColumn(
                    self.tr("下载"), lambda p: toRateText(p.downloadRate),
                    sortKey=attrgetter("downloadRate", "uploadRate"), width=96,
                ),
                TableColumn(
                    self.tr("上传"), lambda p: toRateText(p.uploadRate),
                    sortKey=attrgetter("uploadRate", "downloadRate"), width=96,
                ),
            ],
            rowKey=attrgetter("host", "port"),
            toolTip=self._toPeerToolTip,
            elideMode=Qt.TextElideMode.ElideMiddle,
            defaultSort=(2, Qt.SortOrder.DescendingOrder),
            idleText=self.tr("任务运行时显示"),
            parent=parent,
        )
        self._task = task
        self._coroutineRunner = coroutineRunner

    def refresh(self) -> None:
        taskId = self._task.taskId

        async def peers():
            return btSession.peers(taskId)

        self._coroutineRunner.submit(peers(), self.setItems, owner=self)

    def _toPeerToolTip(self, peer: PeerInfo) -> str:
        return self.tr("{0}\n{1}\n标志 {2}  进度 {3}").format(
            toEndpointText((peer.host, peer.port)), peer.client, peer.flags or "-", f"{peer.progress * 100:.1f}%",
        )
