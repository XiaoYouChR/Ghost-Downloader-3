from __future__ import annotations

from PySide6.QtCore import QObject, Signal
from PySide6.QtWidgets import QApplication

class ClipboardListener(QObject):
    urlsDetected = Signal(list)

    def __init__(self, matchPassive, parent=None):
        super().__init__(parent)
        self._matchPassive = matchPassive
        self._clipboard = QApplication.clipboard()
        self._enabled = False
        self._lastText = ""

    def setText(self, text: str) -> None:
        self._lastText = text
        self._clipboard.setText(text)

    def setEnabled(self, enabled: bool) -> None:
        if enabled == self._enabled:
            return
        if enabled:
            self._lastText = self._clipboard.text()
            self._clipboard.dataChanged.connect(self._onDataChanged)
        else:
            self._clipboard.dataChanged.disconnect(self._onDataChanged)
        self._enabled = enabled

    def _onDataChanged(self) -> None:
        text = self._clipboard.text()
        if text == self._lastText:
            return
        self._lastText = text

        urls = [url for line in text.splitlines()
                if (url := line.strip()) and self._matchPassive(url)]
        if urls:
            self.urlsDetected.emit(urls)
