from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

ENTRYPOINT = Path(__file__).parents[1] / "Ghost-Downloader-3.py"


@pytest.mark.skipif(sys.platform != "win32", reason="Windows-only font hinting setup")
def test_windows_application_preserves_system_font_with_prefer_no_hinting():
    probe = """
import importlib.util, json, sys
from PySide6.QtCore import QStandardPaths

QStandardPaths.setTestModeEnabled(True)

spec = importlib.util.spec_from_file_location("gd_entry", sys.argv[1])
entry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(entry)
entry.setupEnvironment()

from app.platform.application import Application
from qfluentwidgets import Action, FluentIcon, RoundMenu, load as loadQFluentWidgets

app = Application([])
loadQFluentWidgets(app)
font = app.font()

menu = RoundMenu()
menu.addAction(Action(FluentIcon.INFO, "任务详情"))
menu.addAction(Action(FluentIcon.BACK_TO_WINDOW, "在单独弹窗中显示下载进度"))

print(json.dumps({
    "family": font.family(),
    "pointSize": font.pointSize(),
    "hinting": font.hintingPreference().name,
    "menuWidth": menu.view.width(),
}))
"""
    result = subprocess.run(
        [sys.executable, "-c", probe, str(ENTRYPOINT)],
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )
    data = json.loads(result.stdout.strip().splitlines()[-1])

    assert data["family"]
    assert data["pointSize"] > 0
    assert data["hinting"] == "PreferNoHinting"
    assert data["menuWidth"] > 120
    assert "DirectWrite: CreateFontFaceFromHDC() failed" not in result.stderr
