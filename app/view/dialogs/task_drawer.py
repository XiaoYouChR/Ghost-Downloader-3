from __future__ import annotations

from collections.abc import Callable, Hashable, Sequence
from datetime import datetime
from operator import attrgetter
from typing import TYPE_CHECKING, Generic, TypeVar

from PySide6.QtCore import QFileInfo, QSize, Qt, QTimer
from PySide6.QtGui import QColor, QFont, QTextOption
from PySide6.QtWidgets import (
    QApplication, QFileIconProvider, QFrame, QHBoxLayout,
    QSizePolicy, QStackedWidget, QTextEdit, QVBoxLayout, QWidget,
)
from qfluentwidgets import (
    CaptionLabel, FluentIcon, ImageLabel, InfoBar, InfoBarIcon, InfoBarPosition, LineEdit, ProgressBar,
    SegmentedWidget, SimpleCardWidget, StrongBodyLabel, SubtitleLabel, ToolTipFilter,
    TransparentToolButton, isDarkTheme, setFont,
)
from qfluentwidgets.components.dialog_box.mask_dialog_base import MaskDialogBase
from qfluentwidgets.components.widgets.menu import TextEditMenu

from app.checksum import matchChecksum
from app.config.cfg import cfg
from app.format import toReadableSize
from app.i18n import toDurationText, toLocalizedError
from app.models.task import TaskStatus
from app.platform.desktop import revealInFolder
from app.view.components.category_settings import toCategoryName
from app.view.components.scroll_area import FastScrollArea
from app.view.components.table_view import TableColumn, TableModel, TableView

if TYPE_CHECKING:
    from app.models.task import Task

T = TypeVar("T")

DRAWER_WIDTH = 592
CAPTION_WIDTH = 88
MATCH_COLORS = ("#0F7B0F", "#6CCB5F")
ROW_BUTTON_SIZE = 28


def toTimeText(timestamp: int) -> str:
    return datetime.fromtimestamp(timestamp).strftime("%Y-%m-%d %H:%M:%S")


def toCaptionStyle(label: CaptionLabel) -> None:
    label.setFixedWidth(CAPTION_WIDTH)
    label.setTextColor(QColor(96, 96, 96), QColor(206, 206, 206))


class SelectableText(QTextEdit):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.setReadOnly(True)
        policy = QSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        policy.setHeightForWidth(True)
        self.setSizePolicy(policy)
        self.setFrameShape(QFrame.Shape.NoFrame)
        self.setWordWrapMode(QTextOption.WrapMode.WrapAnywhere)
        self.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setStyleSheet(f".SelectableText {{ background: transparent; color: {'white' if isDarkTheme() else 'black'} }}")
        self.document().setDocumentMargin(0)
        setFont(self, 14)

    def text(self) -> str:
        return self.toPlainText()

    def setText(self, text: str) -> None:
        if text != self.toPlainText():
            self.setPlainText(text)
            self.updateGeometry()

    def hasHeightForWidth(self) -> bool:
        return True

    def heightForWidth(self, width: int) -> int:
        # 用 Qt 原生 heightForWidth 在首遍布局即算出真实换行高度，避免开场动画截图后二次跳变
        frame = self.frameWidth() * 2
        document = self.document()
        document.setTextWidth(max(1, width - frame))
        return document.size().toSize().height() + frame

    def sizeHint(self) -> QSize:
        width = self.viewport().width() or self.width() or 200
        return QSize(width, self.heightForWidth(width))

    def minimumSizeHint(self) -> QSize:
        return self.sizeHint()

    def resizeEvent(self, e) -> None:
        super().resizeEvent(e)
        if e.size().width() != e.oldSize().width():
            self.document().setTextWidth(self.viewport().width())

    def contextMenuEvent(self, e) -> None:
        TextEditMenu(self).exec(e.globalPos())

    def focusOutEvent(self, e) -> None:
        super().focusOutEvent(e)
        if e.reason() in (Qt.FocusReason.ActiveWindowFocusReason, Qt.FocusReason.PopupFocusReason):
            return
        cursor = self.textCursor()
        cursor.clearSelection()
        self.setTextCursor(cursor)


