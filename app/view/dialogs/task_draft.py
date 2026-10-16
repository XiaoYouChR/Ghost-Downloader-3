from __future__ import annotations

import os
from pathlib import Path
from typing import TYPE_CHECKING

from PySide6.QtCore import QEvent, QPoint, QRect, Qt, QTimer
from PySide6.QtGui import QColor, QPainter, QTextCursor, QTextOption
from PySide6.QtWidgets import QApplication, QDialog, QFileDialog, QHBoxLayout, QSizePolicy, QVBoxLayout
from qframelesswindow import FramelessDialog
from qframelesswindow.titlebar.title_bar_buttons import TitleBarButton, TitleBarButtonState
from qfluentwidgets import (
    FluentIcon, FluentStyleSheet, FluentTitleBar,
    IndeterminateProgressBar, InfoBar, InfoBarIcon, InfoBarPosition,
    MessageBoxBase, PrimarySplitPushButton, PushButton, SubtitleLabel,
    ToolTipFilter,
)

from app.config.cfg import cfg
from app.platform.desktop import raiseWindow, setWindowPinned
from app.view.cards.draft_cards import FailedDraftCard
from app.view.components.card_groups import DraftCardGroup, OptionCardGroup
from app.view.components.editors import AutoSizingEdit, addRecentFolder
from app.view.components.option_cards import OutputFolderCard, SubworkerCountCard
from app.i18n import toLocalizedError

if TYPE_CHECKING:
    from app.models.task import Task, TaskError
    from app.services.task_draft import TaskDraft


