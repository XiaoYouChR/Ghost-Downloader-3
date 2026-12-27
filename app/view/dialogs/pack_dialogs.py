from __future__ import annotations

from typing import TYPE_CHECKING

from PySide6.QtCore import QCoreApplication, QSignalBlocker, QSize, Qt, QUrl
from PySide6.QtGui import QColor, QPainter
from PySide6.QtWidgets import QHBoxLayout, QLabel, QLayout, QSizePolicy, QVBoxLayout, QWidget
from qfluentwidgets import (
    BodyLabel, CaptionLabel, FluentIcon, HorizontalSeparator, HyperlinkLabel,
    InfoBar, InfoBarIcon, InfoBarPosition, LineEdit, MessageBoxBase,
    PrimaryToolButton, SimpleCardWidget, StrongBodyLabel, SubtitleLabel,
    SwitchButton, ToolTipFilter, TransparentToolButton, isDarkTheme, setFont, themeColor,
)

from app.config.cfg import cfg
from app.i18n import toLocalizedError
from app.models.task import TaskError
from app.view.components.scroll_area import ScrollArea

if TYPE_CHECKING:
    from app.models.market import Registry
    from app.services.market_service import MarketService

SECONDARY_COLORS = (QColor(96, 96, 96), QColor(206, 206, 206))
ERROR_COLORS = (QColor("#C42B1C"), QColor("#FF99A4"))
BADGE_TONES: dict[str, tuple[tuple[QColor, QColor], tuple[QColor, QColor]]] = {
    "neutral": (SECONDARY_COLORS, (QColor(0, 0, 0, 13), QColor(255, 255, 255, 18))),
    "featured": ((QColor("#8A5A00"), QColor("#F5C451")), (QColor(196, 132, 0, 28), QColor(245, 196, 81, 40))),
    "warning": ((QColor("#8A5300"), QColor("#FCE100")), (QColor(138, 83, 0, 26), QColor(252, 225, 0, 32))),
    "error": (ERROR_COLORS, (QColor(196, 43, 28, 24), QColor(255, 153, 164, 32))),
}


def createBareSwitch(parent: QWidget, *, isChecked: bool = False) -> SwitchButton:
    switch = SwitchButton(parent)
    switch.setOnText("")
    switch.setOffText("")
    switch.setSpacing(0)
    switch.label.hide()
    switch.setChecked(isChecked)
    return switch


def createIconButton(
    icon,
    tooltip: str,
    parent: QWidget,
    *,
    size: int = 32,
    iconSize: int | None = None,
) -> TransparentToolButton:
    button = TransparentToolButton(icon, parent)
    button.setFixedSize(size, size)
    if iconSize is not None:
        button.setIconSize(QSize(iconSize, iconSize))
    button.setToolTip(tooltip)
    button.installEventFilter(ToolTipFilter(button))
    return button


def addInsetSeparator(layout: QVBoxLayout, parent: QWidget) -> HorizontalSeparator:
    sep = HorizontalSeparator(parent)
    row = QHBoxLayout()
    row.setContentsMargins(16, 0, 16, 0)
    row.setSpacing(0)
    row.addWidget(sep)
    layout.addLayout(row)
    return sep


def clearLayoutWidgets(layout: QLayout) -> None:
    while layout.count():
        item = layout.takeAt(0)
        widget = item if isinstance(item, QWidget) else (item.widget() if item is not None else None)
        if widget is not None:
            widget.hide()
            widget.setParent(None)
            widget.deleteLater()
        elif item is not None and (subLayout := item.layout()) is not None:
            clearLayoutWidgets(subLayout)


class PackBadge(QLabel):
    def __init__(self, text: str = "", tone: str = "neutral", parent=None) -> None:
        super().__init__(parent)
        self._tone = tone
        self._initWidget()
        self._initLayout()
        self._bind()
        if text:
            self.setBadge(text, tone)

    def _initWidget(self) -> None:
        setFont(self, 11)
        self.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Fixed)

    def _initLayout(self) -> None:
        pass

    def _bind(self) -> None:
        pass

    def setBadge(self, text: str, tone: str = "neutral") -> None:
        if text == self.text() and tone == self._tone:
            return
        self._tone = tone
        if text != self.text():
            self.setText(text)
            self.adjustSize()
        self.update()

    def sizeHint(self) -> QSize:
        fm = self.fontMetrics()
        return QSize(fm.horizontalAdvance(self.text()) + 12, fm.height() + 4)

    def minimumSizeHint(self) -> QSize:
        return self.sizeHint()

    def paintEvent(self, event) -> None:
        isDark = isDarkTheme()
        if self._tone == "accent":
            textColor = themeColor()
            bgColor = QColor(textColor)
            bgColor.setAlpha(46 if isDark else 26)
        else:
            textColors, bgColors = BADGE_TONES[self._tone]
            idx = 1 if isDark else 0
            textColor, bgColor = textColors[idx], bgColors[idx]

        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            painter.setBrush(bgColor)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.drawRoundedRect(self.rect(), 4, 4)
            painter.setPen(textColor)
            painter.drawText(self.rect(), Qt.AlignmentFlag.AlignCenter, self.text())