class InfoRow(QWidget):
    def __init__(self, caption: str, parent=None):
        super().__init__(parent)
        self.captionLabel = CaptionLabel(caption, self)
        self.valueText = SelectableText(self)
        self.buttonLayout = QHBoxLayout()
        self._initWidget()
        self._initLayout()

    def _initWidget(self) -> None:
        toCaptionStyle(self.captionLabel)

    def _initLayout(self) -> None:
        layout = QHBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(12)
        layout.addWidget(self.captionLabel, 0, Qt.AlignmentFlag.AlignTop)
        layout.addWidget(self.valueText, 1)
        layout.addLayout(self.buttonLayout)
        self.buttonLayout.setSpacing(2)

    def setValue(self, text: str) -> None:
        self.valueText.setText(text)

    def addButton(self, icon, tooltip: str, onClick) -> None:
        button = TransparentToolButton(icon, self)
        button.setFixedSize(ROW_BUTTON_SIZE, ROW_BUTTON_SIZE)
        button.setToolTip(tooltip)
        button.installEventFilter(ToolTipFilter(button))
        button.clicked.connect(onClick)
        self.buttonLayout.addWidget(button, 0, Qt.AlignmentFlag.AlignTop)

    def addCopyButton(self) -> None:
        self.addButton(FluentIcon.COPY, self.tr("复制"),
                       lambda: QApplication.instance().clipboardListener.setText(self.valueText.text()))


class DetailCard(QWidget):
    def __init__(self, title: str, parent=None):
        super().__init__(parent)
        self.titleLabel = StrongBodyLabel(title, self)
        self.card = SimpleCardWidget(self)
        self.bodyLayout = QVBoxLayout(self.card)
        self._initDetailLayout()

    def _initDetailLayout(self) -> None:
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(8)
        layout.addWidget(self.titleLabel)
        layout.addWidget(self.card)
        self.bodyLayout.setContentsMargins(16, 12, 16, 12)
        self.bodyLayout.setSpacing(10)

    def refresh(self) -> None:
        pass


class HeaderCard(QWidget):
    def __init__(self, task: Task, parent=None):
        super().__init__(parent)
        self._task = task
        self.iconLabel = ImageLabel(self)
        self.nameText = SelectableText(self)
        self.statusLabel = CaptionLabel(self)
        self.progressBar = ProgressBar(self)
        self._initWidget()
        self._initLayout()

    def _initWidget(self) -> None:
        setFont(self.nameText, 20, QFont.Weight.DemiBold)
        self.nameText.setText(self._task.name)
        self.refreshIcon()

    def _initLayout(self) -> None:
        textLayout = QVBoxLayout()
        textLayout.setSpacing(4)
        textLayout.addWidget(self.nameText)
        textLayout.addWidget(self.statusLabel)
        textLayout.addWidget(self.progressBar)

        layout = QHBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(16)
        layout.addWidget(self.iconLabel, 0, Qt.AlignmentFlag.AlignTop)
        layout.addLayout(textLayout, 1)

    def refreshIcon(self) -> None:
        self.iconLabel.setPixmap(QFileIconProvider().icon(QFileInfo(self._task.outputPath)).pixmap(48, 48))
        self.iconLabel.setFixedSize(48, 48)

    def refresh(self) -> None:
        progress, speed, received = self._task.currentSnapshot()
        self.progressBar.setVisible(self._task.status != TaskStatus.COMPLETED and self._task.fileSize > 0)
        self.progressBar.setValue(int(progress))
        self.progressBar.setError(self._task.status == TaskStatus.FAILED)
        self.statusLabel.setText(self._toStatusText(speed, received))

    def _toStatusText(self, speed: int, received: int) -> str:
        if self._task.status == TaskStatus.RUNNING:
            if self._task.fileSize > 0 and speed > 0:
                remaining = toDurationText(int((self._task.fileSize - received) / speed))
                return self.tr("速度 {0}/s，已下载 {1} / {2}，剩余 {3}").format(
                    toReadableSize(speed), toReadableSize(received), toReadableSize(self._task.fileSize), remaining)
            if self._task.fileSize > 0:
                return self.tr("正在计算速度，已下载 {0} / {1}").format(
                    toReadableSize(received), toReadableSize(self._task.fileSize))
            if speed > 0:
                return self.tr("速度 {0}/s，已下载 {1}").format(toReadableSize(speed), toReadableSize(received))
            return self.tr("正在计算速度，已下载 {0}").format(toReadableSize(received))
        if self._task.status == TaskStatus.COMPLETED:
            return self.tr("做种中") if self._task.isSeeding else self.tr("已完成")
        if self._task.status == TaskStatus.FAILED:
            return self.tr("失败")
        if self._task.status == TaskStatus.PAUSED:
            return self.tr("已暂停")
        return self.tr("等待中")


