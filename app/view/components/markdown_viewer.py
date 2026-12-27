from __future__ import annotations

import re
from collections.abc import Callable, Coroutine
from typing import TYPE_CHECKING, Any

import shiboken6
from PySide6.QtCore import (
    QByteArray, QEvent, QRectF, QSize, QTimer, Qt, QUrl, Signal, Slot,
)
from PySide6.QtGui import (
    QDesktopServices, QPainter, QPainterPath, QPalette, QPixmap, QTextCursor, QTextDocument, QTextLength,
)
from PySide6.QtSvg import QSvgRenderer
from PySide6.QtWidgets import QFrame, QSizePolicy
from qfluentwidgets import TextBrowser, isDarkTheme, setCustomStyleSheet, themeColor

from app.client import FETCH_READ_TIMEOUT, buildClient
from app.markdown import ALERT_COLORS, MarkdownDoc, toQtHtml

if TYPE_CHECKING:
    from app.services.coroutine_runner import CoroutineRunner

MAX_IMAGE_BYTES = 16 * 1024 * 1024

ALERT_ICON_PATHS: dict[str, str] = {
    "note": (
        "M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 "
        "7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 "
        "0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"
    ),
    "tip": (
        "M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673."
        "848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 "
        "8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 "
        "4.863 0 8 0c3.137 0 5.5 2.31 5.5 5.25 0 1.516-.701 2.5-1.358 3.29-.095.115-.184.22-.268."
        "319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593"
        ".337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-"
        "1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 "
        "1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"
    ),
    "important": (
        "M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 "
        "13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-"
        ".25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a."
        "749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a."
        "75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM8 9a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"
    ),
    "warning": (
        "M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 "
        "15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 "
        "0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 "
        "0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"
    ),
    "caution": (
        "M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a."
        "749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 "
        "11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 "
        "3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-"
        "3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"
    ),
}

SVG_CLIP_BLOCK_RE = re.compile(r"<(?:clipPath|mask)\b[^>]*>(.*?)</(?:clipPath|mask)>", re.IGNORECASE | re.DOTALL)
SVG_RECT_RE = re.compile(r"<rect\b([^>]*)/?>", re.IGNORECASE)
SVG_ATTR_RE = re.compile(r'([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|\'([^\']*)\')')
SVG_NUM_RE = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")
SVG_NS = "http://www.w3.org/2000/svg"
FRAMELESS_VIEWER_QSS = (
    "TextBrowser, TextBrowser:hover, TextBrowser:focus "
    "{ background: transparent; border: none; padding: 0px; }"
)


async def fetchImageBytes(url: str) -> bytes:
    client = buildClient(readTimeout=FETCH_READ_TIMEOUT, shouldVerifySsl=True)
    try:
        response = await client.get(url)
        try:
            response.raise_for_status()
            rawLength = response.headers.get("content-length")
            if rawLength is not None:
                lengthText = (
                    bytes(rawLength).decode("ascii", "ignore").strip()
                    if isinstance(rawLength, (bytes, bytearray, memoryview))
                    else str(rawLength).strip()
                )
                if lengthText.isdigit() and int(lengthText) > MAX_IMAGE_BYTES:
                    raise ValueError(f"Image exceeds size limit: {url}")

            chunks: list[bytes] = []
            received = 0
            async for chunk in response.stream():
                if not chunk:
                    continue
                received += len(chunk)
                if received > MAX_IMAGE_BYTES:
                    raise ValueError(f"Image exceeds size limit: {url}")
                chunks.append(chunk)
            return b"".join(chunks)
        finally:
            response.close()
    finally:
        client.close()


def toSvgLength(value: str, reference: float) -> float:
    text = value.strip().lower()
    if not text:
        return 0.0
    scale = reference / 100.0 if text.endswith("%") else 1.0
    try:
        return float(text.removesuffix("%").removesuffix("px").strip()) * scale
    except ValueError:
        return 0.0


