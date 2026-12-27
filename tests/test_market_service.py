from __future__ import annotations

import asyncio
import hashlib
import json
import stat
import threading
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from aiohttp import web

from app.config.cfg import cfg
from app.loader import installPendingPacks
from app.models.market import MarketPack, PackAction
from app.models.pack import PackManifest
from app.models.task import TaskError
from app.services.coroutine_runner import CoroutineRunner
from app.services.feature_service import FeatureService
from app.services.market_service import GITHUB_PROXY_SITES, MarketService, OFFICIAL_REGISTRY_ID, raceGitHub
from app.services.update_service import UpdateInfo, UpdateState
from tests.helpers import waitUntil


def buildPackZip(
    zipPath: Path,
    packId: str,
    *,
    version: str = "1.0.0",
    gdMinVersion: str = "",
    dependencies: list[str] | None = None,
    nested: bool = False,
    extraFiles: dict[str, bytes] | None = None,
    symlink: tuple[str, str] | None = None,
) -> str:
    prefix = f"{packId}/" if nested else ""
    manifest = (
        f'[pack]\nentry = "pack.py"\nclass = "SamplePack"\n'
        f"dependencies = {json.dumps(dependencies or [])}\n"
        f'version = "{version}"\ngdMinVersion = "{gdMinVersion}"\n'
        f'name = "Display {packId}"\nauthor = "Tester"\n'
    )
    packPy = f'from app.models.pack import FeaturePack\nclass SamplePack(FeaturePack):\n    packId = "{packId}"\n'
    with zipfile.ZipFile(zipPath, "w") as zf:
        zf.writestr(f"{prefix}manifest.toml", manifest)
        zf.writestr(f"{prefix}pack.py", packPy)
        for name, content in (extraFiles or {}).items():
            zf.writestr(name, content)
        if symlink is not None:
            info = zipfile.ZipInfo(symlink[0])
            info.create_system = 3
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            zf.writestr(info, symlink[1])
    return hashlib.sha256(zipPath.read_bytes()).hexdigest()


def createInstalledPack(root: Path, packId: str, version: str = "1.0.0") -> Path:
    packDir = root / packId
    packDir.mkdir(parents=True, exist_ok=True)
    (packDir / "manifest.toml").write_text(
        f'[pack]\nentry = "pack.py"\nclass = "SamplePack"\ndependencies = []\nversion = "{version}"\n',
        encoding="utf-8",
    )
    (packDir / "pack.py").write_text(
        f'from app.models.pack import FeaturePack\nclass SamplePack(FeaturePack):\n    packId = "{packId}"\n',
        encoding="utf-8",
    )
    return packDir


def buildMarketPack(
    packId: str,
    downloadUrl: str,
    sha256: str = "a" * 64,
    *,
    version: str = "1.0.0",
    size: int = 10,
    repo: str = "",
    registryId: str = "custom",
) -> MarketPack:
    return MarketPack(
        id=packId, name=packId, author="", summary="", version=version,
        gdMinVersion="", dependencies=(), tags=(), repo=repo, branch="main",
        readmePath="README.md", iconUrl="", downloadUrl=downloadUrl,
        sha256=sha256, size=size, changelog="", registryId=registryId,
    )


@pytest.fixture
async def buildMarket(config, tmp_path):
    uiLoop = asyncio.get_running_loop()
    runners: list[tuple[CoroutineRunner, threading.Event]] = []
    officialDir, marketDir = tmp_path / "official", tmp_path / "market"
    officialDir.mkdir()
    createInstalledPack(officialDir, "official_base")

    def build(*, disableOfficial: bool = True) -> MarketService:
        hasQuit = threading.Event()
        runner = CoroutineRunner(
            lambda cb: uiLoop.call_soon_threadsafe(lambda: hasQuit.is_set() or cb()),
            loop=asyncio.new_event_loop(),
        )
        runner.start()
        runners.append((runner, hasQuit))
        service = MarketService(
            runner,
            marketDir=marketDir,
            cacheDir=tmp_path / "cache",
            stagingDir=tmp_path / "staging",
            officialDirs=(officialDir,),
        )
        if disableOfficial:
            service.setRegistryEnabled(OFFICIAL_REGISTRY_ID, False)
        return service

    yield build, officialDir, marketDir

    for runner, hasQuit in runners:
        runner.stop()
        hasQuit.set()


