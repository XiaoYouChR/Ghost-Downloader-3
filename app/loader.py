from __future__ import annotations

from collections import deque
from collections.abc import Collection, Sequence
import importlib.util
import json
import shutil
import sys
from pathlib import Path
from typing import TYPE_CHECKING

from loguru import logger

from app.models.pack import PackManifest

if TYPE_CHECKING:
    from app.models.pack import FeaturePack, PackServices


def installPendingPacks(featuresDir: Path) -> None:
    if not featuresDir.is_dir():
        return

    markers: list[tuple[str, Path]] = []
    pendings: list[tuple[str, Path]] = []
    for item in featuresDir.iterdir():
        name = item.name
        if name.endswith(".delete") and item.is_file():
            if (packId := name.removesuffix(".delete")).isidentifier():
                markers.append((packId, item))
        elif name.endswith("_pending") and item.is_dir():
            if (packId := name.removesuffix("_pending")).isidentifier():
                pendings.append((packId, item))

    if not markers and not pendings:
        return

    deletedIds: list[str] = []
    for packId, marker in sorted(markers):
        target = featuresDir / packId
        if target.is_dir():
            shutil.rmtree(target)
        marker.unlink(missing_ok=True)
        deletedIds.append(packId)
        logger.info("已卸载 Pack: {}", packId)

    pendingIds = {packId for packId, _ in pendings}
    originsPath = featuresDir / ".origins.json"
    if deletedIds and originsPath.is_file():
        try:
            origins = json.loads(originsPath.read_text(encoding="utf-8"))
            if isinstance(origins, dict) and (stale := [pid for pid in deletedIds if pid in origins and pid not in pendingIds]):
                for pid in stale:
                    del origins[pid]
                originsPath.write_text(json.dumps(origins, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception as e:
            logger.warning("清理 {} 失败: {}", originsPath, repr(e))

    for packId, pending in sorted(pendings):
        target = featuresDir / packId
        if target.exists():
            shutil.rmtree(target)
        pending.rename(target)
        logger.info("已应用 Pack 更新: {}", packId)


def seedPacks(seedDir: Path, targetDir: Path) -> None:
    from app.update import parseVersion

    if not seedDir.exists() or seedDir.resolve() == targetDir.resolve():
        return
    targetDir.mkdir(parents=True, exist_ok=True)

    for packDir in sorted(seedDir.iterdir()):
        if not packDir.is_dir() or packDir.name.startswith(".") or packDir.name.endswith("_pending"):
            continue
        seedManifest = PackManifest.fromDir(packDir)
        if seedManifest is None or not seedManifest.version:
            continue

        target = targetDir / packDir.name
        userManifest = PackManifest.fromDir(target) if target.exists() else None

        if userManifest is not None and userManifest.version and parseVersion(userManifest.version) >= parseVersion(seedManifest.version):
            continue

        if target.exists():
            shutil.rmtree(target)
        shutil.copytree(packDir, target)
        logger.info("种子 Pack 已同步: {} {}", packDir.name, seedManifest.version)


def discoverManifests(featuresDirs: Path | Sequence[Path]) -> list[PackManifest]:
    dirs = (featuresDirs,) if isinstance(featuresDirs, Path) else tuple(featuresDirs)
    manifests: list[PackManifest] = []
    seen: set[str] = set()
    seenDirs: set[Path] = set()

    for featuresDir in dirs:
        if not featuresDir.is_dir():
            continue
        canonicalDir = featuresDir.resolve()
        if canonicalDir in seenDirs:
            continue
        seenDirs.add(canonicalDir)
        for p in sorted(featuresDir.iterdir()):
            if not p.is_dir() or p.name.startswith(".") or p.name.endswith("_pending"):
                continue
            if p.name in seen:
                logger.warning("忽略重复 FeaturePack {}: {}", p.name, p)
                continue
            m = PackManifest.fromDir(p)
            if m is None:
                continue
            seen.add(m.name)
            manifests.append(m)

    return manifests


def relatedPacks(manifests: Sequence[PackManifest], packName: str, *, reverse: bool = False) -> list[str]:
    if reverse:
        neighbors: dict[str, list[str]] = {}
        for m in manifests:
            for dep in m.dependencies:
                neighbors.setdefault(dep, []).append(m.name)
    else:
        neighbors = {m.name: list(m.dependencies) for m in manifests}

    result: list[str] = []
    visited = {packName}
    queue = deque(neighbors.get(packName, ()))
    while queue:
        node = queue.popleft()
        if node in visited:
            continue
        visited.add(node)
        result.append(node)
        queue.extend(neighbors.get(node, ()))
    return result


def loadPacks(
    featuresDirs: Path | Sequence[Path],
    services: PackServices | None = None,
    disabled: Collection[str] = (),
    manifests: Sequence[PackManifest] | None = None,
) -> list[FeaturePack]:
    from app.config.constants import VERSION
    from app.update import parseVersion

    discovered = discoverManifests(featuresDirs) if manifests is None else list(manifests)
    if not discovered:
        return []

    skipped = set(disabled)
    for name in tuple(skipped):
        skipped.update(relatedPacks(discovered, name, reverse=True))

    appVersion = parseVersion(VERSION)
    eligible: list[PackManifest] = []
    for m in discovered:
        if m.name in skipped:
            logger.info("跳过已禁用的 FeaturePack: {}", m.name)
            continue
        if m.gdMinVersion and appVersion < parseVersion(m.gdMinVersion):
            logger.warning("跳过 FeaturePack {}：需要 GD ≥ {}，当前 {}", m.name, m.gdMinVersion, VERSION)
            continue
        eligible.append(m)

    ordered = orderedByDependency(eligible)
    return [pack for m in ordered if (pack := loadManifest(m, services)) is not None]


def orderedByDependency(manifests: list[PackManifest]) -> list[PackManifest]:
    byName: dict[str, PackManifest] = {m.name: m for m in manifests}
    visiting: list[str] = []
    visited: set[str] = set()
    ordered: list[PackManifest] = []
    skipped: set[str] = set()

    def visit(name: str):
        if name in visited:
            return
        if name in skipped:
            raise ValueError(f"{name} 依赖的 FeaturePack 已被跳过")
        if name in visiting:
            cycle = visiting[visiting.index(name):] + [name]
            raise ValueError(f"循环依赖: {' -> '.join(cycle)}")

        visiting.append(name)
        for dep in byName[name].dependencies:
            if dep not in byName:
                raise ValueError(f"{name} 依赖未找到的 FeaturePack: {dep}")
            visit(dep)
        visiting.pop()
        visited.add(name)
        ordered.append(byName[name])

    for m in manifests:
        try:
            visit(m.name)
        except Exception as e:
            skipped.add(m.name)
            visiting.clear()
            logger.opt(exception=e).error("跳过 FeaturePack {}", m.name)

    return ordered


def loadManifest(manifest: PackManifest, services: PackServices | None = None) -> FeaturePack | None:
    moduleName = manifest.name
    try:
        spec = importlib.util.spec_from_file_location(
            moduleName,
            manifest.entryPath,
            submodule_search_locations=[str(manifest.folder)],
        )
        if spec is None or spec.loader is None:
            logger.error("无法创建模块规格: {}", moduleName)
            return None

        module = importlib.util.module_from_spec(spec)
        sys.modules[moduleName] = module
        spec.loader.exec_module(module)

        PackClass = getattr(module, manifest.className, None)
        if PackClass is None:
            logger.warning("未找到类 {}: {}", manifest.className, moduleName)
            return None

        pack = PackClass(services)
        pack.manifest = manifest
        logger.success("加载 FeaturePack: {}", moduleName)
        return pack

    except Exception as e:
        sys.modules.pop(moduleName, None)
        logger.opt(exception=e).error("加载 FeaturePack 失败: {}", moduleName)
        return None
