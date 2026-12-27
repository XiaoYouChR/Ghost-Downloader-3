from __future__ import annotations

from typing import TYPE_CHECKING

from PySide6.QtCore import Qt, QUrl
from PySide6.QtGui import QDesktopServices, QStandardItem, QStandardItemModel, QTextCursor
from PySide6.QtWidgets import QAbstractItemView, QHeaderView, QHBoxLayout, QSizePolicy
from qfluentwidgets import (
    CaptionLabel, FluentIcon, MessageBoxBase,
    PrimaryToolButton, SubtitleLabel, ToolButton, ToolTipFilter,
)

from app.config.constants import DONATE_URL
from app.format import toReadableSize
from app.view.components.markdown_viewer import MarkdownViewer
from app.view.components.tree_view import AutoSizingTreeView

if TYPE_CHECKING:
    from app.services.coroutine_runner import CoroutineRunner
    from app.sources import Release, ReleaseAsset


class ReleaseInfoDialog(MessageBoxBase):
    def __init__(
        self,
        release: Release,
        parent=None,
        *,
        coroutineRunner: CoroutineRunner | None = None,
    ):
        super().__init__(parent)
        self._release = release
        self._coroutineRunner = coroutineRunner

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        self.setWindowModality(Qt.WindowModality.WindowModal)
        self.widget.setMinimumWidth(min(580, self.width() - 48))
        self.yesButton.setText(self.tr("下载"))

        self.versionLabel = SubtitleLabel(self._release.version, self)
        self.versionLabel.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        self.dateLabel = CaptionLabel(self._release.publishedAt[:10] if self._release.publishedAt else "", self)
        self.prereleaseLabel = CaptionLabel(self.tr("⚠️ 预发布版本"), self)
        self.prereleaseLabel.setVisible(self._release.prerelease)
        self.detailButton = PrimaryToolButton(FluentIcon.LINK, self)
        self.detailButton.setToolTip(self.tr("打开发布页"))
        self.detailButton.installEventFilter(ToolTipFilter(self.detailButton))
        self.sponsorButton = ToolButton(FluentIcon.HEART, self)
        self.sponsorButton.setToolTip(self.tr("赞助作者"))
        self.sponsorButton.installEventFilter(ToolTipFilter(self.sponsorButton))

        self.descriptionEdit = MarkdownViewer(
            self,
            minimumVisibleLines=5,
            maximumVisibleLines=16,
            coroutineRunner=self._coroutineRunner,
        )
        self.descriptionEdit.setMarkdown(self._release.body or self.tr("暂无更新说明"))
        self.descriptionEdit.moveCursor(QTextCursor.MoveOperation.Start)

        self.assetView = AutoSizingTreeView(self, minimumVisibleRows=1, maximumVisibleRows=6)
        self.assetModel = QStandardItemModel(self.assetView)
        self.assetView.setRootIsDecorated(False)
        self.assetView.setUniformRowHeights(True)
        self.assetView.setEditTriggers(QAbstractItemView.EditTrigger.NoEditTriggers)
        self.assetView.setSelectionBehavior(QAbstractItemView.SelectionBehavior.SelectRows)
        self.assetView.setSelectionMode(QAbstractItemView.SelectionMode.SingleSelection)

        self.assetModel.setHorizontalHeaderLabels([self.tr("文件名"), self.tr("大小"), self.tr("下载次数")])
        self.assetView.setModel(self.assetModel)
        self.assetView.header().setStretchLastSection(True)
        self.assetView.header().setSectionResizeMode(0, QHeaderView.ResizeMode.ResizeToContents)
        self.assetView.header().setSectionResizeMode(1, QHeaderView.ResizeMode.ResizeToContents)

        from app.update import bestAsset
        best = bestAsset(self._release)
        for rowIndex, asset in enumerate(self._release.assets):
            row = [
                QStandardItem(asset.name),
                QStandardItem(toReadableSize(asset.size)),
                QStandardItem(str(asset.downloadCount)),
            ]
            row[0].setData(asset, Qt.ItemDataRole.UserRole)
            for item in row:
                item.setEditable(False)
            self.assetModel.appendRow(row)
            if asset is best:
                self.assetView.setCurrentIndex(self.assetModel.index(rowIndex, 0))

        self.assetView.setVisible(bool(self._release.assets))

        if self._release.assets:
            needed = sum(self.assetView.sizeHintForColumn(i) for i in range(self.assetModel.columnCount()))
            self.widget.setMinimumWidth(max(self.widget.minimumWidth(), needed + 48 + 20))

    def _initLayout(self) -> None:
        self.titleLayout = QHBoxLayout()
        self.titleLayout.setContentsMargins(0, 0, 0, 0)
        self.titleLayout.setSpacing(6)
        self.titleLayout.addWidget(self.versionLabel)
        self.titleLayout.addWidget(self.dateLabel)
        self.titleLayout.addWidget(self.prereleaseLabel)
        self.titleLayout.addStretch(1)
        self.titleLayout.addWidget(self.detailButton)
        self.titleLayout.addWidget(self.sponsorButton)

        self.viewLayout.addLayout(self.titleLayout)
        self.viewLayout.addSpacing(12)
        self.viewLayout.addWidget(self.descriptionEdit)
        self.viewLayout.addWidget(self.assetView)

    def _bind(self) -> None:
        self.detailButton.clicked.connect(lambda: QDesktopServices.openUrl(QUrl(self._release.pageUrl)))
        self.sponsorButton.clicked.connect(lambda: QDesktopServices.openUrl(QUrl(DONATE_URL)))

    def selectedAsset(self) -> ReleaseAsset | None:
        index = self.assetView.currentIndex()
        item = self.assetModel.itemFromIndex(index.siblingAtColumn(0)) if index.isValid() else None
        return item.data(Qt.ItemDataRole.UserRole) if item is not None else None

    def validate(self) -> bool:
        return self.selectedAsset() is not None
