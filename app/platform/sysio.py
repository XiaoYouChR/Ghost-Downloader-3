from __future__ import annotations

import os
from collections.abc import Buffer, Sequence
from sys import platform

if platform == "win32":
    import msvcrt

    import pywintypes
    import win32file
    import winioctlcon
    from loguru import logger

    def pwrite(fd: int, data: Buffer, offset: int) -> int:
        overlapped = pywintypes.OVERLAPPED()
        overlapped.Offset = offset & 0xFFFFFFFF
        overlapped.OffsetHigh = offset >> 32
        try:
            _, written = win32file.WriteFile(msvcrt.get_osfhandle(fd), data, overlapped)
        except pywintypes.error as e:
            raise OSError(None, e.strerror, None, e.winerror) from None
        return written

    def ftruncate(fd: int, size: int) -> None:
        handle = msvcrt.get_osfhandle(fd)
        try:
            win32file.DeviceIoControl(handle, winioctlcon.FSCTL_SET_SPARSE, None, None)
        except pywintypes.error as e:
            logger.debug("文件系统不支持稀疏文件，使用常规预分配：{}", e.strerror)
        try:
            win32file.SetFileInformationByHandle(handle, win32file.FileEndOfFileInfo, size)
        except pywintypes.error as e:
            raise OSError(None, e.strerror, None, e.winerror) from None

else:
    from os import ftruncate, pwrite

if hasattr(os, "pwritev"):
    from os import pwritev
else:
    def pwritev(fd: int, buffers: Sequence[Buffer], offset: int) -> int:
        if not buffers:
            return 0
        # 合并多块为单次 WriteFile，减少系统调用与 Windows Defender 过滤驱动开销
        data = buffers[0] if len(buffers) == 1 else b"".join(buffers)
        return pwrite(fd, data, offset)