def extractSvgClipRadii(svgBytes: bytes, canvasWidth: float, canvasHeight: float,
                        viewWidth: float, viewHeight: float) -> tuple[float, float]:
    # QtSvg (SVG Tiny 1.2) ignores <clipPath>/<mask> rounded rects used by shields.io & m3 badges.
    text = svgBytes.decode("utf-8", errors="ignore")
    refW = viewWidth if viewWidth > 0 else canvasWidth
    refH = viewHeight if viewHeight > 0 else canvasHeight
    scaleX = canvasWidth / refW if refW > 0 else 1.0
    scaleY = canvasHeight / refH if refH > 0 else 1.0

    for block in SVG_CLIP_BLOCK_RE.findall(text):
        for rectMatch in SVG_RECT_RE.finditer(block):
            attrs = {
                m.group(1).lower(): (m.group(2) if m.group(2) is not None else m.group(3))
                for m in SVG_ATTR_RE.finditer(rectMatch.group(1))
            }
            rxRaw = attrs.get("rx", "")
            ryRaw = attrs.get("ry", "")
            if not rxRaw and not ryRaw:
                continue

            x = toSvgLength(attrs.get("x", "0"), refW)
            y = toSvgLength(attrs.get("y", "0"), refH)
            if abs(x) > 1.0 or abs(y) > 1.0:
                continue
            w = toSvgLength(attrs.get("width", "100%"), refW) if "width" in attrs else refW
            h = toSvgLength(attrs.get("height", "100%"), refH) if "height" in attrs else refH
            if w < refW * 0.95 or h < refH * 0.95:
                continue

            rx = toSvgLength(rxRaw, refW) * scaleX if rxRaw else 0.0
            ry = toSvgLength(ryRaw, refH) * scaleY if ryRaw else 0.0
            rx, ry = rx or ry, ry or rx
            if rx > 0 and ry > 0:
                return min(rx, canvasWidth / 2.0), min(ry, canvasHeight / 2.0)

    return 0.0, 0.0


def flattenNestedSvg(svgBytes: bytes) -> bytes:
    # QtSvg (SVG Tiny 1.2) drops nested <svg> elements used by dynamic badge services.
    if svgBytes.lower().count(b"<svg") <= 1:
        return svgBytes
    import xml.etree.ElementTree as ET

    ET.register_namespace("", SVG_NS)
    ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")
    try:
        root = ET.fromstring(svgBytes)
    except ET.ParseError:
        return svgBytes

    def parseViewBox(raw: str) -> tuple[float, float, float, float] | None:
        nums = [float(n) for n in SVG_NUM_RE.findall(raw)]
        return (nums[0], nums[1], nums[2], nums[3]) if len(nums) == 4 and nums[2] > 0 and nums[3] > 0 else None

    def convertChildren(parent: ET.Element, parentW: float, parentH: float) -> None:
        for child in parent:
            local = child.tag.rsplit("}", 1)[-1].lower()
            if local != "svg":
                convertChildren(child, parentW, parentH)
                continue

            child.tag = f"{{{SVG_NS}}}g" if child.tag.startswith("{") else "g"
            x = toSvgLength(child.attrib.pop("x", "0"), parentW)
            y = toSvgLength(child.attrib.pop("y", "0"), parentH)
            wRaw = child.attrib.pop("width", "")
            hRaw = child.attrib.pop("height", "")
            vb = parseViewBox(child.attrib.pop("viewBox", ""))
            preserve = child.attrib.pop("preserveAspectRatio", "").strip().lower()

            targetW = toSvgLength(wRaw, parentW) if wRaw else 0.0
            targetH = toSvgLength(hRaw, parentH) if hRaw else 0.0
            transforms: list[str] = []
            if x != 0.0 or y != 0.0:
                transforms.append(f"translate({x:g}, {y:g})")

            nextW, nextH = targetW or parentW, targetH or parentH
            if vb is not None:
                vbX, vbY, vbW, vbH = vb
                nextW, nextH = vbW, vbH
                if targetW > 0 and targetH > 0:
                    sx, sy = targetW / vbW, targetH / vbH
                    if preserve == "none":
                        transforms.append(f"scale({sx:g}, {sy:g})")
                    else:
                        scale = min(sx, sy)
                        dx = (targetW - vbW * scale) / 2.0
                        dy = (targetH - vbH * scale) / 2.0
                        if dx != 0.0 or dy != 0.0:
                            transforms.append(f"translate({dx:g}, {dy:g})")
                        transforms.append(f"scale({scale:g})")
                elif targetW > 0:
                    transforms.append(f"scale({targetW / vbW:g})")
                elif targetH > 0:
                    transforms.append(f"scale({targetH / vbH:g})")
                if vbX != 0.0 or vbY != 0.0:
                    transforms.append(f"translate({-vbX:g}, {-vbY:g})")

            existing = child.attrib.get("transform", "").strip()
            if transforms:
                child.attrib["transform"] = " ".join((*transforms, existing)) if existing else " ".join(transforms)
            convertChildren(child, nextW, nextH)

    rootVb = parseViewBox(root.attrib.get("viewBox", ""))
    rootW = toSvgLength(root.attrib.get("width", ""), 0.0) or (rootVb[2] if rootVb else 0.0)
    rootH = toSvgLength(root.attrib.get("height", ""), 0.0) or (rootVb[3] if rootVb else 0.0)
    convertChildren(root, rootW, rootH)
    return ET.tostring(root, encoding="utf-8")


