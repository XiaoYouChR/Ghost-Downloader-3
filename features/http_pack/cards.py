from __future__ import annotations

from dataclasses import replace
from math import floor

from PySide6.QtCore import Qt, QRectF, QTimer
from PySide6.QtGui import QColor, QPainter, QPaintEvent
from PySide6.QtWidgets import QWidget
from qfluentwidgets import FluentIcon, isDarkTheme, themeColor

from app.models.task import Task, TaskStatus, SpecialFileSize
from app.view.cards.task_cards import TaskCard, ButtonState, TOGGLE_BUTTON
from .task import HttpTaskStep

FILL_EASING = 0.25


class SegmentedProgressBar(QWidget):
    def __init__(self, step: HttpTaskStep, parent: QWidget | None = None):
        super().__init__(parent)
        self.setFixedHeight(4)
        self._step = step
        self._isPaused = False
        self._isError = False
        self.lightBackgroundColor = QColor(0, 0, 0, 155)
        self.darkBackgroundColor = QColor(255, 255, 255, 155)
        self._fillProgress: dict[int, float] = {}
        self._spans: list[tuple[float, float]] = []
        self._fillTimer = QTimer(self)
        self._fillTimer.setInterval(16)
        self._fillTimer.timeout.connect(self._onFillTimeout)

    def setValue(self, value: float) -> None:
        self._fillTimer.start()
        self._onFillTimeout()

    def _onFillTimeout(self):
        live = {sw.start: sw.position for sw in list(self._step.subworkers)}
        fresh = not self._fillProgress
        settled = True
        for start, target in live.items():
            shown = self._fillProgress.get(start, target if fresh else start)
            if target - shown > 1:
                self._fillProgress[start] = shown + (target - shown) * FILL_EASING
                settled = False
            else:
                self._fillProgress[start] = target
        self._fillProgress = {start: self._fillProgress[start] for start in live}
        self._spans = self._toMergedSpans()
        if not self._spans and self._step.receivedBytes > 0:
            self._spans = [(0, self._step.receivedBytes)]
        if settled:
            self._fillTimer.stop()
        self.update()

    def setError(self, isError: bool) -> None:
        self._isError = isError
        if not isError:
            self._isPaused = False
        self.update()

    def pause(self) -> None:
        self._isPaused = True
        self.update()

    def resume(self) -> None:
        self._isPaused = False
        self._isError = False
        self.update()

    def setCustomBackgroundColor(self, light: QColor, dark: QColor) -> None:
        self.lightBackgroundColor = QColor(light)
        self.darkBackgroundColor = QColor(dark)
        self.update()

    def barColor(self) -> QColor:
        if self._isPaused:
            return QColor(252, 225, 0) if isDarkTheme() else QColor(157, 93, 0)
        if self._isError:
            return QColor(255, 153, 164) if isDarkTheme() else QColor(196, 43, 28)
        return themeColor()

    def _toMergedSpans(self) -> list[tuple[float, float]]:
        intervals = sorted(
            (start, shown) for start, shown in self._fillProgress.items() if shown > start
        )
        merged: list[tuple[float, float]] = []
        for start, end in intervals:
            if merged and start <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(merged[-1][1], end))
            else:
                merged.append((start, end))
        return merged

    def paintEvent(self, event: QPaintEvent) -> None:
        painter = QPainter(self)
        painter.setRenderHints(QPainter.RenderHint.Antialiasing)
        painter.setPen(self.darkBackgroundColor if isDarkTheme() else self.lightBackgroundColor)
        y = floor(self.height() / 2)
        painter.drawLine(0, y, self.width(), y)

        fileSize = self._step.fileSize
        if fileSize <= 0:
            return

        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(self.barColor())

        width = self.width()
        height = self.height()
        radius = height / 2
        for start, end in self._spans:
            x = start / fileSize * width
            w = (end - start) / fileSize * width
            painter.drawRoundedRect(QRectF(x, 0, w, height), radius, radius)


def finishableStep(task: Task) -> HttpTaskStep | None:
    for step in task.steps:
        if (step.status == TaskStatus.RUNNING and isinstance(step, HttpTaskStep)
                and not step.canUseRangeRequests and step.fileSize == SpecialFileSize.UNKNOWN):
            return step
    return None


def toRunningToggle(task: Task) -> ButtonState:
    if finishableStep(task) is not None:
        return ButtonState(icon=FluentIcon.ACCEPT)
    return ButtonState(icon=FluentIcon.PAUSE, enabled=task.canPause)


HTTP_TOGGLE_BUTTON = replace(TOGGLE_BUTTON, states={**TOGGLE_BUTTON.states, TaskStatus.RUNNING: toRunningToggle})


class HttpTaskCard(TaskCard):
    buttons = [HTTP_TOGGLE_BUTTON if b.name == "toggle" else b for b in TaskCard.buttons]

    def _refreshButtons(self, names=None) -> None:
        super()._refreshButtons(names)
        if finishableStep(self._task) is not None:
            self.toggleButton.setToolTip(self.tr("停止并定案"))

    def _onToggleClicked(self) -> None:
        if step := finishableStep(self._task):
            self.toggleButton.setEnabled(False)
            step.finish()
            return
        super()._onToggleClicked()
