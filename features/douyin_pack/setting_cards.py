from __future__ import annotations

from typing import TYPE_CHECKING

from PySide6.QtCore import QCoreApplication
from PySide6.QtWidgets import QHBoxLayout
from qfluentwidgets import (
    CaptionLabel, FluentIcon, MessageBoxBase, PlainTextEdit, PushButton,
    SettingCard, SubtitleLabel, ToolButton, ToolTipFilter,
)

from app.config.cfg import cfg

from .config import douyinConfig

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget


class DouyinCookieSettingCard(SettingCard):

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(
            FluentIcon.CERTIFICATE,
            QCoreApplication.translate("DouyinConfig", "抖音 Cookie"),
            self._statusText(),
            parent,
        )
        self._importButton = PushButton(QCoreApplication.translate("DouyinConfig", "导入"), self)
        self._clearButton = ToolButton(FluentIcon.DELETE, self)
        self._clearButton.setToolTip(QCoreApplication.translate("DouyinConfig", "清除 Cookie"))
        self._clearButton.installEventFilter(ToolTipFilter(self._clearButton))
        self._clearButton.setVisible(bool(douyinConfig.userCookie.value))

        buttonLayout = QHBoxLayout()
        buttonLayout.setContentsMargins(0, 0, 0, 0)
        buttonLayout.setSpacing(8)
        buttonLayout.addWidget(self._importButton)
        buttonLayout.addWidget(self._clearButton)
        self.hBoxLayout.addLayout(buttonLayout)
        self.hBoxLayout.addSpacing(16)

        self._importButton.clicked.connect(self._onImportClicked)
        self._clearButton.clicked.connect(self._onClearClicked)
        douyinConfig.userCookie.valueChanged.connect(self._refresh)

    def _statusText(self) -> str:
        if douyinConfig.userCookie.value:
            return QCoreApplication.translate("DouyinConfig", "已导入")
        return QCoreApplication.translate(
            "DouyinConfig", "抖音不登录也需要 Cookie，否则无法解析视频地址"
        )

    def showEvent(self, event) -> None:
        super().showEvent(event)
        self._refresh()

    def _refresh(self) -> None:
        self.setContent(self._statusText())
        self._clearButton.setVisible(bool(douyinConfig.userCookie.value))

    def _onImportClicked(self) -> None:
        dialog = MessageBoxBase(self.window())
        dialog.widget.setMinimumWidth(500)
        dialog.viewLayout.addWidget(SubtitleLabel(
            QCoreApplication.translate("DouyinConfig", "导入抖音 Cookie"),
            dialog,
        ))

        label = CaptionLabel(
            QCoreApplication.translate(
                "DouyinConfig",
                "打开 douyin.com（无需登录），按 F12 打开开发者工具，在 Network 标签中"
                "找到任意请求，复制其 Cookie 请求头的值并粘贴到下方。",
            ),
            dialog,
        )
        label.setWordWrap(True)
        dialog.viewLayout.addWidget(label)

        editor = PlainTextEdit(dialog)
        editor.setPlaceholderText("s_v_web_id=verify_xxx; ttwid=xxx; ...")
        editor.setMinimumHeight(120)
        dialog.viewLayout.addWidget(editor)

        if dialog.exec():
            text = " ".join(editor.toPlainText().splitlines()).strip()
            if text:
                cfg.set(douyinConfig.userCookie, text)
                self._refresh()
        dialog.deleteLater()

    def _onClearClicked(self) -> None:
        cfg.set(douyinConfig.userCookie, "")
        self._refresh()