def renderSvgPixmap(svgBytes: bytes, dpr: float = 1.0) -> QPixmap | None:
    ratio = max(1.0, dpr)
    normalized = flattenNestedSvg(svgBytes)
    renderer = QSvgRenderer(QByteArray(normalized))
    if not renderer.isValid():
        return None

    size = renderer.defaultSize()
    viewBox = renderer.viewBoxF()
    width = float(size.width()) if size.width() > 0 else viewBox.width()
    height = float(size.height()) if size.height() > 0 else viewBox.height()
    if width <= 0 or height <= 0:
        width, height = 24.0, 24.0

    pixmap = QPixmap(max(1, round(width * ratio)), max(1, round(height * ratio)))
    pixmap.setDevicePixelRatio(ratio)
    pixmap.fill(Qt.GlobalColor.transparent)

    with QPainter(pixmap) as painter:
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        rx, ry = extractSvgClipRadii(svgBytes, width, height, viewBox.width(), viewBox.height())
        if rx > 0 and ry > 0:
            clipPath = QPainterPath()
            clipPath.addRoundedRect(QRectF(0.0, 0.0, width, height), rx, ry)
            painter.setClipPath(clipPath)
        renderer.render(painter, QRectF(0.0, 0.0, width, height))
    return pixmap


def decodeImageBytes(rawBytes: bytes, dpr: float = 1.0) -> QPixmap | None:
    if not rawBytes:
        return None

    head = rawBytes[:512].lstrip()
    if b"<svg" in head.lower():
        if (pixmap := renderSvgPixmap(rawBytes, dpr)) is not None:
            return pixmap

    pixmap = QPixmap()
    return pixmap if pixmap.loadFromData(rawBytes) and not pixmap.isNull() else None


def scalePixmapForDisplay(source: QPixmap, displayW: int, displayH: int, ratio: float) -> QPixmap:
    dpr = max(1.0, ratio)
    targetW = max(1, displayW)
    targetH = max(1, displayH)
    srcW, srcH = source.width(), source.height()
    if srcW <= 0 or srcH <= 0:
        return source

    physW = min(srcW, max(1, round(targetW * dpr)))
    physH = min(srcH, max(1, round(targetH * dpr)))
    if srcW == physW and srcH == physH:
        desiredRatio = srcW / targetW
        if abs(source.devicePixelRatio() - desiredRatio) < 1e-3:
            return source
        result = source.copy()
        result.setDevicePixelRatio(desiredRatio)
        return result

    scaled = source.scaled(
        physW,
        physH,
        Qt.AspectRatioMode.KeepAspectRatio,
        Qt.TransformationMode.SmoothTransformation,
    )
    scaled.setDevicePixelRatio(scaled.width() / targetW)
    return scaled


