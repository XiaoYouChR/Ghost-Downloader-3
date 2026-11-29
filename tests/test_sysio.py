from __future__ import annotations

import errno
import os
import sys
from array import array
from pathlib import Path

import pytest

from app.platform import sysio

if sys.platform == "win32":
    HANDLE_CLASSES = [pytest.param(sysio.PythonFileHandle, id="python")]
    try:
        from app.platform import _sysio

        HANDLE_CLASSES.append(pytest.param(_sysio.FileHandle, id="c"))
    except ImportError:
        pass
else:
    HANDLE_CLASSES = [pytest.param(sysio.FileHandle, id="posix")]


@pytest.fixture(params=HANDLE_CLASSES)
def handleClass(request):
    return request.param


def test_write_batch_persists_readonly_memoryview_slices(tmp_path: Path, handleClass):
    path = tmp_path / "vec.bin"
    raw = memoryview(b"00ghost-downloader99").toreadonly()
    with handleClass(path) as handle:
        handle.writeBatch([])
        handle.writeBatch([
            (10, raw[2:8]),
            (16, raw[8:18]),
            (26, bytearray(b"!")),
            (27, b""),
        ])

    assert path.read_bytes() == bytes(10) + b"ghost-downloader!"


def test_write_batch_coalesces_out_of_order_chunks_without_overlap(tmp_path: Path, handleClass):
    path = tmp_path / "out_of_order.bin"
    with handleClass(path) as handle:
        handle.truncate(32)
        handle.writeBatch([
            (16, b"CCCC"),
            (0, b"AAAA"),
            (20, b"DDDD"),
            (4, b"BBBB"),
        ])

    raw = path.read_bytes()
    assert raw[0:8] == b"AAAABBBB"
    assert raw[16:24] == b"CCCCDDDD"


def test_write_batch_sorts_more_than_stack_capacity_chunks(tmp_path: Path, handleClass):
    path = tmp_path / "many.bin"
    count = 80  # 超过 C 侧 32 块插入排序阈值与 64 块栈数组上限
    chunkSize = 16
    batch = [((count - 1 - i) * chunkSize, f"{count - 1 - i:016d}".encode()) for i in range(count)]
    with handleClass(path) as handle:
        handle.writeBatch(batch)

    expected = b"".join(f"{i:016d}".encode() for i in range(count))
    assert path.read_bytes() == expected


def test_write_batch_preserves_order_when_chunks_overlap(tmp_path: Path, handleClass):
    path = tmp_path / "overlap.bin"
    with handleClass(path) as handle:
        handle.writeBatch([
            (5, b"12345"),
            (0, b"ABCDE12"),
            (10, b"OLD"),
            (10, b"NEW"),
        ])

    assert path.read_bytes() == b"ABCDE12345NEW"


def test_write_batch_handles_payload_larger_than_coalesce_limit(tmp_path: Path, handleClass):
    path = tmp_path / "large.bin"
    chunk = bytes(range(256)) * 256  # 64 KiB
    batch = [(i * len(chunk), chunk) for i in range(32)]  # 2 MiB > 1 MiB coalesce cap
    singleLarge = bytes(range(256)) * 4096 + b"TAIL"  # > 1 MiB single chunk
    with handleClass(path) as handle:
        handle.writeBatch(batch)
        handle.writeBatch([(len(chunk) * 32, singleLarge)])

    assert path.read_bytes() == chunk * 32 + singleLarge


def test_write_batch_persists_multibyte_array_as_raw_bytes(tmp_path: Path, handleClass):
    import ctypes

    path = tmp_path / "array.bin"
    values = array("I", [0x11223344, 0x55667788])
    signedBytes = array("b", [65, 66, 67])
    empty2d = ((ctypes.c_uint8 * 3) * 0)()
    raw = values.tobytes()
    with handleClass(path) as handle:
        handle.writeBatch([
            (0, values),
            (len(raw), signedBytes),
            (len(raw) + 3, b"END"),
            (0, empty2d),
        ])

    assert path.read_bytes() == raw + b"ABCEND"


def test_write_batch_rejects_negative_and_overflow_offsets(tmp_path: Path, handleClass):
    path = tmp_path / "bad_offset.bin"
    maxOffset = (1 << 63) - 1
    with handleClass(path) as handle:
        with pytest.raises(OverflowError):
            handle.writeBatch([(-1, b"x")])
        with pytest.raises(OverflowError):
            handle.writeBatch([(-1, b"")])
        with pytest.raises(OverflowError):
            handle.writeBatch([(maxOffset + 1, b"x")])
        with pytest.raises(OverflowError):
            handle.writeBatch([(maxOffset - 2, b"1234")])
        with pytest.raises(OverflowError):
            handle.truncate(-1)
        with pytest.raises(OverflowError):
            handle.truncate(maxOffset + 1)

    assert path.read_bytes() == b""


def test_open_existing_file_preserves_prior_content(tmp_path: Path, handleClass):
    path = tmp_path / "resume.bin"
    path.write_bytes(b"hello world")
    with handleClass(path) as handle:
        handle.writeBatch([(6, b"GHOST")])

    assert path.read_bytes() == b"hello GHOST"


def test_truncate_shorter_keeps_only_head(tmp_path: Path, handleClass):
    path = tmp_path / "trunc.bin"
    with handleClass(path) as handle:
        handle.truncate(1024)
        handle.writeBatch([(0, b"ghost-downloader")])
        handle.truncate(5)

    assert path.read_bytes() == b"ghost"


def test_truncate_longer_keeps_head_and_zero_pads_tail(tmp_path: Path, handleClass):
    path = tmp_path / "grow.bin"
    with handleClass(path) as handle:
        handle.writeBatch([(0, b"ghost")])
        handle.truncate(128 * 1024)

    data = path.read_bytes()
    assert len(data) == 128 * 1024
    assert data[:5] == b"ghost"
    assert data[5:] == bytes(128 * 1024 - 5)


def test_write_batch_after_close_raises_value_error(tmp_path: Path, handleClass):
    path = tmp_path / "closed.bin"
    handle = handleClass(path)
    handle.close()
    handle.close()

    with pytest.raises(ValueError):
        handle.writeBatch([(0, b"x")])
    with pytest.raises(ValueError):
        handle.truncate(0)


def test_open_readonly_file_raises_oserror_with_eacces(tmp_path: Path, handleClass):
    if getattr(os, "geteuid", lambda: -1)() == 0:
        pytest.skip("root 用户忽略只读权限位")
    path = tmp_path / "readonly.bin"
    path.write_bytes(b"locked")
    path.chmod(0o444)
    try:
        with pytest.raises(OSError) as info:
            handleClass(path)
    finally:
        path.chmod(0o666)

    assert info.value.errno == errno.EACCES
    if sys.platform == "win32":
        assert info.value.winerror == 5


def test_write_batch_supports_unicode_path(tmp_path: Path, handleClass):
    path = tmp_path / "中文路径_测试.bin"
    with handleClass(path) as handle:
        handle.writeBatch([(0, b"ok")])

    assert path.read_bytes() == b"ok"
