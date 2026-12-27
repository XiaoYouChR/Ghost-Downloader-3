from __future__ import annotations

from collections.abc import Callable
from contextlib import ExitStack
from ctypes import CDLL, Structure, addressof, c_int, c_void_p
from dataclasses import dataclass
from functools import cache

import shiboken6
from loguru import logger
from PySide6.QtCore import QRect
from PySide6.QtGui import QGuiApplication, QWindow

from app.platform.shadow import (
    PADDING,
    WL_MARSHAL_FLAG_DESTROY,
    WlInterface,
    GlobalListener,
    GlobalRemoveListener,
    RegistryListener,
    buildInterface,
    buildTiles,
    createWaylandBuffers,
    destroyProxy,
    loadWayland,
    loadWaylandWindowInterface,
    marshal,
)


class SurfaceSize(Structure):
    # Qt 6 QSize 的 ABI 是两个 int；返回值处于 Wayland surface 坐标系。
    _fields_ = [("width", c_int), ("height", c_int)]


def shadowRects(width: int, height: int, inset: int) -> tuple[QRect, ...]:
    left, top, right, bottom = PADDING
    return (
        QRect(-left, inset, left, height - 2 * inset),
        QRect(-left, -top, left + inset, top + inset),
        QRect(inset, -top, width - 2 * inset, top),
        QRect(width - inset, -top, right + inset, top + inset),
        QRect(width, inset, right, height - 2 * inset),
        QRect(width - inset, height - inset, right + inset, bottom + inset),
        QRect(inset, height, width - 2 * inset, bottom),
        QRect(-left, height - inset, left + inset, bottom + inset),
    )


@dataclass(frozen=True)
class ShadowSurface:
    surface: int
    subsurface: int
    viewport: int
    buffer: int


@dataclass(frozen=True)
class WaylandShadowBackend:
    wayland: CDLL
    windowLookup: Callable[[int, bytes, int], int | None]
    windowSurface: Callable[[int], int | None]
    tiledEdges: Callable[[int], int]
    surfaceSize: Callable[[int], SurfaceSize]
    compositor: int
    subcompositor: int
    viewporter: int
    viewportInterface: WlInterface
    protocolStorage: tuple
    buffers: tuple[int, ...]
    inset: int

    def nativeWindow(self, window: QWindow) -> int | None:
        return self.windowLookup(shiboken6.getCppPointer(window)[0], b"QWaylandWindow", 1)

    def surfaceId(self, surface: int) -> int:
        return self.wayland.wl_proxy_get_id(surface)

    def create(self, parent: int) -> tuple[ShadowSurface, ...]:
        wayland = self.wayland
        surfaceType = WlInterface.in_dll(wayland, "wl_surface_interface")
        subType = WlInterface.in_dll(wayland, "wl_subsurface_interface")
        regionType = WlInterface.in_dll(wayland, "wl_region_interface")
        inputRegion = marshal(wayland, self.compositor, 1, [None], regionType)
        if not inputRegion:
            return ()
        try:
            with ExitStack() as cleanup:
                def createProxy(owner: int, opcode: int, args: list, interface: WlInterface) -> int:
                    proxy = marshal(wayland, owner, opcode, args, interface)
                    if not proxy:
                        raise OSError(f"无法创建 {interface.name.decode()}")
                    cleanup.callback(destroyProxy, wayland, proxy)
                    return proxy

                surfaces = []
                for buffer in self.buffers:
                    surface = createProxy(self.compositor, 0, [None], surfaceType)
                    subsurface = createProxy(self.subcompositor, 1, [None, c_void_p(surface), c_void_p(parent)], subType)
                    viewport = createProxy(self.viewporter, 1, [None, c_void_p(surface)], self.viewportInterface)
                    marshal(wayland, subsurface, 3, [c_void_p(parent)])  # place_below
                    marshal(wayland, surface, 5, [c_void_p(inputRegion)])  # set_input_region
                    surfaces.append(ShadowSurface(surface, subsurface, viewport, buffer))
                cleanup.pop_all()
                return tuple(surfaces)
        except OSError as error:
            logger.warning("无法创建 Wayland 阴影子表面: {}", error)
            return ()
        finally:
            destroyProxy(wayland, inputRegion)

    def update(self, shadow: ShadowSurface, rect: QRect | None, wasDrawn: bool) -> None:
        wayland = self.wayland
        if rect is None:
            marshal(wayland, shadow.surface, 1, [None, 0, 0])  # attach NULL
        else:
            marshal(wayland, shadow.subsurface, 1, [rect.x(), rect.y()])
            marshal(wayland, shadow.viewport, 2, [rect.width(), rect.height()])  # set_destination
            if not wasDrawn:
                marshal(wayland, shadow.surface, 1, [c_void_p(shadow.buffer), 0, 0])
            marshal(wayland, shadow.surface, 2, [0, 0, rect.width(), rect.height()])
        marshal(wayland, shadow.surface, 6, [])  # commit

    def destroy(self, shadow: ShadowSurface) -> None:
        for proxy in (shadow.viewport, shadow.subsurface, shadow.surface):
            destroyProxy(self.wayland, proxy)