class PinButton(TitleBarButton):

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setCheckable(True)

    def mouseReleaseEvent(self, e) -> None:
        super().mouseReleaseEvent(e)
        self.setState(
            TitleBarButtonState.HOVER if self.rect().contains(e.position().toPoint()) else TitleBarButtonState.NORMAL
        )

    def paintEvent(self, e) -> None:
        painter = QPainter(self)
        painter.setRenderHints(QPainter.RenderHint.Antialiasing)
        _, bgColor = self._getColors()
        if self.isChecked() and self._state == TitleBarButtonState.NORMAL:
            bgColor = self._hoverBgColor
        painter.fillRect(self.rect(), bgColor)

        icon = FluentIcon.UNPIN if self.isChecked() else FluentIcon.PIN
        size = 12
        rect = QRect((self.width() - size) // 2, (self.height() - size) // 2, size, size)
        icon.render(painter, rect)


class StandaloneWrapper(FramelessDialog):

    def __init__(self, dialog: TaskDraftDialog):
        super().__init__()
        self._dialog = dialog
        self.contentLayout = QVBoxLayout(self)
        self.pinButton: PinButton | None = None

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        titleBar = FluentTitleBar(self)
        self.setTitleBar(titleBar)
        self.titleBar.maxBtn.hide()
        self.titleBar.iconLabel.hide()
        self.titleBar.setDoubleClickEnabled(False)
        self.titleBar.setFixedHeight(30)
        if os.environ.get("XDG_SESSION_TYPE") != "wayland" and not os.environ.get("WAYLAND_DISPLAY"):
            self.pinButton = PinButton(self.titleBar)
            self.pinButton.setChecked(cfg.isDraftPinned.value)
            self.pinButton.setToolTip(self.tr("取消置顶") if cfg.isDraftPinned.value else self.tr("置顶"))
            self.pinButton.installEventFilter(ToolTipFilter(self.pinButton))
        FluentStyleSheet.DIALOG.apply(self)

    def _initLayout(self) -> None:
        if self.pinButton is not None:
            self.titleBar.buttonLayout.insertWidget(0, self.pinButton)
        self.contentLayout.setContentsMargins(0, 30, 0, 0)
        self.contentLayout.setSpacing(0)

    def _bind(self) -> None:
        if self.pinButton is not None:
            self.pinButton.toggled.connect(self._onPinToggled)

    def _onPinToggled(self, isPinned: bool) -> None:
        self.pinButton.setToolTip(self.tr("取消置顶") if isPinned else self.tr("置顶"))
        cfg.set(cfg.isDraftPinned, isPinned)
        setWindowPinned(self, isPinned)

    def setContent(self, widget) -> None:
        self.contentLayout.addWidget(widget)

    def takeContent(self, widget) -> None:
        self.contentLayout.removeWidget(widget)

    def showEvent(self, e) -> None:
        super().showEvent(e)
        if self.pinButton is not None and self.pinButton.isChecked():
            setWindowPinned(self, True)

    def event(self, e) -> bool:
        isHandled = super().event(e)
        if e.type() == QEvent.Type.LayoutRequest:
            self._refreshHeight()
        return isHandled

    def _refreshHeight(self) -> None:
        available = self.screen().availableGeometry()
        height = min(self.contentLayout.sizeHint().height(), available.height())
        self.setFixedHeight(height)
        self.move(self.x(), min(self.y(), available.bottom() - height + 1))

    def reject(self) -> None:
        self._dialog.reject()

    def closeEvent(self, event) -> None:
        event.ignore()
        self._dialog.reject()


class TaskDraftDialog(MessageBoxBase):

    def __init__(self, draft: TaskDraft, featureService, categoryService, parent=None):
        super().__init__(parent)
        self._draft = draft
        self._featureService = featureService
        self._categoryService = categoryService
        self._parseTimer = QTimer(self, singleShot=True)
        self._standaloneWrapper = StandaloneWrapper(self)
        self.destroyed.connect(self._standaloneWrapper.deleteLater)
        self._isStandalone = False
        self._dragPos = QPoint()
        self.titleLabel = SubtitleLabel(self.tr("添加任务"), self)
        self.urlEdit = AutoSizingEdit(self)
        self.progressBar = IndeterminateProgressBar(self)
        self.draftGroup = DraftCardGroup(self)
        self.optionGroup = OptionCardGroup(self)
        self.batchButton = PushButton(FluentIcon.COPY, self.tr("批量添加"), self)
        self.importButton = PushButton(FluentIcon.FOLDER_ADD, self.tr("导入文件"), self)
        self.headerLayout = QHBoxLayout()

        self._initWidget()
        self._initLayout()
        self._bind()

    @property
    def isActive(self) -> bool:
        return self.isVisible() or (self._isStandalone and self._standaloneWrapper.isVisible())

    def _initWidget(self) -> None:
        self.hide()
        self._standaloneWrapper.setWindowTitle(self.titleLabel.text())
        self.widget.setFixedWidth(700)
        self.urlEdit.setPlaceholderText(self.tr("添加多个下载链接时，请确保每行只有一个下载链接"))
        self.urlEdit.setWordWrapMode(QTextOption.WrapMode.NoWrap)
        self.progressBar.hide()
        self._fileTypes = self._featureService.fileTypes()
        self.importButton.setVisible(bool(self._fileTypes))

        self.buttonLayout.removeWidget(self.yesButton)
        self.yesButton.hide()
        self.yesButton.deleteLater()
        self.yesButton = None
        self.downloadButton = PrimarySplitPushButton(self.tr("下载"), self.buttonGroup)
        self.downloadButton.setDropIcon(FluentIcon.HISTORY)
        self.downloadButton.dropButton.setToolTip(self.tr("稍后下载"))
        self.downloadButton.dropButton.installEventFilter(ToolTipFilter(self.downloadButton.dropButton))
        self.downloadButton.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
        self.downloadButton.button.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
        self.downloadButton.hBoxLayout.setAlignment(self.downloadButton.button, Qt.AlignmentFlag(0))
        self.buttonLayout.insertWidget(0, self.downloadButton, 1, Qt.AlignmentFlag.AlignVCenter)
        self.cancelButton.setText(self.tr("取消"))

        self.optionGroup.addCard(OutputFolderCard(self.optionGroup))
        self.subworkerCountCard = SubworkerCountCard(self.optionGroup)
        self.optionGroup.addCard(self.subworkerCountCard)

    def _initLayout(self) -> None:
        self.headerLayout.addWidget(self.titleLabel)
        self.headerLayout.addStretch(1)
        self.headerLayout.addWidget(self.batchButton)
        self.headerLayout.addWidget(self.importButton)
        self.viewLayout.addLayout(self.headerLayout)
        self.viewLayout.addWidget(self.urlEdit)
        self.viewLayout.addWidget(self.progressBar)
        self.viewLayout.addWidget(self.draftGroup)
        self.viewLayout.addWidget(self.optionGroup)

    def _bind(self) -> None:
        self._parseTimer.setInterval(1000)
        self._parseTimer.timeout.connect(self._onParseNeeded)
        self.urlEdit.textChanged.connect(self._parseTimer.start)
        self.subworkerCountCard.slider.valueChanged.connect(
            lambda _: self._draft.setBaseOptions(self.optionGroup.options())
        )

        self._draft.parsingBusyChanged.connect(self.progressBar.setVisible, owner=self)
        self._draft.parseSucceeded.connect(self._onParseSucceeded, owner=self)
        self._draft.parseFailed.connect(self._onParseFailed, owner=self)
        self.draftGroup.refreshRequested.connect(self._draft.refreshFailed)
        self._draft.itemsChanged.connect(self._onItemsChanged, owner=self)
        self._draft.itemsCleared.connect(self._onCleared, owner=self)

        self.downloadButton.clicked.connect(self._accept)
        self.downloadButton.dropDownClicked.connect(lambda: self._accept(autoStart=False))
        self.batchButton.clicked.connect(self._onBatchClicked)
        self.importButton.clicked.connect(self._onImportClicked)

    def showStandalone(self) -> None:
        if not self.isActive:
            self.optionGroup.reset()

        if self._isStandalone and self._standaloneWrapper.isVisible():
            raiseWindow(self._standaloneWrapper)
            self.urlEdit.setFocus()
            self.urlEdit.moveCursor(QTextCursor.MoveOperation.End)
            return

        if self.isVisible() and not self._isStandalone:
            self.setGraphicsEffect(None)
            self.widget.setGraphicsEffect(None)
            QDialog.done(self, QDialog.DialogCode.Rejected)

        if not self._isStandalone:
            self._toStandalone()

        raiseWindow(self._standaloneWrapper)

        if not self.urlEdit.toPlainText().strip():
            urls = self._clipboardUrls()
            if urls:
                self.urlEdit.appendPlainText("\n".join(urls))
        self.urlEdit.setFocus()
        self.urlEdit.moveCursor(QTextCursor.MoveOperation.End)

    def showMask(self) -> int:
        if not self.isActive:
            self.optionGroup.reset()
        if self._isStandalone:
            self._toMask()

        parent = self.parentWidget()
        if parent is not None:
            self.setGeometry(0, 0, parent.width(), parent.height())
            self.windowMask.resize(self.size())
        self.setShadowEffect(60, (0, 10), QColor(0, 0, 0, 50))
        self.setMaskColor(QColor(0, 0, 0, 76))

        if not self.urlEdit.toPlainText().strip():
            urls = self._clipboardUrls()
            if urls:
                self.urlEdit.appendPlainText("\n".join(urls))
        self.urlEdit.setFocus()
        self.urlEdit.moveCursor(QTextCursor.MoveOperation.End)

        return self.exec()

    def addUrls(self, urls: list[str]) -> None:
        if not urls:
            return
        existing = set(self._urls())
        toAdd = [stripped for u in urls if (stripped := u.strip()) and stripped not in existing]
        if not toAdd:
            return
        self.urlEdit.appendPlainText("\n".join(toAdd))
        self._parseTimer.stop()
        self._onParseNeeded()

    def addParsedTasks(self, tasks: list[Task], error: TaskError | None = None) -> None:
        if not tasks:
            return
        newUrls = self._draft.addParsedTasks(tasks)
        if newUrls:
            self.urlEdit.appendPlainText("\n".join(newUrls))
        self._parseTimer.stop()
        if error is not None:
            QTimer.singleShot(0, lambda: self._showAddError(tasks, error))

    def done(self, code: int, autoStart=True) -> None:
        if code == QDialog.DialogCode.Accepted:
            self._draft.confirm(autoStart=autoStart)
            if self._draft.urls():
                self.urlEdit.setPlainText("\n".join(self._draft.urls()))
                return
            addRecentFolder(str(self.optionGroup.options()["outputFolder"]))
        else:
            self._draft.clear()

        self.urlEdit.clear()
        self._parseTimer.stop()
        self.draftGroup.clear()
        self.draftGroup.updateStats(0, 0, 0)

        if self._isStandalone:
            self._standaloneWrapper.hide()
        else:
            super().done(code)

    def validate(self) -> bool:
        self._parseTimer.stop()
        self._onParseNeeded()
        return self._draft.canConfirm()

    def eventFilter(self, obj, event: QEvent):
        if obj is not self.windowMask:
            return super().eventFilter(obj, event)

        if event.type() == QEvent.Type.MouseButtonPress and event.button() == Qt.MouseButton.LeftButton:
            self._dragPos = event.pos()
            return True

        if event.type() == QEvent.Type.MouseMove and not self._dragPos.isNull():
            window = self.window()
            if window.isMaximized():
                window.showNormal()
            position = window.pos() + event.pos() - self._dragPos
            position.setX(max(0, position.x()))
            position.setY(max(0, position.y()))
            window.move(position)
            return True

        if event.type() == QEvent.Type.MouseButtonRelease:
            self._dragPos = QPoint()

        return super().eventFilter(obj, event)

    def _toStandalone(self) -> None:
        self._hBoxLayout.removeWidget(self.widget)
        self._standaloneWrapper.setContent(self.widget)
        self.widget.setStyleSheet("#centerWidget { border: none; border-radius: 0; }")
        self.widget.setMaximumWidth(16777215)
        self.widget.show()
        self._isStandalone = True

    def _toMask(self) -> None:
        self._standaloneWrapper.hide()
        self._standaloneWrapper.takeContent(self.widget)
        self.widget.setStyleSheet("")
        self.widget.setMaximumWidth(700)
        self._hBoxLayout.addWidget(self.widget, 1, Qt.AlignmentFlag.AlignCenter)
        self.widget.show()
        self._isStandalone = False

    def _accept(self, autoStart=True) -> None:
        if self.validate():
            self.done(QDialog.DialogCode.Accepted, autoStart=autoStart)

    def _onParseNeeded(self) -> None:
        self._draft.setBaseOptions(self.optionGroup.options())
        self._draft.setUrls(self._urls())

    def _onParseSucceeded(self, url: str, task: Task) -> None:
        card = self._featureService.draftCard(task, self.draftGroup)
        card.categoryPicked.connect(lambda cid: self._draft.setUrlCategory(url, cid))
        card.editRequested.connect(lambda u=url: self._onEditRequested(u))
        self.draftGroup.addCard(url, card)
        self._refreshStats()

    def _dialogParent(self):
        return self._standaloneWrapper if self._isStandalone else self.window()

    def _onEditRequested(self, url: str) -> None:
        from app.view.dialogs.edit_task import DraftEditDialog

        task = self._draft.taskByUrl(url)
        if task is None:
            return
        parent = self._dialogParent()
        dialog = DraftEditDialog(task, self._featureService.optionCards(task, parent), parent)
        dialog.exec()
        dialog.deleteLater()

    def _onParseFailed(self, url: str, error: TaskError) -> None:
        if url not in self._urls():
            self.urlEdit.appendPlainText(url)
        card = FailedDraftCard(url, toLocalizedError(error), self.draftGroup)
        card.refreshRequested.connect(lambda: self._draft.refresh(url))
        self.draftGroup.addCard(url, card)
        self._refreshStats()

    def _showAddError(self, tasks: list[Task], error: TaskError) -> None:
        bar = InfoBar(
            icon=InfoBarIcon.ERROR,
            title=self.tr("无法添加任务"),
            content=toLocalizedError(error),
            orient=Qt.Orientation.Horizontal,
            isClosable=True,
            duration=-1,
            position=InfoBarPosition.BOTTOM_RIGHT,
            parent=self._standaloneWrapper if self._isStandalone else self,
        )
        if any(task.outputFolder.is_relative_to(cfg.downloadFolder.value) for task in tasks):
            button = PushButton(self.tr("更改默认文件夹"))
            button.clicked.connect(lambda: self._onChangeDefaultFolderClicked(bar))
            bar.addWidget(button)
        bar.show()

    def _onChangeDefaultFolderClicked(self, bar: InfoBar) -> None:
        folder = QFileDialog.getExistingDirectory(self._dialogParent(), self.tr("选择默认下载文件夹"), str(Path.home()))
        if not folder:
            return
        cfg.set(cfg.downloadFolder, folder)
        addRecentFolder(folder)
        self.optionGroup.reset()
        bar.close()

    def _onItemsChanged(self) -> None:
        self.draftGroup.setUrls([item.url for item in self._draft.items() if item.task or item.error])
        self._refreshStats()

    def _onCleared(self) -> None:
        self.draftGroup.clear()
        self.draftGroup.updateStats(0, 0, 0)

    def _refreshStats(self) -> None:
        tasks = [self._draft.taskByUrl(url) for url in self._draft.urls()]
        successCount = sum(1 for t in tasks if t is not None)
        totalSize = sum(t.fileSize for t in tasks if t is not None and t.fileSize > 0)
        self.draftGroup.updateStats(successCount, self._draft.failCount(), totalSize)

    def _urls(self) -> list[str]:
        text = self.urlEdit.toPlainText()
        if not text:
            return []
        return [line.strip() for line in text.splitlines() if line.strip()]

    def _clipboardUrls(self) -> list[str]:
        text = QApplication.clipboard().text()
        return [url for line in text.splitlines()
                if (url := line.strip()) and self._featureService.match(url)]

    def _onBatchClicked(self) -> None:
        from app.view.dialogs.batch_url import BatchUrlDialog
        dialog = BatchUrlDialog(self._dialogParent())
        if dialog.exec() == QDialog.DialogCode.Accepted:
            self.addUrls(dialog.urls())
        dialog.deleteLater()

    def _onImportClicked(self) -> None:
        globs = [f"*{ext}" for ft in self._fileTypes for ext in ft.extensions]
        nameFilters = [self.tr("所有可导入文件 ({0})").format(" ".join(globs))]
        nameFilters += [
            f"{ft.displayName} ({' '.join(f'*{ext}' for ext in ft.extensions)})"
            for ft in self._fileTypes
        ]
        paths, _ = QFileDialog.getOpenFileNames(self._dialogParent(), self.tr("导入文件"), "", ";;".join(nameFilters))
        if paths:
            self.addUrls([Path(p).as_uri() for p in paths])