async def test_refresh_fetches_catalog_and_falls_back_offline(buildMarket, startServer):
    build, _, _ = buildMarket
    online = True
    payload = {
        "schemaVersion": 1,
        "packs": [{
            "id": "alpha_pack", "name": "Alpha", "version": "1.2.0",
            "dependencies": ["official_base"],
            "downloadUrl": "http://127.0.0.1/alpha.zip", "sha256": "a" * 64,
        }],
    }

    async def handler(_request):
        return web.json_response(payload) if online else web.Response(status=503)

    url = await startServer(handler)
    service = build()
    registry = service.addRegistry(url, "Test Repo")
    refreshed: list[bool] = []
    service.catalogChanged.connect(lambda: refreshed.append(True))

    service.refresh()
    await waitUntil(lambda: len(refreshed) == 1)
    assert [(p.id, p.registryId) for p in service.packs()] == [("alpha_pack", registry.id)]

    # 离线回退：服务器不可用时仍保留快照，且新实例启动可直接读到缓存
    online = False
    service.refresh()
    await waitUntil(lambda: len(refreshed) == 2)
    assert [p.id for p in service.packs()] == ["alpha_pack"]
    assert [p.id for p in build(disableOfficial=False).packs()] == ["alpha_pack"]


async def test_manage_registries_add_toggle_and_remove(buildMarket, startServer):
    build, _, _ = buildMarket

    async def handler(_request):
        return web.json_response({
            "schemaVersion": 1,
            "packs": [{"id": "beta_pack", "version": "1.0.0", "downloadUrl": "http://127.0.0.1/b.zip", "sha256": "b" * 64}],
        })

    url = await startServer(handler)
    service = build()

    with pytest.raises(TaskError):
        service.addRegistry("not-a-url")

    registry = service.addRegistry(url, "Custom")
    with pytest.raises(TaskError):
        service.addRegistry(url)

    refreshed: list[bool] = []
    service.catalogChanged.connect(lambda: refreshed.append(True))
    service.refresh()
    await waitUntil(lambda: len(refreshed) == 1)
    assert [p.id for p in service.packs()] == ["beta_pack"]

    service.setRegistryEnabled(registry.id, False)
    assert service.packs() == []
    service.setRegistryEnabled(registry.id, True)
    assert [p.id for p in service.packs()] == ["beta_pack"]

    service.removeRegistry(OFFICIAL_REGISTRY_ID)
    assert any(r.id == OFFICIAL_REGISTRY_ID for r in service.registries())

    service.removeRegistry(registry.id)
    assert all(r.id != registry.id for r in service.registries()) and service.packs() == []


async def test_validate_zip_accepts_valid_and_rejects_unsafe(buildMarket, tmp_path):
    build, _, _ = buildMarket
    service = build()

    flatZip = tmp_path / "flat_pack.zip"
    buildPackZip(flatZip, "flat_pack")
    assert service.validateZip(flatZip).name == "flat_pack"

    nestedZip = tmp_path / "nested-release-1.0.zip"
    buildPackZip(nestedZip, "nested_pack", version="2.0.0", nested=True, dependencies=["official_base"])
    manifest = service.validateZip(nestedZip)
    assert (manifest.name, manifest.version, manifest.label) == ("nested_pack", "2.0.0", "Display nested_pack")

    versionedZip = tmp_path / "multi_wan_pack-0.1.1.zip"
    buildPackZip(versionedZip, "multi_wan_pack", version="0.1.1")
    assert service.validateZip(versionedZip).name == "multi_wan_pack"

    manifestIdZip = tmp_path / "release-v4.7.1.1.zip"
    with zipfile.ZipFile(manifestIdZip, "w") as zf:
        zf.writestr("manifest.toml", '[pack]\nid = "fnos_pack"\nentry = "pack.py"\nclass = "SamplePack"\nversion = "4.7.1.1"\n')
        zf.writestr("pack.py", "class SamplePack: pass\n")
    assert service.validateZip(manifestIdZip).name == "fnos_pack"

    cases = [
        ("slip_pack", {"extraFiles": {"../evil.py": b"bad"}}, "不安全路径"),
        ("link_pack", {"symlink": ("evil_link", "/etc/passwd")}, "符号链接"),
        ("official_base", {}, "官方功能包冲突"),
        ("future_pack", {"gdMinVersion": "999.0.0"}, "Ghost Downloader"),
        ("missing_dep", {"dependencies": ["nonexistent_pack"]}, "缺少依赖"),
    ]
    for packId, kwargs, expectedError in cases:
        badZip = tmp_path / f"{packId}.zip"
        buildPackZip(badZip, packId, **kwargs)
        with pytest.raises(TaskError, match=expectedError):
            service.validateZip(badZip)


