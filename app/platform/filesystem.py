from __future__ import annotations

import os
import re
import shutil
import sys
from os import PathLike
from pathlib import Path
from stat import S_ISDIR
from urllib.parse import urlparse
from urllib.request import url2pathname

INVALID_FILENAME_PATTERN = re.compile(r'[\x00-\x1f\x7f<>:"/\\|?*]+')
WINDOWS_RESERVED_FILENAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def isExisting(path: str | PathLike[str]) -> bool:
    try:
        Path(path).stat()
    except (OSError, ValueError):
        return False
    return True


def isFolder(path: str | PathLike[str]) -> bool:
    try:
        return S_ISDIR(Path(path).stat().st_mode)
    except (OSError, ValueError):
        return False


def truncateUtf8(text: str, maxBytes: int) -> str:
    encoded = text.encode("utf-8")
    if len(encoded) <= maxBytes:
        return text
    return encoded[:maxBytes].decode("utf-8", "ignore")


def toSafeFilename(name: str, fallback: str = "file", maxLength: int = 200) -> str:
    candidate = str(name or "")
    candidate = INVALID_FILENAME_PATTERN.sub("_", candidate).strip().rstrip(". ")

    if not candidate or candidate in {".", ".."}:
        return fallback

    root, _, _ = candidate.partition(".")
    if root.upper() in WINDOWS_RESERVED_FILENAMES:
        candidate = f"_{candidate}"

    if 0 < maxLength < len(candidate.encode("utf-8")):
        stem, dot, suffix = candidate.rpartition(".")
        suffixBytes = len((dot + suffix).encode("utf-8"))
        if stem and dot and suffixBytes < maxLength:
            kept = truncateUtf8(stem, maxLength - suffixBytes).rstrip(". ")
            candidate = f"{kept}{dot}{suffix}" if kept else truncateUtf8(candidate, maxLength).rstrip(". ")
        else:
            candidate = truncateUtf8(candidate, maxLength).rstrip(". ")
        if not candidate or candidate in {".", ".."}:
            return fallback

    return candidate


def splitStemExt(name: str) -> tuple[str, str]:
    m = re.search(r'\.[A-Za-z0-9]{1,4}\.(?:bz2?|gz|lzma|lzo|xz|z|zst)$', name, re.IGNORECASE)
    if m:
        return name[: m.start()], name[m.start():]
    dot = name.rfind(".")
    if dot <= 0:
        return name, ""
    return name[:dot], name[dot:]


def toPosixPath(path) -> str:
    return str(Path(path)).replace("\\", "/")


def localFilePath(url: str, validSuffixes: set[str] | None = None) -> Path | None:
    parsed = urlparse(url)
    if parsed.scheme != "file":
        return None

    rawPath = parsed.path
    if parsed.netloc:
        host = parsed.netloc.lower()
        if host == "localhost":
            rawPath = parsed.path
        elif sys.platform == "win32":
            if re.fullmatch(r"[a-zA-Z]:", parsed.netloc):
                rawPath = f"{parsed.netloc}{parsed.path}"
            else:
                rawPath = f"//{parsed.netloc}{parsed.path}"
        else:
            return None

    try:
        path = Path(url2pathname(rawPath))
    except OSError:
        return None
    if not path.is_file():
        return None
    if validSuffixes is not None and path.suffix.lower() not in validSuffixes:
        return None
    return path


def findExecutable(installFolder: Path, name: str) -> str:
    exe = f"{name}.exe" if sys.platform == "win32" else name
    candidate = installFolder / exe
    if candidate.is_file():
        return toPosixPath(candidate)
    found = shutil.which(name)
    return toPosixPath(found) if found else ""


def deletePath(path: Path) -> None:
    target = path
    if sys.platform == "win32":
        raw = os.path.abspath(path)
        if not raw.startswith("\\\\?\\"):
            target = Path(f"\\\\?\\UNC\\{raw[2:]}" if raw.startswith("\\\\") else f"\\\\?\\{raw}")
    if target.is_dir() and not target.is_symlink():
        shutil.rmtree(target, ignore_errors=True)
    else:
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass
