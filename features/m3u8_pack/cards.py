from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

from PySide6.QtCore import QCoreApplication
from PySide6.QtGui import QColor
from PySide6.QtWidgets import QFileDialog, QHBoxLayout, QVBoxLayout
from qfluentwidgets import (
    BodyLabel, ComboBox, CompactSpinBox, FluentIcon, IconWidget, PrimaryToolButton, PushButton, ToolTipFilter,
    TransparentToolButton,
)

from app.format import toReadableSize
from app.models.task import TaskStatus
from app.view.cards.draft_cards import DraftCard
from app.view.cards.task_cards import (
    TaskCard, FieldSpec, ButtonSpec, ButtonState, SPEED_FIELD, ETA_FIELD,
)
from app.view.components.editors import AutoSizingEdit
from app.view.components.option_cards import OptionCard
from app.view.components.range_slider import RangeSlider
from app.view.components.track_bar import TrackBar, TrackButton
from app.view.dialogs.subtitle_select import SubtitleSelectDialog
from ffmpeg_pack.cards import parseTimeInput
from .task import subtitleChoices, toDraftSummary

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from .manifest import DrmInfo
    from .task import M3U8Task


def toTrimTimeText(seconds: int) -> str:
    total = max(0, int(seconds))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


class M3U8DraftCard(DraftCard):

    def _initWidget(self) -> None:
        super()._initWidget()
        task: M3U8Task = self._task
        step = task.mainStep

        self._drmButton = TransparentToolButton(FluentIcon.CERTIFICATE, self)
        self._drmButton.setFixedSize(28, 28)
        self._drmButton.installEventFilter(ToolTipFilter(self._drmButton))

        self._trackBar = TrackBar(self)
        hasAudio = bool(task.audioTracks)
        showVideo = len(task.streams) > 1 or hasAudio
        hasSubtitles = bool(subtitleChoices(task))

        videoOptions = [("best", self.tr("最佳画质")), *((t.selector, t.label) for t in task.streams)]
        audioOptions = [
            ("all", self.tr("全部音轨")),
            ("best", self.tr("最佳音轨")),
            *((t.selector, t.label) for t in task.audioTracks),
        ]
        selectedVideo = (step.selectVideo or "best") if step is not None else "best"
        selectedAudio = (step.selectAudio or "all") if step is not None else "all"

        self._trackBar.coverButton.setTrackEnabled(False)
        self._trackBar.coverButton.hide()

        if hasAudio:
            self._trackBar.videoButton.setChecked(selectedVideo != "none")
            self._trackBar.audioButton.setChecked(selectedAudio != "none")
            self._trackBar.audioButton.setOptions(
                audioOptions, selected=None if selectedAudio == "none" else selectedAudio,
            )
        else:
            self._trackBar.videoButton.setChecked(True)
            self._trackBar.audioButton.setTrackEnabled(False)

        self._trackBar.videoButton.setOptions(
            videoOptions, selected=None if selectedVideo == "none" else selectedVideo,
        )
        self._trackBar.videoButton.setVisible(showVideo)
        self._trackBar.audioButton.setVisible(hasAudio)
        self._trackBar.subtitleButton.setChecked(bool(task.subtitleLanguages))
        self._trackBar.subtitleButton.setVisible(hasSubtitles)
        self._trackBar.setVisible(showVideo or hasAudio or hasSubtitles)

        isTrimVisible = task.isTrimmed and task.duration > 0
        self._trimButton = TrackButton(FluentIcon.CUT, self)
        self._trimButton.setToolTip(self.tr("截取片段"))
        self._trimButton.setChecked(isTrimVisible)
        self._trimButton.setVisible(task.duration > 0)

        self._rangeSlider = RangeSlider(
            self,
            formatter=toTrimTimeText,
            parser=parseTimeInput,
        )
        self._rangeSlider.setVisible(isTrimVisible)
        if task.duration > 0:
            self._rangeSlider.setRange(0, task.duration)
            self._rangeSlider.setValues(task.startTime, task.endTime or task.duration)
        if isTrimVisible:
            self.setFixedHeight(87)

        self._refreshSummary()

    def _initLayout(self) -> None:
        super()._initLayout()
        layout = self.layout()
        layout.insertWidget(layout.indexOf(self.sizeLabel), self._drmButton)
        layout.addWidget(self._trackBar)
        layout.addWidget(self._trimButton)
        if self._task.isTrimmed and self._task.duration > 0:
            layout.setContentsMargins(10, 2, 10, 54)

    def _bind(self) -> None:
        super()._bind()
        self.editButton.clicked.disconnect()
        self.editButton.clicked.connect(self._onEditClicked)
        self._drmButton.clicked.connect(self._onEditClicked)
        self._trackBar.videoButton.optionPicked.connect(self._onTrackChanged)
        self._trackBar.videoButton.toggled.connect(self._onTrackToggled)
        self._trackBar.audioButton.optionPicked.connect(self._onTrackChanged)
        self._trackBar.audioButton.toggled.connect(self._onTrackToggled)
        self._trackBar.subtitleButton.clicked.connect(self._onSubtitleClicked)
        self._trimButton.clicked.connect(self._onTrimToggled)
        self._rangeSlider.rangeChanged.connect(self._onRangeChanged)

    def _onEditClicked(self) -> None:
        self.editRequested.emit()
        self._refreshSummary()

    def _onTrackToggled(self, checked: bool) -> None:
        if not self._task.audioTracks and not self._trackBar.videoButton.isChecked():
            self._trackBar.videoButton.setChecked(True)
            return
        self._onTrackChanged()

    def _onTrackChanged(self, _value: str = "") -> None:
        task: M3U8Task = self._task
        options: dict[str, str] = {}
        if len(task.streams) > 1 or task.audioTracks:
            options["selectVideo"] = (
                (self._trackBar.videoButton.selectedValue() or "best")
                if self._trackBar.videoButton.isChecked()
                else "none"
            )
        if task.audioTracks:
            options["selectAudio"] = (
                (self._trackBar.audioButton.selectedValue() or "all")
                if self._trackBar.audioButton.isChecked()
                else "none"
            )
        if options:
            task.setOptions(options)
            self._refreshSummary()

    def _onSubtitleClicked(self) -> None:
        dialog = SubtitleSelectDialog(subtitleChoices(self._task), self._task.subtitleLanguages, self.window())
        try:
            if dialog.exec():
                selected = dialog.selectedLanguages()
                self._task.setOptions({"subtitleLanguages": selected})
                self._trackBar.subtitleButton.setChecked(bool(selected))
                self._refreshConflictIcon()
        finally:
            dialog.deleteLater()

    def _onTrimToggled(self) -> None:
        checked = not self._trimButton.isChecked()
        self._trimButton.setChecked(checked)
        self._rangeSlider.setVisible(checked)
        if checked:
            self.setFixedHeight(87)
            self.layout().setContentsMargins(10, 2, 10, 54)
        else:
            self.setFixedHeight(35)
            self.layout().setContentsMargins(10, 2, 10, 2)
            self._rangeSlider.clear()
            self._task.setTimeRange(0, 0)
            self._refreshSummary()
        w: QWidget | None = self
        while w := w.parentWidget():
            w.updateGeometry()

    def _onRangeChanged(self, start: int, end: int) -> None:
        self._task.setTimeRange(start, end)
        self._refreshSummary()

    def _refreshDrmButton(self) -> None:
        task: M3U8Task = self._task
        if task.hasDecryptionKey:
            self._drmButton.setIcon(FluentIcon.CERTIFICATE)
            self._drmButton.setToolTip(self.tr("已附带解密密钥，点击查看或修改"))
            self._drmButton.show()
        elif task.drm.systems:
            self._drmButton.setIcon(FluentIcon.CERTIFICATE.colored(QColor("#D97706"), QColor("#F59E0B")))
            self._drmButton.setToolTip(
                self.tr("检测到 {0} 加密，点击填写解密密钥").format(" / ".join(task.drm.systems))
            )
            self._drmButton.show()
        else:
            self._drmButton.hide()

    def _refreshSummary(self) -> None:
        self.sizeLabel.setText(toDraftSummary(self._task, self.tr("直播")))
        self.nameLabel.setText(self._task.name)
        self.nameEdit.setText(self._task.name)
        self._refreshFileIcon()
        self._refreshConflictIcon()
        self._refreshDrmButton()

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        self._rangeSlider.setGeometry(10, 37, self.width() - 20, 50)


