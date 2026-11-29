import asyncio
import errno
import threading

import pytest

from app.platform import file_writer
from app.platform.file_writer import FileWriter


async def test_write_small_file_persists_exact_bytes(tmp_path):
    path = tmp_path / "small.bin"
    view = memoryview(b"xxhello-worldyy")
    async with FileWriter(path) as writer:
        await writer.write(0, view[2:7])
        await writer.write(5, view[7:13])

    assert path.read_bytes() == b"hello-world"


async def test_write_out_of_order_chunks_persists_at_offsets(tmp_path):
    path = tmp_path / "sparse.bin"
    async with FileWriter(path, flushThreshold=16) as writer:
        await writer.truncate(24)
        await writer.write(16, b"CCCCCCCC")
        await writer.write(0, b"AAAAAAAA")
        await writer.write(8, b"BBBBBBBB")

    assert path.read_bytes() == b"AAAAAAAABBBBBBBBCCCCCCCC"


async def test_flush_makes_prior_writes_visible_before_close(tmp_path):
    path = tmp_path / "flush.bin"
    payload = b"0123456789abcdef" * 64
    async with FileWriter(path, flushThreshold=1024 * 1024) as writer:
        await writer.write(0, payload)
        await writer.flush()
        assert path.read_bytes() == payload


async def test_truncate_orders_strictly_with_writes(tmp_path):
    path = tmp_path / "truncate.bin"
    async with FileWriter(path, flushThreshold=4) as writer:
        await writer.write(0, b"abcdefghij")
        await writer.truncate(4)
        await writer.write(4, b"XYZ")

    assert path.read_bytes() == b"abcdXYZ"


async def test_write_applies_backpressure_and_preserves_all_chunks(tmp_path):
    path = tmp_path / "backpressure.bin"
    chunk = b"x" * 256
    count = 64
    async with FileWriter(path, maxBufferedBytes=512, flushThreshold=256) as writer:
        await asyncio.gather(*(writer.write(i * len(chunk), chunk) for i in range(count)))

    assert path.read_bytes() == chunk * count


async def test_write_retries_short_writes_without_data_loss(tmp_path, monkeypatch):
    realPwritev = file_writer.pwritev

    def shortPwritev(fd, buffers, offset):
        first = memoryview(buffers[0])
        return realPwritev(fd, [first[:5]], offset)

    monkeypatch.setattr(file_writer, "pwritev", shortPwritev)
    path = tmp_path / "short.bin"
    parts = [b"0123456789", b"abcdefghij", b"ABCDEFGHIJ"]
    async with FileWriter(path, flushThreshold=8) as writer:
        offset = 0
        for part in parts:
            await writer.write(offset, part)
            offset += len(part)

    assert path.read_bytes() == b"".join(parts)


async def test_write_failure_propagates_oserror_to_caller(tmp_path, monkeypatch):
    def failPwritev(fd, buffers, offset):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(file_writer, "pwritev", failPwritev)
    path = tmp_path / "enospc.bin"
    with pytest.raises(OSError) as info:
        async with FileWriter(path, maxBufferedBytes=64, flushThreshold=16) as writer:
            await writer.write(0, b"a" * 32)
            await writer.flush()

    assert info.value.errno == errno.ENOSPC


async def test_truncate_failure_propagates_oserror_and_keeps_writer_usable(tmp_path, monkeypatch):
    def failFtruncate(fd, size):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(file_writer, "ftruncate", failFtruncate)
    path = tmp_path / "truncate_fail.bin"
    async with FileWriter(path, flushThreshold=8) as writer:
        await writer.write(0, b"0123456789")
        with pytest.raises(OSError) as info:
            await writer.truncate(1024)
        assert info.value.errno == errno.ENOSPC
        await writer.write(10, b"OK")

    assert path.read_bytes() == b"0123456789OK"


async def test_cancel_during_backpressure_keeps_writer_intact(tmp_path, monkeypatch):
    gate = threading.Event()
    realPwritev = file_writer.pwritev

    def blockingPwritev(fd, buffers, offset):
        gate.wait(timeout=5)
        return realPwritev(fd, buffers, offset)

    monkeypatch.setattr(file_writer, "pwritev", blockingPwritev)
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


async def test_write_non_contiguous_memoryview_persists_exact_bytes(tmp_path):
    path = tmp_path / "strided.bin"
    async with FileWriter(path, flushThreshold=4) as writer:
        await writer.write(0, memoryview(b"a0b1c2d3")[::2])

    assert path.read_bytes() == b"abcd"