class InlineWarningBar(InfoBar):
    def __init__(self, icon: InfoBarIcon, title: str, content: str, parent=None) -> None:
        super().__init__(
            icon=icon,
            title=title,
            content=content,
            orient=Qt.Orientation.Vertical,
            isClosable=False,
            duration=-1,
            position=InfoBarPosition.NONE,
            parent=parent,
        )
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setGraphicsEffect(None)
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        self.titleLabel.setWordWrap(True)
        self.contentLabel.setWordWrap(True)

    def _initLayout(self) -> None:
        self.hBoxLayout.setSizeConstraint(QLayout.SizeConstraint.SetDefaultConstraint)
        self.textLayout.setSizeConstraint(QLayout.SizeConstraint.SetDefaultConstraint)
        self.hBoxLayout.setContentsMargins(6, 6, 14, 6)
        self.hBoxLayout.setSpacing(2)
        self.hBoxLayout.setStretchFactor(self.textLayout, 1)
        self.textLayout.setContentsMargins(0, 8, 0, 8)
        self.textLayout.setSpacing(4)

    def _bind(self) -> None:
        pass

    def _adjustText(self) -> None:
        # Let Qt's word wrap handle layout width instead of InfoBar's fixed-column TextWrap.
        self.titleLabel.setText(self.title)
        self.contentLabel.setText(self.content)