class SubtitleCard(OptionCard):

    def __init__(self, parent: QWidget | None = None, *, task: M3U8Task) -> None:
        super().__init__(parent)
        self._task = task
        self._selected = list(task.subtitleLanguages)
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setFixedHeight(50)
        self.iconWidget = IconWidget(FluentIcon.LANGUAGE, self)
        self.iconWidget.setFixedSize(16, 16)
        self.titleLabel = BodyLabel(self.tr("字幕"), self)
        self.summaryLabel = BodyLabel(self)
        self.chooseButton = PushButton(self.tr("选择"), self)
        self._refreshSummary()

    def _initLayout(self) -> None:
        layout = QHBoxLayout(self)
        layout.setContentsMargins(24, 5, 24, 5)
        layout.setSpacing(15)
        layout.addWidget(self.iconWidget)
        layout.addWidget(self.titleLabel)
        layout.addStretch(1)
        layout.addWidget(self.summaryLabel)
        layout.addWidget(self.chooseButton)

    def _bind(self) -> None:
        self.chooseButton.clicked.connect(self._onChooseClicked)

    def _onChooseClicked(self) -> None:
        dialog = SubtitleSelectDialog(subtitleChoices(self._task), self._selected, self.window())
        try:
            if dialog.exec():
                self._selected = dialog.selectedLanguages()
                self._refreshSummary()
        finally:
            dialog.deleteLater()

    def _refreshSummary(self) -> None:
        labels = dict(subtitleChoices(self._task))
        names = [labels.get(language, language) for language in self._selected]
        self.summaryLabel.setText(", ".join(names) if names else self.tr("不下载"))

    def options(self) -> dict[str, list[str]]:
        return {"subtitleLanguages": self._selected}

    def reset(self) -> None:
        self._selected = []
        self._refreshSummary()


