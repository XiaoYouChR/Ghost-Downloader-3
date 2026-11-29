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
    MAX_COALESCE_BYTES = 1024 * 1024

    def pwritev(fd: int, buffers: Sequence[Buffer], offset: int) -> int:
        if not buffers:
            return 0
        # 限制单次合并字节数，控制峰值内存同时减少系统调用与 Windows Defender 过滤驱动开销
        chunk = [buffers[0]]
        total = len(buffers[0])
        for buf in buffers[1:]:
            if total + len(buf) > MAX_COALESCE_BYTES:
                break
            chunk.append(buf)
            total += len(buf)
        data = chunk[0] if len(chunk) == 1 else b"".join(chunk)
        return pwrite(fd, data, offset)
