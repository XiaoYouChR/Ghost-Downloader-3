from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.loader import discoverManifests, installPendingPacks, loadPacks
from app.models.pack import PackManifest
from app.services.coroutine_runner import CoroutineRunner
from app.services.feature_service import FeatureService


def createPack(
    root: Path,
    name: str,
    *,
    version: str = "1.0.0",
    dependencies: list[str] | None = None,
) -> Path:
    packDir = root / name
    packDir.mkdir(parents=True, exist_ok=True)
    (packDir / "manifest.toml").write_text(
        f'[pack]\nentry = "pack.py"\nclass = "SamplePack"\n'
        f"dependencies = {json.dumps(dependencies or [])}\n"
        f'version = "{version}"\n',
        encoding="utf-8",
    )
    (packDir / "pack.py").write_text(
        "from app.models.pack import FeaturePack\n"
        f'class SamplePack(FeaturePack):\n    packId = "{name}"\n',
        encoding="utf-8",
    )
    return packDir


@pytest.fixture
def cleanupModules():
    names: list[str] = []
    yield names
    for name in names:
        sys.modules.pop(name, None)


def test_load_prefers_first_dir_on_id_collision(tmp_path, cleanupModules):
    officialDir, marketDir = tmp_path / "official", tmp_path / "market"
    createPack(officialDir, "shared_test_pack", version="2.0.0")
    createPack(marketDir, "shared_test_pack", version="9.9.9")
    createPack(marketDir, "market_only_pack", version="1.2.0")
    cleanupModules.extend(["shared_test_pack", "market_only_pack"])

    manifests = discoverManifests((officialDir, marketDir))
    assert [(m.name, m.version, m.folder.parent) for m in manifests] == [
        ("shared_test_pack", "2.0.0", officialDir),
        ("market_only_pack", "1.2.0", marketDir),
    ]

    packs = loadPacks((officialDir, marketDir))
    assert [(p.manifest.name, p.manifest.version) for p in packs] == [
        ("shared_test_pack", "2.0.0"),
        ("market_only_pack", "1.2.0"),
    ]

    # 即使官方包被禁用，市场目录同名包也不能顶替加载
    disabledPacks = loadPacks((officialDir, marketDir), disabled={"shared_test_pack"})
    assert [p.manifest.name for p in disabledPacks] == ["market_only_pack"]


def test_discover_deduplicates_identical_dirs(tmp_path):
    from loguru import logger

    createPack(tmp_path, "alpha_pack")
    (tmp_path / "empty_dir").mkdir()

    warnings: list[str] = []
    sinkId = logger.add(warnings.append, level="WARNING")
    try:
        manifests = discoverManifests((tmp_path, tmp_path))
    finally:
        logger.remove(sinkId)

    assert [m.name for m in manifests] == ["alpha_pack"]
    assert not any("忽略重复 FeaturePack" in msg for msg in warnings)
    assert sum("缺少 manifest.toml" in msg for msg in warnings) == 1


def test_load_skips_disabled_dependents_and_cycles(tmp_path, config, cleanupModules):
    officialDir, marketDir = tmp_path / "official", tmp_path / "market"
    createPack(officialDir, "base_test_pack")
    createPack(marketDir, "mid_test_pack", dependencies=["base_test_pack"])
    createPack(marketDir, "leaf_test_pack", dependencies=["mid_test_pack"])
    createPack(marketDir, "cycle_a", dependencies=["cycle_b"])
    createPack(marketDir, "cycle_b", dependencies=["cycle_a"])
    createPack(marketDir, "solo_test_pack")
    cleanupModules.extend([
        "base_test_pack", "mid_test_pack", "leaf_test_pack",
        "cycle_a", "cycle_b", "solo_test_pack",
    ])

    runner = CoroutineRunner(lambda callback: callback(), loop=None)
    featureService = FeatureService(SimpleNamespace(add=lambda *a, **kw: None), None, runner, None)
    featureService.load(featuresDirs=(officialDir, marketDir), disabled=["base_test_pack"])

    assert [p.manifest.name for p in featureService.packs] == ["solo_test_pack"]
    assert sorted(m.name for m in featureService.manifests()) == [
        "base_test_pack", "cycle_a", "cycle_b", "leaf_test_pack", "mid_test_pack", "solo_test_pack",
    ]
    assert featureService.isLoaded("solo_test_pack")
    assert not any(
        featureService.isLoaded(name)
        for name in ("base_test_pack", "mid_test_pack", "leaf_test_pack", "cycle_a", "cycle_b")
    )
    assert featureService.dependentsOf("base_test_pack") == ["mid_test_pack", "leaf_test_pack"]
    assert featureService.dependenciesOf("leaf_test_pack") == ["mid_test_pack", "base_test_pack"]
    assert featureService.dependentsOf("cycle_a") == ["cycle_b"]
    assert featureService.dependenciesOf("cycle_a") == ["cycle_b"]


def test_install_pending_applies_deletes_before_swaps(tmp_path):
    createPack(tmp_path, "gone_pack", version="1.0.0")
    (tmp_path / "gone_pack.delete").write_text("", encoding="utf-8")

    createPack(tmp_path, "reinstalled_pack", version="1.0.0")
    (tmp_path / "reinstalled_pack.delete").write_text("", encoding="utf-8")
    createPack(tmp_path, "reinstalled_pack_pending", version="2.0.0")

    createPack(tmp_path, "updated_pack", version="1.0.0")
    createPack(tmp_path, "updated_pack_pending", version="1.1.0")
    (tmp_path / "..delete").write_text("", encoding="utf-8")
    (tmp_path / "._pending").mkdir()

    originsPath = tmp_path / ".origins.json"
    originsPath.write_text(
        json.dumps({"gone_pack": "official", "reinstalled_pack": "custom-1", "updated_pack": "official"}),
        encoding="utf-8",
    )

    installPendingPacks(tmp_path)

    assert (tmp_path / "..delete").exists() and (tmp_path / "._pending").is_dir()
    assert not (tmp_path / "gone_pack").exists() and not (tmp_path / "gone_pack.delete").exists()
    assert not (tmp_path / "reinstalled_pack.delete").exists()
    assert not (tmp_path / "reinstalled_pack_pending").exists()
    assert not (tmp_path / "updated_pack_pending").exists()
    assert PackManifest.fromDir(tmp_path / "reinstalled_pack").version == "2.0.0"
    assert PackManifest.fromDir(tmp_path / "updated_pack").version == "1.1.0"
    assert json.loads(originsPath.read_text(encoding="utf-8")) == {
        "reinstalled_pack": "custom-1",
        "updated_pack": "official",
    }