async def test_flush_waits_for_concurrently_drained_batch(tmp_path, monkeypatch):
    gate1 = threading.Event()
    gate2 = threading.Event()
    entered2 = threading.Event()
    calls = 0
    realPwritev = file_writer.pwritev

    def gatedPwritev(fd, buffers, offset):
        nonlocal calls
        calls += 1
        if calls == 1:
            gate1.wait(timeout=5)
        elif calls == 2:
            entered2.set()
            gate2.wait(timeout=5)
        return realPwritev(fd, buffers, offset)

    monkeypatch.setattr(file_writer, "pwritev", gatedPwritev)
    path = tmp_path / "flush_race.bin"
    async with FileWriter(path, flushThreshold=8) as writer:
        await writer.write(0, b"AAAAAAAA")
        await writer.write(8, b"BBBB")
        flushTask = asyncio.create_task(writer.flush())
        await asyncio.sleep(0.01)
        gate1.set()
        await writer.write(12, b"CCCC")
        await asyncio.to_thread(entered2.wait, 5)
        assert not flushTask.done()
        gate2.set()
        await flushTask
        assert path.read_bytes() == b"AAAAAAAABBBBCCCC"


async def test_cancel_during_exit_drains_and_reraises_cancelled(tmp_path, monkeypatch):
    gate = threading.Event()
    entered = threading.Event()
    realPwritev = file_writer.pwritev

    def blockingPwritev(fd, buffers, offset):
        entered.set()
        gate.wait(timeout=5)
        return realPwritev(fd, buffers, offset)

    monkeypatch.setattr(file_writer, "pwritev", blockingPwritev)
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


async def test_cancel_during_truncate_waits_before_closing_fd(tmp_path, monkeypatch):
    gate = threading.Event()
    entered = threading.Event()
    errors: list[BaseException] = []
    realFtruncate = file_writer.ftruncate

    def blockingFtruncate(fd, size):
        entered.set()
        gate.wait(timeout=5)
        try:
            realFtruncate(fd, size)
        except BaseException as exc:
            errors.append(exc)
            raise

    monkeypatch.setattr(file_writer, "ftruncate", blockingFtruncate)
    path = tmp_path / "truncate_cancel.bin"

    async def runWriter():
        async with FileWriter(path) as writer:
            await writer.truncate(64)

    task = asyncio.create_task(runWriter())
    await asyncio.to_thread(entered.wait, 5)
    task.cancel()
    await asyncio.sleep(0.01)
    gate.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert not errors
    assert path.stat().st_size == 64


async def test_write_multibyte_array_buffer_persists_exact_bytes(tmp_path):
    from array import array

    path = tmp_path / "array.bin"
    values = array("I", [0x11223344, 0x55667788])
    async with FileWriter(path, flushThreshold=4) as writer:
        await writer.write(0, values)
        await writer.write(len(values.tobytes()), b"END")

    assert path.read_bytes() == values.tobytes() + b"END"


async def test_write_backpressure_wakes_after_concurrent_truncate(tmp_path, monkeypatch):
    gate = threading.Event()
    entered = threading.Event()
    realFtruncate = file_writer.ftruncate

    def blockingFtruncate(fd, size):
        entered.set()
        gate.wait(timeout=5)
        realFtruncate(fd, size)

    monkeypatch.setattr(file_writer, "ftruncate", blockingFtruncate)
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


async def test_write_interleaved_offsets_coalesces_contiguous_ranges(tmp_path, monkeypatch):
    calls = 0
    realPwritev = file_writer.pwritev

    def countingPwritev(fd, buffers, offset):
        nonlocal calls
        calls += 1
        return realPwritev(fd, buffers, offset)

    monkeypatch.setattr(file_writer, "pwritev", countingPwritev)
    path = tmp_path / "interleaved.bin"
    async with FileWriter(path, flushThreshold=1024 * 1024) as writer:
        await writer.truncate(112)
        for i in range(4):
            await writer.write(i * 4, f"A{i:03d}".encode())
            await writer.write(32 + i * 4, f"B{i:03d}".encode())
            await writer.write(64 + i * 4, f"C{i:03d}".encode())
            await writer.write(96 + i * 4, f"D{i:03d}".encode())

    raw = path.read_bytes()
    assert raw[0:16] == b"A000A001A002A003"
    assert raw[32:48] == b"B000B001B002B003"
    assert raw[64:80] == b"C000C001C002C003"
    assert raw[96:112] == b"D000D001D002D003"
    assert calls == 4


async def test_write_overlapping_offsets_preserves_call_order(tmp_path):
    path = tmp_path / "overlap.bin"
    async with FileWriter(path, flushThreshold=1024 * 1024) as writer:
        await writer.write(5, b"12345")
        await writer.write(0, b"ABCDE12")
        await writer.write(10, b"OLD")
        await writer.write(10, b"NEW")
        await writer.write(13, b"0123456789")
        await writer.write(15, b"XX")

    assert path.read_bytes() == b"ABCDE12345NEW01XX456789"


async def test_write_large_contiguous_batch_persists_exact_bytes(tmp_path):
    path = tmp_path / "large_batch.bin"
    chunk = bytes(range(256)) * 256  # 64 KiB
    count = 32  # 2 MiB > Windows 1 MiB coalesce limit
    async with FileWriter(path, maxBufferedBytes=4 * 1024 * 1024, flushThreshold=4 * 1024 * 1024) as writer:
        for i in range(count):
            await writer.write(i * len(chunk), chunk)

    assert path.read_bytes() == chunk * count