async def test_install_rejects_sha256_mismatch(buildMarket, startServer, tmp_path):
    build, _, _ = buildMarket
    zipPath = tmp_path / "good_pack.zip"
    buildPackZip(zipPath, "good_pack")
    zipBytes = zipPath.read_bytes()

    async def handler(_request):
        return web.Response(body=zipBytes)

    downloadUrl = await startServer(handler)
    service = build()
    service.install(buildMarketPack("good_pack", downloadUrl, "0" * 64, size=len(zipBytes)))

    await waitUntil(lambda: service.transferOf("good_pack").action == PackAction.FAILED)
    error = service.transferOf("good_pack").error
    assert isinstance(error, TaskError) and "校验失败" in str(error)
    assert not service.hasPendingChanges()


async def test_apply_round_trip_install_update_delete_and_origins(buildMarket, startServer, tmp_path):
    build, _, marketDir = buildMarket
    v1Zip, v2Zip, localZip = tmp_path / "v1.zip", tmp_path / "v2.zip", tmp_path / "local_pack.zip"
    v1Sha = buildPackZip(v1Zip, "cloud_pack", version="1.0.0", nested=True)
    v2Sha = buildPackZip(v2Zip, "cloud_pack", version="2.0.0")
    buildPackZip(localZip, "local_pack")
    files = {"/v1.zip": v1Zip.read_bytes(), "/v2.zip": v2Zip.read_bytes()}

    async def handler(request):
        return web.Response(body=files[request.path]) if request.path in files else web.Response(status=404)

    baseUrl = (await startServer(handler)).rsplit("/", 1)[0]
    service = build()

    # 1. 本地 ZIP 安装与市场安装 v1
    assert service.installFromFile(localZip).name == "local_pack"
    assert service.originOf("local_pack") == "local"
    assert service.transferOf("local_pack").action == PackAction.STAGED_INSTALL

    service.install(buildMarketPack("cloud_pack", f"{baseUrl}/v1.zip", v1Sha, registryId="reg_test"))
    await waitUntil(lambda: service.transferOf("cloud_pack").action == PackAction.STAGED_INSTALL)
    assert service.hasPendingChanges()

    service.apply()
    installPendingPacks(marketDir)
    assert PackManifest.fromDir(marketDir / "local_pack").version == "1.0.0"
    assert PackManifest.fromDir(marketDir / "cloud_pack").version == "1.0.0"
    assert (service.originOf("local_pack"), service.originOf("cloud_pack")) == ("local", "reg_test")

    # 2. 更新 cloud_pack 到 v2 + 卸载 local_pack
    service.install(buildMarketPack("cloud_pack", f"{baseUrl}/v2.zip", v2Sha, version="2.0.0", registryId="reg_test"))
    await waitUntil(lambda: service.transferOf("cloud_pack").action == PackAction.STAGED_INSTALL)
    service.delete("local_pack")
    assert service.transferOf("local_pack").action == PackAction.STAGED_DELETE

    service.apply()
    installPendingPacks(marketDir)
    assert PackManifest.fromDir(marketDir / "cloud_pack").version == "2.0.0"
    assert not (marketDir / "local_pack").exists()
    assert service.originOf("cloud_pack") == "reg_test"

    with pytest.raises(TaskError, match="官方功能包"):
        service.delete("official_base")


