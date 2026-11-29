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

elif platform.startswith("linux") or platform == "android":
    import ctypes
    import errno
    from os import pwrite

    # 仅对支持 unwritten extents 的文件系统启用 fallocate，避免 ntfs3 写零及 Btrfs 禁用透明压缩
    UNWRITTEN_EXTENT_FS = frozenset({
        0xEF53,      # ext4
        0x58465342,  # XFS
        0xF2F52010,  # F2FS
    })
    FALLOCATE_FALLBACK_ERRNO = frozenset({errno.EOPNOTSUPP, errno.ENOSYS, errno.EINVAL})

    try:
        libc = ctypes.CDLL("libc.so" if platform == "android" else None, use_errno=True)
    except OSError:
        libc = None

    fstatfs = getattr(libc, "fstatfs64", None) or getattr(libc, "fstatfs", None)
    if fstatfs is not None:
        fstatfs.argtypes = (ctypes.c_int, ctypes.c_void_p)
        fstatfs.restype = ctypes.c_int

    fallocate = getattr(libc, "fallocate64", None)
    if fallocate is None and ctypes.sizeof(ctypes.c_long) == 8:
        fallocate = getattr(libc, "fallocate", None)
    if fallocate is not None:
        fallocate.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_int64, ctypes.c_int64)
        fallocate.restype = ctypes.c_int

    def hasUnwrittenExtents(fd: int) -> bool:
        if fstatfs is None:
            return False
        buf = ctypes.create_string_buffer(256)
        if fstatfs(fd, buf) != 0:
            return False
        return ctypes.c_ulong.from_buffer(buf).value in UNWRITTEN_EXTENT_FS

    def ftruncate(fd: int, size: int) -> None:
        if fallocate is None or size <= 0:
            os.ftruncate(fd, size)
            return
        currentSize = os.fstat(fd).st_size
        if size <= currentSize or not hasUnwrittenExtents(fd):
            os.ftruncate(fd, size)
            return
        while fallocate(fd, 0, currentSize, size - currentSize) != 0:
            err = ctypes.get_errno()
            if err == errno.EINTR:
                continue
            if err in FALLOCATE_FALLBACK_ERRNO:
                os.ftruncate(fd, size)
                return
            raise OSError(err, os.strerror(err))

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
