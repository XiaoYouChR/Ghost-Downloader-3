from __future__ import annotations

import asyncio
import os
from collections.abc import Buffer
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from functools import partial

from app.platform.sysio import FileHandle

DEFAULT_MAX_BUFFERED_BYTES = 16 * 1024 * 1024
DEFAULT_MAX_BATCH_BYTES = 4 * 1024 * 1024
DEFAULT_FLUSH_THRESHOLD = 512 * 1024


async def waitUninterruptible(task: asyncio.Future[None]) -> bool:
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
        maxBatchBytes: int = DEFAULT_MAX_BATCH_BYTES,
    ) -> None:
        self._path = os.fspath(path)
        self._maxBufferedBytes = maxBufferedBytes
        self._flushThreshold = min(max(flushThreshold, 1), maxBufferedBytes)
        self._maxBatchBytes = min(max(maxBatchBytes, self._flushThreshold), maxBufferedBytes)
        self._queued: list[tuple[int, Buffer]] = []
        self._queuedBytes = 0
        self._totalBytes = 0
        self._lastTask: asyncio.Future[None] | None = None
        self._error: BaseException | None = None

    async def __aenter__(self) -> FileWriter:
        self._loop = asyncio.get_running_loop()
        self._drainEvent = asyncio.Event()
        self._handle = FileHandle(self._path)
        self._executor = ThreadPoolExecutor(max_workers=1)
        return self

    async def __aexit__(self, excType, exc, tb) -> None:
        isCancelled = False
        try:
            self._submit(force=True)
            if self._lastTask is not None:
                isCancelled = await waitUninterruptible(self._lastTask)
        finally:
            self._queued.clear()
            self._queuedBytes = 0
            self._totalBytes = 0
            self._executor.shutdown(wait=True)
            self._handle.close()
        if isCancelled and excType is None:
            raise asyncio.CancelledError
        if self._error is not None and excType is None:
            raise self._error

    async def write(self, offset: int, data: Buffer) -> None:
        if self._error is not None:
            raise self._error
        if not isinstance(data, (bytes, bytearray)):
            view = memoryview(data)
            if view.nbytes == 0:
                return
            if not view.c_contiguous:
                data = view.tobytes()
            elif view.ndim != 1 or view.format != "B":
                data = view.cast("B")
            else:
                data = view
        size = len(data)
        if size == 0:
            return

        while self._totalBytes > 0 and self._totalBytes >= self._maxBufferedBytes:
            self._submit()
            self._drainEvent.clear()
            await self._drainEvent.wait()
            if self._error is not None:
                raise self._error

        self._queued.append((offset, data))
        self._queuedBytes += size
        self._totalBytes += size
        self._submit()

    async def flush(self) -> None:
        if self._error is not None:
            raise self._error
        self._submit(force=True)
        if self._lastTask is not None:
            with suppress(Exception):
                await asyncio.shield(self._lastTask)
        if self._error is not None:
            raise self._error

    async def truncate(self, size: int) -> None:
        await self.flush()
        self._submit(force=True)
        task = self._loop.run_in_executor(self._executor, self._runTruncate, size)
        self._lastTask = task
        task.add_done_callback(partial(self._onTaskDone, 0))
        await asyncio.shield(task)

    def _runTruncate(self, size: int) -> None:
        if self._error is not None:
            raise self._error
        self._handle.truncate(size)

    def _submit(self, *, force: bool = False) -> None:
        if not self._queued or self._error is not None:
            return
        limit = self._flushThreshold if self._lastTask is None else self._maxBatchBytes
        if not force and self._queuedBytes < limit:
            return
        batch = self._queued
        batchBytes = self._queuedBytes
        self._queued = []
        self._queuedBytes = 0
        task = self._loop.run_in_executor(self._executor, self._runWrite, batch)
        task.add_done_callback(partial(self._onTaskDone, batchBytes))
        self._lastTask = task

    def _runWrite(self, batch: list[tuple[int, Buffer]]) -> None:
        if self._error is not None:
            return
        try:
            self._handle.writeBatch(batch)
        except Exception as error:
            self._error = error
            raise

    def _onTaskDone(self, batchBytes: int, task: asyncio.Future[None]) -> None:
        self._totalBytes -= batchBytes
        if not task.cancelled():
            task.exception()
        if self._lastTask is task:
            self._lastTask = None
        self._drainEvent.set()
        self._submit()