def toM3u8SizeText(task: M3U8Task, speed: int, received: int) -> str | None:
    if task.status == TaskStatus.COMPLETED:
        return toReadableSize(task.fileSize) if task.fileSize > 0 else None
    if task.fileSize > 1:
        return f"{toReadableSize(received)}/{toReadableSize(task.fileSize)}"
    step = task.mainStep
    if step is not None and task.status == TaskStatus.RUNNING:
        return f"{toReadableSize(step.receivedBytes)} / {step.progress:.1f}%"
    return f"{toReadableSize(received)}/--"


M3U8_SIZE_FIELD = FieldSpec("size", FluentIcon.LIBRARY, {None: toM3u8SizeText})


class M3U8TaskCard(TaskCard):
    infoFields = [SPEED_FIELD, ETA_FIELD, M3U8_SIZE_FIELD]


def toLiveEtaText(task: M3U8Task, speed: int, received: int) -> str:
    step = task.mainStep
    if step is None:
        return "--"
    elapsed = step.liveElapsed or "00m00s"
    return f"{elapsed} / {step.recordLimit}" if step.recordLimit else elapsed


def toLiveSizeText(task: M3U8Task, speed: int, received: int) -> str:
    step = task.mainStep
    if step is None:
        return "--"
    if step.liveStatus == "Waiting":
        return QCoreApplication.translate("M3U8LiveTaskCard", "等待中")
    return QCoreApplication.translate("M3U8LiveTaskCard", "录制中")


LIVE_ETA_FIELD = FieldSpec("eta", FluentIcon.STOP_WATCH, {TaskStatus.RUNNING: toLiveEtaText})
LIVE_SIZE_FIELD = FieldSpec("size", FluentIcon.LIBRARY, {TaskStatus.RUNNING: toLiveSizeText})

LIVE_TOGGLE_BUTTON = ButtonSpec("toggle", FluentIcon.PLAY, "停止并定案", PrimaryToolButton, states={
    TaskStatus.RUNNING: lambda t: ButtonState(icon=FluentIcon.ACCEPT),
    TaskStatus.COMPLETED: lambda t: ButtonState(icon=FluentIcon.ACCEPT, enabled=False),
})


class M3U8LiveTaskCard(TaskCard):
    infoFields = [SPEED_FIELD, LIVE_ETA_FIELD, LIVE_SIZE_FIELD]
    buttons = [LIVE_TOGGLE_BUTTON if b.name == "toggle" else b for b in TaskCard.buttons]

    def _onToggleClicked(self) -> None:
        if self._task.status == TaskStatus.RUNNING:
            self.toggleButton.setEnabled(False)
            if step := self._task.mainStep:
                step.terminate()
        else:
            self._taskService.start(self._task)
            self.refresh()

    def _refreshForStatus(self, task) -> None:
        super()._refreshForStatus(task)
        if task.status == TaskStatus.COMPLETED and not self._isFileMissing:
            self._setStatus(self.tr("录制已结束"))


