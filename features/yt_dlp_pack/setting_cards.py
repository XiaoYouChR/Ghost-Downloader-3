from __future__ import annotations

from typing import TYPE_CHECKING

from PySide6.QtCore import QCoreApplication
from PySide6.QtWidgets import QHBoxLayout
from qfluentwidgets import (
    CaptionLabel, FluentIcon, InfoBar, MessageBoxBase, PlainTextEdit,
    PushButton, SettingCard, SubtitleLabel, ToolButton, ToolTipFilter,
)

from app.config.cfg import cfg
from .config import ytDlpConfig
from .task import hasAuthCookies, parseCookies, toCookieHeader

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget


class CookieImportDialog(MessageBoxBase):

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._cookieHeader = ""
        self.titleLabel = SubtitleLabel(
            QCoreApplication.translate("YtDlpConfig", "导入 YouTube Cookie"),
            self,
        )
        self.hintLabel = CaptionLabel(
            QCoreApplication.translate(
                "YtDlpConfig",
                "安装浏览器扩展后，下载 YouTube 视频时会自动携带登录信息，无需手动操作。\n"
                "如需手动导入，支持粘贴 Netscape 格式 cookies.txt（推荐在无痕窗口登录 YouTube，"
                "访问 youtube.com/robots.txt 后导出并立即关闭无痕窗口），"
                "或在 F12 Network 中复制 youtube.com 请求的 Cookie 请求头。",
            ),
            self,
        )
        self.editor = PlainTextEdit(self)

        self._initWidget()
        self._initLayout()

    def _initWidget(self) -> None:
        self.widget.setMinimumWidth(500)
        self.hintLabel.setWordWrap(True)
        self.editor.setPlaceholderText("LOGIN_INFO=xxx; SAPISID=xxx; ... / Netscape cookies.txt")
        self.editor.setMinimumHeight(120)

    def _initLayout(self) -> None:
        self.viewLayout.addWidget(self.titleLabel)
        self.viewLayout.addWidget(self.hintLabel)
        self.viewLayout.addWidget(self.editor)

    def validate(self) -> bool:
        cookies = parseCookies(self.editor.toPlainText())
        if hasAuthCookies(cookies):
            self._cookieHeader = toCookieHeader(cookies)
            return True
        InfoBar.warning(
            QCoreApplication.translate("YtDlpConfig", "Cookie 无效"),
            QCoreApplication.translate(
                "YtDlpConfig",
                "未检测到有效的 YouTube 登录态（需包含 LOGIN_INFO 与 SAPISID），请重新复制后粘贴",
            ),
            parent=self,
        )
        return False

    def cookieHeader(self) -> str:
        return self._cookieHeader


class CookieSettingCard(SettingCard):

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(
            FluentIcon.CERTIFICATE,
            QCoreApplication.translate("YtDlpConfig", "YouTube Cookie"),
            self._statusText(),
            parent,
        )
        self._importButton = PushButton(
            QCoreApplication.translate("YtDlpConfig", "导入"),
            self,
        )
        self._clearButton = ToolButton(FluentIcon.DELETE, self)
        self._clearButton.setToolTip(
            QCoreApplication.translate("YtDlpConfig", "清除 Cookie")
        )
        self._clearButton.installEventFilter(ToolTipFilter(self._clearButton))
        self._clearButton.setVisible(bool(ytDlpConfig.userCookie.value))

        buttonLayout = QHBoxLayout()
        buttonLayout.setContentsMargins(0, 0, 0, 0)
        buttonLayout.setSpacing(8)
        buttonLayout.addWidget(self._importButton)
        buttonLayout.addWidget(self._clearButton)
        self.hBoxLayout.addLayout(buttonLayout)
        self.hBoxLayout.addSpacing(16)

        self._importButton.clicked.connect(self._onImportClicked)
        self._clearButton.clicked.connect(self._onClearClicked)
        ytDlpConfig.userCookie.valueChanged.connect(self._refresh)

    def _statusText(self) -> str:
        if ytDlpConfig.userCookie.value:
            return QCoreApplication.translate("YtDlpConfig", "已导入")
        return QCoreApplication.translate(
            "YtDlpConfig", "下载需要登录的内容时需要 Cookie，推荐通过浏览器扩展自动导入"
        )

    def showEvent(self, event) -> None:
        super().showEvent(event)
        self._refresh()

    def _refresh(self) -> None:
        self.setContent(self._statusText())
        self._clearButton.setVisible(bool(ytDlpConfig.userCookie.value))

    def _onImportClicked(self) -> None:
        dialog = CookieImportDialog(self.window())
        if dialog.exec():
            cfg.set(ytDlpConfig.userCookie, dialog.cookieHeader())
            self._refresh()
        dialog.deleteLater()

    def _onClearClicked(self) -> None:
        cfg.set(ytDlpConfig.userCookie, "")
        self._refresh()