class PackRiskDialog(MessageBoxBase):
    def __init__(
        self,
        *,
        name: str,
        packId: str,
        author: str,
        originLabel: str,
        isOfficialOrigin: bool,
        repoUrl: str = "",
        version: str = "",
        parent=None,
    ) -> None:
        super().__init__(parent)
        self._name = name
        self._packId = packId
        self._author = author
        self._originLabel = originLabel
        self._isOfficialOrigin = isOfficialOrigin
        self._repoUrl = repoUrl
        self._version = version

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.widget.setMinimumWidth(460)
        self.yesButton.setText(self.tr("信任并安装"))
        self.cancelButton.setText(self.tr("取消"))

        self.titleLabel = SubtitleLabel(self.tr("安装第三方功能包"), self.widget)
        self.warningBar = InlineWarningBar(
            icon=InfoBarIcon.WARNING if self._isOfficialOrigin else InfoBarIcon.ERROR,
            title=self.tr("安全提示") if self._isOfficialOrigin else self.tr("高风险来源提示"),
            content=(
                self.tr("第三方功能包不在沙盒中运行，拥有与 Ghost Downloader 相同的系统权限，请仅安装你信任的功能包。")
                if self._isOfficialOrigin
                else self.tr("该功能包来自自定义市场源或本地文件，未经社区市场审核，拥有与 Ghost Downloader 相同的系统权限。")
            ),
            parent=self.widget,
        )

        self.summaryCard = SimpleCardWidget(self.widget)
        self.packNameLabel = StrongBodyLabel(self._name, self.summaryCard)
        self.versionBadge = PackBadge(f"v{self._version}" if self._version else "", "neutral", self.summaryCard)
        self.versionBadge.setVisible(bool(self._version))
        self.repoLink: HyperlinkLabel | None = (
            HyperlinkLabel(QUrl(self._repoUrl), self._repoUrl, self.summaryCard) if self._repoUrl else None
        )

        fields: list[tuple[str, QWidget, int]] = []
        for labelText, valueText in (
            (self.tr("功能包 ID"), self._packId),
            (self.tr("作者"), self._author or self.tr("未知")),
            (self.tr("来源"), self._originLabel),
        ):
            valueLabel = BodyLabel(valueText, self.summaryCard)
            valueLabel.setWordWrap(True)
            fields.append((labelText, valueLabel, 1))
        if self.repoLink is not None:
            fields.append((self.tr("仓库地址"), self.repoLink, 0))

        self._fieldRows: list[tuple[CaptionLabel, QWidget, int]] = []
        for labelText, fieldWidget, stretch in fields:
            keyLabel = CaptionLabel(labelText, self.summaryCard)
            keyLabel.setFixedWidth(72)
            keyLabel.setTextColor(*SECONDARY_COLORS)
            self._fieldRows.append((keyLabel, fieldWidget, stretch))

    def _initLayout(self) -> None:
        titleRow = QHBoxLayout()
        titleRow.setSpacing(6)
        titleRow.addWidget(self.packNameLabel)
        titleRow.addWidget(self.versionBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addStretch(1)

        cardLayout = QVBoxLayout(self.summaryCard)
        cardLayout.setContentsMargins(16, 14, 16, 14)
        cardLayout.setSpacing(8)
        cardLayout.addLayout(titleRow)

        for keyLabel, fieldWidget, stretch in self._fieldRows:
            row = QHBoxLayout()
            row.setSpacing(12)
            row.addWidget(keyLabel, 0, Qt.AlignmentFlag.AlignVCenter)
            row.addWidget(fieldWidget, stretch, Qt.AlignmentFlag.AlignVCenter)
            if stretch == 0:
                row.addStretch(1)
            cardLayout.addLayout(row)

        self.viewLayout.addWidget(self.titleLabel)
        self.viewLayout.addSpacing(8)
        self.viewLayout.addWidget(self.warningBar)
        self.viewLayout.addSpacing(8)
        self.viewLayout.addWidget(self.summaryCard)

    def _bind(self) -> None:
        pass


class ContentScrollArea(ScrollArea):
    """ScrollArea whose sizeHint and heightForWidth track its inner widget up to maximumHeight()."""

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        policy = QSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        policy.setHeightForWidth(True)
        self.setSizePolicy(policy)
        self.setWidgetResizable(True)
        self.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.enableTransparentBackground()

    def _initLayout(self) -> None:
        pass

    def _bind(self) -> None:
        pass

    def _frameInsets(self) -> tuple[int, int]:
        margins = self.viewportMargins()
        frame = self.frameWidth() * 2
        return margins.left() + margins.right() + frame, margins.top() + margins.bottom() + frame

    def hasHeightForWidth(self) -> bool:
        widget = self.widget()
        return widget is not None and widget.hasHeightForWidth()

    def heightForWidth(self, width: int) -> int:
        widget = self.widget()
        if widget is None:
            return super().heightForWidth(width)
        padX, padY = self._frameInsets()
        innerWidth = max(1, width - padX)
        contentHeight = widget.heightForWidth(innerWidth) if widget.hasHeightForWidth() else widget.sizeHint().height()
        return min(self.maximumHeight(), contentHeight + padY)

    def sizeHint(self) -> QSize:
        widget = self.widget()
        if widget is None:
            return super().sizeHint()
        padX, padY = self._frameInsets()
        content = widget.sizeHint()
        availWidth = self.viewport().width()
        contentHeight = (
            widget.heightForWidth(availWidth) if availWidth > 0 and widget.hasHeightForWidth() else content.height()
        )
        return QSize(content.width() + padX, min(self.maximumHeight(), contentHeight + padY))

    def minimumSizeHint(self) -> QSize:
        hint = super().minimumSizeHint()
        return QSize(hint.width(), min(self.maximumHeight(), hint.height()))


class RegistryRow(QWidget):
    def __init__(self, registry: Registry, marketService: MarketService, parent=None) -> None:
        super().__init__(parent)
        self._registry = registry
        self._marketService = marketService

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.nameLabel = BodyLabel(
            QCoreApplication.translate("PackPage", "Ghost Downloader 社区市场")
            if self._registry.isOfficial else self._registry.name,
            self,
        )
        self.detailLabel = CaptionLabel(
            QCoreApplication.translate("RegistryDialog", "内置中心市场源")
            if self._registry.isOfficial else self._registry.url,
            self,
        )
        self.detailLabel.setTextColor(*SECONDARY_COLORS)
        self.detailLabel.setWordWrap(True)

        self.deleteButton = createIconButton(
            FluentIcon.DELETE,
            QCoreApplication.translate("RegistryDialog", "移除市场源"),
            self,
            size=28,
            iconSize=14,
        )
        self.deleteButton.setVisible(not self._registry.isOfficial)
        self.toggleSwitch = createBareSwitch(self, isChecked=self._registry.isEnabled)

    def _initLayout(self) -> None:
        textLayout = QVBoxLayout()
        textLayout.setSpacing(2)
        textLayout.setAlignment(Qt.AlignmentFlag.AlignVCenter)
        textLayout.addWidget(self.nameLabel)
        textLayout.addWidget(self.detailLabel)

        layout = QHBoxLayout(self)
        layout.setContentsMargins(16, 10, 16, 10)
        layout.setSpacing(12)
        layout.addLayout(textLayout, 1)
        layout.addWidget(self.deleteButton, 0, Qt.AlignmentFlag.AlignVCenter)
        layout.addWidget(self.toggleSwitch, 0, Qt.AlignmentFlag.AlignVCenter)

    def _bind(self) -> None:
        self.toggleSwitch.checkedChanged.connect(self._onSwitchToggled)
        self.deleteButton.clicked.connect(self._onDeleteClicked)

    def setChecked(self, isEnabled: bool) -> None:
        if self.toggleSwitch.isChecked() != isEnabled:
            with QSignalBlocker(self.toggleSwitch):
                self.toggleSwitch.setChecked(isEnabled)

    def _onSwitchToggled(self, isEnabled: bool) -> None:
        self._marketService.setRegistryEnabled(self._registry.id, isEnabled)
        if isEnabled:
            self._marketService.refresh()

    def _onDeleteClicked(self) -> None:
        self._marketService.removeRegistry(self._registry.id)


class RegistryDialog(MessageBoxBase):
    def __init__(self, marketService: MarketService, parent=None) -> None:
        super().__init__(parent)
        self._marketService = marketService
        self._rows: dict[str, RegistryRow] = {}

        self._initWidget()
        self._initLayout()
        self._bind()
        self._refreshRows()

    def _initWidget(self) -> None:
        self.widget.setMinimumWidth(520)
        self.yesButton.hide()
        self.cancelButton.setText(self.tr("关闭"))

        self.titleLabel = SubtitleLabel(self.tr("市场设置"), self.widget)

        self.settingsCard = SimpleCardWidget(self.widget)
        self.autoUpdateTitle = BodyLabel(self.tr("自动下载第三方功能包更新"), self.settingsCard)
        self.autoUpdateDesc = CaptionLabel(
            self.tr("检测到新版本时在后台下载并暂存，重启后生效"),
            self.settingsCard,
        )
        self.autoUpdateDesc.setTextColor(*SECONDARY_COLORS)
        self.autoUpdateDesc.setWordWrap(True)
        self.autoUpdateSwitch = createBareSwitch(self.settingsCard, isChecked=cfg.autoUpdateMarketPacks.value)

        self.mirrorTitle = BodyLabel(self.tr("使用 GitHub 加速"), self.settingsCard)
        self.mirrorDesc = CaptionLabel(
            self.tr("拉取功能包、介绍与图片时与镜像站竞速"),
            self.settingsCard,
        )
        self.mirrorDesc.setTextColor(*SECONDARY_COLORS)
        self.mirrorDesc.setWordWrap(True)
        self.mirrorSwitch = createBareSwitch(self.settingsCard, isChecked=cfg.useMarketGitHubMirror.value)

        self.registriesTitle = StrongBodyLabel(self.tr("市场源"), self.widget)

        self.urlEdit = LineEdit(self.widget)
        self.urlEdit.setPlaceholderText(self.tr("输入自定义市场源 index.json 地址"))
        self.urlEdit.setClearButtonEnabled(True)

        self.addButton = PrimaryToolButton(FluentIcon.ADD, self.widget)
        self.addButton.setFixedSize(33, 33)
        self.addButton.setToolTip(self.tr("添加市场源"))
        self.addButton.installEventFilter(ToolTipFilter(self.addButton))
        self.errorLabel = CaptionLabel(self.widget)
        self.errorLabel.setTextColor(*ERROR_COLORS)
        self.errorLabel.hide()

        self.registriesCard = SimpleCardWidget(self.widget)
        self.scrollArea = ContentScrollArea(self.registriesCard)
        self.scrollArea.setMaximumHeight(280)
        self.listWidget = QWidget()
        self.listWidget.setStyleSheet(".QWidget { background: transparent }")
        self.scrollArea.setWidget(self.listWidget)

    def _initLayout(self) -> None:
        settingsLayout = QVBoxLayout(self.settingsCard)
        settingsLayout.setContentsMargins(0, 4, 0, 4)
        settingsLayout.setSpacing(0)

        for index, (title, desc, switch) in enumerate((
            (self.autoUpdateTitle, self.autoUpdateDesc, self.autoUpdateSwitch),
            (self.mirrorTitle, self.mirrorDesc, self.mirrorSwitch),
        )):
            if index > 0:
                addInsetSeparator(settingsLayout, self.settingsCard)
            textLayout = QVBoxLayout()
            textLayout.setSpacing(2)
            textLayout.setAlignment(Qt.AlignmentFlag.AlignVCenter)
            textLayout.addWidget(title)
            textLayout.addWidget(desc)

            rowLayout = QHBoxLayout()
            rowLayout.setContentsMargins(16, 10, 16, 10)
            rowLayout.setSpacing(12)
            rowLayout.addLayout(textLayout, 1)
            rowLayout.addWidget(switch, 0, Qt.AlignmentFlag.AlignVCenter)
            settingsLayout.addLayout(rowLayout)

        addRow = QHBoxLayout()
        addRow.setSpacing(8)
        addRow.addWidget(self.urlEdit, 1)
        addRow.addWidget(self.addButton)

        self.listLayout = QVBoxLayout(self.listWidget)
        self.listLayout.setContentsMargins(0, 0, 0, 0)
        self.listLayout.setSpacing(0)

        cardLayout = QVBoxLayout(self.registriesCard)
        cardLayout.setContentsMargins(0, 4, 0, 4)
        cardLayout.setSpacing(0)
        cardLayout.addWidget(self.scrollArea)

        self.viewLayout.addWidget(self.titleLabel)
        self.viewLayout.addWidget(self.settingsCard)
        self.viewLayout.addSpacing(4)
        self.viewLayout.addWidget(self.registriesTitle)
        self.viewLayout.addLayout(addRow)
        self.viewLayout.addWidget(self.errorLabel)
        self.viewLayout.addWidget(self.registriesCard)

    def _bind(self) -> None:
        self.autoUpdateSwitch.checkedChanged.connect(lambda checked: cfg.set(cfg.autoUpdateMarketPacks, checked))
        cfg.autoUpdateMarketPacks.valueChanged.connect(self._onAutoUpdateChanged)
        self.mirrorSwitch.checkedChanged.connect(lambda checked: cfg.set(cfg.useMarketGitHubMirror, checked))
        cfg.useMarketGitHubMirror.valueChanged.connect(self._onMirrorChanged)
        self.addButton.clicked.connect(self._onAddClicked)
        self.urlEdit.returnPressed.connect(self._onAddClicked)
        self.urlEdit.textChanged.connect(lambda _: self.errorLabel.hide())
        self._marketService.registryChanged.connect(self._refreshRows, owner=self)

    def _onAutoUpdateChanged(self, isEnabled: bool) -> None:
        if self.autoUpdateSwitch.isChecked() != isEnabled:
            with QSignalBlocker(self.autoUpdateSwitch):
                self.autoUpdateSwitch.setChecked(isEnabled)

    def _onMirrorChanged(self, isEnabled: bool) -> None:
        if self.mirrorSwitch.isChecked() != isEnabled:
            with QSignalBlocker(self.mirrorSwitch):
                self.mirrorSwitch.setChecked(isEnabled)

    def _onAddClicked(self) -> None:
        url = self.urlEdit.text().strip()
        if not url:
            return
        try:
            self._marketService.addRegistry(url)
        except TaskError as e:
            self.errorLabel.setText(toLocalizedError(e))
            self.errorLabel.show()
            return
        self.urlEdit.clear()
        self.errorLabel.hide()
        self._marketService.refresh()

    def _refreshRows(self) -> None:
        registries = self._marketService.registries()
        if [r.id for r in registries] == list(self._rows):
            for registry in registries:
                self._rows[registry.id].setChecked(registry.isEnabled)
            return

        self._rows.clear()
        clearLayoutWidgets(self.listLayout)

        isListVisible = self.listWidget.isVisible()
        for index, registry in enumerate(registries):
            if index > 0:
                sep = addInsetSeparator(self.listLayout, self.listWidget)
                if isListVisible:
                    sep.show()
            row = RegistryRow(registry, self._marketService, self.listWidget)
            self._rows[registry.id] = row
            self.listLayout.addWidget(row)
            if isListVisible:
                row.show()

        self.listLayout.invalidate()
        self.listWidget.updateGeometry()
        self.scrollArea.updateGeometry()
        self.registriesCard.updateGeometry()