class InfoCard(DetailCard):
    def __init__(self, task: Task, categoryService, parent=None):
        super().__init__(self.tr("信息"), parent)
        self._task = task
        self._categoryService = categoryService
        self.urlRow = InfoRow(self.tr("下载链接"), self.card)
        self.pathRow = InfoRow(self.tr("保存位置"), self.card)
        self.sizeRow = InfoRow(self.tr("大小"), self.card)
        self.categoryRow = InfoRow(self.tr("分类"), self.card)
        self.createdRow = InfoRow(self.tr("创建时间"), self.card)
        self.completedRow = InfoRow(self.tr("完成时间"), self.card)
        self._initWidget()
        self._initLayout()

    def _initWidget(self) -> None:
        self.urlRow.addCopyButton()
        self.urlRow.setValue(self._task.url)
        self.pathRow.addCopyButton()
        self.pathRow.addButton(FluentIcon.FOLDER, self.tr("在文件夹中显示"),
                               lambda: revealInFolder(self._task.outputPath))
        self.pathRow.setValue(self._task.outputPath)
        category = self._categoryService.categoryById(self._task.category) if self._task.category else None
        self.categoryRow.setVisible(cfg.isCategoryEnabled.value)
        self.categoryRow.setValue(toCategoryName(category) if category else self.tr("未分类"))
        self.createdRow.setValue(toTimeText(self._task.createdAt))

    def _initLayout(self) -> None:
        for row in (self.urlRow, self.pathRow, self.sizeRow, self.categoryRow, self.createdRow, self.completedRow):
            self.bodyLayout.addWidget(row)

    def refresh(self) -> None:
        self.sizeRow.setVisible(self._task.fileSize > 0)
        self.sizeRow.setValue(toReadableSize(self._task.fileSize))
        self.completedRow.setVisible(bool(self._task.completedAt))
        self.completedRow.setValue(toTimeText(self._task.completedAt) if self._task.completedAt else "")


class ChecksumCard(DetailCard):
    def __init__(self, task: Task, parent=None):
        super().__init__(self.tr("校验值"), parent)
        self._task = task
        self._shownChecksums: dict[str, str] | None = None
        self.rowsLayout = QVBoxLayout()
        self.compareLabel = CaptionLabel(self.tr("比对"), self.card)
        self.expectedEdit = LineEdit(self.card)
        self.pasteButton = TransparentToolButton(FluentIcon.PASTE, self.card)
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        toCaptionStyle(self.compareLabel)
        self.expectedEdit.setPlaceholderText(self.tr("粘贴期望值"))
        self.expectedEdit.setClearButtonEnabled(True)
        self.expectedEdit.installEventFilter(ToolTipFilter(self.expectedEdit))
        self.pasteButton.setFixedSize(ROW_BUTTON_SIZE, ROW_BUTTON_SIZE)
        self.pasteButton.setToolTip(self.tr("粘贴"))
        self.pasteButton.installEventFilter(ToolTipFilter(self.pasteButton))

    def _initLayout(self) -> None:
        compareLayout = QHBoxLayout()
        compareLayout.setSpacing(12)
        compareLayout.addWidget(self.compareLabel)
        compareLayout.addWidget(self.expectedEdit, 1)
        compareLayout.addWidget(self.pasteButton)

        self.rowsLayout.setSpacing(10)
        self.bodyLayout.addLayout(self.rowsLayout)
        self.bodyLayout.addLayout(compareLayout)

    def _bind(self) -> None:
        self.expectedEdit.textChanged.connect(self._refreshMatch)
        self.pasteButton.clicked.connect(self._onPasteClicked)

    def refresh(self) -> None:
        self.setVisible(bool(self._task.checksums))
        if self._shownChecksums == self._task.checksums:
            return
        self._shownChecksums = dict(self._task.checksums)
        while self.rowsLayout.count():
            self.rowsLayout.takeAt(0).widget().deleteLater()
        for algorithm, value in sorted(self._task.checksums.items()):
            row = InfoRow(algorithm.upper(), self.card)
            row.setValue(value)
            row.addCopyButton()
            self.rowsLayout.addWidget(row)
        self._refreshMatch()

    def _refreshMatch(self) -> None:
        expected = self.expectedEdit.text()
        algorithm = matchChecksum(self._task.checksums, expected)
        self.expectedEdit.setError(bool(expected.strip()) and algorithm is None)
        if algorithm:
            self.expectedEdit.setCustomFocusedBorderColor(*MATCH_COLORS)
            self.expectedEdit.setToolTip(self.tr("与 {0} 一致").format(algorithm.upper()))
        else:
            self.expectedEdit.setCustomFocusedBorderColor(QColor(), QColor())
            self.expectedEdit.setToolTip(self.tr("与已计算的校验值都不一致") if expected.strip() else "")

    def _onPasteClicked(self) -> None:
        self.expectedEdit.setText(QApplication.clipboard().text())
        self.expectedEdit.setFocus()