async def test_refresh_auto_update_respects_config_toggle(buildMarket, startServer, tmp_path):
    build, _, marketDir = buildMarket
    createInstalledPack(marketDir, "auto_pack")
    v2Zip = tmp_path / "auto_pack.zip"
    v2Sha = buildPackZip(v2Zip, "auto_pack", version="2.0.0")
    v2Bytes = v2Zip.read_bytes()
    baseUrlHolder: list[str] = []

    async def handler(request):
        if request.path == "/auto_pack.zip":
            return web.Response(body=v2Bytes)
        return web.json_response({
            "schemaVersion": 1,
            "packs": [{
                "id": "auto_pack", "version": "2.0.0",
                "downloadUrl": f"{baseUrlHolder[0]}/auto_pack.zip",
                "sha256": v2Sha, "size": len(v2Bytes),
            }],
        })

    indexUrl = await startServer(handler)
    baseUrlHolder.append(indexUrl.rsplit("/", 1)[0])
    service = build()
    service.addRegistry(indexUrl, "Updates")
    refreshed: list[bool] = []
    service.catalogChanged.connect(lambda: refreshed.append(True))

    cfg.set(cfg.autoUpdateMarketPacks, False)
    service.refresh()
    await waitUntil(lambda: len(refreshed) == 1)
    assert [p.id for p in service.availableUpdates()] == ["auto_pack"]
    assert service.transferOf("auto_pack").action == PackAction.IDLE

    cfg.set(cfg.autoUpdateMarketPacks, True)
    service.refresh()
    await waitUntil(lambda: service.transferOf("auto_pack").action == PackAction.STAGED_INSTALL)
    assert service.hasPendingChanges()
    assert service.availableUpdates() == []


async def test_packs_sorts_featured_official_first_and_ignores_custom_featured(buildMarket, startServer, tmp_path):
    build, _, _ = buildMarket

    def entry(packId: str, *, stars: int = 0, isFeatured: bool = False) -> dict:
        return {
            "id": packId, "version": "1.0.0", "stars": stars, "isFeatured": isFeatured,
            "downloadUrl": f"http://127.0.0.1/{packId}.zip", "sha256": "a" * 64,
        }

    async def handler(_request):
        return web.json_response({
            "schemaVersion": 1,
            "packs": [entry("spoofed_pack", stars=99, isFeatured=True)],
        })

    url = await startServer(handler)
    service = build()
    service.addRegistry(url, "Custom")
    refreshed: list[bool] = []
    service.catalogChanged.connect(lambda: refreshed.append(True))
    service.refresh()
    await waitUntil(lambda: len(refreshed) == 1)
    assert [(p.id, p.isFeatured) for p in service.packs()] == [("spoofed_pack", False)]

    cacheDir = tmp_path / "cache"
    cacheDir.mkdir(parents=True, exist_ok=True)
    (cacheDir / f"{OFFICIAL_REGISTRY_ID}.json").write_text(
        json.dumps({
            "schemaVersion": 1,
            "packs": [
                entry("multi_pack", stars=1),
                entry("nas_pack", stars=6),
                entry("zeta_pack", stars=1, isFeatured=True),
                entry("alpha_pack", stars=1),
            ],
        }),
        encoding="utf-8",
    )
    loaded = build(disableOfficial=False)
    loaded.setRegistryEnabled(OFFICIAL_REGISTRY_ID, True)
    assert [(p.id, p.isFeatured) for p in loaded.packs()] == [
        ("zeta_pack", True),
        ("spoofed_pack", False),
        ("nas_pack", False),
        ("alpha_pack", False),
        ("multi_pack", False),
    ]


async def test_fetch_readme_caches_and_falls_back_offline(buildMarket, startServer):
    build, _, _ = buildMarket
    online = True

    async def handler(_request):
        return web.Response(text="# Hello Market\nWorks great.") if online else web.Response(status=503)

    repoUrl = (await startServer(handler)).rsplit("/", 1)[0]
    service = build()
    pack = buildMarketPack("readme_pack", f"{repoUrl}/p.zip", "c" * 64, repo=repoUrl)

    received: list[str] = []
    service.fetchReadme(pack, done=received.append)
    await waitUntil(lambda: len(received) == 1)
    assert received[0] == "# Hello Market\nWorks great."

    online = False
    service.fetchReadme(pack, done=received.append)
    await waitUntil(lambda: len(received) == 2)
    assert received[1] == "# Hello Market\nWorks great."


