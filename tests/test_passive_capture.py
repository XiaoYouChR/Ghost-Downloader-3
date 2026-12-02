from __future__ import annotations

import json

import pytest

from app.config.cfg import cfg
from app.config.paths import APP_DATA_DIR
from app.models.pack import PackServices
from huggingface_pack.pack import HuggingFacePack
from m3u8_pack.pack import M3U8Pack

MODEL_URL = "https://huggingface.co/org/repo/resolve/main/model.zip"


def test_match_skips_ignored_pack(engine, httpPack):
    services = PackServices(coroutineRunner=engine.coroutineRunner, speedMeter=engine.speedMeter)
    engine.featureService.register(HuggingFacePack(services))
    assert engine.featureService.matchPassive(MODEL_URL)

    configFile = APP_DATA_DIR / "UserConfig.json"
    config = json.loads(configFile.read_text(encoding="utf-8"))
    config["Software"] = {"ClipboardIgnoredPacks": ["huggingface"]}
    configFile.write_text(json.dumps(config), encoding="utf-8")
    cfg.load(configFile)

    assert not engine.featureService.matchPassive(MODEL_URL)


def test_match_passive_skips_broken_link(engine, httpPack):
    assert not engine.featureService.matchPassive("http://[abc")


@pytest.mark.parametrize(("url", "expected"), [
    ("https://sourceforge.net/projects/notetask/files/v1.2.2/notetask-1.2.2-x86-portable.zip/download", True),
    ("https://sourceforge.net/projects/example/files/file%20name.TAR.GZ/download?use_mirror=autoselect", True),
    ("https://sourceforge.net/projects/example/files/latest/download", False),
    ("https://sourceforge.net.example.org/projects/example/files/file.zip/download", False),
    ("https://sourceforge.net/projects/example/wiki/file.zip/download", False),
    ("https://example.org/archive.zip", True),
])
def test_match_passive_handles_sourceforge_file_links(engine, httpPack, url, expected):
    assert engine.featureService.matchPassive(url) is expected


def test_match_passive_skips_drive_path(engine):
    services = PackServices(coroutineRunner=engine.coroutineRunner, speedMeter=engine.speedMeter)
    engine.featureService.register(M3U8Pack(services))
    assert engine.featureService.match("C:\\a.m3u8")

    assert not engine.featureService.matchPassive("C:\\a.m3u8")
