from __future__ import annotations

import sys

from PySide6.QtCore import QOperatingSystemVersion


def isGreaterEqualWin10() -> bool:
    cv = QOperatingSystemVersion.current()
    return sys.platform == "win32" and cv.majorVersion() >= 10


def isWin10() -> bool:
    return isGreaterEqualWin10() and sys.getwindowsversion().build < 22000


def isLessThanWin10() -> bool:
    cv = QOperatingSystemVersion.current()
    return sys.platform == "win32" and cv.majorVersion() < 10


def isGreaterEqualWin11() -> bool:
    return isGreaterEqualWin10() and sys.getwindowsversion().build >= 22000


def emptyWorkingSet() -> bool:
    if sys.platform != "win32":
        return False

    from ctypes import WinDLL, wintypes

    kernel32 = WinDLL("kernel32", use_last_error=True)
    psapi = WinDLL("psapi", use_last_error=True)
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    psapi.EmptyWorkingSet.argtypes = [wintypes.HANDLE]
    psapi.EmptyWorkingSet.restype = wintypes.BOOL
    return bool(psapi.EmptyWorkingSet(kernel32.GetCurrentProcess()))


DEFAULT_ANIMATION_INTERVAL = 16
VERTICAL_SYNC_ANIMATION_INTERVAL = 1
IMMEDIATE_FLUSH_SECONDS = 0.0002
IMMEDIATE_FLUSH_LIMIT = 3


def animationIntervalFor(frameRate: float) -> int:
    if frameRate <= 60:
        return DEFAULT_ANIMATION_INTERVAL
    return max(1, round(1000 / frameRate))


def setAnimationInterval(interval: int) -> None:
    from ctypes import WinDLL, c_int, c_void_p

    from loguru import logger

    try:
        qtCore = WinDLL("Qt6Core.dll")
        instance = getattr(qtCore, "?instance@QUnifiedTimer@@SAPEAV1@XZ")
        setTimingInterval = getattr(qtCore, "?setTimingInterval@QUnifiedTimer@@QEAAXH@Z")
    except (OSError, AttributeError) as e:
        logger.warning("无法调整 Qt 动画间隔，保持默认: {}", e)
        return
    instance.restype = c_void_p
    setTimingInterval.argtypes = [c_void_p, c_int]
    setTimingInterval(instance(), interval)


