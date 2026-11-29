import errno
import os
import sys

import pytest

from app.platform.sysio import ftruncate, pwrite, pwritev

O_BINARY = getattr(os, "O_BINARY", 0)


def test_pwritev_writes_readonly_memoryview_slices_at_offset(tmp_path):
    path = tmp_path / "vec.bin"
    fd = os.open(path, os.O_RDWR | os.O_CREAT | O_BINARY)
    raw = memoryview(b"00ghost-downloader99").toreadonly()
    try:
        assert pwritev(fd, [raw[2:8], raw[8:18]], 10) == 16
    finally:
        os.close(fd)

    assert path.read_bytes() == bytes(10) + b"ghost-downloader"


def test_pwrite_readonly_memoryview_persists_at_offset(tmp_path):
    path = tmp_path / "out.bin"
    fd = os.open(path, os.O_RDWR | os.O_CREAT | O_BINARY)
    data = memoryview(b"ghost-downloader").toreadonly()
    try:
        ftruncate(fd, 123 + len(data))
        assert pwrite(fd, data, 123) == len(data)
    finally:
        os.close(fd)

    assert path.read_bytes() == bytes(123) + b"ghost-downloader"


def test_ftruncate_shorter_keeps_only_head(tmp_path):
    path = tmp_path / "out.bin"
    fd = os.open(path, os.O_RDWR | os.O_CREAT | O_BINARY)
    try:
        ftruncate(fd, 1024)
        pwrite(fd, b"ghost-downloader", 0)
        ftruncate(fd, 5)
    finally:
        os.close(fd)

    assert path.read_bytes() == b"ghost"


def test_ftruncate_longer_keeps_head_and_zero_pads_tail(tmp_path):
    path = tmp_path / "grow.bin"
    fd = os.open(path, os.O_RDWR | os.O_CREAT | O_BINARY)
    try:
        pwrite(fd, b"ghost", 0)
        ftruncate(fd, 128 * 1024)
    finally:
        os.close(fd)

    data = path.read_bytes()
    assert len(data) == 128 * 1024
    assert data[:5] == b"ghost"
    assert data[5:] == bytes(128 * 1024 - 5)


def test_pwrite_to_readonly_file_fails_like_os(tmp_path):
    path = tmp_path / "out.bin"
    path.write_bytes(b"")
    fd = os.open(path, os.O_RDONLY | O_BINARY)
    try:
        with pytest.raises(OSError) as info:
            pwrite(fd, b"x", 0)
    finally:
        os.close(fd)

    if sys.platform == "win32":
        assert info.value.winerror == 5
        assert info.value.errno == errno.EACCES
    else:
        assert info.value.errno == errno.EBADF
