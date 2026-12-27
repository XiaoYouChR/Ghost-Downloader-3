from __future__ import annotations

from shiboken6 import isValid
from PySide6.QtCore import QEvent, QRect, QRectF, QSizeF, Qt
from PySide6.QtGui import QPainter, QPainterPath, QPlatformSurfaceEvent, QRegion, QWindow
from PySide6.QtWidgets import QWidget

from app.platform.wayland_shadow import ShadowSurface, WaylandShadowBackend, createWaylandShadow, shadowRects

CORNER_RADIUS = 12
WINDOW_TYPES = (Qt.WindowType.Window, Qt.WindowType.Dialog, Qt.WindowType.Tool)


class WaylandDecoration(QWidget):
    @classmethod
    def bind(cls, window: QWidget) -> bool:
        if window.graphicsEffect() is not None or window.windowType() not in WINDOW_TYPES:
            return False
        backend = createWaylandShadow()
        if backend is None:
            return False
        # 需要在创建原生窗口之前请求 alpha，同时保留普通窗口的背景填充。
        window.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        window.setAttribute(Qt.WidgetAttribute.WA_NoSystemBackground, False)
        decoration = cls(window, backend)
        window.installEventFilter(decoration)
        return True

    def __init__(self, window: QWidget, backend: WaylandShadowBackend):
        super().__init__(window)
        self._backend = backend
        self._handle: QWindow | None = None
        self._surface: tuple[int, int] | None = None
        self._tiles: tuple[ShadowSurface, ...] = ()
        self._geometry: tuple[QRect, ...] = ()
        self._bounds: QRectF | None = None
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.setAttribute(Qt.WidgetAttribute.WA_NoSystemBackground)
        self.hide()

    def eventFilter(self, obj, event: QEvent) -> bool:
        window = self.parent()
        kind = event.type()
        if kind == QEvent.Type.Hide or (
            kind == QEvent.Type.PlatformSurface
            and event.surfaceEventType() == QPlatformSurfaceEvent.SurfaceEventType.SurfaceAboutToBeDestroyed
        ):
            self.releaseShadow()
            return False
        if obj is window and kind == QEvent.Type.Show:
            handle = window.windowHandle()
            if handle is not self._handle:
                self.releaseShadow()
                if self._handle is not None and isValid(self._handle):
                    self._handle.removeEventFilter(self)
                self._handle = handle
                self._bounds = None
                if handle is not None:
                    handle.installEventFilter(self)
        if kind in (QEvent.Type.Show, QEvent.Type.Resize, QEvent.Type.WindowStateChange,
                    QEvent.Type.Expose, QEvent.Type.UpdateRequest):
            handle = self._handle
            if handle is not None and isValid(handle):
                self.updateDecoration(window, handle)
        return False

    def updateDecoration(self, window: QWidget, handle: QWindow) -> None:
        native = self._backend.nativeWindow(handle)
        if not native:
            self.releaseShadow()
            return
        parent = self._backend.windowSurface(native)
        if not parent:
            self.releaseShadow()
            return
        surface = (parent, self._backend.surfaceId(parent))
        if surface != self._surface:
            self.releaseShadow()
            self._surface = surface
        isFloating = (
            handle.type() in WINDOW_TYPES and handle.flags() & Qt.WindowType.FramelessWindowHint
            and not (window.isMaximized() or window.isFullScreen() or self._backend.tiledEdges(native))
        )
        self.updateCorners(handle, QRectF(window.rect()) if isFloating else QRectF())
        if not handle.isExposed():
            return
        size = self._backend.surfaceSize(native)
        inset = self._backend.inset
        geometry = shadowRects(size.width, size.height, inset) if isFloating and min(size.width, size.height) > 2 * inset else ()
        if geometry == self._geometry:
            return
        if not self._tiles:
            self._tiles = self._backend.create(parent)
            if not self._tiles:
                return
        for index, tile in enumerate(self._tiles):
            self._backend.update(tile, geometry[index] if geometry else None, bool(self._geometry))
        self._geometry = geometry
        # 同步子表面的位置在 Qt 提交父表面时生效。
        window.update()

    def releaseShadow(self) -> None:
        for tile in self._tiles:
            self._backend.destroy(tile)
        self._surface = None
        self._tiles = self._geometry = ()

    def updateCorners(self, handle: QWindow, bounds: QRectF) -> None:
        if not bounds.isEmpty():
            self.raise_()
        if bounds == self._bounds:
            return
        self._bounds = bounds
        if bounds.isEmpty():
            self.hide()
            handle.setMask(QRegion())
        else:
            self.setGeometry(bounds.toRect())
            radius = CORNER_RADIUS
            width, height = self.width(), self.height()
            corners = QRegion()
            for left in (0, width - radius):
                for top in (0, height - radius):
                    corners |= QRegion(left, top, radius, radius)
            self.setMask(corners)
            outline = QPainterPath()
            outline.addRoundedRect(bounds, radius, radius)
            handle.setMask(QRegion(outline.toFillPolygon().toPolygon()))
            self.show()
            self.update()

    def paintEvent(self, event) -> None:
        scale = self.devicePixelRatioF()
        bounds = QRectF()
        bounds.setSize(QSizeF(self.size() * scale) / scale)
        cutout = QPainterPath()
        cutout.addRect(bounds)
        cutout.addRoundedRect(bounds, CORNER_RADIUS, CORNER_RADIUS)
        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            painter.setCompositionMode(QPainter.CompositionMode.CompositionMode_DestinationOut)
            painter.fillPath(cutout, Qt.GlobalColor.black)
