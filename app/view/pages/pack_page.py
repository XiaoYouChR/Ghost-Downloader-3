from __future__ import annotations

import math
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING
from weakref import WeakSet

from PySide6.QtCore import (
    QAbstractAnimation, QCoreApplication, QEasingCurve, QEvent, QPoint, QPointF,
    QRect, QRectF, QSignalBlocker, QSize, Qt, QUrl, Signal,
)
from PySide6.QtGui import (
    QColor, QDesktopServices, QFont, QFontDatabase, QFontMetrics, QKeySequence,
    QLinearGradient, QPainter, QPainterPath, QPen, QPixmap, QPolygonF, QShortcut,
    QTextLayout, QTextOption,
)
from PySide6.QtWidgets import (
    QApplication, QFileDialog, QHBoxLayout, QLayout, QSizePolicy,
    QStackedWidget, QVBoxLayout, QWidget,
)
from qfluentwidgets import (
    AdaptiveFlowLayout, AvatarWidget, BodyLabel, BreadcrumbBar, CaptionLabel,
    CardWidget, DrillInTransitionStackedWidget, FluentIcon,
    IconWidget, IndeterminateProgressRing, InfoBar, InfoBarIcon,
    InfoBarPosition, MessageBox, Pivot, PrimaryPushButton,
    PushButton, SegmentedToggleToolWidget, SimpleCardWidget, StrongBodyLabel,
    SubtitleLabel, ToolButton, ToolTipFilter,
    isDarkTheme, setFont, themeColor,
)

from app.config.cfg import cfg
from app.i18n import toLocalizedError
from app.models.market import MarketPack, OFFICIAL_REGISTRY_ID, PackAction, PackTransfer, toRepoUrls
from app.models.pack import PackManifest
from app.models.task import TaskError, TaskStatus
from app.platform.desktop import revealInFolder
from app.services.market_service import raceGitHub
from app.services.update_service import UpdateState
from app.view.components.install_button import InstallButton
from app.view.components.markdown_viewer import (
    MarkdownViewer, decodeImageBytes, fetchImageBytes,
)
from app.view.components.scroll_area import FastScrollArea, PAGE_MARGIN, ScrollArea
from app.view.components.setting_card_group import CollapsibleSettingCardGroup, LabelElideFilter
from app.view.dialogs.pack_dialogs import (
    PackBadge, PackRiskDialog, RegistryDialog, SECONDARY_COLORS,
    addInsetSeparator, clearLayoutWidgets, createBareSwitch, createIconButton,
)
from app.view.pages.task_page import EmptyStatusWidget

if TYPE_CHECKING:
    from app.services.coroutine_runner import CoroutineRunner
    from app.services.feature_service import FeatureService
    from app.services.market_service import MarketService
    from app.services.task_service import TaskService
    from app.services.update_service import UpdateInfo, UpdateService

UNFINISHED_STATUSES = {TaskStatus.WAITING, TaskStatus.RUNNING, TaskStatus.PAUSED}
FIELD_CAPTION_WIDTH = 88
FIELD_BUTTON_SIZE = 28
MARKDOWN_MAX_WIDTH = 880
MARKET_REPO_URL = "https://github.com/XiaoYouChR/Ghost-Downloader-Market"
STAR_UNIT_POINTS = tuple(
    (
        (1.0 if i % 2 == 0 else 0.44) * math.cos(math.radians(-90 + i * 36)),
        (1.0 if i % 2 == 0 else 0.44) * math.sin(math.radians(-90 + i * 36)),
    )
    for i in range(10)
)


def toGithubAvatarUrl(repo: str) -> str:
    repoUrl = toRepoUrls(repo)[0]
    if not repoUrl.startswith("https://github.com/"):
        return ""
    parts = [p for p in repoUrl.removeprefix("https://github.com/").split("/") if p]
    return f"https://github.com/{parts[0]}.png?size=64" if len(parts) >= 2 else ""


def packDisplayName(manifest: PackManifest, featureService: FeatureService) -> str:
    if manifest.label:
        return manifest.label
    for pack in featureService.packs:
        if pack.manifest is not None and pack.manifest.name == manifest.name and pack.capturedLinks:
            return QCoreApplication.translate(type(pack).__name__, pack.capturedLinks)
    return manifest.name


def loadLocalIcon(manifest: PackManifest) -> QPixmap | None:
    if not manifest.icon or manifest.icon.startswith(("http://", "https://")):
        return None
    iconPath = (manifest.folder / manifest.icon).resolve()
    try:
        if not iconPath.is_relative_to(manifest.folder.resolve()) or not iconPath.is_file():
            return None
        return decodeImageBytes(iconPath.read_bytes(), 2.0)
    except OSError:
        return None


def elideTwoLines(text: str, font: QFont, width: int) -> str:
    cleaned = " ".join(text.split())
    if not cleaned or width <= 20:
        return cleaned
    option = QTextOption()
    option.setWrapMode(QTextOption.WrapMode.WrapAtWordBoundaryOrAnywhere)
    layout = QTextLayout(cleaned, font)
    layout.setTextOption(option)
    layout.beginLayout()
    first = layout.createLine()
    if not first.isValid():
        layout.endLayout()
        return cleaned
    first.setLineWidth(width)
    firstEnd = first.textStart() + first.textLength()
    second = layout.createLine()
    layout.endLayout()
    if not second.isValid() or firstEnd >= len(cleaned):
        return cleaned
    firstLine = cleaned[:firstEnd].rstrip()
    secondLine = QFontMetrics(font).elidedText(cleaned[firstEnd:].lstrip(), Qt.TextElideMode.ElideRight, width)
    return f"{firstLine}\n{secondLine}" if secondLine else firstLine


def drawGlowCard(
    painter: QPainter,
    rect: QRect,
    baseColor: QColor,
    glowColor: QColor,
    borderColor: QColor,
) -> None:
    cardRect = QRectF(rect).adjusted(1.0, 1.0, -1.0, -1.0)
    painter.setPen(Qt.PenStyle.NoPen)
    painter.setBrush(baseColor)
    painter.drawRoundedRect(cardRect, 8, 8)

    glowStart = QColor(glowColor)
    glowStart.setAlpha(0)
    gradient = QLinearGradient(cardRect.left() + cardRect.width() * 0.25, 0, cardRect.right(), 0)
    gradient.setColorAt(0.0, glowStart)
    gradient.setColorAt(1.0, glowColor)
    painter.setBrush(gradient)
    painter.setPen(QPen(borderColor, 1))
    painter.drawRoundedRect(cardRect, 8, 8)


def createScrollContainer(parent: QWidget, *, useFastScroll: bool = True) -> tuple[ScrollArea, QWidget]:
    scroll = FastScrollArea(parent) if useFastScroll else ScrollArea(parent)
    container = QWidget()
    scroll.setWidget(container)
    scroll.setWidgetResizable(True)
    scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
    scroll.enableTransparentBackground()
    container.setStyleSheet(".QWidget { background: transparent }")
    return scroll, container


def createMarkdownScroll(
    parent: QWidget, coroutineRunner: CoroutineRunner,
) -> tuple[ScrollArea, MarkdownViewer]:
    scroll, container = createScrollContainer(parent, useFastScroll=True)
    viewer = MarkdownViewer(
        container,
        frameless=True,
        autoHeight=True,
        coroutineRunner=coroutineRunner,
        imageFetcher=lambda url: raceGitHub(url, fetchImageBytes),
    )
    viewer.setMaximumWidth(MARKDOWN_MAX_WIDTH)

    row = QHBoxLayout()
    row.setContentsMargins(0, 0, 0, 0)
    row.setSpacing(0)
    row.addStretch(0)
    row.addWidget(viewer, 1)
    row.addStretch(0)

    outer = QVBoxLayout(container)
    outer.setContentsMargins(0, 0, 0, 20)
    outer.setSpacing(0)
    outer.addLayout(row)
    outer.addStretch(1)
    return scroll, viewer


def createEmptyPage(icon, text: str, parent: QWidget) -> tuple[QWidget, EmptyStatusWidget]:
    page = QWidget(parent)
    page.setStyleSheet(".QWidget { background: transparent }")
    status = EmptyStatusWidget(icon, text, page)
    status.setMinimumWidth(200)
    layout = QVBoxLayout(page)
    layout.setContentsMargins(PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN)
    layout.addStretch(1)
    layout.addWidget(status, 0, Qt.AlignmentFlag.AlignCenter)
    layout.addStretch(1)
    return page, status


def updateTransferControls(
    button: InstallButton,
    badge: PackBadge,
    transfer: PackTransfer,
    *,
    isInstalled: bool,
    hasUpdate: bool,
    canInstall: bool,
    shouldShowInstalledButton: bool,
    shouldInlineError: bool = False,
) -> None:
    action = transfer.action
    badge.hide()
    badge.setToolTip("")
    button.setEnabled(True)
    button.show()

    if action == PackAction.DOWNLOADING:
        button.setProgress(max(0, min(100, round(transfer.progress))))
        return

    button.setProgress(None)
    if action == PackAction.STAGED_INSTALL:
        badge.setBadge(QCoreApplication.translate("PackPage", "待重启生效"), "accent")
        badge.show()
        button.hide()
    elif action == PackAction.STAGED_DELETE:
        badge.setBadge(QCoreApplication.translate("PackPage", "待重启卸载"), "warning")
        badge.show()
        button.hide()
    elif action == PackAction.FAILED:
        errorText = toLocalizedError(transfer.error) if transfer.error is not None else ""
        if shouldInlineError:
            badge.setBadge(errorText or QCoreApplication.translate("PackPage", "安装失败"), "error")
        else:
            badge.setBadge(QCoreApplication.translate("PackPage", "安装失败"), "error")
            badge.setToolTip(errorText)
        badge.show()
        button.setText(QCoreApplication.translate("PackPage", "重试"))
    elif hasUpdate:
        button.setText(QCoreApplication.translate("PackPage", "更新"))
    elif isInstalled:
        if shouldShowInstalledButton:
            button.setText(QCoreApplication.translate("PackPage", "已安装"))
            button.setEnabled(False)
        else:
            button.hide()
    elif not canInstall:
        button.setText(QCoreApplication.translate("PackPage", "不兼容"))
        button.setEnabled(False)
    else:
        button.setText(QCoreApplication.translate("PackPage", "安装"))