def toAlertIconPixmap(kind: str, color: str, ratio: float, size: int = 16) -> QPixmap:
    path = ALERT_ICON_PATHS[kind]
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="{color}">'
        f'<path fill-rule="evenodd" d="{path}"/></svg>'
    )
    pixmap = QPixmap(max(1, round(size * ratio)), max(1, round(size * ratio)))
    pixmap.setDevicePixelRatio(ratio)
    pixmap.fill(Qt.GlobalColor.transparent)
    with QPainter(pixmap) as painter:
        QSvgRenderer(QByteArray(svg.encode())).render(painter, QRectF(0.0, 0.0, float(size), float(size)))
    return pixmap


class MarkdownViewer(TextBrowser):
    anchorScrollRequested = Signal(int)
    _isAutoHeight = False
    _isQueryingHeight = False

    def __init__(
        self,
        parent=None,
        *,
        minimumVisibleLines: int = 5,
        maximumVisibleLines: int | None = None,
        frameless: bool = False,
        autoHeight: bool = False,
        coroutineRunner: CoroutineRunner | None = None,
        imageFetcher: Callable[[str], Coroutine[Any, Any, bytes]] | None = None,
    ) -> None:
        super().__init__(parent)
        self._minimumVisibleLines = minimumVisibleLines
        self._maximumVisibleLines = maximumVisibleLines
        self._isFrameless = frameless
        self._isAutoHeight = autoHeight
        self._coroutineRunner = coroutineRunner
        self._imageFetcher = imageFetcher or fetchImageBytes

        self._markdownText = ""
        self._baseRawUrl = ""
        self._baseBlobUrl = ""
        self._expandedDetails: set[str] = set()
        self._images: dict[str, QPixmap] = {}
        self._appliedImageResources: dict[str, tuple[int, int, float]] = {}
        self._alertKinds: tuple[str, ...] = ()
        self._inFlight: dict[str, str] = {}
        self._pendingImageUrls: set[str] = set()
        self._renderEpoch = 0
        self._authoredImageSizes: dict[int, tuple[float, float]] = {}
        self._lastRescaleWidth = 0
        self._lastRescaleDpr = 0.0
        self._lastViewportWidth = 0
        self._isRescaling = False
        self._isQueryingHeight = False
        self._appliedThemeKey: tuple[bool, str] | None = None
        self._cursorShape: Qt.CursorShape | None = Qt.CursorShape.ArrowCursor
        self._placeholder = QPixmap(1, 1)
        self._placeholder.fill(Qt.GlobalColor.transparent)

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setReadOnly(True)
        self.setOpenLinks(False)
        if self._isAutoHeight:
            self.viewport().removeEventFilter(self.scrollDelegate)
            self.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
            self.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
            policy = QSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
            policy.setHeightForWidth(True)
            self.setSizePolicy(policy)
        else:
            self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Maximum)
            self.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAsNeeded)
            self.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.viewport().setMouseTracking(True)
        self.viewport().setCursor(Qt.CursorShape.ArrowCursor)
        self._imageFlushTimer = QTimer(self)
        self._imageFlushTimer.setSingleShot(True)
        if self._isFrameless:
            self.setFrameShape(QFrame.Shape.NoFrame)
            self.viewport().setAutoFillBackground(False)
            self.document().setDocumentMargin(2)
            self.layer.hide()
            setCustomStyleSheet(self, FRAMELESS_VIEWER_QSS, FRAMELESS_VIEWER_QSS)
        self._appliedThemeKey = (isDarkTheme(), themeColor().name())
        self._refreshLinkPalette()

    def _initLayout(self) -> None:
        pass

    def _bind(self) -> None:
        if self._isAutoHeight:
            self.document().documentLayout().documentSizeChanged.connect(self._onDocumentSizeChanged)
        else:
            self.document().contentsChanged.connect(self.updateGeometry)
        self.anchorClicked.connect(self._onAnchorClicked)
        self._imageFlushTimer.timeout.connect(self._flushImageUpdates)

    @Slot()
    def _onDocumentSizeChanged(self, _size=None) -> None:
        if not self._isQueryingHeight:
            self.updateGeometry()

    def setMarkdown(
        self,
        text: str,
        *,
        baseRawUrl: str = "",
        baseBlobUrl: str = "",
    ) -> None:
        isNewDocument = (
            text != self._markdownText
            or baseRawUrl != self._baseRawUrl
            or baseBlobUrl != self._baseBlobUrl
        )
        if not isNewDocument and self._appliedThemeKey == (isDarkTheme(), themeColor().name()):
            return
        self._markdownText = text
        self._baseRawUrl = baseRawUrl
        self._baseBlobUrl = baseBlobUrl
        if isNewDocument:
            self._cancelPendingFetches()
            self._renderEpoch += 1
            self._expandedDetails.clear()

        doc = self._renderDocument()
        if isNewDocument:
            referenced = set(doc.images)
            self._images = {url: img for url, img in self._images.items() if url in referenced}

    def _refreshLinkPalette(self) -> None:
        color = themeColor()
        palette = self.palette()
        if palette.color(QPalette.ColorRole.Link) != color:
            palette.setColor(QPalette.ColorRole.Link, color)
            self.setPalette(palette)

    def _renderDocument(self, *, shouldKeepScroll: bool = False) -> MarkdownDoc:
        scrollBar = self.verticalScrollBar() if shouldKeepScroll and not self._isAutoHeight else None
        scrollPos = scrollBar.value() if scrollBar is not None else 0
        isDark = isDarkTheme()
        linkColor = themeColor().name()
        self._appliedThemeKey = (isDark, linkColor)
        self._imageFlushTimer.stop()
        self._pendingImageUrls.clear()
        doc = toQtHtml(
            self._markdownText,
            baseRawUrl=self._baseRawUrl,
            baseBlobUrl=self._baseBlobUrl,
            isDark=isDark,
            linkColor=linkColor,
            expandedDetails=frozenset(self._expandedDetails),
            alertTitles={
                "note": self.tr("Note"),
                "tip": self.tr("Tip"),
                "important": self.tr("Important"),
                "warning": self.tr("Warning"),
                "caution": self.tr("Caution"),
            },
            videoLabel=self.tr("在浏览器中播放视频"),
            detailsLabel=self.tr("详情"),
        )

        self._alertKinds = doc.alerts
        self._appliedImageResources.clear()
        if self._alertKinds:
            self._registerAlertIcons(isDark)

        textDoc = self.document()
        for url in doc.images:
            textDoc.addResource(
                QTextDocument.ResourceType.ImageResource,
                QUrl(url),
                self._images.get(url, self._placeholder),
            )

        textDoc.setHtml(doc.html)
        self._recordAuthoredImageSizes()
        self._lastRescaleWidth = 0
        self._lastRescaleDpr = 0.0
        self._rescaleImages()
        self._fetchMissingImages(doc.images)
        if scrollBar is not None:
            scrollBar.setValue(scrollPos)
        return doc

    def _registerAlertIcons(self, isDark: bool) -> None:
        textDoc = self.document()
        ratio = max(1.0, self.devicePixelRatioF())
        for kind in self._alertKinds:
            light, dark = ALERT_COLORS[kind]
            color = dark if isDark else light
            textDoc.addResource(
                QTextDocument.ResourceType.ImageResource,
                QUrl(f"alert:{kind}"),
                toAlertIconPixmap(kind, color, ratio),
            )

    def _recordAuthoredImageSizes(self) -> None:
        self._authoredImageSizes.clear()
        block = self.document().begin()
        while block.isValid():
            it = block.begin()
            while not it.atEnd():
                frag = it.fragment()
                if frag.isValid() and frag.charFormat().isImageFormat():
                    fmt = frag.charFormat().toImageFormat()
                    if not fmt.name().startswith("alert:"):
                        w = fmt.width() if fmt.width() > 0 else 0.0
                        h = fmt.height() if fmt.height() > 0 else 0.0
                        self._authoredImageSizes[frag.position()] = (w, h)
                it += 1
            block = block.next()

    def _fetchMissingImages(self, urls: tuple[str, ...]) -> None:
        if self._coroutineRunner is None:
            return
        epoch = self._renderEpoch
        for url in urls:
            if url in self._images or url in self._inFlight:
                continue
            self._inFlight[url] = self._coroutineRunner.submit(
                self._imageFetcher(url),
                self._onImageFetched,
                self._onImageFailed,
                url,
                epoch,
                owner=self,
            )

    def _cancelPendingFetches(self) -> None:
        if self._coroutineRunner is not None:
            for workId in self._inFlight.values():
                self._coroutineRunner.cancel(workId)
        self._inFlight.clear()

    def _onImageFetched(self, rawBytes: bytes, url: str, epoch: int) -> None:
        self._inFlight.pop(url, None)
        if epoch != self._renderEpoch or not shiboken6.isValid(self):
            return
        pixmap = decodeImageBytes(rawBytes, self.devicePixelRatioF())
        if pixmap is None:
            return
        self._images[url] = pixmap
        self._pendingImageUrls.add(url)
        if not self._imageFlushTimer.isActive():
            self._imageFlushTimer.start(0)

    @Slot()
    def _flushImageUpdates(self) -> None:
        if not shiboken6.isValid(self) or not self._pendingImageUrls:
            return

        pending = tuple(self._pendingImageUrls)
        self._pendingImageUrls.clear()
        for url in pending:
            self._appliedImageResources.pop(url, None)

        scrollBar = None if self._isAutoHeight else self.verticalScrollBar()
        scrollPos = scrollBar.value() if scrollBar is not None else 0
        self._lastRescaleWidth = 0
        self._rescaleImages()
        self.updateGeometry()
        if scrollBar is not None:
            scrollBar.setValue(scrollPos)
        self.viewport().update()

    def _onImageFailed(self, _error: Exception, url: str, _epoch: int) -> None:
        self._inFlight.pop(url, None)

    def _availableImageWidth(self, cursor: QTextCursor, contentWidth: float) -> float:
        table = cursor.currentTable()
        if table is None:
            return contentWidth
        cell = table.cellAt(cursor)
        tableFmt = table.format()
        cellPad = tableFmt.cellPadding() * 2 + tableFmt.cellSpacing() * 2 + 8
        constraints = tableFmt.columnWidthConstraints()
        if 0 <= cell.column() < len(constraints):
            constraint = constraints[cell.column()]
            if constraint.type() == QTextLength.Type.PercentageLength and constraint.rawValue() > 0:
                return max(48.0, contentWidth * (constraint.rawValue() / 100.0) - cellPad)
            if constraint.type() == QTextLength.Type.FixedLength and constraint.rawValue() > 0:
                return max(48.0, min(contentWidth, constraint.rawValue()) - cellPad)
        return max(48.0, contentWidth / max(1, table.columns()) - cellPad)

    def _rescaleImages(self) -> None:
        if self._isRescaling or not self._authoredImageSizes or not self._images:
            return
        viewportWidth = self.viewport().width()
        dpr = max(1.0, self.devicePixelRatioF())
        if viewportWidth <= 0 or (viewportWidth == self._lastRescaleWidth and abs(dpr - self._lastRescaleDpr) < 1e-3):
            return

        self._isRescaling = True
        isEditStarted = False
        hasUpdatedResources = False
        doc = self.document()
        cursor = QTextCursor(doc)
        try:
            contentWidth = max(80.0, viewportWidth - doc.documentMargin() * 2 - 4.0)
            charCount = doc.characterCount()
            desiredTargets: dict[str, tuple[int, int]] = {}

            for pos, (authoredW, authoredH) in self._authoredImageSizes.items():
                if pos >= charCount:
                    continue
                cursor.setPosition(pos)
                cursor.setPosition(pos + 1, QTextCursor.MoveMode.KeepAnchor)
                charFmt = cursor.charFormat()
                if not charFmt.isImageFormat():
                    continue
                imgFmt = charFmt.toImageFormat()
                url = imgFmt.name()
                pixmap = self._images.get(url)
                if pixmap is None:
                    continue

                srcDpr = pixmap.devicePixelRatio() or 1.0
                natW = max(1.0, pixmap.width() / srcDpr)
                natH = max(1.0, pixmap.height() / srcDpr)

                if authoredW > 0 and authoredH > 0:
                    targetW, targetH = authoredW, authoredH
                elif authoredW > 0:
                    targetW = authoredW
                    targetH = authoredW * natH / natW
                elif authoredH > 0:
                    targetH = authoredH
                    targetW = authoredH * natW / natH
                else:
                    targetW, targetH = natW, natH

                maxWidth = self._availableImageWidth(cursor, contentWidth)
                if targetW > maxWidth:
                    scale = maxWidth / targetW
                    targetW *= scale
                    targetH *= scale

                newW, newH = max(1, round(targetW)), max(1, round(targetH))
                prevTarget = desiredTargets.get(url)
                if prevTarget is None or newW > prevTarget[0] or newH > prevTarget[1]:
                    desiredTargets[url] = (newW, newH)

                if round(imgFmt.width()) != newW or round(imgFmt.height()) != newH:
                    if not isEditStarted:
                        cursor.beginEditBlock()
                        isEditStarted = True
                    imgFmt.setWidth(float(newW))
                    imgFmt.setHeight(float(newH))
                    cursor.setCharFormat(imgFmt)

            for url, (targetW, targetH) in desiredTargets.items():
                key = (targetW, targetH, round(dpr, 3))
                if self._appliedImageResources.get(url) == key:
                    continue
                scaled = scalePixmapForDisplay(self._images[url], targetW, targetH, dpr)
                doc.addResource(QTextDocument.ResourceType.ImageResource, QUrl(url), scaled)
                self._appliedImageResources[url] = key
                hasUpdatedResources = True

            self._lastRescaleWidth = viewportWidth
            self._lastRescaleDpr = dpr
        finally:
            if isEditStarted:
                cursor.endEditBlock()
            self._isRescaling = False
        if hasUpdatedResources:
            self.viewport().update()

    def anchorY(self, anchorName: str) -> int | None:
        if not anchorName:
            return None
        doc = self.document()
        layout = doc.documentLayout()
        topOffset = self.contentsMargins().top() + self.viewportMargins().top() + self.frameWidth()
        lowered = anchorName.lower()
        fallbackY: int | None = None

        block = doc.begin()
        while block.isValid():
            it = block.begin()
            while not it.atEnd():
                frag = it.fragment()
                if frag.isValid() and frag.charFormat().isAnchor():
                    names = frag.charFormat().anchorNames()
                    if anchorName in names:
                        return round(layout.blockBoundingRect(block).top()) + topOffset
                    if fallbackY is None and any(name.lower() == lowered for name in names):
                        fallbackY = round(layout.blockBoundingRect(block).top()) + topOffset
                it += 1
            block = block.next()
        return fallbackY

    def _onAnchorClicked(self, url: QUrl) -> None:
        scheme = url.scheme().lower()
        if scheme == "details" and url.host() == "toggle":
            detailId = url.path().lstrip("/")
            if detailId in self._expandedDetails:
                self._expandedDetails.discard(detailId)
            else:
                self._expandedDetails.add(detailId)
            self._renderDocument(shouldKeepScroll=True)
            return

        if not scheme and url.hasFragment():
            fragment = url.fragment()
            if self._isAutoHeight:
                if (y := self.anchorY(fragment)) is not None:
                    self.anchorScrollRequested.emit(y)
            else:
                self.scrollToAnchor(fragment)
            return

        if scheme in ("http", "https", "mailto"):
            QDesktopServices.openUrl(url)

    def _refreshTheme(self) -> None:
        themeKey = (isDarkTheme(), themeColor().name())
        if themeKey == self._appliedThemeKey:
            return
        self._appliedThemeKey = themeKey
        self._refreshLinkPalette()
        if self._markdownText:
            self._renderDocument(shouldKeepScroll=True)

    def changeEvent(self, event: QEvent) -> None:
        super().changeEvent(event)
        eventType = event.type()
        if eventType in (QEvent.Type.StyleChange, QEvent.Type.ThemeChange) and self.isVisible():
            self._refreshTheme()
        elif eventType == QEvent.Type.DevicePixelRatioChange and (self._alertKinds or self._images):
            if self._alertKinds:
                self._registerAlertIcons(isDarkTheme())
            self._lastRescaleWidth = 0
            self._lastRescaleDpr = 0.0
            self._rescaleImages()
            self.viewport().update()

    def mouseMoveEvent(self, event) -> None:
        if event.buttons() != Qt.MouseButton.NoButton:
            self._cursorShape = None
            super().mouseMoveEvent(event)
            return
        target = (
            Qt.CursorShape.PointingHandCursor
            if self.anchorAt(event.position().toPoint())
            else Qt.CursorShape.ArrowCursor
        )
        if self._cursorShape != target:
            self._cursorShape = target
            self.viewport().setCursor(target)

    def leaveEvent(self, event) -> None:
        if self._cursorShape != Qt.CursorShape.ArrowCursor:
            self._cursorShape = Qt.CursorShape.ArrowCursor
            self.viewport().setCursor(Qt.CursorShape.ArrowCursor)
        super().leaveEvent(event)

    def event(self, event: QEvent) -> bool:
        if self._isAutoHeight and event.type() == QEvent.Type.Wheel:
            event.ignore()
            return False
        return super().event(event)

    def wheelEvent(self, event) -> None:
        if self._isAutoHeight:
            event.ignore()
            return
        super().wheelEvent(event)

    def _framePadding(self) -> tuple[int, int]:
        m = self.contentsMargins()
        vp = self.viewportMargins()
        frame = self.frameWidth() * 2
        return m.left() + m.right() + vp.left() + vp.right() + frame, m.top() + m.bottom() + vp.top() + vp.bottom() + frame

    def _heightForLines(self, count: int) -> int:
        return self._framePadding()[1] + round(self.document().documentMargin() * 2) + self.fontMetrics().lineSpacing() * count

    def hasHeightForWidth(self) -> bool:
        return self._isAutoHeight

    def heightForWidth(self, width: int) -> int:
        if not self._isAutoHeight:
            return super().heightForWidth(width)
        doc = self.document()
        horizPad, vertPad = self._framePadding()
        textWidth = max(1.0, float(width - horizPad))
        minHeight = vertPad + self.fontMetrics().lineSpacing()
        prevWidth = doc.textWidth()
        if abs(prevWidth - textWidth) <= 0.5:
            return max(minHeight, round(doc.size().height()) + vertPad)
        self._isQueryingHeight = True
        try:
            doc.setTextWidth(textWidth)
            height = round(doc.size().height()) + vertPad
            if prevWidth > 0:
                doc.setTextWidth(prevWidth)
        finally:
            self._isQueryingHeight = False
        return max(minHeight, height)

    def minimumSizeHint(self) -> QSize:
        if self._isAutoHeight:
            return QSize(
                super().minimumSizeHint().width(),
                self._framePadding()[1] + self.fontMetrics().lineSpacing(),
            )
        return QSize(super().sizeHint().width(), self._heightForLines(self._minimumVisibleLines))

    def sizeHint(self) -> QSize:
        baseWidth = super().sizeHint().width()
        if self._isAutoHeight:
            width = self.width() if self.width() > 0 else baseWidth
            return QSize(baseWidth, self.heightForWidth(width))
        targetWidth = max(0, self.viewport().width())
        doc = self.document()
        if doc.textWidth() != targetWidth:
            doc.setTextWidth(targetWidth)
        content = self._framePadding()[1] + round(doc.size().height())
        height = max(self._heightForLines(self._minimumVisibleLines), content)
        if self._maximumVisibleLines is not None:
            height = min(height, self._heightForLines(self._maximumVisibleLines))
        return QSize(baseWidth, height)

    def showEvent(self, event) -> None:
        super().showEvent(event)
        self._refreshTheme()
        if self._images and self._authoredImageSizes:
            self._rescaleImages()

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        viewportWidth = self.viewport().width()
        if viewportWidth <= 0 or viewportWidth == self._lastViewportWidth:
            return
        self._lastViewportWidth = viewportWidth
        if self._images and self._authoredImageSizes:
            self._rescaleImages()
        self.updateGeometry()
