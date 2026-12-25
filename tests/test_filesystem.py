from __future__ import annotations

import sys
from pathlib import Path

import pytest

from app.platform.filesystem import deletePath, isExisting, isFolder, toSafeFilename


def test_probe_unreadable_path_as_missing(tmp_path: Path):
    file = tmp_path / "file"
    file.write_text("x")
    for path in (file / "child", tmp_path / "a\0b"):
        assert isExisting(path) is False
        assert isFolder(path) is False


def createFolder(path: Path) -> Path:
    target = Path(f"\\\\?\\{path}") if sys.platform == "win32" else path
    target.mkdir(parents=True)
    return target


def test_delete_deep_folder_removes_tree(tmp_path: Path):
    root = tmp_path / ("a" * 120)
    deep = createFolder(root / ("b" * 100) / ("c" * 100))
    (deep / "seg.ts").write_bytes(b"data")

    deletePath(root)
    assert not root.exists()


def test_delete_trailing_space_folder_removes_tree(tmp_path: Path):
    root = tmp_path / "part"
    spaced = createFolder(root / "tmp" / "name ")
    (spaced / "chunk.ts").write_bytes(b"data")

    deletePath(root)
    assert not root.exists()


@pytest.mark.parametrize(("raw", "ext"), [
    ("测试标题" * 30 + ".mp4", ".mp4"),
    ("🎉" * 60 + ".mkv", ".mkv"),
    ("测试归档" * 30 + ".tar.gz", ".tar.gz"),
])
def test_to_safe_filename_creates_long_file(tmp_path: Path, raw: str, ext: str):
    name = toSafeFilename(raw)
    file = tmp_path / name
    side = tmp_path / f"{name}.ghd"
    file.write_bytes(b"")
    side.write_bytes(b"")

    assert name.endswith(ext)
    assert len(side.name.encode("utf-8")) <= 255
    assert file.is_file() and side.is_file()
