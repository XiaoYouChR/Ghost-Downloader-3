from __future__ import annotations

import asyncio
import errno
import threading
from array import array
from pathlib import Path

import pytest

from app.platform import file_writer
from app.platform.file_writer import FileWriter
from app.platform.sysio import FileHandle


def buildWrappedHandle(*, onWriteBatch=None, onTruncate=None):
    class WrappedHandle:

        def __init__(self, path: str) -> None:
            self._inner = FileHandle(path)

        def writeBatch(self, batch) -> None:
            if onWriteBatch is not None:
                onWriteBatch(self._inner, batch)
                return
            self._inner.writeBatch(batch)

        def truncate(self, size: int) -> None:
            if onTruncate is not None:
                onTruncate(self._inner, size)
                return
            self._inner.truncate(size)

        def close(self) -> None:
            self._inner.close()

    return WrappedHandle


async def test_write_buffers_persists_exact_bytes(tmp_path: Path):
    path = tmp_path / "small.bin"
    view = memoryview(b"xxhello-worldyy")
    values = array("I", [0x11223344, 0x55667788])
    async with FileWriter(path) as writer:
        await writer.write(0, view[2:7])
        await writer.write(5, view[7:13])
        await writer.write(11, memoryview(b"a0b1c2d3")[::2])
        await writer.write(15, values)

    assert path.read_bytes() == b"hello-worldabcd" + values.tobytes()


async def test_write_out_of_order_chunks_persists_at_offsets(tmp_path: Path):
    path = tmp_path / "sparse.bin"
    async with FileWriter(path, flushThreshold=16) as writer:
        await writer.truncate(24)
        await writer.write(16, b"CCCCCCCC")
        await writer.write(0, b"AAAAAAAA")
        await writer.write(8, b"BBBBBBBB")

    assert path.read_bytes() == b"AAAAAAAABBBBBBBBCCCCCCCC"


async def test_write_overlapping_offsets_preserves_call_order(tmp_path: Path):
    path = tmp_path / "overlap.bin"
    async with FileWriter(path, flushThreshold=1024 * 1024) as writer:
        await writer.write(5, b"12345")
        await writer.write(0, b"ABCDE12")
        await writer.write(10, b"OLD")
        await writer.write(10, b"NEW")
        await writer.write(13, b"0123456789")
        await writer.write(15, b"XX")

    assert path.read_bytes() == b"ABCDE12345NEW01XX456789"


async def test_flush_makes_prior_writes_visible_before_close(tmp_path: Path):
    path = tmp_path / "flush.bin"
    payload = b"0123456789abcdef" * 64
    async with FileWriter(path, flushThreshold=1024 * 1024) as writer:
        await writer.write(0, payload)
        await writer.flush()
        assert path.read_bytes() == payload


async def test_truncate_orders_strictly_with_writes(tmp_path: Path):
    path = tmp_path / "truncate.bin"
    async with FileWriter(path, flushThreshold=4) as writer:
        await writer.write(0, b"abcdefghij")
        await writer.truncate(4)
        await writer.write(4, b"XYZ")

    assert path.read_bytes() == b"abcdXYZ"


async def test_write_applies_backpressure_and_preserves_all_chunks(tmp_path: Path):
    path = tmp_path / "backpressure.bin"
    chunk = b"x" * 256
    count = 64
    async with FileWriter(path, maxBufferedBytes=512, flushThreshold=256) as writer:
        await asyncio.gather(*(writer.write(i * len(chunk), chunk) for i in range(count)))

    assert path.read_bytes() == chunk * count


async def test_flush_propagates_write_error(tmp_path: Path, monkeypatch):
    def failWrite(_inner, _batch):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onWriteBatch=failWrite))
    with pytest.raises(OSError) as err:
        async with FileWriter(tmp_path / "enospc_flush.bin", maxBufferedBytes=64, flushThreshold=16) as writer:
            await writer.write(0, b"a" * 32)
            await writer.flush()

    assert err.value.errno == errno.ENOSPC


async def test_close_propagates_background_write_error(tmp_path: Path, monkeypatch):
    failed = threading.Event()

    def failWrite(_inner, _batch):
        failed.set()
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onWriteBatch=failWrite))
    with pytest.raises(OSError) as err:
        async with FileWriter(tmp_path / "enospc_exit.bin", maxBufferedBytes=64, flushThreshold=16) as writer:
            await writer.write(0, b"a" * 16)
            await asyncio.to_thread(failed.wait, 5)
            await asyncio.sleep(0)

    assert err.value.errno == errno.ENOSPC


async def test_truncate_propagates_error_and_keeps_writer_usable(tmp_path: Path, monkeypatch):
    def failTruncate(_inner, _size):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onTruncate=failTruncate))
    path = tmp_path / "truncate_fail.bin"
    async with FileWriter(path, flushThreshold=8) as writer:
        await writer.write(0, b"0123456789")
        with pytest.raises(OSError) as info:
            await writer.truncate(1024)
        assert info.value.errno == errno.ENOSPC
        await writer.write(10, b"OK")

    assert path.read_bytes() == b"0123456789OK"


async def test_truncate_fails_after_prior_write_error(tmp_path: Path, monkeypatch):
    gate = threading.Event()
    calls = 0
    truncated = False

    def writeBatch(inner, batch):
        nonlocal calls
        calls += 1
        if calls == 1:
            gate.wait(timeout=5)
            inner.writeBatch(batch)
            return
        raise OSError(errno.ENOSPC, "No space left on device")

    def onTruncate(inner, size):
        nonlocal truncated
        truncated = True
        inner.truncate(size)

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onWriteBatch=writeBatch, onTruncate=onTruncate))
    path = tmp_path / "truncate_after_fail.bin"
    with pytest.raises(OSError) as err:
        async with FileWriter(path, flushThreshold=8) as writer:
            await writer.write(0, b"01234567")
            truncTask = asyncio.create_task(writer.truncate(2))
            await asyncio.sleep(0.01)
            await writer.write(8, b"XXXX")
            gate.set()
            await truncTask

    assert err.value.errno == errno.ENOSPC
    assert not truncated
    assert path.read_bytes() == b"01234567"