async def test_cancel_and_delete_abort_in_flight_downloads(buildMarket, startServer, tmp_path):
    build, _, marketDir = buildMarket
    createInstalledPack(marketDir, "cancel_pack")
    createInstalledPack(marketDir, "delete_pack")
    cancelSha = buildPackZip(tmp_path / "cancel_pack.zip", "cancel_pack", version="2.0.0")
    deleteSha = buildPackZip(tmp_path / "delete_pack.zip", "delete_pack", version="2.0.0")
    bodies = {
        "/cancel.zip": (tmp_path / "cancel_pack.zip").read_bytes(),
        "/delete.zip": (tmp_path / "delete_pack.zip").read_bytes(),
    }
    started = {"/cancel.zip": asyncio.Event(), "/delete.zip": asyncio.Event()}
    release = asyncio.Event()

    async def handler(request):
        started[request.path].set()
        await release.wait()
        return web.Response(body=bodies[request.path])

    baseUrl = (await startServer(handler)).rsplit("/", 1)[0]
    service = build()

    service.install(buildMarketPack("cancel_pack", f"{baseUrl}/cancel.zip", cancelSha, version="2.0.0"))
    service.install(buildMarketPack("delete_pack", f"{baseUrl}/delete.zip", deleteSha, version="2.0.0"))
    await started["/cancel.zip"].wait()
    await started["/delete.zip"].wait()
    assert service.transferOf("cancel_pack").action == PackAction.DOWNLOADING

    service.cancel("cancel_pack")
    service.delete("delete_pack")
    assert service.transferOf("cancel_pack").action == PackAction.IDLE
    assert service.transferOf("delete_pack").action == PackAction.STAGED_DELETE

    release.set()
    await asyncio.sleep(0.05)

    assert service.transferOf("cancel_pack").action == PackAction.IDLE
    assert service.transferOf("delete_pack").action == PackAction.STAGED_DELETE
    assert not list((tmp_path / "staging").glob("*.part"))

    service.apply()
    installPendingPacks(marketDir)
    assert PackManifest.fromDir(marketDir / "cancel_pack").version == "1.0.0"
    assert not (marketDir / "delete_pack").exists()


async def test_has_pending_restart_tracks_disabled_staged_and_official_ready(buildMarket, tmp_path):
    build, officialDir, marketDir = buildMarket
    service = build()
    runner = CoroutineRunner(lambda cb: cb(), loop=None)
    featureService = FeatureService(SimpleNamespace(add=lambda *a, **kw: None), None, runner, None)
    featureService.load(featuresDirs=(officialDir, marketDir), disabled=())

    assert not service.hasPendingRestart(featureService)

    cfg.set(cfg.disabledPacks, ["official_base"])
    assert service.hasPendingRestart(featureService)
    cfg.set(cfg.disabledPacks, [])
    assert not service.hasPendingRestart(featureService)

    readyUpdate = SimpleNamespace(
        infoById=lambda targetId: UpdateInfo("official_base", "Official", "1.0.0", "2.0.0", UpdateState.READY)
        if targetId == "official_base" else None
    )
    assert service.hasPendingRestart(featureService, readyUpdate)

    localZip = tmp_path / "staged_pack.zip"
    buildPackZip(localZip, "staged_pack")
    service.installFromFile(localZip)
    assert service.hasPendingRestart(featureService)


async def test_race_github_falls_back_to_proxy_and_keeps_other_hosts_direct(config):
    githubUrl = "https://github.com/owner/repo/releases/download/v1.0/pack.zip"
    proxyUrl = f"{GITHUB_PROXY_SITES[0]}/{githubUrl}"
    seen: list[str] = []

    async def fallbackFetch(url: str) -> str:
        seen.append(url)
        if url == githubUrl:
            raise ConnectionError("direct blocked")
        return f"ok:{url}"

    assert await raceGitHub(githubUrl, fallbackFetch) == f"ok:{proxyUrl}"
    assert seen == [githubUrl, proxyUrl]

    cfg.set(cfg.useMarketGitHubMirror, False)
    seen.clear()
    with pytest.raises(ConnectionError, match="direct blocked"):
        await raceGitHub(githubUrl, fallbackFetch)
    assert seen == [githubUrl]
    cfg.set(cfg.useMarketGitHubMirror, True)

    directUrl = "http://127.0.0.1:8080/pack.zip"
    directSeen: list[str] = []

    async def directFetch(url: str) -> str:
        directSeen.append(url)
        return url

    assert await raceGitHub(directUrl, directFetch) == directUrl
    assert directSeen == [directUrl]

    rawUrl = "https://raw.githubusercontent.com/owner/repo/main/README.md"

    async def failingFetch(url: str) -> str:
        if url == rawUrl:
            raise RuntimeError("primary failed")
        raise ValueError("proxy failed")

    with pytest.raises(RuntimeError, match="primary failed"):
        await raceGitHub(rawUrl, failingFetch)
