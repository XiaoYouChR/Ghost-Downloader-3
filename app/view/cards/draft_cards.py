from __future__ import annotations

from typing import TYPE_CHECKING

from PySide6.QtCore import QEvent, QFileInfo, QSignalBlocker, Qt, Signal
from PySide6.QtGui import QColor, QPainter
from PySide6.QtWidgets import QFileIconProvider, QHBoxLayout, QWidget
from qfluentwidgets import (
    Action, BodyLabel, FluentIcon, IconWidget, ImageLabel, LineEdit, RoundMenu,
    ToolTipFilter, TransparentToolButton, isDarkTheme, setFont,
)

from app.config.cfg import cfg
from app.platform.filesystem import splitStemExt
from app.format import toReadableSize
from app.view.components.category_settings import toCategoryName
from app.view.components.labels import EditableLabel, ElidedLabel

if TYPE_CHECKING:
    from collections.abc import Callable
    from app.models.task import Task
    from app.services.category_service import CategoryService
    from app.services.coroutine_runner import CoroutineRunner
    from app.view.dialogs.file_select import FileSelectDialog


class DraftCard(QWidget):
    categoryPicked = Signal(str)
    editRequested = Signal()

    def __init__(
        self,
        task: Task,
        categoryService: CategoryService,
        coroutineRunner: CoroutineRunner,
        probeConflict: Callable[[Task], str | None],
        parent: QWidget | None = None,
    ):
        super().__init__(parent)
        self._task = task
        self._categoryService = categoryService
        self._coroutineRunner = coroutineRunner
        self._probeConflict = probeConflict

        self.iconLabel = ImageLabel(self)
        self.iconLabel.setImage(QFileIconProvider().icon(QFileInfo(task.name)).pixmap(16, 16))
        self.iconLabel.setFixedSize(16, 16)
        self.nameLabel = EditableLabel(task.name, self)
        self.nameEdit = LineEdit(self)
        self.sizeLabel = BodyLabel(toReadableSize(task.fileSize) if task.fileSize > 1 else "--", self)
        self.conflictIcon = IconWidget(FluentIcon.INFO, self)
        self.categoryButton = TransparentToolButton(self)
        self.editButton = TransparentToolButton(FluentIcon.SETTING, self)

        self._initWidget()
        self._initLayout()
        self.layout().addWidget(self.editButton)
        self.layout().addWidget(self.categoryButton)
        self._bind()

    def _initWidget(self) -> None:
        from PySide6.QtWidgets import QSizePolicy
        self.setFixedHeight(35)
        self.nameLabel.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        self.nameEdit.setText(self._task.name)
        self.nameEdit.hide()
        self.nameEdit.installEventFilter(self)
        self.categoryButton.setFixedSize(28, 28)
        self.categoryButton.installEventFilter(ToolTipFilter(self.categoryButton))
        self.editButton.setFixedSize(28, 28)
        self.editButton.setToolTip(self.tr("编辑任务参数"))
        self.editButton.installEventFilter(ToolTipFilter(self.editButton))
        self.editButton.setVisible(self._task.canEdit)
        self.conflictIcon.setFixedSize(16, 16)
        self.conflictIcon.setToolTip(self.tr("下载目录中已有同名文件，下载时按设置处理"))
        self.conflictIcon.installEventFilter(ToolTipFilter(self.conflictIcon))
        self._refreshCategoryButton()
        self._refreshConflictIcon()

    def _initLayout(self) -> None:
        layout = QHBoxLayout(self)
        layout.setContentsMargins(10, 2, 10, 2)
        layout.setSpacing(12)
        layout.addWidget(self.iconLabel)
        layout.addWidget(self.nameLabel, 1)
        layout.addWidget(self.nameEdit, 1)
        layout.addWidget(self.conflictIcon)
        layout.addWidget(self.sizeLabel)

    def _bind(self) -> None:
        self.nameLabel.editRequested.connect(self._onNameEditRequested)
        self.nameEdit.editingFinished.connect(self._onNameEdited)
        self.editButton.clicked.connect(self.editRequested.emit)
        self.categoryButton.clicked.connect(self._showCategoryMenu)
        cfg.isCategoryEnabled.valueChanged.connect(self._refreshCategoryButton)

    def _refreshConflictIcon(self) -> None:
        self.conflictIcon.setVisible(self._probeConflict(self._task) is not None)

    def _refreshFileIcon(self) -> None:
        self.iconLabel.setImage(QFileIconProvider().icon(QFileInfo(self._task.name)).pixmap(16, 16))
        self.iconLabel.setFixedSize(16, 16)

    def _onNameEditRequested(self) -> None:
        self.nameLabel.hide()
        self.nameEdit.setText(self._task.name)
        self.nameEdit.show()
        self.nameEdit.setFocus()
        stem, _ = splitStemExt(self._task.name)
        self.nameEdit.setSelection(0, len(stem))

    def eventFilter(self, obj, event: QEvent) -> bool:
        if (
            obj is self.nameEdit
            and event.type() == QEvent.Type.KeyPress
            and event.key() == Qt.Key.Key_Escape
        ):
            with QSignalBlocker(self.nameEdit):
                self.nameEdit.hide()
            self.nameLabel.show()
            return True
        return super().eventFilter(obj, event)

    def _onNameEdited(self) -> None:
        newName = self.nameEdit.text().strip()
        if newName and newName != self._task.name:
            self._task.setName(newName)
            self.nameLabel.setText(self._task.name)
            self.nameEdit.setText(self._task.name)
            self._refreshFileIcon()
            self._refreshCategoryButton()
            self._refreshConflictIcon()
        self.nameEdit.hide()
        self.nameLabel.show()

    def _refreshCategoryButton(self) -> None:
        if not cfg.isCategoryEnabled.value:
            self.categoryButton.hide()
            return
        category = self._categoryService.categoryById(self._categoryService.categoryOf(self._task))
        if category:
            self.categoryButton.setIcon(getattr(FluentIcon, category.icon, FluentIcon.TAG))
            self.categoryButton.setToolTip(toCategoryName(category))
        else:
            self.categoryButton.setIcon(FluentIcon.TAG)
            self.categoryButton.setToolTip(self.tr("未分类"))
        self.categoryButton.show()

    def _showCategoryMenu(self) -> None:
        menu = RoundMenu(parent=self)
        uncategorized = Action(FluentIcon.TAG, self.tr("未分类"), self)
        uncategorized.triggered.connect(lambda: self._onCategoryPicked(""))
        menu.addAction(uncategorized)
        menu.addSeparator()
        for category in self._categoryService.categories():
            cid = category.categoryId
            icon = getattr(FluentIcon, category.icon, FluentIcon.TAG)
            action = Action(icon, toCategoryName(category), self)
            action.triggered.connect(lambda _=False, c=cid: self._onCategoryPicked(c))
            menu.addAction(action)
        menu.exec(self.categoryButton.mapToGlobal(self.categoryButton.rect().bottomLeft()))

    def _onCategoryPicked(self, categoryId: str) -> None:
        self._task.category = categoryId
        self._refreshCategoryButton()
        self._refreshConflictIcon()
        self.categoryPicked.emit(categoryId)

    @property
    def task(self) -> Task:
        return self._task

    def paintEvent(self, e) -> None:
        painter = QPainter(self)
        painter.fillRect(0, 0, self.width(), 1, QColor(0, 0, 0, 96 if isDarkTheme() else 24))