async def test_cancel_during_backpressure_keeps_writer_intact(tmp_path: Path, monkeypatch):
    gate = threading.Event()

    def blockingWrite(inner, batch):
        gate.wait(timeout=5)
        inner.writeBatch(batch)

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onWriteBatch=blockingWrite))
    path = tmp_path / "cancel.bin"
    async with FileWriter(path, maxBufferedBytes=16, flushThreshold=8) as writer:
        await writer.write(0, b"01234567")
        await writer.write(8, b"89abcdef")
        blocked = asyncio.create_task(writer.write(16, b"SHOULD_NOT_WRITE"))
        await asyncio.sleep(0.02)
        blocked.cancel()
        with pytest.raises(asyncio.CancelledError):
            await blocked
        gate.set()
        await writer.write(16, b"TAIL")

    assert path.read_bytes() == b"0123456789abcdefTAIL"


async def test_flush_waits_for_prior_batches_before_returning(tmp_path: Path, monkeypatch):
    gate1, gate2, entered2 = threading.Event(), threading.Event(), threading.Event()
    calls = 0

    def gatedWrite(inner, batch):
        nonlocal calls
        calls += 1
        if calls == 1:
            gate1.wait(timeout=5)
        elif calls == 2:
            entered2.set()
            gate2.wait(timeout=5)
        inner.writeBatch(batch)

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onWriteBatch=gatedWrite))
    path = tmp_path / "flush_race.bin"
    async with FileWriter(path, flushThreshold=8) as writer:
        await writer.write(0, b"AAAAAAAA")
        await writer.write(8, b"BBBB")
        flushTask = asyncio.create_task(writer.flush())
        await asyncio.sleep(0.01)
        gate1.set()
        await asyncio.to_thread(entered2.wait, 5)
        assert not flushTask.done()
        gate2.set()
        await flushTask
        assert path.read_bytes() == b"AAAAAAAABBBB"


async def test_cancel_during_close_drains_writes(tmp_path: Path, monkeypatch):
    gate, entered = threading.Event(), threading.Event()

    def blockingWrite(inner, batch):
        entered.set()
        gate.wait(timeout=5)
        inner.writeBatch(batch)

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onWriteBatch=blockingWrite))
    path = tmp_path / "exit_cancel.bin"

    async def runWriter():
        async with FileWriter(path, flushThreshold=1024) as writer:
            await writer.write(0, b"important")

    task = asyncio.create_task(runWriter())
    await asyncio.to_thread(entered.wait, 5)
    task.cancel()
    await asyncio.sleep(0.01)
    gate.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert path.read_bytes() == b"important"


async def test_cancel_during_truncate_waits_before_close(tmp_path: Path, monkeypatch):
    gate, entered = threading.Event(), threading.Event()
    errors: list[BaseException] = []

    def blockingTruncate(inner, size):
        entered.set()
        gate.wait(timeout=5)
        try:
            inner.truncate(size)
        except BaseException as exc:
            errors.append(exc)
            raise

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onTruncate=blockingTruncate))
    path = tmp_path / "truncate_cancel.bin"

    async def runTruncate():
        async with FileWriter(path) as writer:
            await writer.truncate(64)

    task = asyncio.create_task(runTruncate())
    await asyncio.to_thread(entered.wait, 5)
    task.cancel()
    await asyncio.sleep(0.01)
    gate.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert not errors
    assert path.stat().st_size == 64


async def test_write_backpressure_wakes_after_concurrent_truncate(tmp_path: Path, monkeypatch):
    gate, entered = threading.Event(), threading.Event()

    def blockingTruncate(inner, size):
        entered.set()
        gate.wait(timeout=5)
        inner.truncate(size)

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onTruncate=blockingTruncate))
    path = tmp_path / "truncate_bp.bin"
    async with FileWriter(path, maxBufferedBytes=8, flushThreshold=8) as writer:
        truncTask = asyncio.create_task(writer.truncate(16))
        await asyncio.to_thread(entered.wait, 5)
        await writer.write(0, b"12345678")
        blockedWrite = asyncio.create_task(writer.write(8, b"ABCDEFGH"))
        await asyncio.sleep(0.01)
        gate.set()
        await truncTask
        await blockedWrite

    assert path.read_bytes() == b"12345678ABCDEFGH"


async def test_flush_ignores_concurrent_truncate_failure(tmp_path: Path, monkeypatch):
    gate, entered = threading.Event(), threading.Event()

    def failingTruncate(_inner, _size):
        entered.set()
        gate.wait(timeout=5)
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(file_writer, "FileHandle", buildWrappedHandle(onTruncate=failingTruncate))
    path = tmp_path / "flush_truncate_fail.bin"
    async with FileWriter(path, flushThreshold=8) as writer:
        await writer.write(0, b"01234567")
        truncTask = asyncio.create_task(writer.truncate(1024))
        await asyncio.to_thread(entered.wait, 5)
        flushTask = asyncio.create_task(writer.flush())
        await asyncio.sleep(0.01)
        gate.set()
        with pytest.raises(OSError) as info:
            await truncTask
        assert info.value.errno == errno.ENOSPC
        await flushTask

    assert path.read_bytes() == b"01234567"
