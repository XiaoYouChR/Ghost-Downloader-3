from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

from PySide6.QtCore import QStandardPaths

EXECUTABLE_PATH = (
    Path(os.environ["APPIMAGE"]) if "APPIMAGE" in os.environ
    else Path(sys.argv[0]).resolve() if "__compiled__" in globals()
    else Path(sys.executable).resolve()
)

EXECUTABLE_DIR = (
    Path(sys.executable).resolve().parent
    if "__compiled__" in globals()
    else Path(".")
)

APP_DIR = EXECUTABLE_DIR.parent.parent if sys.platform == "darwin" else EXECUTABLE_DIR

PORTABLE_DIR = EXECUTABLE_DIR / "GhostDownloader"
USER_DATA_DIR = Path(QStandardPaths.writableLocation(
    QStandardPaths.StandardLocation.GenericDataLocation
)) / "GhostDownloader"
APP_DATA_DIR = PORTABLE_DIR if PORTABLE_DIR.is_dir() else USER_DATA_DIR

SEED_FEATURES_DIR = EXECUTABLE_DIR / "features"
FEATURES_DIR = (
    SEED_FEATURES_DIR
    if "__compiled__" not in globals()
    else APP_DATA_DIR / "features"
)
MARKET_FEATURES_DIR = APP_DATA_DIR / "market_features"
MARKET_CACHE_DIR = APP_DATA_DIR / "cache" / "market"

DOWNLOAD_DIR = Path(QStandardPaths.writableLocation(
    QStandardPaths.StandardLocation.DownloadLocation
))
EXTENSION_DIR = APP_DATA_DIR / "browser_extension"


def isPortable() -> bool:
    return APP_DATA_DIR == PORTABLE_DIR


def migrate(target: Path) -> None:
    from loguru import logger
    logger.remove()
    source = APP_DATA_DIR
    target.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source, target, dirs_exist_ok=True)
    if isPortable():
        source.rename(source.with_suffix(".bak"))
