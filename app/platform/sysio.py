from __future__ import annotations

import errno
import os
from collections.abc import Buffer
from operator import index as asIndex, itemgetter
from sys import platform

MAX_COALESCE_BYTES = 1024 * 1024
MAX_FILE_OFFSET = (1 << 63) - 1


def prepareBatch(batch: list[tuple[int, Buffer]]) -> list[tuple[int, Buffer]]:
    items: list[tuple[int, Buffer]] = []
    for rawOffset, data in batch:
        offset = asIndex(rawOffset)
        if offset < 0 or offset > MAX_FILE_OFFSET:
            raise OverflowError("offset out of 64-bit signed range")
        if not isinstance(data, (bytes, bytearray)):
            view = memoryview(data)
            if not view.c_contiguous:
                raise BufferError("buffer is not C-contiguous")
            if view.nbytes == 0:
                continue
            if view.ndim != 1 or view.format != "B":
                view = view.cast("B")
            data = view
        size = len(data)
        if size > MAX_FILE_OFFSET - offset:
            raise OverflowError("offset + size out of 64-bit signed range")
        if size > 0:
            items.append((offset, data))
    return items


def sortIfNoOverlap(batch: list[tuple[int, Buffer]]) -> list[tuple[int, Buffer]]:
    if len(batch) <= 1:
        return batch

    isOrdered = True
    prevEnd = batch[0][0] + len(batch[0][1])
    for offset, view in batch[1:]:
        if offset < prevEnd:
            isOrdered = False
            break
        prevEnd = offset + len(view)
    if isOrdered:
        return batch

    ordered = sorted(batch, key=itemgetter(0))
    prevEnd = ordered[0][0] + len(ordered[0][1])
    for offset, view in ordered[1:]:
        if offset < prevEnd:
            return batch
        prevEnd = offset + len(view)
    return ordered


if platform == "win32":
    import pywintypes
    import win32file
    import winioctlcon
    from loguru import logger

    SHARE_MODE = (
        win32file.FILE_SHARE_READ
        | win32file.FILE_SHARE_WRITE
        | win32file.FILE_SHARE_DELETE
    )

    class PythonFileHandle:

        def __init__(self, path: str | os.PathLike[str]) -> None:
            pathStr = os.fspath(path)
            self._handle = None
            self._overlapped = pywintypes.OVERLAPPED()
            self._scratch: bytearray | None = None
            try:
                self._handle = win32file.CreateFile(
                    pathStr,
                    win32file.GENERIC_READ | win32file.GENERIC_WRITE,
                    SHARE_MODE,
                    None,
                    win32file.OPEN_ALWAYS,
                    win32file.FILE_ATTRIBUTE_NORMAL,
                    None,
                )
            except pywintypes.error as e:
                raise OSError(None, e.strerror, pathStr, e.winerror) from None

        def __enter__(self) -> PythonFileHandle:
            if self._handle is None:
                raise ValueError("I/O operation on closed file")
            return self

        def __exit__(self, excType, exc, tb) -> None:
            self.close()

        def close(self) -> None:
            if self._handle is not None:
                handle = self._handle
                self._handle = None
                win32file.CloseHandle(handle)
            self._scratch = None

        def truncate(self, size: int) -> None:
            if self._handle is None:
                raise ValueError("I/O operation on closed file")
            size = asIndex(size)
            if size < 0 or size > MAX_FILE_OFFSET:
                raise OverflowError("size out of 64-bit signed range")
            try:
                win32file.DeviceIoControl(self._handle, winioctlcon.FSCTL_SET_SPARSE, None, None)
            except pywintypes.error as e:
                logger.debug("文件系统不支持稀疏文件，使用常规预分配：{}", e.strerror)
            try:
                win32file.SetFileInformationByHandle(self._handle, win32file.FileEndOfFileInfo, size)
            except pywintypes.error as e:
                raise OSError(None, e.strerror, None, e.winerror) from None

        def _writeAll(self, offset: int, data: Buffer) -> None:
            total = len(data)
            writtenTotal = 0
            overlapped = self._overlapped
            handle = self._handle
            view = None
            while writtenTotal < total:
                current = offset + writtenTotal
                overlapped.Offset = current & 0xFFFFFFFF
                overlapped.OffsetHigh = current >> 32
                chunk = data if writtenTotal == 0 else view[writtenTotal:]
                try:
                    _, written = win32file.WriteFile(handle, chunk, overlapped)
                except pywintypes.error as e:
                    raise OSError(None, e.strerror, None, e.winerror) from None
                if written == 0:
                    raise OSError(errno.EIO, "WriteFile 返回 0 字节")
                writtenTotal += written
                if writtenTotal < total and view is None:
                    view = memoryview(data)

        def writeBatch(self, batch: list[tuple[int, Buffer]]) -> None:
            if self._handle is None:
                raise ValueError("I/O operation on closed file")
            items = prepareBatch(batch)
            if not items:
                return
            items = sortIfNoOverlap(items)

            index = 0
            count = len(items)
            while index < count:
                startOffset, firstData = items[index]
                firstSize = len(firstData)
                index += 1
                if (
                    index >= count
                    or items[index][0] != startOffset + firstSize
                    or firstSize >= MAX_COALESCE_BYTES
                    or len(items[index][1]) > MAX_COALESCE_BYTES - firstSize
                ):
                    self._writeAll(startOffset, firstData)
                    continue

                if self._scratch is None:
                    self._scratch = bytearray(MAX_COALESCE_BYTES)
                scratchView = memoryview(self._scratch)
                scratchView[:firstSize] = firstData
                pos = firstSize
                endOffset = startOffset + firstSize
                while index < count and items[index][0] == endOffset:
                    nextData = items[index][1]
                    nextSize = len(nextData)
                    if nextSize > MAX_COALESCE_BYTES - pos:
                        break
                    scratchView[pos : pos + nextSize] = nextData
                    pos += nextSize
                    endOffset += nextSize
                    index += 1
                self._writeAll(startOffset, scratchView[:pos])

    try:
        from app.platform._sysio import FileHandle
    except ImportError as e:
        logger.warning("未加载 _sysio 扩展，回退纯 Python 实现: {}", e)
        FileHandle = PythonFileHandle