class ErrorBar(QWidget):
    def __init__(self, task: Task, parent=None):
        super().__init__(parent)
        self._task = task
        self.bar: InfoBar | None = None
        self.vBoxLayout = QVBoxLayout(self)
        self.vBoxLayout.setContentsMargins(0, 0, 0, 0)

    def refresh(self) -> None:
        error = self._task.lastError if self._task.status == TaskStatus.FAILED else None
        text = toLocalizedError(error) if error is not None else ""
        self.setVisible(bool(text))
        if self.bar is not None:
            self.bar.deleteLater()
            self.bar = None
        if not text:
            return
        self.bar = InfoBar(InfoBarIcon.ERROR, self.tr("下载失败"), text, Qt.Orientation.Horizontal,
                           isClosable=False, duration=-1, position=InfoBarPosition.NONE, parent=self)
        self.bar.setGraphicsEffect(None)
        self.bar.setFixedWidth(self.width())
        self.bar.textLayout.setStretchFactor(self.bar.titleLabel, 0)
        copyButton = TransparentToolButton(FluentIcon.COPY, self.bar)
        copyButton.setToolTip(self.tr("复制"))
        copyButton.installEventFilter(ToolTipFilter(copyButton))
        copyButton.clicked.connect(lambda: QApplication.clipboard().setText(text))
        self.bar.addWidget(copyButton)
        self.vBoxLayout.addWidget(self.bar)

    def resizeEvent(self, e) -> None:
        super().resizeEvent(e)
        if self.bar is not None:
            self.bar.setFixedWidth(self.width())


def toFileSortKey(file) -> float:
    if not file.selected:
        return -2.0
    if file.completed:
        return 2.0
    return file.downloadedBytes / file.size if file.size > 0 else -1.0


class DetailTab(QWidget):
    def __init__(self, title: str, parent=None):
        super().__init__(parent)
        self.title = title

    def refresh(self) -> None:
        pass


class TableTab(DetailTab, Generic[T]):
    def __init__(
        self,
        title: str,
        columns: Sequence[TableColumn[T]],
        *,
        rowKey: Callable[[T], Hashable] | None = None,
        toolTip: Callable[[T], str] | None = None,
        elideMode: Qt.TextElideMode = Qt.TextElideMode.ElideRight,
        defaultSort: tuple[int, Qt.SortOrder] | None = None,
        idleText: str = "",
        parent=None,
    ):
        super().__init__(title, parent)
        self.model = TableModel(columns, rowKey=rowKey, toolTip=toolTip, parent=self)
        self.table = TableView(self)
        self.idleLabel = CaptionLabel(idleText, self)
        self._elideMode = elideMode
        self._defaultSort = defaultSort
        self._initWidget()
        self._initLayout()

    def _initWidget(self) -> None:
        self.table.setModel(self.model)
        self.table.setTextElideMode(self._elideMode)
        self.table.setBorderVisible(True)
        self.table.setBorderRadius(8)
        if self._defaultSort is not None:
            column, order = self._defaultSort
            self.table.sortByColumn(column, order)
        self.table.hide()
        self.idleLabel.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.idleLabel.setTextColor(QColor(96, 96, 96), QColor(206, 206, 206))

    def _initLayout(self) -> None:
        layout = QVBoxLayout(self)
        layout.setContentsMargins(24, 12, 24, 24)
        layout.setSpacing(0)
        layout.addWidget(self.table, 1)
        layout.addWidget(self.idleLabel, 1)

    def setItems(self, items: Sequence[T]) -> None:
        hasItems = bool(items)
        self.table.setVisible(hasItems)
        self.idleLabel.setVisible(not hasItems)
        self.model.setItems(items)