class MultiFileDraftCard(DraftCard):
    fileSelectDialog: type[FileSelectDialog] | None = None

    def _initWidget(self) -> None:
        super()._initWidget()
        self._selectFilesButton = None
        if self._task.files and len(self._task.files) > 1:
            self._selectFilesButton = TransparentToolButton(FluentIcon.LIBRARY, self)
            self._selectFilesButton.setFixedSize(28, 28)
            self._selectFilesButton.setToolTip(self.tr("选择文件"))
            self._selectFilesButton.installEventFilter(ToolTipFilter(self._selectFilesButton))
        self._refreshSummary()

    def _initLayout(self) -> None:
        super()._initLayout()
        if self._selectFilesButton is not None:
            self.layout().addWidget(self._selectFilesButton)

    def _bind(self) -> None:
        super()._bind()
        if self._selectFilesButton is not None:
            self._selectFilesButton.clicked.connect(self._onSelectFilesClicked)

    def _onSelectFilesClicked(self) -> None:
        dialog = self.fileSelectDialog(self.task, self._categoryService, self.window())
        try:
            if dialog.exec():
                self.task.setSelection(dialog.selectedIndexes())
                self._refreshSummary()
        finally:
            dialog.deleteLater()

    def _refreshSummary(self) -> None:
        if not self._task.files or len(self._task.files) <= 1:
            self.sizeLabel.setText(toReadableSize(self._task.fileSize))
            return
        selected = sum(1 for f in self._task.files if f.selected)
        self.sizeLabel.setText(
            self.tr("{0}/{1} 个文件 · {2}").format(
                selected, len(self._task.files), toReadableSize(self._task.fileSize)
            )
        )


class FailedDraftCard(QWidget):
    refreshRequested = Signal()

    def __init__(self, url: str, reason: str, parent=None):
        super().__init__(parent)
        self.iconLabel = ImageLabel(self)
        self.urlLabel = ElidedLabel(url, self)
        self.reasonLabel = ElidedLabel(reason, self)
        self.refreshButton = TransparentToolButton(FluentIcon.SYNC, self)

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        from PySide6.QtWidgets import QSizePolicy
        self.setFixedHeight(35)
        self.iconLabel.setImage(QFileIconProvider().icon(QFileIconProvider.IconType.File).pixmap(16, 16))
        self.iconLabel.setFixedSize(16, 16)
        self.urlLabel.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        setFont(self.reasonLabel, 12)
        self.reasonLabel.setTextColor(QColor(196, 43, 28), QColor(255, 153, 164))
        self.reasonLabel.setMaximumWidth(260)
        self.refreshButton.setFixedSize(28, 28)
        self.refreshButton.setToolTip(self.tr("重试"))
        self.refreshButton.installEventFilter(ToolTipFilter(self.refreshButton))

    def _initLayout(self) -> None:
        layout = QHBoxLayout(self)
        layout.setContentsMargins(10, 2, 10, 2)
        layout.setSpacing(12)
        layout.addWidget(self.iconLabel)
        layout.addWidget(self.urlLabel, 1)
        layout.addWidget(self.reasonLabel)
        layout.addWidget(self.refreshButton)

    def _bind(self) -> None:
        self.refreshButton.clicked.connect(self.refreshRequested)

    def paintEvent(self, e) -> None:
        painter = QPainter(self)
        painter.fillRect(0, 0, self.width(), 1, QColor(0, 0, 0, 96 if isDarkTheme() else 24))