class StarCountWidget(QWidget):
    def __init__(self, count: int = 0, *, leftGap: int = 0, parent=None) -> None:
        super().__init__(parent)
        self._count = 0
        self._text = ""
        self._leftGap = leftGap
        self._initWidget()
        self._initLayout()
        self._bind()
        self.setCount(count)

    def _initWidget(self) -> None:
        setFont(self, 12)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.setSizePolicy(QSizePolicy.Policy.Fixed, QSizePolicy.Policy.Fixed)
        self.hide()

    def _initLayout(self) -> None:
        pass

    def _bind(self) -> None:
        pass

    def setLeftGap(self, gap: int) -> None:
        if gap == self._leftGap:
            return
        self._leftGap = gap
        self.updateGeometry()
        self.update()

    def setCount(self, count: int) -> None:
        normalized = max(0, count)
        if normalized == self._count:
            return
        self._count = normalized
        self._text = (
            "" if normalized <= 0
            else str(normalized) if normalized < 1000
            else f"{normalized / 1000:.1f}k".replace(".0k", "k")
        )
        self.setVisible(normalized > 0)
        self.updateGeometry()
        self.update()

    def sizeHint(self) -> QSize:
        fm = self.fontMetrics()
        width = self._leftGap + 12 + 3 + fm.horizontalAdvance(self._text) if self._text else 0
        return QSize(width, max(12, fm.height()))

    def minimumSizeHint(self) -> QSize:
        return self.sizeHint()

    def paintEvent(self, event) -> None:
        if not self._text:
            return
        color = SECONDARY_COLORS[1 if isDarkTheme() else 0]
        cx = self._leftGap + 6.0
        cy = self.height() / 2.0 + 0.3
        star = QPolygonF([QPointF(cx + x * 5.0, cy + y * 5.0) for x, y in STAR_UNIT_POINTS])
        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            pen = QPen(color, 1.15, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
            painter.setPen(pen)
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.drawPolygon(star)
            painter.setPen(color)
            textRect = QRect(self._leftGap + 15, 0, max(0, self.width() - self._leftGap - 15), self.height())
            painter.drawText(textRect, Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, self._text)


class PackIconWidget(QWidget):
    def __init__(self, size: int = 40, parent=None) -> None:
        super().__init__(parent)
        self._size = size
        self._radius = 6 if size <= 32 else (8 if size <= 44 else 12)
        self._pixmapKey: int | None = None
        self._pixmap: QPixmap | None = None
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setFixedSize(self._size, self._size)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)

    def _initLayout(self) -> None:
        pass

    def _bind(self) -> None:
        pass

    def setPixmap(self, pixmap: QPixmap | None) -> None:
        if pixmap is None or pixmap.isNull():
            if self._pixmap is not None:
                self._pixmap = None
                self._pixmapKey = None
                self.update()
            return
        key = pixmap.cacheKey()
        if key == self._pixmapKey:
            return
        self._pixmapKey = key
        side = min(pixmap.width(), pixmap.height())
        cropped = (
            pixmap.copy((pixmap.width() - side) // 2, (pixmap.height() - side) // 2, side, side)
            if side > 0 and pixmap.width() != pixmap.height() else pixmap
        )
        target = max(1, round(self._size * max(self.devicePixelRatioF(), pixmap.devicePixelRatio(), 1.0)))
        self._pixmap = (
            cropped.scaled(target, target, Qt.AspectRatioMode.IgnoreAspectRatio, Qt.TransformationMode.SmoothTransformation)
            if side > target else cropped
        )
        self.update()

    def paintEvent(self, event) -> None:
        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            if self._pixmap is not None:
                painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
                clipPath = QPainterPath()
                clipPath.addRoundedRect(QRectF(self.rect()), self._radius, self._radius)
                painter.setClipPath(clipPath)
                painter.drawPixmap(QRectF(self.rect()), self._pixmap, QRectF(self._pixmap.rect()))
                return
            isDark = isDarkTheme()
            painter.setBrush(QColor(255, 255, 255, 13 if isDark else 170))
            painter.setPen(QColor(0, 0, 0, 48 if isDark else 12))
            painter.drawRoundedRect(self.rect().adjusted(1, 1, -1, -1), self._radius, self._radius)
            iconSize = round(self._size * 0.45)
            offset = (self._size - iconSize) / 2.0
            FluentIcon.APPLICATION.render(painter, QRectF(offset, offset, iconSize, iconSize))


class InteractiveRow(QWidget):
    clicked = Signal()

    def __init__(self, parent=None, *, isInteractive: bool = True) -> None:
        super().__init__(parent)
        self._isInteractive = isInteractive
        self._isHovered = False
        self._isPressed = False
        self._hasTopDivider = False
        self.setAttribute(Qt.WidgetAttribute.WA_Hover, isInteractive)

    def setTopDividerVisible(self, isVisible: bool) -> None:
        if self._hasTopDivider != isVisible:
            self._hasTopDivider = isVisible
            self.update()

    def enterEvent(self, event) -> None:
        if self._isInteractive:
            self._isHovered = True
            self.update()
        super().enterEvent(event)

    def leaveEvent(self, event) -> None:
        if self._isHovered or self._isPressed:
            self._isHovered = False
            self._isPressed = False
            self.update()
        super().leaveEvent(event)

    def mousePressEvent(self, event) -> None:
        if self._isInteractive and event.button() == Qt.MouseButton.LeftButton:
            self._isPressed = True
            self.update()
            event.accept()
            return
        super().mousePressEvent(event)

    def mouseReleaseEvent(self, event) -> None:
        if self._isInteractive and self._isPressed and event.button() == Qt.MouseButton.LeftButton:
            self._isPressed = False
            self.update()
            if self.rect().contains(event.position().toPoint()):
                self.clicked.emit()
            event.accept()
            return
        super().mouseReleaseEvent(event)

    def paintEvent(self, event) -> None:
        isHighlighted = self._isInteractive and (self._isHovered or self._isPressed)
        if not self._hasTopDivider and not isHighlighted:
            return
        isDark = isDarkTheme()
        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            if self._hasTopDivider:
                divider = QColor(255, 255, 255, 14) if isDark else QColor(0, 0, 0, 14)
                painter.fillRect(16, 0, max(0, self.width() - 32), 1, divider)
            if isHighlighted:
                if isDark:
                    color = QColor(255, 255, 255, 7 if self._isPressed else 12)
                else:
                    color = QColor(0, 0, 0, 5 if self._isPressed else 9)
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(color)
                painter.drawRoundedRect(self.rect().adjusted(4, 2, -4, -2), 6, 6)


class MarketPackCard(CardWidget):
    openRequested = Signal(object)
    actionRequested = Signal(object)

    def __init__(
        self,
        pack: MarketPack,
        *,
        isInstalled: bool,
        hasUpdate: bool,
        canInstall: bool,
        transfer: PackTransfer,
        iconPixmap: QPixmap | None = None,
        authorAvatar: QPixmap | None = None,
        avatarUrl: str | None = None,
        parent=None,
    ) -> None:
        super().__init__(parent)
        self.pack = pack
        self._isInstalled = isInstalled
        self._hasUpdate = hasUpdate
        self._canInstall = canInstall
        self._transfer = transfer
        self._lastElideWidth = 0
        self.avatarUrl = toGithubAvatarUrl(pack.repo) if avatarUrl is None else avatarUrl
        self.searchKey = " ".join(
            p for p in (pack.id, pack.name, pack.author, pack.summary, *pack.tags) if p
        ).lower()

        self._initWidget()
        self._initLayout()
        self._bind()
        self.iconWidget.setPixmap(iconPixmap)
        self.setAuthorAvatar(authorAvatar)
        self._updateActionState()

    def _initWidget(self) -> None:
        self.setFixedHeight(112)

        self.iconWidget = PackIconWidget(size=40, parent=self)
        self.titleLabel = StrongBodyLabel(self.pack.name, self)
        self.titleLabel.setSizePolicy(QSizePolicy.Policy.Maximum, QSizePolicy.Policy.Preferred)
        self.titleLabel.setMinimumWidth(0)
        self.titleLabel.installEventFilter(LabelElideFilter(self.titleLabel))
        self.versionBadge = PackBadge(f"v{self.pack.version}", "neutral", self)
        self.featuredBadge = PackBadge(QCoreApplication.translate("PackPage", "甄选"), "featured", self)
        self.featuredBadge.setVisible(self.pack.isFeatured)
        self.authorAvatar = AvatarWidget(self)
        self.authorAvatar.setRadius(9)
        self.authorAvatar.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.authorAvatar.hide()
        self.authorLabel = CaptionLabel(self.pack.author or self.pack.id, self)
        self.authorLabel.setTextColor(*SECONDARY_COLORS)
        self.starsWidget = StarCountWidget(self.pack.stars, leftGap=4, parent=self)

        self.compatBadge = PackBadge(
            QCoreApplication.translate("PackPage", "需 GD >= {0}").format(self.pack.gdMinVersion), "error", self,
        )
        self.compatBadge.setVisible(not self._canInstall and bool(self.pack.gdMinVersion))

        self.statusBadge = PackBadge("", "neutral", self)
        self.statusBadge.installEventFilter(ToolTipFilter(self.statusBadge))
        self.statusBadge.hide()

        self.actionButton = InstallButton(self)
        self.actionButton.setText(
            QCoreApplication.translate("PackPage", "更新")
            if self._hasUpdate else QCoreApplication.translate("PackPage", "安装")
        )
        self.actionButton.setFixedHeight(30)

        self.summaryLabel = CaptionLabel(self)
        self.summaryLabel.setTextColor(*SECONDARY_COLORS)
        self.summaryLabel.setWordWrap(True)
        self.summaryLabel.setFixedHeight(34)
        self.summaryLabel.setAlignment(Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignTop)

    def _initLayout(self) -> None:
        titleRow = QHBoxLayout()
        titleRow.setSpacing(6)
        titleRow.addWidget(self.titleLabel)
        titleRow.addWidget(self.versionBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addWidget(self.featuredBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addWidget(self.statusBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addStretch(1)

        authorRow = QHBoxLayout()
        authorRow.setSpacing(6)
        authorRow.addWidget(self.authorAvatar, 0, Qt.AlignmentFlag.AlignVCenter)
        authorRow.addWidget(self.authorLabel, 0, Qt.AlignmentFlag.AlignVCenter)
        authorRow.addWidget(self.starsWidget, 0, Qt.AlignmentFlag.AlignVCenter)
        authorRow.addWidget(self.compatBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        authorRow.addStretch(1)

        headerText = QVBoxLayout()
        headerText.setSpacing(4)
        headerText.addLayout(titleRow)
        headerText.addLayout(authorRow)

        topRow = QHBoxLayout()
        topRow.setSpacing(12)
        topRow.addWidget(self.iconWidget, 0, Qt.AlignmentFlag.AlignVCenter)
        topRow.addLayout(headerText, 1)
        topRow.addWidget(self.actionButton, 0, Qt.AlignmentFlag.AlignVCenter)

        root = QVBoxLayout(self)
        root.setContentsMargins(16, 14, 16, 14)
        root.setSpacing(8)
        root.addLayout(topRow)
        root.addWidget(self.summaryLabel)
        root.addStretch(1)

    def _bind(self) -> None:
        self.clicked.connect(lambda: self.openRequested.emit(self.pack))
        self.actionButton.clicked.connect(lambda: self.actionRequested.emit(self.pack))

    def setAuthorAvatar(self, pixmap: QPixmap | None) -> None:
        if pixmap is None or pixmap.isNull():
            self.authorAvatar.hide()
            return
        self.authorAvatar.setImage(pixmap)
        self.authorAvatar.show()

    def setState(
        self, *, isInstalled: bool, hasUpdate: bool, canInstall: bool, transfer: PackTransfer,
    ) -> None:
        if (
            self._isInstalled == isInstalled
            and self._hasUpdate == hasUpdate
            and self._canInstall == canInstall
            and self._transfer == transfer
        ):
            return
        self._isInstalled = isInstalled
        self._hasUpdate = hasUpdate
        self._canInstall = canInstall
        self._transfer = transfer
        self.compatBadge.setVisible(not canInstall and bool(self.pack.gdMinVersion))
        self._updateActionState()

    def setTransfer(self, transfer: PackTransfer) -> None:
        if transfer == self._transfer:
            return
        self._transfer = transfer
        self._updateActionState()

    def _updateActionState(self) -> None:
        updateTransferControls(
            self.actionButton,
            self.statusBadge,
            self._transfer,
            isInstalled=self._isInstalled,
            hasUpdate=self._hasUpdate,
            canInstall=self._canInstall,
            shouldShowInstalledButton=True,
        )

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        availWidth = max(120, self.width() - 32)
        if availWidth == self._lastElideWidth:
            return
        self._lastElideWidth = availWidth
        self.summaryLabel.setText(
            elideTwoLines(self.pack.summary or self.pack.id, self.summaryLabel.font(), availWidth)
        )

    def paintEvent(self, event) -> None:
        if not self.pack.isFeatured:
            super().paintEvent(event)
            return

        isDark = isDarkTheme()
        isHovered = self.isHover and not self.isPressed
        if isDark:
            baseAlpha = 8 if self.isPressed else (18 if self.isHover else 11)
            glowColor = QColor(245, 196, 81, 26)
            borderColor = QColor(245, 196, 81, 96 if isHovered else 64)
        else:
            baseAlpha = 160 if self.isPressed else (212 if self.isHover else 184)
            glowColor = QColor(212, 152, 18, 18)
            borderColor = QColor(196, 132, 0, 84 if isHovered else 56)

        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            drawGlowCard(painter, self.rect(), QColor(255, 255, 255, baseAlpha), glowColor, borderColor)


class InstalledPackCard(InteractiveRow):
    openRequested = Signal(object)
    toggleRequested = Signal(object, bool)
    updateRequested = Signal(object)
    deleteRequested = Signal(object)

    def __init__(
        self,
        manifest: PackManifest,
        displayName: str,
        *,
        isOfficial: bool,
        isEnabled: bool,
        updatePack: MarketPack | None,
        transfer: PackTransfer,
        officialUpdate: UpdateInfo | None = None,
        iconPixmap: QPixmap | None = None,
        hasLocalIcon: bool = False,
        parent=None,
    ) -> None:
        super().__init__(parent)
        self._manifest = manifest
        self._displayName = displayName
        self.isOfficial = isOfficial
        self.hasLocalIcon = hasLocalIcon
        self._updatePack = updatePack
        self._transfer = transfer
        self._officialUpdate = officialUpdate
        self.searchKey = " ".join(
            p for p in (manifest.name, displayName, manifest.author, manifest.summary, *manifest.tags) if p
        ).lower()

        self._initWidget()
        self._initLayout()
        self._bind()
        self.iconWidget.setPixmap(iconPixmap)
        self.setPackEnabled(isEnabled)

    def _initWidget(self) -> None:
        self.iconWidget = PackIconWidget(size=40, parent=self)
        self.titleLabel = StrongBodyLabel(self._displayName, self)
        self.titleLabel.setSizePolicy(QSizePolicy.Policy.Maximum, QSizePolicy.Policy.Preferred)
        self.titleLabel.setMinimumWidth(0)
        self.titleLabel.installEventFilter(LabelElideFilter(self.titleLabel))

        self.versionBadge = PackBadge(f"v{self._manifest.version}" if self._manifest.version else "", "neutral", self)
        self.versionBadge.setVisible(bool(self._manifest.version))

        self.statusBadge = PackBadge("", "neutral", self)
        self.statusBadge.installEventFilter(ToolTipFilter(self.statusBadge))

        subtitle = (self._manifest.summary or self._manifest.author or self._manifest.name).strip()
        self.summaryLabel = CaptionLabel(subtitle if subtitle != self._displayName.strip() else "", self)
        self.summaryLabel.setTextColor(*SECONDARY_COLORS)
        self.summaryLabel.setWordWrap(True)
        self.summaryLabel.setVisible(bool(self.summaryLabel.text()))

        self.updateButton = InstallButton(self)
        self.updateButton.setText(QCoreApplication.translate("PackPage", "更新"))
        self.updateButton.setFixedHeight(30)

        self.folderButton = createIconButton(
            FluentIcon.FOLDER, QCoreApplication.translate("PackPage", "打开目录"), self,
        )
        self.deleteButton = createIconButton(
            FluentIcon.DELETE, QCoreApplication.translate("PackPage", "卸载"), self,
        )
        self.enableSwitch = createBareSwitch(self)

    def _initLayout(self) -> None:
        titleRow = QHBoxLayout()
        titleRow.setSpacing(6)
        titleRow.addWidget(self.titleLabel)
        titleRow.addWidget(self.versionBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addWidget(self.statusBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addStretch(1)

        textLayout = QVBoxLayout()
        textLayout.setSpacing(3)
        textLayout.setAlignment(Qt.AlignmentFlag.AlignVCenter)
        textLayout.addLayout(titleRow)
        textLayout.addWidget(self.summaryLabel)

        root = QHBoxLayout(self)
        root.setContentsMargins(16, 12, 16, 12)
        root.setSpacing(12)
        root.addWidget(self.iconWidget)
        root.addLayout(textLayout, 1)
        root.addWidget(self.updateButton)
        root.addWidget(self.folderButton)
        root.addWidget(self.deleteButton)
        root.addWidget(self.enableSwitch)

    def _bind(self) -> None:
        self.clicked.connect(lambda: self.openRequested.emit(self._manifest))
        self.updateButton.clicked.connect(lambda: self.updateRequested.emit(self._updatePack))
        self.folderButton.clicked.connect(lambda: revealInFolder(self._manifest.folder))
        self.deleteButton.clicked.connect(lambda: self.deleteRequested.emit(self._manifest))
        self.enableSwitch.checkedChanged.connect(lambda checked: self.toggleRequested.emit(self._manifest, checked))

    def setPackEnabled(self, isEnabled: bool) -> None:
        if self.enableSwitch.isChecked() != isEnabled:
            with QSignalBlocker(self.enableSwitch):
                self.enableSwitch.setChecked(isEnabled)
        self._updateState(isEnabled)

    def setTransfer(self, transfer: PackTransfer) -> None:
        if transfer == self._transfer:
            return
        self._transfer = transfer
        self._updateState(self.enableSwitch.isChecked())

    def setOfficialUpdate(self, update: UpdateInfo) -> None:
        if update == self._officialUpdate:
            return
        self._officialUpdate = update
        self._updateState(self.enableSwitch.isChecked())

    def setUpdatePack(self, updatePack: MarketPack | None) -> None:
        if updatePack == self._updatePack:
            return
        self._updatePack = updatePack
        self._updateState(self.enableSwitch.isChecked())

    def _showStatus(self, text: str, tone: str, tooltip: str = "") -> None:
        self.statusBadge.setBadge(text, tone)
        self.statusBadge.setToolTip(tooltip)
        self.statusBadge.show()

    def _updateState(self, isEnabled: bool) -> None:
        self.statusBadge.hide()
        self.statusBadge.setToolTip("")
        self.updateButton.hide()
        self.deleteButton.setVisible(
            not self.isOfficial and self._transfer.action != PackAction.STAGED_DELETE
        )

        if self.isOfficial and self._officialUpdate is not None:
            self.updateButton.setProgress(None)
            state = self._officialUpdate.state
            if state == UpdateState.DOWNLOADING:
                self._showStatus(QCoreApplication.translate("PackPage", "更新中…"), "accent")
                return
            if state == UpdateState.READY:
                self._showStatus(QCoreApplication.translate("PackPage", "重启后生效"), "accent")
                return
            if state == UpdateState.FAILED:
                tooltip = toLocalizedError(self._officialUpdate.error) if self._officialUpdate.error is not None else ""
                self._showStatus(QCoreApplication.translate("PackPage", "更新失败"), "error", tooltip)
                return

        action = self._transfer.action
        if action == PackAction.DOWNLOADING:
            if self._updatePack is not None:
                self.updateButton.setProgress(max(0, min(100, round(self._transfer.progress))))
                self.updateButton.setEnabled(True)
                self.updateButton.show()
            else:
                self.updateButton.setProgress(None)
                self._showStatus(
                    QCoreApplication.translate("PackPage", "更新中 {0}%").format(round(self._transfer.progress)),
                    "accent",
                )
            return

        self.updateButton.setProgress(None)
        if action == PackAction.STAGED_INSTALL:
            self._showStatus(QCoreApplication.translate("PackPage", "待重启生效"), "accent")
        elif action == PackAction.STAGED_DELETE:
            self._showStatus(QCoreApplication.translate("PackPage", "待重启卸载"), "warning")
        elif action == PackAction.FAILED:
            tooltip = toLocalizedError(self._transfer.error) if self._transfer.error is not None else ""
            self._showStatus(QCoreApplication.translate("PackPage", "操作失败"), "error", tooltip)
            if self._updatePack is not None:
                self.updateButton.setText(QCoreApplication.translate("PackPage", "重试更新"))
                self.updateButton.show()
        else:
            if not isEnabled:
                self._showStatus(QCoreApplication.translate("PackPage", "已禁用"), "neutral")
            if self._updatePack is not None:
                self.updateButton.setText(
                    QCoreApplication.translate("PackPage", "更新至 v{0}").format(self._updatePack.version)
                )
                self.updateButton.show()


class PackDependencyRow(InteractiveRow):
    def __init__(
        self,
        packId: str,
        displayName: str,
        *,
        iconPixmap: QPixmap | None = None,
        isInteractive: bool = True,
        parent=None,
    ) -> None:
        super().__init__(parent, isInteractive=isInteractive)
        self._packId = packId
        self._displayName = displayName

        self._initWidget()
        self._initLayout()
        self._bind()
        self.iconWidget.setPixmap(iconPixmap)

    def _initWidget(self) -> None:
        self.iconWidget = PackIconWidget(size=28, parent=self)
        self.nameLabel = BodyLabel(self._displayName, self)
        self.idLabel = CaptionLabel(self._packId, self)
        self.idLabel.setTextColor(*SECONDARY_COLORS)
        self.idLabel.setVisible(self._packId != self._displayName)

        self.chevronIcon = IconWidget(FluentIcon.CHEVRON_RIGHT, self)
        self.chevronIcon.setFixedSize(12, 12)
        self.chevronIcon.setVisible(self._isInteractive)

    def _initLayout(self) -> None:
        textLayout = QVBoxLayout()
        textLayout.setSpacing(2)
        textLayout.setAlignment(Qt.AlignmentFlag.AlignVCenter)
        textLayout.addWidget(self.nameLabel)
        textLayout.addWidget(self.idLabel)

        layout = QHBoxLayout(self)
        layout.setContentsMargins(16, 10, 16, 10)
        layout.setSpacing(12)
        layout.addWidget(self.iconWidget, 0, Qt.AlignmentFlag.AlignVCenter)
        layout.addLayout(textLayout, 1)
        layout.addWidget(self.chevronIcon, 0, Qt.AlignmentFlag.AlignVCenter)

    def _bind(self) -> None:
        pass


class PackDetailView(QWidget):
    backRequested = Signal()
    packRequested = Signal(str)
    installRequested = Signal(object)
    toggleRequested = Signal(object, bool)
    deleteRequested = Signal(object)

    def __init__(
        self,
        featureService: FeatureService,
        marketService: MarketService,
        coroutineRunner: CoroutineRunner,
        parent=None,
    ) -> None:
        super().__init__(parent)
        self._featureService = featureService
        self._marketService = marketService
        self._coroutineRunner = coroutineRunner
        self._marketPack: MarketPack | None = None
        self._manifest: PackManifest | None = None
        self._repoUrl = ""
        self._baseRawUrl = ""
        self._baseBlobUrl = ""
        self._authorAvatarUrl = ""
        self._readmeEpoch = 0
        self._readmeWorkId: str | None = None

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        self.backButton = createIconButton(
            FluentIcon.RETURN, QCoreApplication.translate("PackPage", "返回"), self,
        )
        self.breadcrumb = BreadcrumbBar(self)

        self.headerCard = SimpleCardWidget(self)
        self.iconWidget = PackIconWidget(size=56, parent=self.headerCard)
        self.nameLabel = SubtitleLabel(self.headerCard)
        self.versionBadge = PackBadge("", "neutral", self.headerCard)
        self.featuredBadge = PackBadge(QCoreApplication.translate("PackPage", "甄选"), "featured", self.headerCard)
        self.featuredBadge.hide()
        self.authorAvatar = AvatarWidget(self.headerCard)
        self.authorAvatar.setRadius(10)
        self.authorAvatar.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.authorAvatar.hide()
        self.authorLabel = CaptionLabel(self.headerCard)
        self.authorLabel.setTextColor(*SECONDARY_COLORS)
        self.starsWidget = StarCountWidget(0, leftGap=2, parent=self.headerCard)
        self.compatBadge = PackBadge("", "error", self.headerCard)
        self.compatBadge.hide()
        self.statusBadge = PackBadge("", "neutral", self.headerCard)
        self.statusBadge.hide()

        self.primaryButton = InstallButton(self.headerCard)
        self.primaryButton.setText(QCoreApplication.translate("PackPage", "安装"))
        self.primaryButton.setFixedHeight(30)

        self.folderButton = createIconButton(
            FluentIcon.FOLDER, QCoreApplication.translate("PackPage", "打开目录"), self.headerCard,
        )
        self.deleteButton = createIconButton(
            FluentIcon.DELETE, QCoreApplication.translate("PackPage", "卸载"), self.headerCard,
        )
        self.openRepoButton = createIconButton(
            FluentIcon.GLOBE, QCoreApplication.translate("PackPage", "在浏览器中打开仓库"), self.headerCard,
        )
        self.enableSwitch = createBareSwitch(self.headerCard)

        self.pivot = Pivot(self)
        self.pivot.setFixedHeight(36)
        self.tabStack = QStackedWidget(self)

        self.readmeStack = QStackedWidget(self.tabStack)
        self.readmeLoading = QWidget(self.readmeStack)
        self.readmeLoading.setStyleSheet(".QWidget { background: transparent }")
        self.readmeRing = IndeterminateProgressRing(self.readmeLoading)
        self.readmeRing.setFixedSize(36, 36)
        self.readmeRing.stop()
        self.readmeLoadingLabel = CaptionLabel(QCoreApplication.translate("PackPage", "正在加载介绍…"), self.readmeLoading)
        self.readmeLoadingLabel.setTextColor(*SECONDARY_COLORS)
        self.readmeScroll, self.readmeViewer = createMarkdownScroll(self.readmeStack, self._coroutineRunner)
        self.readmeFallback = QWidget(self.readmeStack)
        self.readmeFallback.setStyleSheet(".QWidget { background: transparent }")
        self.readmeFallbackStatus = EmptyStatusWidget(
            FluentIcon.DOCUMENT, QCoreApplication.translate("PackPage", "暂无介绍"), self.readmeFallback,
        )
        self.readmeFallbackStatus.setMinimumWidth(200)
        self.readmeRetryButton = PushButton(FluentIcon.SYNC, QCoreApplication.translate("PackPage", "重试"), self.readmeFallback)

        self.changelogStack = QStackedWidget(self.tabStack)
        self.changelogScroll, self.changelogViewer = createMarkdownScroll(self.changelogStack, self._coroutineRunner)
        self.changelogEmptyPage, self.changelogEmpty = createEmptyPage(
            FluentIcon.HISTORY, QCoreApplication.translate("PackPage", "暂无更新日志"), self.changelogStack,
        )

        self.detailsScroll, self.detailsContainer = createScrollContainer(self.tabStack, useFastScroll=False)

        for key, text, index in (
            ("readme", QCoreApplication.translate("PackPage", "介绍"), 0),
            ("changelog", QCoreApplication.translate("PackPage", "更新日志"), 1),
            ("details", QCoreApplication.translate("PackPage", "信息与依赖"), 2),
        ):
            self.pivot.addItem(key, text, onClick=lambda _=False, i=index: self.tabStack.setCurrentIndex(i))
            if item := self.pivot.widget(key):
                setFont(item, 15)

        self.escapeShortcut = QShortcut(QKeySequence(Qt.Key.Key_Escape), self)
        self.escapeShortcut.setContext(Qt.ShortcutContext.WidgetWithChildrenShortcut)
        for target in (
            self,
            self.readmeScroll.viewport(),
            self.readmeViewer.viewport(),
            self.changelogScroll.viewport(),
            self.changelogViewer.viewport(),
            self.detailsScroll.viewport(),
        ):
            target.installEventFilter(self)

    def _initLayout(self) -> None:
        navRow = QHBoxLayout()
        navRow.setSpacing(6)
        navRow.addWidget(self.backButton, 0, Qt.AlignmentFlag.AlignVCenter)
        navRow.addWidget(self.breadcrumb, 1, Qt.AlignmentFlag.AlignVCenter)

        titleRow = QHBoxLayout()
        titleRow.setSpacing(6)
        titleRow.addWidget(self.nameLabel)
        titleRow.addWidget(self.versionBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addWidget(self.featuredBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addWidget(self.statusBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        titleRow.addStretch(1)

        authorRow = QHBoxLayout()
        authorRow.setSpacing(8)
        authorRow.addWidget(self.authorAvatar, 0, Qt.AlignmentFlag.AlignVCenter)
        authorRow.addWidget(self.authorLabel, 0, Qt.AlignmentFlag.AlignVCenter)
        authorRow.addWidget(self.starsWidget, 0, Qt.AlignmentFlag.AlignVCenter)
        authorRow.addWidget(self.compatBadge, 0, Qt.AlignmentFlag.AlignVCenter)
        authorRow.addStretch(1)

        headerText = QVBoxLayout()
        headerText.setSpacing(6)
        headerText.setAlignment(Qt.AlignmentFlag.AlignVCenter)
        headerText.addLayout(titleRow)
        headerText.addLayout(authorRow)

        trailingRow = QHBoxLayout()
        trailingRow.setSpacing(8)
        for widget in (self.primaryButton, self.folderButton, self.deleteButton, self.openRepoButton, self.enableSwitch):
            trailingRow.addWidget(widget, 0, Qt.AlignmentFlag.AlignVCenter)

        headerLayout = QHBoxLayout(self.headerCard)
        headerLayout.setContentsMargins(20, 14, 20, 14)
        headerLayout.setSpacing(14)
        headerLayout.addWidget(self.iconWidget)
        headerLayout.addLayout(headerText, 1)
        headerLayout.addLayout(trailingRow)

        for container, spacing, items in (
            (self.readmeLoading, 10, (self.readmeRing, self.readmeLoadingLabel)),
            (self.readmeFallback, 12, (self.readmeFallbackStatus, self.readmeRetryButton)),
        ):
            box = QVBoxLayout(container)
            box.setSpacing(spacing)
            box.addStretch(1)
            for item in items:
                box.addWidget(item, 0, Qt.AlignmentFlag.AlignCenter)
            box.addStretch(1)

        self.readmeStack.addWidget(self.readmeLoading)
        self.readmeStack.addWidget(self.readmeScroll)
        self.readmeStack.addWidget(self.readmeFallback)

        self.changelogStack.addWidget(self.changelogScroll)
        self.changelogStack.addWidget(self.changelogEmptyPage)

        self.detailsLayout = QVBoxLayout(self.detailsContainer)
        self.detailsLayout.setContentsMargins(0, 0, 0, 16)
        self.detailsLayout.setSpacing(16)

        self.tabStack.addWidget(self.readmeStack)
        self.tabStack.addWidget(self.changelogStack)
        self.tabStack.addWidget(self.detailsScroll)

        root = QVBoxLayout(self)
        root.setContentsMargins(PAGE_MARGIN, 10, PAGE_MARGIN, PAGE_MARGIN)
        root.setSpacing(0)
        root.addLayout(navRow)
        root.addSpacing(8)
        root.addWidget(self.headerCard)
        root.addSpacing(8)
        root.addWidget(self.pivot, 0, Qt.AlignmentFlag.AlignLeft)
        root.addSpacing(12)
        root.addWidget(self.tabStack, 1)

    def _bind(self) -> None:
        self.backButton.clicked.connect(self._goBack)
        self.escapeShortcut.activated.connect(self._goBack)
        self.breadcrumb.currentItemChanged.connect(self._onBreadcrumbChanged)
        self.primaryButton.clicked.connect(lambda: self._marketPack and self.installRequested.emit(self._marketPack))
        self.folderButton.clicked.connect(lambda: self._manifest and revealInFolder(self._manifest.folder))
        self.enableSwitch.checkedChanged.connect(lambda c: self._manifest and self.toggleRequested.emit(self._manifest, c))
        self.deleteButton.clicked.connect(lambda: self._manifest and self.deleteRequested.emit(self._manifest))
        self.openRepoButton.clicked.connect(lambda: self._repoUrl and QDesktopServices.openUrl(QUrl(self._repoUrl)))
        self.readmeRetryButton.clicked.connect(self._refreshReadme)
        for scroll, viewer in ((self.readmeScroll, self.readmeViewer), (self.changelogScroll, self.changelogViewer)):
            viewer.anchorScrollRequested.connect(
                lambda y, s=scroll, v=viewer: s.scrollTo(max(0, v.mapTo(s.widget(), QPoint(0, y)).y()))
            )

    def showPack(
        self,
        *,
        marketPack: MarketPack | None,
        manifest: PackManifest | None,
        originLabel: str,
        iconPixmap: QPixmap | None,
        authorAvatar: QPixmap | None = None,
        authorAvatarUrl: str = "",
    ) -> None:
        self.cancelLoading()
        self._marketPack = marketPack
        self._manifest = manifest
        self._authorAvatarUrl = authorAvatarUrl
        self.primaryButton.setProgress(None)
        self.primaryButton.setText(
            QCoreApplication.translate("PackPage", "更新")
            if manifest is not None else QCoreApplication.translate("PackPage", "安装")
        )

        displayName = (
            marketPack.name if marketPack is not None
            else packDisplayName(manifest, self._featureService)
        )
        author = (marketPack.author if marketPack is not None else "") or (manifest.author if manifest is not None else "")
        version = (
            manifest.version if manifest is not None and manifest.version
            else (marketPack.version if marketPack is not None else "")
        )
        minVer = (marketPack.gdMinVersion if marketPack is not None else "") or (manifest.gdMinVersion if manifest is not None else "")

        with QSignalBlocker(self.breadcrumb):
            self.breadcrumb.clear()
            for child in self.breadcrumb.children():
                if isinstance(child, QWidget) and child is not self.breadcrumb.elideButton:
                    child.hide()
                    child.setParent(None)
            self.breadcrumb.addItem("root", QCoreApplication.translate("PackPage", "功能包"))
            self.breadcrumb.addItem("detail", displayName)

        self.iconWidget.setPixmap(iconPixmap)
        self.nameLabel.setText(displayName)
        self.versionBadge.setBadge(f"v{version}", "neutral")
        self.versionBadge.setVisible(bool(version))
        self.featuredBadge.setVisible(bool(marketPack is not None and marketPack.isFeatured))
        self.authorLabel.setText(author)
        self.authorLabel.setVisible(bool(author))
        self._applyAuthorAvatar(authorAvatar if author else None)
        self.starsWidget.setLeftGap(2 if author else 0)
        self.starsWidget.setCount(marketPack.stars if marketPack is not None else 0)
        isIncompatible = marketPack is not None and not self._marketService.canInstall(marketPack) and bool(minVer)
        self.compatBadge.setBadge(QCoreApplication.translate("PackPage", "需 GD >= {0}").format(minVer), "error")
        self.compatBadge.setVisible(isIncompatible)

        if marketPack is not None and marketPack.repo:
            self._repoUrl, self._baseRawUrl, self._baseBlobUrl = toRepoUrls(
                marketPack.repo, marketPack.branch, marketPack.readmePath,
            )
        else:
            self._repoUrl = manifest.homepage if manifest is not None else ""
            self._baseRawUrl = self._baseBlobUrl = ""
        self.openRepoButton.setVisible(bool(self._repoUrl))

        self.refreshActions()
        self._rebuildDetailsTab(originLabel, version, minVer)

        changelog = marketPack.changelog.strip() if marketPack is not None else ""
        if changelog:
            self.changelogViewer.setMarkdown(
                changelog, baseRawUrl=self._baseRawUrl, baseBlobUrl=self._baseBlobUrl,
            )
            self.changelogScroll.scrollTo(0)
            self.changelogStack.setCurrentWidget(self.changelogScroll)
        else:
            self.changelogStack.setCurrentWidget(self.changelogEmptyPage)

        self.readmeScroll.scrollTo(0)
        self.detailsScroll.scrollTo(0)
        self.pivot.setCurrentItem("readme")
        self.tabStack.setCurrentIndex(0)
        self._refreshReadme()
        self.setFocus()

    def setIconPixmap(self, packId: str, pixmap: QPixmap) -> None:
        if self._currentPackId() == packId:
            self.iconWidget.setPixmap(pixmap)

    def setAuthorAvatar(self, url: str, pixmap: QPixmap) -> None:
        if url and self._authorAvatarUrl == url and self.authorLabel.isVisible():
            self._applyAuthorAvatar(pixmap)

    def _applyAuthorAvatar(self, pixmap: QPixmap | None) -> None:
        if pixmap is None or pixmap.isNull():
            self.authorAvatar.hide()
            return
        self.authorAvatar.setImage(pixmap)
        self.authorAvatar.show()

    def refreshActions(self) -> None:
        packId = self._currentPackId()
        if not packId:
            return
        isInstalled = self._manifest is not None
        isOfficial = isInstalled and not self._marketService.isMarketPack(self._manifest)
        transfer = self._marketService.transferOf(packId)

        self.folderButton.setVisible(isInstalled)
        self.enableSwitch.setVisible(isInstalled)
        if isInstalled:
            isEnabled = packId not in cfg.disabledPacks.value
            if self.enableSwitch.isChecked() != isEnabled:
                with QSignalBlocker(self.enableSwitch):
                    self.enableSwitch.setChecked(isEnabled)

        self.deleteButton.setVisible(isInstalled and not isOfficial and transfer.action != PackAction.STAGED_DELETE)

        hasUpdate = (
            self._marketPack is not None
            and isInstalled
            and any(p.id == packId for p in self._marketService.availableUpdates())
        )
        canInstall = self._marketService.canInstall(self._marketPack) if self._marketPack is not None else True
        updateTransferControls(
            self.primaryButton,
            self.statusBadge,
            transfer,
            isInstalled=isInstalled,
            hasUpdate=hasUpdate,
            canInstall=canInstall,
            shouldShowInstalledButton=False,
            shouldInlineError=True,
        )
        if self._marketPack is None:
            self.primaryButton.setProgress(None)
            self.primaryButton.hide()

    def _currentPackId(self) -> str:
        if self._marketPack is not None:
            return self._marketPack.id
        return self._manifest.name if self._manifest is not None else ""

    def cancelLoading(self) -> None:
        if self._readmeWorkId is not None:
            self._coroutineRunner.cancel(self._readmeWorkId)
            self._readmeWorkId = None
        self.readmeRing.stop()
        self._readmeEpoch += 1

    def _refreshReadme(self) -> None:
        self.cancelLoading()
        epoch = self._readmeEpoch

        if self._marketPack is not None and self._marketPack.repo:
            self.readmeStack.setCurrentWidget(self.readmeLoading)
            self.readmeRing.start()
            baseRawUrl, baseBlobUrl = self._baseRawUrl, self._baseBlobUrl

            def onLoaded(text: str) -> None:
                if epoch != self._readmeEpoch:
                    return
                self._readmeWorkId = None
                self.readmeRing.stop()
                self.readmeViewer.setMarkdown(text, baseRawUrl=baseRawUrl, baseBlobUrl=baseBlobUrl)
                self.readmeScroll.scrollTo(0)
                self.readmeStack.setCurrentWidget(self.readmeScroll)

            def onFailed(_err: Exception) -> None:
                if epoch != self._readmeEpoch:
                    return
                self._readmeWorkId = None
                self.readmeRing.stop()
                self.readmeFallbackStatus.setText(QCoreApplication.translate("PackPage", "无法加载介绍页面"))
                self.readmeRetryButton.show()
                self.readmeStack.setCurrentWidget(self.readmeFallback)

            self._readmeWorkId = self._marketService.fetchReadme(
                self._marketPack, onLoaded, onFailed, owner=self,
            )
            return

        if self._manifest is not None:
            localReadme = self._manifest.folder / "README.md"
            localText = ""
            if localReadme.is_file():
                try:
                    localText = localReadme.read_text(encoding="utf-8")
                except OSError:
                    pass
            if localText := localText or self._manifest.summary:
                self.readmeViewer.setMarkdown(localText)
                self.readmeScroll.scrollTo(0)
                self.readmeStack.setCurrentWidget(self.readmeScroll)
                return

        self.readmeFallbackStatus.setText(QCoreApplication.translate("PackPage", "暂无介绍"))
        self.readmeRetryButton.hide()
        self.readmeStack.setCurrentWidget(self.readmeFallback)

    def _copyToClipboard(self, text: str) -> None:
        QApplication.clipboard().setText(text)
        InfoBar.success(
            QCoreApplication.translate("PackPage", "已复制到剪贴板"),
            "",
            duration=2000,
            position=InfoBarPosition.BOTTOM_RIGHT,
            parent=self.window(),
        )

    def _addDetailsSection(self, title: str) -> tuple[SimpleCardWidget, QVBoxLayout]:
        heading = StrongBodyLabel(title, self.detailsContainer)
        card = SimpleCardWidget(self.detailsContainer)
        cardLayout = QVBoxLayout(card)
        cardLayout.setContentsMargins(0, 4, 0, 4)
        cardLayout.setSpacing(0)

        sectionLayout = QVBoxLayout()
        sectionLayout.setSpacing(8)
        sectionLayout.addWidget(heading)
        sectionLayout.addWidget(card)
        self.detailsLayout.addLayout(sectionLayout)
        return card, cardLayout

    def _rebuildDetailsTab(self, originLabel: str, version: str, minVer: str) -> None:
        clearLayoutWidgets(self.detailsLayout)

        packId = self._currentPackId()
        detailsCard, detailsCardLayout = self._addDetailsSection(QCoreApplication.translate("PackPage", "基本信息"))

        copyTip = QCoreApplication.translate("PackPage", "复制")
        rows: list[tuple[str, str, bool, object, str, Callable[[], None] | None]] = [
            (QCoreApplication.translate("PackPage", "功能包 ID"), packId, False, FluentIcon.COPY, copyTip, lambda _=False, text=packId: self._copyToClipboard(text)),
            (QCoreApplication.translate("PackPage", "版本"), f"v{version}" if version else QCoreApplication.translate("PackPage", "未知"), False, None, "", None),
        ]
        if minVer:
            rows.append((QCoreApplication.translate("PackPage", "兼容版本"), f"Ghost Downloader >= {minVer}", False, None, "", None))
        rows.append((QCoreApplication.translate("PackPage", "来源"), originLabel or QCoreApplication.translate("PackPage", "未知"), False, None, "", None))
        if self._manifest is not None:
            folder = self._manifest.folder
            rows.append((QCoreApplication.translate("PackPage", "安装目录"), str(folder), False, FluentIcon.FOLDER, QCoreApplication.translate("PackPage", "打开目录"), lambda _=False, p=folder: revealInFolder(p)))
        if self._marketPack is not None and self._marketPack.sha256:
            sha256 = self._marketPack.sha256
            rows.append(("SHA256", sha256, True, FluentIcon.COPY, copyTip, lambda _=False, text=sha256: self._copyToClipboard(text)))

        for index, (caption, value, isMonospace, icon, tip, onAction) in enumerate(rows):
            if index > 0:
                addInsetSeparator(detailsCardLayout, detailsCard)
            captionLabel = CaptionLabel(caption, detailsCard)
            captionLabel.setFixedWidth(FIELD_CAPTION_WIDTH)
            captionLabel.setTextColor(*SECONDARY_COLORS)
            valueLabel = BodyLabel(value, detailsCard)
            valueLabel.setWordWrap(True)
            valueLabel.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
            if isMonospace:
                font = QFontDatabase.systemFont(QFontDatabase.SystemFont.FixedFont)
                font.setFamilies(["Consolas", "Cascadia Mono", "SF Mono", "Menlo", font.family()])
                font.setPixelSize(12)
                valueLabel.setFont(font)

            rowLayout = QHBoxLayout()
            rowLayout.setContentsMargins(16, 7 if icon is not None else 11, 12 if icon is not None else 16, 7 if icon is not None else 11)
            rowLayout.setSpacing(12)
            rowLayout.addWidget(captionLabel, 0, Qt.AlignmentFlag.AlignVCenter)
            rowLayout.addWidget(valueLabel, 1, Qt.AlignmentFlag.AlignVCenter)
            if icon is not None:
                actionButton = createIconButton(icon, tip, detailsCard, size=FIELD_BUTTON_SIZE, iconSize=14)
                if onAction is not None:
                    actionButton.clicked.connect(onAction)
                rowLayout.addWidget(actionButton, 0, Qt.AlignmentFlag.AlignVCenter)
            detailsCardLayout.addLayout(rowLayout)

        deps = (
            self._manifest.dependencies if self._manifest is not None
            else (self._marketPack.dependencies if self._marketPack is not None else ())
        )
        dependents = self._featureService.dependentsOf(packId) if self._manifest is not None else []
        depGroups = [
            (title, relatedIds)
            for title, relatedIds in (
                (QCoreApplication.translate("PackPage", "此功能包依赖"), deps),
                (QCoreApplication.translate("PackPage", "依赖此功能包"), dependents),
            )
            if relatedIds
        ]
        if depGroups:
            manifestsById = {m.name: m for m in self._featureService.manifests()}
            marketById = {p.id: p for p in self._marketService.packs()}
            depCard, depCardLayout = self._addDetailsSection(QCoreApplication.translate("PackPage", "依赖关系"))

            for groupIndex, (groupTitle, relatedIds) in enumerate(depGroups):
                if groupIndex > 0:
                    addInsetSeparator(depCardLayout, depCard)
                subHeader = CaptionLabel(groupTitle, depCard)
                subHeader.setTextColor(*SECONDARY_COLORS)
                subHeaderRow = QHBoxLayout()
                subHeaderRow.setContentsMargins(16, 10, 16, 4)
                subHeaderRow.addWidget(subHeader)
                depCardLayout.addLayout(subHeaderRow)

                for rowIndex, relatedId in enumerate(relatedIds):
                    if rowIndex > 0:
                        addInsetSeparator(depCardLayout, depCard)
                    manifest = manifestsById.get(relatedId)
                    marketPack = marketById.get(relatedId)
                    isKnown = manifest is not None or marketPack is not None
                    displayName = (
                        packDisplayName(manifest, self._featureService) if manifest is not None
                        else (marketPack.name if marketPack is not None else relatedId)
                    )
                    depRow = PackDependencyRow(
                        relatedId,
                        displayName,
                        iconPixmap=loadLocalIcon(manifest) if manifest is not None else None,
                        isInteractive=isKnown,
                        parent=depCard,
                    )
                    if isKnown:
                        depRow.clicked.connect(lambda target=relatedId: self.packRequested.emit(target))
                    depCardLayout.addWidget(depRow)

        self.detailsLayout.addStretch(1)

    def _goBack(self) -> None:
        self.cancelLoading()
        self.backRequested.emit()

    def _onBreadcrumbChanged(self, routeKey: str) -> None:
        if routeKey == "root":
            self._goBack()

    def eventFilter(self, obj, event) -> bool:
        if (
            event.type() == QEvent.Type.MouseButtonPress
            and event.button() == Qt.MouseButton.BackButton
            and self.isVisible()
        ):
            self._goBack()
            return True
        return super().eventFilter(obj, event)


class MarketFlowLayout(AdaptiveFlowLayout):
    """AdaptiveFlowLayout using item.isEmpty() so heightForWidth() stays valid while hidden,
    and placing newly shown cards immediately without initial jump."""

    def __init__(self, parent=None, needAni: bool = False, isTight: bool = False) -> None:
        super().__init__(parent, needAni, isTight)
        self._placed: WeakSet[QWidget] = WeakSet()
        if parent is not None:
            parent.installEventFilter(self)
            self._isInstalledEventFilter = True

    def takeAt(self, index: int):
        widget = super().takeAt(index)
        if widget is not None:
            self._placed.discard(widget)
        return widget

    def setGeometry(self, rect: QRect) -> None:
        QLayout.setGeometry(self, rect)
        if rect.width() <= 0:
            return
        parent = self.parentWidget()
        if (
            self.needAni
            and parent is not None
            and parent.isVisible()
            and all(
                (w := item.widget()) is None or w in self._placed
                for item in self._items
                if not (self.isTight and item.isEmpty())
            )
        ):
            self._deBounceTimer.start(80)
        else:
            self._deBounceTimer.stop()
            self._doLayout(rect, True)

    def eventFilter(self, obj, event) -> bool:
        if obj is self.parentWidget():
            eventType = event.type()
            if eventType == QEvent.Type.Hide:
                self._deBounceTimer.stop()
                self._aniGroup.stop()
                self._placed.clear()
            elif eventType == QEvent.Type.Show:
                self._deBounceTimer.stop()
                self._doLayout(self.geometry(), True)
            return QLayout.eventFilter(self, obj, event)
        return super().eventFilter(obj, event)

    def _doLayout(self, rect: QRect, move: bool) -> int:
        parent = self.parentWidget()
        isGeometryCurrent = rect.width() > 0
        if move and not isGeometryCurrent:
            if parent is None or parent.width() <= 0:
                return 0
            rect = parent.contentsRect()

        margin = self.contentsMargins()
        spaceX = self.horizontalSpacing()
        spaceY = self.verticalSpacing()
        availableWidth = max(0, rect.width() - margin.left() - margin.right())
        step = self._widgetMinimumWidth + spaceX
        cardsPerRow = max(1, (availableWidth + spaceX) // step) if step > 0 else 1
        cardWidth = (availableWidth - (cardsPerRow - 1) * spaceX) // cardsPerRow
        if self._widgetMaximumWidth is not None:
            cardWidth = min(cardWidth, self._widgetMaximumWidth)

        x = rect.x() + margin.left()
        y = rect.y() + margin.top()
        rowHeight = colIndex = 0
        isVisible = parent is not None and parent.isVisible()
        canAnimate = self.needAni and isVisible
        shouldRestartAni = False
        unchangedAnis = []

        for index, item in enumerate(self._items):
            ani = self._anis[index] if index < len(self._anis) else None
            widget = item.widget()
            if self.isTight and item.isEmpty():
                if move:
                    if widget is not None:
                        self._placed.discard(widget)
                    if ani is not None:
                        geo = item.geometry()
                        ani.stop()
                        ani.setStartValue(geo)
                        ani.setEndValue(geo)
                continue

            if colIndex >= cardsPerRow:
                x = rect.x() + margin.left()
                y += rowHeight + spaceY
                rowHeight = colIndex = 0

            itemHeight = item.sizeHint().height()
            if move:
                target = QRect(QPoint(x, y), QSize(cardWidth, itemHeight))
                if canAnimate and ani is not None and widget is not None and widget in self._placed:
                    if target != ani.endValue():
                        ani.stop()
                        ani.setStartValue(item.geometry())
                        ani.setEndValue(target)
                        shouldRestartAni = True
                    else:
                        unchangedAnis.append((item, ani))
                else:
                    if ani is not None:
                        ani.stop()
                        ani.setStartValue(target)
                        ani.setEndValue(target)
                    item.setGeometry(target)
                    if isVisible and isGeometryCurrent and widget is not None:
                        self._placed.add(widget)

            x += cardWidth + spaceX
            rowHeight = max(rowHeight, itemHeight)
            colIndex += 1

        if shouldRestartAni:
            for item, ani in unchangedAnis:
                ani.stop()
                ani.setStartValue(item.geometry())
            self._aniGroup.stop()
            self._aniGroup.start()

        return y + rowHeight + margin.bottom() - rect.y()


class RestartBanner(QWidget):
    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
        self.messageLabel = BodyLabel(
            QCoreApplication.translate("PackPage", "功能包变更将在重启后生效"), self,
        )

    def _initLayout(self) -> None:
        layout = QHBoxLayout(self)
        layout.setContentsMargins(PAGE_MARGIN + 40, 10, PAGE_MARGIN + 14, PAGE_MARGIN + 10)
        layout.setSpacing(10)
        layout.addWidget(self.messageLabel, 1, Qt.AlignmentFlag.AlignVCenter)

    def _bind(self) -> None:
        pass

    def paintEvent(self, event) -> None:
        accent = themeColor()
        isDark = isDarkTheme()
        fill = QColor(accent)
        fill.setAlpha(28 if isDark else 16)
        border = QColor(accent)
        border.setAlpha(64 if isDark else 48)
        box = QRectF(PAGE_MARGIN, 0, self.width() - 2 * PAGE_MARGIN, self.height() - PAGE_MARGIN)

        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            painter.setBrush(fill)
            painter.setPen(QPen(border, 1))
            painter.drawRoundedRect(box.adjusted(0.5, 0.5, -0.5, -0.5), 6, 6)

            iconSize = 16.0
            iconRect = QRectF(box.left() + 14.0, box.top() + (box.height() - iconSize) / 2.0, iconSize, iconSize)
            InfoBarIcon.INFORMATION.render(painter, iconRect, indexes=[0], fill=accent.name())


class MarketContributeCard(QWidget):
    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self._lastElideWidth = 0
        self._summaryText = QCoreApplication.translate(
            "PackPage", "向社区市场提交 Pull Request，或在市场设置中接入第三方源",
        )
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setFixedHeight(112)

        self._iconSlot = QWidget(self)
        self._iconSlot.setFixedSize(40, 40)
        self._iconSlot.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)

        self.titleLabel = StrongBodyLabel(
            QCoreApplication.translate("PackPage", "开发并贡献你的功能包"), self,
        )
        self.subtitleLabel = CaptionLabel(
            QCoreApplication.translate("PackPage", "社区市场"), self,
        )
        self.subtitleLabel.setTextColor(*SECONDARY_COLORS)

        self.actionButton = PushButton(
            FluentIcon.GITHUB, QCoreApplication.translate("PackPage", "前往仓库"), self,
        )
        self.actionButton.setFixedHeight(30)

        self.summaryLabel = CaptionLabel(self)
        self.summaryLabel.setTextColor(*SECONDARY_COLORS)
        self.summaryLabel.setWordWrap(True)
        self.summaryLabel.setFixedHeight(34)
        self.summaryLabel.setAlignment(Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignTop)

    def _initLayout(self) -> None:
        headerText = QVBoxLayout()
        headerText.setSpacing(4)
        headerText.addWidget(self.titleLabel)
        headerText.addWidget(self.subtitleLabel)

        topRow = QHBoxLayout()
        topRow.setSpacing(12)
        topRow.addWidget(self._iconSlot, 0, Qt.AlignmentFlag.AlignVCenter)
        topRow.addLayout(headerText, 1)
        topRow.addWidget(self.actionButton, 0, Qt.AlignmentFlag.AlignVCenter)

        root = QVBoxLayout(self)
        root.setContentsMargins(16, 14, 16, 14)
        root.setSpacing(8)
        root.addLayout(topRow)
        root.addWidget(self.summaryLabel)
        root.addStretch(1)

    def _bind(self) -> None:
        self.actionButton.clicked.connect(lambda: QDesktopServices.openUrl(QUrl(MARKET_REPO_URL)))

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        availWidth = max(120, self.width() - 32)
        if availWidth == self._lastElideWidth:
            return
        self._lastElideWidth = availWidth
        self.summaryLabel.setText(elideTwoLines(self._summaryText, self.summaryLabel.font(), availWidth))

    def paintEvent(self, event) -> None:
        accent = themeColor()
        isDark = isDarkTheme()
        baseColor = QColor(255, 255, 255, 11 if isDark else 184)
        glowColor = QColor(accent)
        glowColor.setAlpha(36 if isDark else 20)
        borderColor = QColor(255, 255, 255, 20) if isDark else QColor(0, 0, 0, 15)

        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            drawGlowCard(painter, self.rect(), baseColor, glowColor, borderColor)

            badgeRect = QRectF(self._iconSlot.geometry())
            badgeFill = QColor(accent)
            badgeFill.setAlpha(42 if isDark else 31)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(badgeFill)
            painter.drawRoundedRect(badgeRect, 8, 8)

            iconSize = 18.0
            iconRect = QRectF(
                badgeRect.left() + (badgeRect.width() - iconSize) / 2.0,
                badgeRect.top() + (badgeRect.height() - iconSize) / 2.0,
                iconSize,
                iconSize,
            )
            FluentIcon.CODE.render(painter, iconRect, fill=accent.name())


class PackPage(QWidget):
    def __init__(
        self,
        featureService: FeatureService,
        marketService: MarketService,
        taskService: TaskService,
        coroutineRunner: CoroutineRunner,
        *,
        updateService: UpdateService | None = None,
        parent=None,
    ) -> None:
        super().__init__(parent)
        self._featureService = featureService
        self._marketService = marketService
        self._taskService = taskService
        self._coroutineRunner = coroutineRunner
        self._updateService = updateService

        self._searchText = ""
        self._savedScrollPos = 0
        self._remoteIcons: dict[str, QPixmap] = {}
        self._inFlightIconUrls: set[str] = set()
        self._marketCards: dict[str, MarketPackCard] = {}
        self.contributeCard: MarketContributeCard | None = None
        self._installedCards: dict[str, InstalledPackCard] = {}
        self._thirdPartyGroup: CollapsibleSettingCardGroup | None = None
        self._officialGroup: CollapsibleSettingCardGroup | None = None

        self._initWidget()
        self._initLayout()
        self._bind()
        self._refreshAll()

    def _initWidget(self) -> None:
        self.setObjectName("PackPage")
        self.stack = DrillInTransitionStackedWidget(self)
        self.listView = QWidget(self.stack)
        self.detailView = PackDetailView(
            self._featureService, self._marketService, self._coroutineRunner, self.stack,
        )

        self.tabSegment = SegmentedToggleToolWidget(self.listView)
        self.tabSegment.addItem(
            "market", FluentIcon.SHOPPING_CART, onClick=lambda: self.contentStack.setCurrentIndex(0),
        )
        self.tabSegment.addItem(
            "installed", FluentIcon.APPLICATION, onClick=lambda: self.contentStack.setCurrentIndex(1),
        )
        self.tabSegment.setCurrentItem("market")
        for key, tip in (("market", self.tr("市场")), ("installed", self.tr("已安装"))):
            item = self.tabSegment.widget(key)
            item.setToolTip(tip)
            item.installEventFilter(ToolTipFilter(item))

        self.updateAllButton = PrimaryPushButton(FluentIcon.UPDATE, self.tr("全部更新"), self.listView)
        self.updateAllButton.hide()
        self.refreshButton = ToolButton(FluentIcon.SYNC, self.listView)
        self.refreshButton.setToolTip(self.tr("刷新市场目录"))
        self.refreshButton.installEventFilter(ToolTipFilter(self.refreshButton))
        self.registryButton = PushButton(FluentIcon.SETTING, self.tr("市场设置"), self.listView)
        self.localInstallButton = PushButton(FluentIcon.FOLDER_ADD, self.tr("本地安装"), self.listView)

        self.restartBar = RestartBanner(self.listView)
        self.restartBar.hide()

        self.contentStack = QStackedWidget(self.listView)

        self.installedStack = QStackedWidget(self.contentStack)
        self.installedScroll, self.installedContainer = createScrollContainer(self.installedStack)
        self.installedEmptyPage, self.installedEmpty = createEmptyPage(
            FluentIcon.APPLICATION, self.tr("未找到匹配的功能包"), self.installedStack,
        )

        self.marketBodyStack = QStackedWidget(self.contentStack)
        self.marketScroll, self.marketContainer = createScrollContainer(self.marketBodyStack)
        self.marketEmptyPage, self.marketEmpty = createEmptyPage(
            FluentIcon.GLOBE, self.tr("暂未连接到市场源"), self.marketBodyStack,
        )

    def _initLayout(self) -> None:
        topBar = QHBoxLayout()
        topBar.setContentsMargins(PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN)
        topBar.setSpacing(8)
        topBar.addWidget(self.tabSegment)
        topBar.addStretch(1)
        topBar.addWidget(self.updateAllButton)
        topBar.addWidget(self.refreshButton)
        topBar.addWidget(self.registryButton)
        topBar.addWidget(self.localInstallButton)

        self.installedLayout = QVBoxLayout(self.installedContainer)
        installedRightMargin = max(0, PAGE_MARGIN - 1 - self.installedScroll.viewportMargins().right())
        self.installedLayout.setContentsMargins(PAGE_MARGIN - 1, 0, installedRightMargin, PAGE_MARGIN)
        self.installedLayout.setSpacing(12)

        self.installedStack.addWidget(self.installedScroll)
        self.installedStack.addWidget(self.installedEmptyPage)

        self.marketGrid = MarketFlowLayout(self.marketContainer, needAni=True, isTight=True)
        self.marketGrid.setAnimation(200, QEasingCurve.Type.OutCubic)
        self.marketGrid.setWidgetMinimumWidth(380)
        self.marketGrid.setHorizontalSpacing(12)
        self.marketGrid.setVerticalSpacing(12)
        marketRightMargin = max(0, PAGE_MARGIN - 1 - self.marketScroll.viewportMargins().right())
        self.marketGrid.setContentsMargins(PAGE_MARGIN - 1, 0, marketRightMargin, PAGE_MARGIN)

        self.marketBodyStack.addWidget(self.marketScroll)
        self.marketBodyStack.addWidget(self.marketEmptyPage)

        self.contentStack.addWidget(self.marketBodyStack)
        self.contentStack.addWidget(self.installedStack)

        listLayout = QVBoxLayout(self.listView)
        listLayout.setContentsMargins(0, 0, 0, 0)
        listLayout.setSpacing(0)
        listLayout.addLayout(topBar)
        listLayout.addWidget(self.restartBar)
        listLayout.addWidget(self.contentStack, 1)

        self.stack.addWidget(self.listView)
        self.stack.addWidget(self.detailView)

        root = QVBoxLayout(self)
        root.setContentsMargins(0, 0, 0, 0)
        root.addWidget(self.stack)

    def _bind(self) -> None:
        self.stack.aniFinished.connect(self._onStackAniFinished)
        self.contentStack.currentChanged.connect(self._onTabChanged)
        self.updateAllButton.clicked.connect(self._onUpdateAllClicked)
        self.refreshButton.clicked.connect(self._marketService.refresh)
        self.registryButton.clicked.connect(self._onRegistryClicked)
        self.localInstallButton.clicked.connect(self._onLocalInstallClicked)

        self.detailView.backRequested.connect(self._closeDetail)
        self.detailView.packRequested.connect(self._openDetailById)
        self.detailView.installRequested.connect(self._onActionRequested)
        self.detailView.toggleRequested.connect(self._onToggleRequested)
        self.detailView.deleteRequested.connect(self._onDeleteRequested)

        self._marketService.catalogChanged.connect(self._refreshAll, owner=self)
        self._marketService.packChanged.connect(self._onPackTransferChanged, owner=self)
        self._marketService.pendingChanged.connect(self._refreshPendingBar, owner=self)
        if self._updateService is not None:
            self._updateService.changed.connect(self._onOfficialUpdateChanged, owner=self)
        cfg.disabledPacks.valueChanged.connect(self._refreshDisabledStates)

    # ── Public interface ──

    @property
    def searchPlaceholder(self) -> str:
        return self.tr("搜索功能包")

    def setSearchText(self, text: str) -> None:
        wasSearching = bool(self._searchText)
        self._searchText = text.strip().lower()
        self._filterInstalled(shouldExpandGroups=bool(self._searchText) or wasSearching)
        self._filterMarket()

    def showTab(self, tab: str = "market") -> None:
        key = "installed" if tab == "installed" else "market"
        self.tabSegment.setCurrentItem(key)
        self.contentStack.setCurrentIndex(1 if key == "installed" else 0)
        if self._isDetailActive():
            self.detailView.cancelLoading()
        self._switchStack(self.listView, isBack=True)

    # ── Refresh & Filtering ──

    def _onTabChanged(self, index: int) -> None:
        isMarket = index == 0
        self.refreshButton.setVisible(isMarket)
        self.registryButton.setVisible(isMarket)

    def _refreshAll(self) -> None:
        self._onTabChanged(self.contentStack.currentIndex())
        self._refreshPendingBar()
        updates = self._marketService.availableUpdates()
        self._refreshUpdateAllButton(updates)
        self._refreshInstalled(updates)
        self._refreshMarket(updates)
        if self._isDetailActive():
            self.detailView.refreshActions()

    def _refreshUpdateAllButton(self, updates: list[MarketPack] | None = None) -> None:
        candidates = [
            p for p in (self._marketService.availableUpdates() if updates is None else updates)
            if self._marketService.transferOf(p.id).action != PackAction.DOWNLOADING
        ]
        self.updateAllButton.setVisible(bool(candidates))
        if candidates:
            self.updateAllButton.setText(self.tr("全部更新 ({0})").format(len(candidates)))

    def _refreshPendingBar(self) -> None:
        self.restartBar.setVisible(
            self._marketService.hasPendingRestart(self._featureService, self._updateService)
        )

    def _originName(self, registryId: str) -> str:
        if registryId == "local":
            return self.tr("本地安装")
        if registryId == OFFICIAL_REGISTRY_ID:
            return self.tr("Ghost Downloader 社区市场")
        return next((reg.name for reg in self._marketService.registries() if reg.id == registryId), registryId)

    def _refreshMarket(self, updates: list[MarketPack] | None = None) -> None:
        packs = self._marketService.packs()
        installedIds = {m.name for m in self._featureService.manifests()}
        updateIds = {p.id for p in (self._marketService.availableUpdates() if updates is None else updates)}

        if [c.pack for c in self._marketCards.values()] == packs and bool(packs) == (self.contributeCard is not None):
            for pack in packs:
                self._marketCards[pack.id].setState(
                    isInstalled=pack.id in installedIds,
                    hasUpdate=pack.id in updateIds,
                    canInstall=self._marketService.canInstall(pack),
                    transfer=self._marketService.transferOf(pack.id),
                )
            self._filterMarket()
            return

        self._marketCards.clear()
        self.contributeCard = None
        clearLayoutWidgets(self.marketGrid)

        for pack in packs:
            iconPixmap = self._remoteIcons.get(pack.iconUrl) if pack.iconUrl else None
            avatarUrl = toGithubAvatarUrl(pack.repo)
            avatarPixmap = self._remoteIcons.get(avatarUrl) if avatarUrl else None
            card = MarketPackCard(
                pack,
                isInstalled=pack.id in installedIds,
                hasUpdate=pack.id in updateIds,
                canInstall=self._marketService.canInstall(pack),
                transfer=self._marketService.transferOf(pack.id),
                iconPixmap=iconPixmap,
                authorAvatar=avatarPixmap,
                avatarUrl=avatarUrl,
                parent=self.marketContainer,
            )
            card.openRequested.connect(lambda p: self._openDetail(marketPack=p))
            card.actionRequested.connect(self._onActionRequested)
            self.marketGrid.addWidget(card)
            self._marketCards[pack.id] = card
            if pack.iconUrl and iconPixmap is None:
                self._fetchRemoteIcon(pack.iconUrl, pack.id)
            if avatarUrl and avatarPixmap is None:
                self._fetchAuthorAvatar(avatarUrl)

        if packs:
            self.contributeCard = MarketContributeCard(self.marketContainer)
            self.marketGrid.addWidget(self.contributeCard)

        self._filterMarket()

    def _filterMarket(self) -> None:
        query = self._searchText
        hasMatch = False
        for card in self._marketCards.values():
            isMatch = not query or query in card.searchKey
            card.setVisible(isMatch)
            hasMatch = hasMatch or isMatch
        if self.contributeCard is not None:
            self.contributeCard.setVisible(not query and hasMatch)
        self.marketGrid.invalidate()
        self.marketContainer.updateGeometry()
        self.marketEmpty.setText(
            self.tr("暂未连接到市场源") if not self._marketCards else self.tr("未找到匹配的功能包")
        )
        self.marketBodyStack.setCurrentWidget(self.marketScroll if hasMatch else self.marketEmptyPage)

    def _refreshInstalled(self, updates: list[MarketPack] | None = None) -> None:
        updatesById = {p.id: p for p in (self._marketService.availableUpdates() if updates is None else updates)}
        marketById = {p.id: p for p in self._marketService.packs()}
        manifests = list(self._featureService.manifests())

        if self._installedCards and {m.name for m in manifests} == set(self._installedCards):
            for manifest in manifests:
                card = self._installedCards[manifest.name]
                card.setUpdatePack(None if card.isOfficial else updatesById.get(manifest.name))
                marketPack = marketById.get(manifest.name)
                if marketPack is not None and marketPack.iconUrl and not card.hasLocalIcon:
                    if iconPixmap := self._remoteIcons.get(marketPack.iconUrl):
                        card.iconWidget.setPixmap(iconPixmap)
                    else:
                        self._fetchRemoteIcon(marketPack.iconUrl, manifest.name)
            self._filterInstalled()
            return

        self._installedCards.clear()
        self._thirdPartyGroup = None
        self._officialGroup = None
        clearLayoutWidgets(self.installedLayout)

        disabled = set(cfg.disabledPacks.value)
        thirdParty: list[tuple[PackManifest, str]] = []
        official: list[tuple[PackManifest, str]] = []
        for manifest in manifests:
            (thirdParty if self._marketService.isMarketPack(manifest) else official).append(
                (manifest, packDisplayName(manifest, self._featureService))
            )

        groups: list[CollapsibleSettingCardGroup | None] = []
        for title, key, items, isOfficialGroup in (
            (self.tr("第三方功能包"), "thirdPartyPacks", thirdParty, False),
            (self.tr("官方功能包"), "officialPacks", official, True),
        ):
            if not items:
                groups.append(None)
                continue
            group = CollapsibleSettingCardGroup(
                title, key, self.installedContainer,
                reorderable=False, persistExpanded=False, defaultExpanded=True,
            )
            for manifest, displayName in items:
                localIcon = loadLocalIcon(manifest)
                iconPixmap = localIcon
                marketPack = marketById.get(manifest.name)
                if iconPixmap is None and marketPack is not None and marketPack.iconUrl:
                    iconPixmap = self._remoteIcons.get(marketPack.iconUrl)
                    if iconPixmap is None:
                        self._fetchRemoteIcon(marketPack.iconUrl, manifest.name)

                card = InstalledPackCard(
                    manifest,
                    displayName,
                    isOfficial=isOfficialGroup,
                    isEnabled=manifest.name not in disabled,
                    updatePack=None if isOfficialGroup else updatesById.get(manifest.name),
                    transfer=self._marketService.transferOf(manifest.name),
                    officialUpdate=self._updateService.infoById(manifest.name) if isOfficialGroup and self._updateService else None,
                    iconPixmap=iconPixmap,
                    hasLocalIcon=localIcon is not None,
                    parent=group.cardContainer,
                )
                card.openRequested.connect(lambda m: self._openDetail(manifest=m))
                card.toggleRequested.connect(self._onToggleRequested)
                card.updateRequested.connect(self._onActionRequested)
                card.deleteRequested.connect(self._onDeleteRequested)
                group.cardLayout.addWidget(card)
                self._installedCards[manifest.name] = card
            self.installedLayout.addWidget(group)
            groups.append(group)

        self._thirdPartyGroup, self._officialGroup = groups
        self.installedLayout.addStretch(1)
        self._filterInstalled()

    def _filterInstalled(self, *, shouldExpandGroups: bool = False) -> None:
        query = self._searchText
        hasAny = False
        for group in (self._thirdPartyGroup, self._officialGroup):
            if group is None:
                continue
            isFirst = True
            for i in range(group.cardLayout.count()):
                card = group.cardLayout.itemAt(i).widget()
                isMatch = not query or query in card.searchKey
                card.setVisible(isMatch)
                if isMatch:
                    card.setTopDividerVisible(not isFirst)
                    isFirst = False
            hasMatch = not isFirst
            group.setVisible(hasMatch)
            if hasMatch and shouldExpandGroups:
                group.setCollapsed(False, animate=False)
            hasAny = hasAny or hasMatch

        self.installedEmpty.setText(
            self.tr("未找到匹配的功能包") if query else self.tr("暂无已安装的功能包")
        )
        self.installedStack.setCurrentWidget(self.installedScroll if hasAny else self.installedEmptyPage)

    # ── Remote Icons ──

    def _fetchRemoteImage(self, url: str, onPixmap: Callable[[QPixmap], None]) -> None:
        if not url or url in self._remoteIcons or url in self._inFlightIconUrls:
            return
        self._inFlightIconUrls.add(url)

        def onDone(rawBytes: bytes) -> None:
            self._inFlightIconUrls.discard(url)
            pixmap = decodeImageBytes(rawBytes, self.devicePixelRatioF())
            if pixmap is None:
                return
            self._remoteIcons[url] = pixmap
            onPixmap(pixmap)

        self._coroutineRunner.submit(
            raceGitHub(url, fetchImageBytes), onDone, lambda _err: self._inFlightIconUrls.discard(url), owner=self,
        )

    def _fetchRemoteIcon(self, url: str, packId: str) -> None:
        def applyPixmap(pixmap: QPixmap) -> None:
            if card := self._marketCards.get(packId):
                card.iconWidget.setPixmap(pixmap)
            if card := self._installedCards.get(packId):
                card.iconWidget.setPixmap(pixmap)
            self.detailView.setIconPixmap(packId, pixmap)

        self._fetchRemoteImage(url, applyPixmap)

    def _fetchAuthorAvatar(self, url: str) -> None:
        def applyPixmap(pixmap: QPixmap) -> None:
            for card in self._marketCards.values():
                if card.avatarUrl == url:
                    card.setAuthorAvatar(pixmap)
            self.detailView.setAuthorAvatar(url, pixmap)

        self._fetchRemoteImage(url, applyPixmap)

    # ── Detail Navigation ──

    def _isDetailActive(self) -> bool:
        if self.stack._aniGroup.state() == QAbstractAnimation.State.Running:
            return self.stack._nextIndex == self.stack.indexOf(self.detailView)
        return self.stack.currentWidget() is self.detailView

    def _switchStack(self, target: QWidget, *, isBack: bool = False) -> None:
        self.stack._stopAnimation()
        if self.stack.currentWidget() is target:
            return
        if self.isVisible() and not self.stack.size().isEmpty():
            self.stack.setAnimationEnabled(True)
            self.stack.setCurrentWidget(target, isBack=isBack)
        else:
            self.stack.setAnimationEnabled(False)
            self.stack.setCurrentWidget(target)

    def _onStackAniFinished(self) -> None:
        if self.stack.currentWidget() is self.detailView:
            self.detailView.setFocus()

    def _openDetail(self, *, marketPack: MarketPack | None = None, manifest: PackManifest | None = None) -> None:
        if not self._isDetailActive():
            scroll = self.marketScroll if self.contentStack.currentIndex() == 0 else self.installedScroll
            self._savedScrollPos = scroll.verticalScrollBar().value()

        if marketPack is not None and manifest is None:
            manifest = next((m for m in self._featureService.manifests() if m.name == marketPack.id), None)
        elif manifest is not None and marketPack is None:
            marketPack = next((p for p in self._marketService.packs() if p.id == manifest.name), None)

        if manifest is not None:
            isOfficialPack = not self._marketService.isMarketPack(manifest)
            origin = self.tr("官方") if isOfficialPack else self._originName(self._marketService.originOf(manifest.name))
        else:
            origin = self._originName(marketPack.registryId)

        iconPixmap = loadLocalIcon(manifest) if manifest is not None else None
        if iconPixmap is None and marketPack is not None and marketPack.iconUrl:
            iconPixmap = self._remoteIcons.get(marketPack.iconUrl)

        avatarUrl = toGithubAvatarUrl(
            marketPack.repo if marketPack is not None and marketPack.repo
            else (manifest.homepage if manifest is not None else "")
        )
        avatarPixmap = self._remoteIcons.get(avatarUrl) if avatarUrl else None
        if avatarUrl and avatarPixmap is None:
            self._fetchAuthorAvatar(avatarUrl)

        self.detailView.showPack(
            marketPack=marketPack,
            manifest=manifest,
            originLabel=origin,
            iconPixmap=iconPixmap,
            authorAvatar=avatarPixmap,
            authorAvatarUrl=avatarUrl,
        )
        self._switchStack(self.detailView, isBack=False)

    def _openDetailById(self, packId: str) -> None:
        manifest = next((m for m in self._featureService.manifests() if m.name == packId), None)
        marketPack = next((p for p in self._marketService.packs() if p.id == packId), None)
        if manifest is not None or marketPack is not None:
            self._openDetail(marketPack=marketPack, manifest=manifest)

    def _closeDetail(self) -> None:
        scroll = self.marketScroll if self.contentStack.currentIndex() == 0 else self.installedScroll
        scroll.scrollTo(self._savedScrollPos)
        self._switchStack(self.listView, isBack=True)

    # ── Actions ──

    def _onUpdateAllClicked(self) -> None:
        for pack in self._marketService.availableUpdates():
            self._marketService.install(pack)

    def _showError(self, title: str, error: TaskError) -> None:
        InfoBar.error(
            title, toLocalizedError(error),
            duration=4000, position=InfoBarPosition.BOTTOM_RIGHT, parent=self.window(),
        )

    def _onRegistryClicked(self) -> None:
        dialog = RegistryDialog(self._marketService, self.window())
        dialog.exec()
        dialog.deleteLater()

    def _onLocalInstallClicked(self) -> None:
        pathStr, _ = QFileDialog.getOpenFileName(
            self, self.tr("选择功能包压缩包"), "", self.tr("功能包压缩包 (*.zip)"),
        )
        if not pathStr:
            return
        zipPath = Path(pathStr)
        try:
            manifest = self._marketService.validateZip(zipPath)
        except TaskError as e:
            self._showError(self.tr("无法安装功能包"), e)
            return

        dialog = PackRiskDialog(
            name=manifest.label or manifest.name,
            packId=manifest.name,
            author=manifest.author,
            originLabel=self.tr("本地文件"),
            isOfficialOrigin=False,
            repoUrl=manifest.homepage,
            version=manifest.version,
            parent=self.window(),
        )
        isConfirmed = dialog.exec()
        dialog.deleteLater()
        if not isConfirmed:
            return

        try:
            self._marketService.installFromFile(zipPath)
        except TaskError as e:
            self._showError(self.tr("安装失败"), e)
            return

        InfoBar.success(
            self.tr("功能包已就绪"),
            self.tr("{0} 将在重启后生效").format(manifest.label or manifest.name),
            duration=3000, position=InfoBarPosition.BOTTOM_RIGHT, parent=self.window(),
        )

    def _onActionRequested(self, pack: MarketPack | None) -> None:
        if pack is None:
            return
        if self._marketService.transferOf(pack.id).action == PackAction.DOWNLOADING:
            self._marketService.cancel(pack.id)
            return
        if not any(m.name == pack.id for m in self._featureService.manifests()):
            repoUrl, _, _ = toRepoUrls(pack.repo, pack.branch, pack.readmePath)
            dialog = PackRiskDialog(
                name=pack.name,
                packId=pack.id,
                author=pack.author,
                originLabel=self._originName(pack.registryId),
                isOfficialOrigin=pack.registryId == OFFICIAL_REGISTRY_ID,
                repoUrl=repoUrl,
                version=pack.version,
                parent=self.window(),
            )
            isConfirmed = dialog.exec()
            dialog.deleteLater()
            if not isConfirmed:
                return
        self._marketService.install(pack)

    def _confirm(self, title: str, content: str, *, yesText: str = "") -> bool:
        dialog = MessageBox(title, content, self.window())
        if yesText:
            dialog.yesButton.setText(yesText)
        isConfirmed = bool(dialog.exec())
        dialog.deleteLater()
        return isConfirmed

    def _onToggleRequested(self, manifest: PackManifest, isEnabled: bool) -> None:
        disabled = set(cfg.disabledPacks.value)
        if not isEnabled:
            dependents = [d for d in self._featureService.dependentsOf(manifest.name) if d not in disabled]
            affectedNames = {manifest.name, *dependents}
            affectedPackIds = affectedNames | {
                pack.packId for pack in self._featureService.packs
                if pack.manifest is not None and pack.manifest.name in affectedNames
            }
            unfinishedCount = sum(
                1 for t in self._taskService.tasks
                if t.packId in affectedPackIds and t.status in UNFINISHED_STATUSES
            )
            notes: list[str] = []
            if dependents:
                notes.append(self.tr("以下依赖此功能包的组件也将一并禁用：{0}").format(", ".join(dependents)))
            if unfinishedCount:
                notes.append(
                    self.tr("当前有 {0} 个未完成任务属于这些功能包，禁用期间会保留任务记录并在重新启用后恢复。").format(unfinishedCount)
                )
            if notes and not self._confirm(self.tr("禁用功能包"), "\n\n".join(notes) + "\n\n" + self.tr("确定继续吗？")):
                self._refreshDisabledStates()
                return
            disabled.update(affectedNames)
        else:
            deps = [d for d in self._featureService.dependenciesOf(manifest.name) if d in disabled]
            if deps:
                body = self.tr("启用该功能包需要同时启用其依赖：{0}。\n\n确定继续吗？").format(", ".join(deps))
                if not self._confirm(self.tr("启用功能包"), body):
                    self._refreshDisabledStates()
                    return
                disabled.difference_update(deps)
            disabled.discard(manifest.name)

        cfg.set(cfg.disabledPacks, sorted(disabled))

    def _onDeleteRequested(self, manifest: PackManifest) -> None:
        dependents = self._featureService.dependentsOf(manifest.name)
        body = self.tr("确定要卸载功能包 \"{0}\" 吗？变更将在重启后生效。").format(
            packDisplayName(manifest, self._featureService)
        )
        if dependents:
            body += "\n\n" + self.tr("注意：以下功能包依赖此组件：{0}").format(", ".join(dependents))
        if not self._confirm(self.tr("卸载功能包"), body, yesText=self.tr("卸载")):
            return
        try:
            self._marketService.delete(manifest.name)
        except TaskError as e:
            self._showError(self.tr("卸载失败"), e)

    def _onPackTransferChanged(self, transfer: PackTransfer) -> None:
        if card := self._marketCards.get(transfer.packId):
            card.setTransfer(transfer)
        if card := self._installedCards.get(transfer.packId):
            card.setTransfer(transfer)
        if self._isDetailActive():
            self.detailView.refreshActions()
        self._refreshUpdateAllButton()
        self._refreshPendingBar()

    def _onOfficialUpdateChanged(self, info: UpdateInfo) -> None:
        if card := self._installedCards.get(info.targetId):
            card.setOfficialUpdate(info)
        if info.state == UpdateState.READY:
            self._refreshPendingBar()

    def _refreshDisabledStates(self, *_args) -> None:
        disabled = set(cfg.disabledPacks.value)
        for packId, card in self._installedCards.items():
            card.setPackEnabled(packId not in disabled)
        if self._isDetailActive():
            self.detailView.refreshActions()
        self._refreshPendingBar()