class TrackSelectCard(OptionCard):
    def __init__(
        self,
        parent: QWidget | None = None,
        *,
        title: str,
        optionKey: str,
        choices: list[tuple[str, str]],
        initial: str = "",
    ) -> None:
        super().__init__(parent)
        self._title = title
        self._optionKey = optionKey
        self._choices = list(choices)
        self._initial = initial

        self._initWidget()
        self._initLayout()

    def _initWidget(self) -> None:
        self.setFixedHeight(50)
        self.titleLabel = BodyLabel(self._title, self)
        self.comboBox = ComboBox(self)
        self.comboBox.setMinimumWidth(220)
        choices = list(self._choices)
        if self._initial and self._initial not in {v for v, _ in choices}:
            choices.append((self._initial, self._initial))
        selectedIndex = 0
        for index, (value, label) in enumerate(choices):
            self.comboBox.addItem(label, userData=value)
            if self._initial and value == self._initial:
                selectedIndex = index
        if choices:
            self.comboBox.setCurrentIndex(selectedIndex)

    def _initLayout(self) -> None:
        layout = QHBoxLayout(self)
        layout.setContentsMargins(24, 5, 24, 5)
        layout.setSpacing(15)
        layout.addWidget(self.titleLabel)
        layout.addStretch(1)
        layout.addWidget(self.comboBox)

    def options(self) -> dict[str, str]:
        return {self._optionKey: self.comboBox.currentData() or ""}


class RecordLimitCard(OptionCard):
    def __init__(self, parent: QWidget | None = None, *, initial: str = "") -> None:
        super().__init__(parent)
        self._initial = initial
        self.hourSpinBox = CompactSpinBox(self)
        self.minuteSpinBox = CompactSpinBox(self)
        self.secondSpinBox = CompactSpinBox(self)

        self._initWidget()
        self._initLayout()

    def _initWidget(self):
        self.hourSpinBox.setRange(0, 99)
        self.minuteSpinBox.setRange(0, 59)
        self.secondSpinBox.setRange(0, 59)
        for box in (self.hourSpinBox, self.minuteSpinBox, self.secondSpinBox):
            box.setFixedWidth(64)
        parts = self._initial.split(":") if self._initial else []
        if len(parts) == 3:
            try:
                self.hourSpinBox.setValue(int(parts[0]))
                self.minuteSpinBox.setValue(int(parts[1]))
                self.secondSpinBox.setValue(int(parts[2]))
            except ValueError:
                pass

    def _initLayout(self):
        layout = QHBoxLayout(self)
        layout.setContentsMargins(16, 8, 16, 8)
        layout.addWidget(self.hourSpinBox)
        layout.addWidget(BodyLabel(":", self))
        layout.addWidget(self.minuteSpinBox)
        layout.addWidget(BodyLabel(":", self))
        layout.addWidget(self.secondSpinBox)
        layout.addStretch(1)

    def options(self) -> dict[str, str]:
        h, m, s = self.hourSpinBox.value(), self.minuteSpinBox.value(), self.secondSpinBox.value()
        limit = f"{h:02}:{m:02}:{s:02}" if h + m + s > 0 else ""
        return {"recordLimit": limit}


