from __future__ import annotations

import asyncio
import errno
import os
from collections.abc import Buffer
from operator import itemgetter

from app.platform.sysio import ftruncate, pwritev

O_BINARY = getattr(os, "O_BINARY", 0)
DEFAULT_MAX_BUFFERED_BYTES = 16 * 1024 * 1024
DEFAULT_FLUSH_THRESHOLD = 512 * 1024

try:
    sysIovMax = os.sysconf("SC_IOV_MAX") if hasattr(os, "sysconf") else 1024
except (ValueError, OSError):
    sysIovMax = 1024
IOV_MAX = min(sysIovMax, 1024) if sysIovMax > 0 else 1024


def writeAll(fd: int, views: list[Buffer], offset: int) -> None:
    index = 0
    while index < len(views):
        written = pwritev(fd, views if index == 0 else views[index:], offset)
        if written == 0:
            raise OSError(errno.EIO, "pwritev 返回 0 字节")
        offset += written
        while index < len(views) and written >= len(views[index]):
            written -= len(views[index])
            index += 1
        if written:
            views[index] = memoryview(views[index])[written:]


def hasOverlap(ordered: list[tuple[int, Buffer]]) -> bool:
    prevEnd = -1
    for offset, view in ordered:
        if offset < prevEnd:
            return True
        prevEnd = offset + len(view)
    return False


def writeBatch(fd: int, batch: list[tuple[int, Buffer]]) -> None:
    if len(batch) > 1:
        ordered = sorted(batch, key=itemgetter(0))
        if not hasOverlap(ordered):
            batch = ordered
    index = 0
    count = len(batch)
    while index < count:
        startOffset, firstView = batch[index]
        views = [firstView]
        endOffset = startOffset + len(firstView)
        index += 1
        while index < count and len(views) < IOV_MAX and batch[index][0] == endOffset:
            view = batch[index][1]
            views.append(view)
            endOffset += len(view)
            index += 1
        writeAll(fd, views, startOffset)


async def waitUninterruptible(task: asyncio.Task[None]) -> bool:
    isCancelled = False
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            isCancelled = True
        except Exception:
            pass
    return isCancelled


class FileWriter:

    def __init__(
        self,
        path: str | os.PathLike[str],
        *,
        maxBufferedBytes: int = DEFAULT_MAX_BUFFERED_BYTES,
        flushThreshold: int = DEFAULT_FLUSH_THRESHOLD,
    ) -> None:
        self._path = os.fspath(path)
        self._maxBufferedBytes = maxBufferedBytes
        self._flushThreshold = min(max(flushThreshold, 1), maxBufferedBytes)
        self._queued: list[tuple[int, Buffer]] = []
        self._queuedBytes = 0
        self._totalBytes = 0
        self._drainTask: asyncio.Task[None] | None = None
        self._error: Exception | None = None

    async def __aenter__(self) -> FileWriter:
        self._drainEvent = asyncio.Event()
        self._fd = os.open(self._path, os.O_RDWR | os.O_CREAT | O_BINARY, 0o666)
        return self

    async def __aexit__(self, excType, exc, tb) -> None:
        isCancelled = False
        try:
            if self._drainTask is not None:
                isCancelled |= await waitUninterruptible(self._drainTask)
            if self._queued and self._error is None:
                self._startDrain(force=True)
                isCancelled |= await waitUninterruptible(self._drainTask)
        finally:
            self._queued.clear()
            self._queuedBytes = 0
            self._totalBytes = 0
            os.close(self._fd)
        if isCancelled and excType is None:
            raise asyncio.CancelledError
        if self._error is not None and excType is None:
            raise self._error

    async def write(self, offset: int, data: Buffer) -> None:
        if self._error is not None:
            raise self._error
        if not isinstance(data, (bytes, bytearray)):
            data = memoryview(data)
            if not data.c_contiguous:
                data = data.tobytes()
            elif data.ndim != 1 or data.itemsize != 1:
                data = data.cast("B")
        size = len(data)
        if size == 0:
            return

        while self._totalBytes > 0 and self._totalBytes >= self._maxBufferedBytes:
            self._startDrain()
            self._drainEvent.clear()
            await self._drainEvent.wait()
            if self._error is not None:
                raise self._error

        self._queued.append((offset, data))
        self._queuedBytes += size
        self._totalBytes += size
        if self._queuedBytes >= self._flushThreshold:
            self._startDrain()

    async def flush(self) -> None:
        if self._error is not None:
            raise self._error
        pending = self._queued
        if self._drainTask is not None:
            await asyncio.shield(self._drainTask)
            if self._error is not None:
                raise self._error
        if pending:
            if self._queued is pending:
                self._startDrain(force=True)
            if self._drainTask is not None:
                await asyncio.shield(self._drainTask)
                if self._error is not None:
                    raise self._error

    async def truncate(self, size: int) -> None:
        while self._drainTask is not None or self._queued:
            await self.flush()
        if self._error is not None:
            raise self._error
        task = asyncio.create_task(self._runTruncate(size))
        self._drainTask = task
        await asyncio.shield(task)

    def _startDrain(self, *, force: bool = False) -> None:
        if self._drainTask is None and self._queued and self._error is None:
            self._drainTask = asyncio.create_task(self._drain(force))

    async def _runTruncate(self, size: int) -> None:
        try:
            await asyncio.to_thread(ftruncate, self._fd, size)
        finally:
            self._drainTask = None
            self._drainEvent.set()

    async def _drain(self, force: bool) -> None:
        try:
            while self._queued and (
                force
                or self._queuedBytes >= self._flushThreshold
                or self._totalBytes >= self._maxBufferedBytes
            ):
                force = False
                batch = self._queued
                batchBytes = self._queuedBytes
                self._queued = []
                self._queuedBytes = 0

                await asyncio.to_thread(writeBatch, self._fd, batch)

                self._totalBytes -= batchBytes
                self._drainEvent.set()
        except Exception as error:
            self._error = error
            self._queued.clear()
            self._queuedBytes = 0
            self._totalBytes = 0
            self._drainEvent.set()
        finally:
            self._drainTask = None