if sys.platform == "win32":
    import ctypes
    from contextlib import suppress
    from ctypes import WinDLL, wintypes
    from time import perf_counter
    from typing import TYPE_CHECKING

    from PySide6.QtCore import QAbstractNativeEventFilter, QCoreApplication, QEvent, QObject
    from loguru import logger

    from app.signal import Signal

    if TYPE_CHECKING:
        from PySide6.QtGui import QIcon

    _user32 = WinDLL("user32", use_last_error=True)
    _user32.ShutdownBlockReasonCreate.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
    _user32.ShutdownBlockReasonCreate.restype = wintypes.BOOL
    _user32.ShutdownBlockReasonDestroy.argtypes = [wintypes.HWND]
    _user32.ShutdownBlockReasonDestroy.restype = wintypes.BOOL

    class ShutdownListener(QAbstractNativeEventFilter):
        triggered = Signal()

        def __init__(self, reason: str, icon: QIcon) -> None:
            super().__init__()
            from PySide6.QtGui import QWindow

            self._reason = reason[:255]
            self._window = QWindow()
            self._window.setTitle("Ghost Downloader")
            self._window.setIcon(icon)
            self._window.create()
            self._hwnd = int(self._window.winId())
            QCoreApplication.instance().installNativeEventFilter(self)

        def nativeEventFilter(self, eventType, message):
            if bytes(eventType) != b"windows_generic_MSG":
                return False, 0
            msg = wintypes.MSG.from_address(int(message))
            if msg.message == 0x0011:  # WM_QUERYENDSESSION
                try:
                    if not _user32.ShutdownBlockReasonCreate(self._hwnd, self._reason):
                        logger.warning("阻止系统关机失败: {}", ctypes.get_last_error())
                except OSError as e:
                    logger.warning("阻止系统关机失败: {}", e)
            elif msg.message == 0x0016:  # WM_ENDSESSION
                if msg.wParam:
                    self.triggered.emit()
                else:
                    with suppress(OSError):
                        _user32.ShutdownBlockReasonDestroy(self._hwnd)
            # 必须放行给 Qt，否则取消关机后 QWindowsSessionManager 不会解锁输入
            return False, 0

        def close(self) -> None:
            with suppress(OSError):
                _user32.ShutdownBlockReasonDestroy(self._hwnd)
            QCoreApplication.instance().removeNativeEventFilter(self)
            self._window.deleteLater()

    class VerticalSync(QObject):

        def __init__(self, frameRate: float, isEnabled: bool, parent: QObject | None = None) -> None:
            super().__init__(parent)
            self._frameRate = frameRate
            self._isEnabled = False
            self._isAvailable = False
            self._driver = None
            self._flush = None
            self._immediateFlushCount = 0
            self._install()
            self.setEnabled(isEnabled)

        def _install(self) -> None:
            from ctypes import c_long, c_void_p, sizeof

            import shiboken6

            try:
                qtCore = WinDLL("Qt6Core.dll")
                instance = getattr(qtCore, "?instance@QUnifiedTimer@@SAPEAV1@XZ")
                instance.restype = c_void_p
                timer = instance()
                # Qt 把默认动画驱动内联在 QUnifiedTimer 里，driver 指针紧跟 QObject 基类
                driverPointer = c_void_p.from_address(timer + 2 * sizeof(c_void_p)).value
                if not driverPointer or not timer < driverPointer < timer + 0x100:
                    raise ValueError("动画驱动地址无效")
                driver = shiboken6.wrapInstance(driverPointer, QObject)
                if driver.metaObject().className() != "QDefaultAnimationDriver":
                    logger.warning("无法启用垂直同步：动画驱动为 {}", driver.metaObject().className())
                    return
                flush = WinDLL("dwmapi").DwmFlush
            except (OSError, AttributeError, TypeError, ValueError) as e:
                logger.warning("无法启用垂直同步，保持普通动画节奏: {}", e)
                return
            flush.restype = c_long
            driver.installEventFilter(self)
            self._driver = driver
            self._flush = flush
            self._isAvailable = True

        def setEnabled(self, isEnabled: bool) -> None:
            self._isEnabled = bool(isEnabled) and self._isAvailable
            self._immediateFlushCount = 0
            interval = (VERTICAL_SYNC_ANIMATION_INTERVAL if self._isEnabled
                        else animationIntervalFor(self._frameRate))
            setAnimationInterval(interval)

        def eventFilter(self, watched, event) -> bool:
            if self._isEnabled and event.type() == QEvent.Type.Timer:
                start = perf_counter()
                result = self._flush()
                if result != 0:
                    logger.warning("垂直同步等待失败，恢复普通动画节奏: 0x{:08X}", result & 0xFFFFFFFF)
                    self._isAvailable = False
                    self.setEnabled(False)
                elif perf_counter() - start < IMMEDIATE_FLUSH_SECONDS:
                    # DwmFlush 不阻塞时说明当前会话没有可等待的合成，退回按刷新率计时，避免空转
                    self._immediateFlushCount += 1
                    if self._immediateFlushCount >= IMMEDIATE_FLUSH_LIMIT:
                        logger.warning("垂直同步未等待垂直空白，恢复按刷新率计时")
                        self._isAvailable = False
                        self.setEnabled(False)
                else:
                    self._immediateFlushCount = 0
            return False

        def close(self) -> None:
            if self._driver is not None:
                self._driver.removeEventFilter(self)
            self._isAvailable = False
            self._isEnabled = False