else:
    if platform.startswith("linux") or platform == "android":
        import ctypes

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

        def truncateFd(fd: int, size: int) -> None:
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
        truncateFd = os.ftruncate

    try:
        IOV_MAX = min(os.sysconf("SC_IOV_MAX"), 1024)
    except (AttributeError, ValueError, OSError):
        IOV_MAX = 1024
    if IOV_MAX <= 0:
        IOV_MAX = 1024

    def writeAll(fd: int, views: list[Buffer], offset: int) -> None:
        index = 0
        while index < len(views):
            written = os.pwritev(fd, views if index == 0 else views[index:], offset)
            if written == 0:
                raise OSError(errno.EIO, "pwritev 返回 0 字节")
            offset += written
            while index < len(views) and written >= len(views[index]):
                written -= len(views[index])
                index += 1
            if written:
                views[index] = memoryview(views[index])[written:]

    class FileHandle:

        def __init__(self, path: str | os.PathLike[str]) -> None:
            self._fd = -1
            self._fd = os.open(os.fspath(path), os.O_RDWR | os.O_CREAT, 0o666)

        def __del__(self) -> None:
            self.close()

        def __enter__(self) -> FileHandle:
            if self._fd < 0:
                raise ValueError("I/O operation on closed file")
            return self

        def __exit__(self, excType, exc, tb) -> None:
            self.close()

        def close(self) -> None:
            if self._fd >= 0:
                fd = self._fd
                self._fd = -1
                os.close(fd)

        def truncate(self, size: int) -> None:
            if self._fd < 0:
                raise ValueError("I/O operation on closed file")
            size = asIndex(size)
            if size < 0 or size > MAX_FILE_OFFSET:
                raise OverflowError("size out of 64-bit signed range")
            truncateFd(self._fd, size)

        def writeBatch(self, batch: list[tuple[int, Buffer]]) -> None:
            if self._fd < 0:
                raise ValueError("I/O operation on closed file")
            items = prepareBatch(batch)
            if not items:
                return
            items = sortIfNoOverlap(items)

            index = 0
            count = len(items)
            while index < count:
                startOffset, firstView = items[index]
                views = [firstView]
                endOffset = startOffset + len(firstView)
                index += 1
                while index < count and len(views) < IOV_MAX and items[index][0] == endOffset:
                    view = items[index][1]
                    views.append(view)
                    endOffset += len(view)
                    index += 1
                writeAll(self._fd, views, startOffset)