class DecryptionKeyCard(OptionCard):
    def __init__(
        self,
        parent: QWidget | None = None,
        *,
        keys: list[str] | None = None,
        keyTextFile: str = "",
        drm: DrmInfo | None = None,
    ) -> None:
        super().__init__(parent)
        self._keys = list(keys or [])
        self._keyTextFile = keyTextFile.strip()
        self._drm = drm

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.titleLabel = BodyLabel(self.tr("解密密钥"), self)
        self.fillKidButton = PushButton(self.tr("填入 KID"), self)
        self.fillKidButton.setVisible(bool(self._drm and self._drm.kids))
        self.keyFileButton = TransparentToolButton(FluentIcon.FOLDER_ADD, self)
        self.keyFileButton.setToolTip(self.tr("选择 KEY 文本文件"))
        self.keyFileButton.installEventFilter(ToolTipFilter(self.keyFileButton))
        self.clearKeyFileButton = TransparentToolButton(FluentIcon.CLOSE, self)
        self.clearKeyFileButton.setToolTip(self.tr("清除 KEY 文本文件"))
        self.clearKeyFileButton.installEventFilter(ToolTipFilter(self.clearKeyFileButton))
        self.clearKeyFileButton.setVisible(bool(self._keyTextFile))
        self.keyFileLabel = BodyLabel(self)
        self.keyFileLabel.setText(Path(self._keyTextFile).name if self._keyTextFile else "")

        self.drmHintLabel = BodyLabel(self)
        if self._drm and self._drm.systems:
            self.drmHintLabel.setText(
                self.tr("检测到 {0} 加密，请填写 KID:KEY").format(" / ".join(self._drm.systems))
            )
            self.drmHintLabel.setTextColor(QColor("#D97706"), QColor("#F59E0B"))
        else:
            self.drmHintLabel.hide()

        self.keysEdit = AutoSizingEdit(self, minimumVisibleLines=3, maximumVisibleLines=10)
        if self._drm and self._drm.kids:
            self.keysEdit.setPlaceholderText("\n".join(f"{kid}:<KEY>" for kid in self._drm.kids))
        else:
            self.keysEdit.setPlaceholderText("KID1:KEY1\nKID2:KEY2")
        self.keysEdit.setPlainText("\n".join(self._keys))

    def _initLayout(self) -> None:
        titleRow = QHBoxLayout()
        titleRow.setSpacing(15)
        titleRow.addWidget(self.titleLabel)
        titleRow.addStretch(1)
        titleRow.addWidget(self.fillKidButton)
        titleRow.addWidget(self.keyFileLabel)
        titleRow.addWidget(self.keyFileButton)
        titleRow.addWidget(self.clearKeyFileButton)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(24, 10, 24, 12)
        layout.setSpacing(10)
        layout.addLayout(titleRow)
        layout.addWidget(self.drmHintLabel)
        layout.addWidget(self.keysEdit)

    def _bind(self) -> None:
        self.fillKidButton.clicked.connect(self._onFillKidsClicked)
        self.keyFileButton.clicked.connect(self._onChooseKeyFile)
        self.clearKeyFileButton.clicked.connect(self._onClearKeyFile)

    def _onFillKidsClicked(self) -> None:
        if not self._drm or not self._drm.kids:
            return
        existingLines = [line.strip() for line in self.keysEdit.toPlainText().splitlines() if line.strip()]
        existingKids = {line.split(":", 1)[0].strip().lower() for line in existingLines}
        missing = [f"{kid}:" for kid in self._drm.kids if kid.strip().lower() not in existingKids]
        if not missing:
            return
        self.keysEdit.setPlainText("\n".join([*existingLines, *missing]))

    def _onChooseKeyFile(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, self.tr("选择 KEY 文本文件"))
        if not path:
            return
        self._keyTextFile = path.strip()
        self.keyFileLabel.setText(Path(self._keyTextFile).name if self._keyTextFile else "")
        self.clearKeyFileButton.setVisible(bool(self._keyTextFile))

    def _onClearKeyFile(self) -> None:
        self._keyTextFile = ""
        self.keyFileLabel.clear()
        self.clearKeyFileButton.hide()

    def options(self) -> dict[str, list[str] | str]:
        keys = [
            line
            for raw in self.keysEdit.toPlainText().splitlines()
            if (line := raw.strip()) and (":" not in line or all(part.strip() for part in line.split(":", 1)))
        ]
        return {"decryptionKeys": keys, "decryptionKeyFile": self._keyTextFile.strip()}


class MuxImportCard(OptionCard):
    def __init__(self, parent: QWidget | None = None, *, initial: list[str] | None = None) -> None:
        super().__init__(parent)
        self.titleLabel = BodyLabel(self.tr("导入音轨/字幕"), self)
        self.importEdit = AutoSizingEdit(self, minimumVisibleLines=3, maximumVisibleLines=10)

        self._initWidget(initial or [])
        self._initLayout()

    def _initWidget(self, imports: list):
        self.importEdit.setPlaceholderText('path="aud.m4a":lang=eng:name="Audio"')
        self.importEdit.setPlainText("\n".join(imports))

    def _initLayout(self):
        titleRow = QHBoxLayout()
        titleRow.setSpacing(15)
        titleRow.addWidget(self.titleLabel)
        titleRow.addStretch(1)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(24, 10, 24, 12)
        layout.setSpacing(10)
        layout.addLayout(titleRow)
        layout.addWidget(self.importEdit)

    def options(self) -> dict[str, list[str]]:
        imports = [line.strip() for line in self.importEdit.toPlainText().splitlines() if line.strip()]
        return {"muxImports": imports}