def bindWaylandGlobals(wayland: CDLL, interfaces: tuple[WlInterface, ...]) -> tuple[int, ...]:
    display = QGuiApplication.instance().nativeInterface().display()
    if not display:
        return ()
    advertised: dict[bytes, int] = {}

    def onGlobal(data, registry, name, interfaceName, version):
        advertised[interfaceName] = name

    listener = RegistryListener(GlobalListener(onGlobal), GlobalRemoveListener(lambda *_: None))
    queue = wayland.wl_display_create_queue(display)
    if not queue:
        return ()
    registry = None
    try:
        wrapper = wayland.wl_proxy_create_wrapper(display)
        if not wrapper:
            return ()
        try:
            wayland.wl_proxy_set_queue(wrapper, queue)
            registry = marshal(wayland, wrapper, 1, [None], WlInterface.in_dll(wayland, "wl_registry_interface"))
        finally:
            wayland.wl_proxy_wrapper_destroy(wrapper)
        if not registry or wayland.wl_proxy_add_listener(registry, addressof(listener), None) < 0:
            return ()
        if wayland.wl_display_roundtrip_queue(display, queue) < 0 or any(i.name not in advertised for i in interfaces):
            return ()
        # 绑定对象与 Qt 共用默认队列；发现协议的临时队列随即释放。
        wayland.wl_proxy_set_queue(registry, None)
        proxies = []
        for interface in interfaces:
            proxy = marshal(wayland, registry, 0, [advertised[interface.name], interface.name, 1, None], interface, 1)
            if not proxy:
                for bound in reversed(proxies):
                    wayland.wl_proxy_destroy(bound)
                return ()
            proxies.append(proxy)
        return tuple(proxies)
    finally:
        if registry:
            wayland.wl_proxy_destroy(registry)
        wayland.wl_event_queue_destroy(queue)


@cache
def createWaylandShadow() -> WaylandShadowBackend | None:
    try:
        wayland = loadWayland()
        windowLookup, windowSurface, qtWayland = loadWaylandWindowInterface()
        tiledEdges = qtWayland["_ZNK15QtWaylandClient14QWaylandWindow26toplevelWindowTilingStatesEv"]
        tiledEdges.argtypes, tiledEdges.restype = [c_void_p], c_int
        surfaceSize = qtWayland["_ZNK15QtWaylandClient14QWaylandWindow11surfaceSizeEv"]
        surfaceSize.argtypes, surfaceSize.restype = [c_void_p], SurfaceSize
    except (OSError, AttributeError) as error:
        logger.warning("无法加载 Wayland 自绘阴影所需的符号: {}", error)
        return None

    surface = WlInterface.in_dll(wayland, "wl_surface_interface")
    storage = []
    viewport = buildInterface(storage, b"wp_viewport", 1, [
        (b"destroy", b"", []), (b"set_source", b"ffff", []), (b"set_destination", b"ii", []),
    ])
    viewporter = buildInterface(storage, b"wp_viewporter", 1, [
        (b"destroy", b"", []), (b"get_viewport", b"no", [addressof(viewport), addressof(surface)]),
    ])
    bindings = bindWaylandGlobals(wayland, (
        WlInterface.in_dll(wayland, "wl_compositor_interface"),
        WlInterface.in_dll(wayland, "wl_subcompositor_interface"),
        WlInterface.in_dll(wayland, "wl_shm_interface"),
        viewporter,
    ))
    if not bindings:
        return None
    compositor, subcompositor, shm, viewporterProxy = bindings
    tiles = buildTiles()
    try:
        buffers = createWaylandBuffers(wayland, shm, tiles)
    except OSError as error:
        logger.warning("无法创建 Wayland 阴影缓冲: {}", error)
        marshal(wayland, viewporterProxy, 0, [], flags=WL_MARSHAL_FLAG_DESTROY)
        marshal(wayland, subcompositor, 0, [], flags=WL_MARSHAL_FLAG_DESTROY)
        wayland.wl_proxy_destroy(compositor)
        return None
    finally:
        wayland.wl_proxy_destroy(shm)
    return WaylandShadowBackend(
        wayland, windowLookup, windowSurface, tiledEdges, surfaceSize, compositor, subcompositor, viewporterProxy,
        viewport, (viewporter, surface, *storage), tuple(buffers), tiles.topLeft.width - PADDING[0],
    )