class FileListCard(TableTab):
    STATUS_COLUMN = 2

    def __init__(self, task: Task, parent=None):
        self._task = task
        self._isLoaded = False
        super().__init__(
            self.tr("文件"),
            [
                TableColumn(self.tr("文件"), self._task.toDisplayPath, stretch=True),
                TableColumn(self.tr("大小"), lambda f: toReadableSize(f.size), sortKey=attrgetter("size"), width=88),
                TableColumn(self.tr("状态"), self._toFileStatusText, sortKey=toFileSortKey, width=80),
            ],
            parent=parent,
        )

    def refresh(self) -> None:
        files = self._task.files or ()
        if not self._isLoaded or len(files) != self.model.rowCount():
            self._isLoaded = True
            self.setItems(files)
            return
        self.table.refreshVisibleRows()
        if self.model.sortColumn == self.STATUS_COLUMN:
            self.model.resort()

    def _toFileStatusText(self, file) -> str:
        if not file.selected:
            return self.tr("未选择")
        if file.completed:
            return self.tr("已完成")
        return f"{file.downloadedBytes * 100 // file.size}%" if file.size > 0 else "--"


class TaskDrawer(MaskDialogBase):
    slideEdge = Qt.Edge.RightEdge

    def __init__(
        self,
        task: Task,
        taskService,
        categoryService,
        detailCards: list[DetailCard],
        detailTabs: list[DetailTab],
        parent,
    ):
        super().__init__(parent)
        self._task = task
        self._taskService = taskService
        self._tabIndexByKey: dict[str, int] = {}
        self.titleLabel = SubtitleLabel(self.tr("任务详情"), self.widget)
        self.closeButton = TransparentToolButton(FluentIcon.CLOSE, self.widget)
        self.headerCard = HeaderCard(task, self.widget)
        self.errorBar = ErrorBar(task, self.widget)
        self.tabBar = SegmentedWidget(self.widget)
        self.stackedWidget = QStackedWidget(self.widget)
        self.scrollArea = FastScrollArea(self.stackedWidget)
        self.scrollWidget = QWidget()
        self.infoCard = InfoCard(task, categoryService, self.scrollWidget)
        self.checksumCard = ChecksumCard(task, self.scrollWidget)
        self.detailCards = detailCards
        self.detailTabs: list[DetailTab] = [
            *([] if len(task.files or []) <= 1 else [FileListCard(task, self.stackedWidget)]),
            *detailTabs,
        ]
        self.refreshTimer = QTimer(self)
        self._initWidget()
        self._initLayout()
        self._bind()
        self._refreshVisible()

    def _initWidget(self) -> None:
        self.setWindowModality(Qt.WindowModality.ApplicationModal)
        self.setClosableOnMaskClicked(True)
        self.setMaskColor(QColor(0, 0, 0, 128) if isDarkTheme() else QColor(0, 0, 0, 102))
        self.setShadowEffect(64, (0, 0), QColor(0, 0, 0, 61))
        self._hBoxLayout.removeWidget(self.widget)
        self.widget.setFocusPolicy(Qt.FocusPolicy.ClickFocus)
        background = "rgb(41, 41, 41)" if isDarkTheme() else "rgb(255, 255, 255)"
        self.widget.setStyleSheet(f"#centerWidget {{ background-color: {background}; border: none; }}")
        self.stackedWidget.setStyleSheet("QStackedWidget { background: transparent; border: none; }")
        self.scrollArea.setWidget(self.scrollWidget)
        self.scrollArea.setWidgetResizable(True)
        self.scrollArea.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.scrollArea.enableTransparentBackground()
        self.scrollWidget.setStyleSheet(".QWidget { background: transparent }")
        self.tabBar.setVisible(bool(self.detailTabs))
        self.refreshTimer.setInterval(1000)

    def _initLayout(self) -> None:
        titleLayout = QHBoxLayout()
        titleLayout.setContentsMargins(24, 24, 24, 8)
        titleLayout.addWidget(self.titleLabel)
        titleLayout.addStretch()
        titleLayout.addWidget(self.closeButton)

        topLayout = QVBoxLayout()
        topLayout.setContentsMargins(24, 8, 24, 0)
        topLayout.setSpacing(12)
        topLayout.addWidget(self.headerCard)
        topLayout.addWidget(self.errorBar)
        topLayout.addWidget(self.tabBar)

        scrollLayout = QVBoxLayout(self.scrollWidget)
        # 扣掉视口给滚动条让出的宽度，和标题栏对齐
        scrollLayout.setContentsMargins(24, 12, 24 - self.scrollArea.viewportMargins().right(), 24)
        scrollLayout.setSpacing(20)
        for card in (self.infoCard, self.checksumCard, *self.detailCards):
            scrollLayout.addWidget(card)
        scrollLayout.addStretch()

        self.stackedWidget.addWidget(self.scrollArea)
        self._tabIndexByKey["overview"] = 0
        self.tabBar.addItem("overview", self.tr("概览"))
        for i, tab in enumerate(self.detailTabs):
            key = f"tab_{i}"
            self._tabIndexByKey[key] = self.stackedWidget.addWidget(tab)
            self.tabBar.addItem(key, tab.title)
        # SegmentedItem 默认纵向 Fixed，混排中英文时英文项略矮会导致高亮底块与底部指示条错位
        for item in self.tabBar.items.values():
            item.setSizePolicy(item.sizePolicy().horizontalPolicy(), QSizePolicy.Policy.Expanding)
        self.tabBar.setCurrentItem("overview")

        layout = QVBoxLayout(self.widget)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)
        layout.addLayout(titleLayout)
        layout.addLayout(topLayout)
        layout.addWidget(self.stackedWidget, 1)

    def _bind(self) -> None:
        self.finished.connect(self.deleteLater)
        self.closeButton.clicked.connect(self.reject)
        self.tabBar.currentItemChanged.connect(self._onTabChanged)
        self.refreshTimer.timeout.connect(self._onTick)
        self._taskService.taskRemoved.connect(self._onTaskRemoved, owner=self)
        self._taskService.checksumCompleted.connect(self._onChecksumCompleted, owner=self)
        for signal in (
            self._taskService.taskStarted,
            self._taskService.taskPaused,
            self._taskService.taskCompleted,
            self._taskService.taskFailed,
            self._taskService.seedingStarted,
            self._taskService.seedingStopped,
        ):
            signal.connect(self._onTaskStateChanged, owner=self)

    def _activeTab(self) -> DetailTab | None:
        widget = self.stackedWidget.currentWidget()
        return widget if isinstance(widget, DetailTab) else None

    def _refreshActiveTab(self, *, isTick: bool = False) -> None:
        tab = self._activeTab()
        if tab is not None:
            tab.refresh()
            return
        if not isTick:
            self.infoCard.refresh()
            self.checksumCard.refresh()
        for card in self.detailCards:
            card.refresh()

    def _refreshVisible(self) -> None:
        self.headerCard.refresh()
        self.errorBar.refresh()
        self._refreshActiveTab()

    def _onTick(self) -> None:
        self.headerCard.refresh()
        self._refreshActiveTab(isTick=True)

    def _onTabChanged(self, routeKey: str) -> None:
        self.stackedWidget.setCurrentIndex(self._tabIndexByKey[routeKey])
        self._refreshActiveTab()

    def _syncTimer(self) -> None:
        isLive = self.isVisible() and (self._task.status == TaskStatus.RUNNING or self._task.isSeeding)
        if isLive and not self.refreshTimer.isActive():
            self.refreshTimer.start()
        elif not isLive and self.refreshTimer.isActive():
            self.refreshTimer.stop()

    def _onTaskStateChanged(self, task: Task) -> None:
        if task is not self._task:
            return
        if task.status == TaskStatus.COMPLETED:
            self.headerCard.refreshIcon()
        self._refreshVisible()
        self._syncTimer()

    def _onChecksumCompleted(self, task: Task, _algorithm: str) -> None:
        if task is self._task and self._activeTab() is None:
            self.checksumCard.refresh()

    def _onTaskRemoved(self, taskId: str) -> None:
        if taskId == self._task.taskId:
            self.reject()

    def _toDrawerWidth(self) -> int:
        return min(DRAWER_WIDTH, self.width())

    def showEvent(self, e) -> None:
        super().showEvent(e)
        self._syncTimer()

    def hideEvent(self, e) -> None:
        super().hideEvent(e)
        self._syncTimer()

    def done(self, code: int) -> None:
        self.refreshTimer.stop()
        super().done(code)

    def resizeEvent(self, e) -> None:
        super().resizeEvent(e)
        width = self._toDrawerWidth()
        self.widget.setGeometry(self.width() - width, 0, width, self.height())
