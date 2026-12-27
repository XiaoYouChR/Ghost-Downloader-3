from __future__ import annotations

import asyncio
from asyncio.staggered import staggered_race
import hashlib
import json
import re
import shutil
import tomllib
import zipfile
from collections.abc import Awaitable, Callable, Collection, Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from loguru import logger

from app.checksum import parseChecksum, toChecksum
from app.client import buildClient, fetchFile
from app.config.cfg import cfg
from app.config.constants import VERSION
from app.config.paths import (
    APP_DATA_DIR, FEATURES_DIR, MARKET_CACHE_DIR, MARKET_FEATURES_DIR, SEED_FEATURES_DIR,
)
from app.loader import discoverManifests
from app.models.market import (
    MarketPack, OFFICIAL_REGISTRY_ID, PackAction, PackTransfer, Registry, isValidIdentifier, toRepoUrls,
)
from app.models.pack import PackManifest
from app.models.task import TaskError, toTaskError
from app.services.update_service import UpdateState
from app.signal import Signal
from app.sources import Repo, STAGGER_DELAY, fetchJson
from app.update import isNewer, parseVersion

if TYPE_CHECKING:
    from PySide6.QtCore import QObject
    from app.services.coroutine_runner import CoroutineRunner
    from app.services.feature_service import FeatureService
    from app.services.update_service import UpdateService

OFFICIAL_REGISTRY_NAME = "Ghost Downloader 社区市场"
MARKET_REPO = Repo(
    "XiaoYouChR/Ghost-Downloader-Market",
    mirrors={"gitcode": "XiaoYouChR/Ghost-Downloader-Market"},
)
MARKET_STAGING_DIR = APP_DATA_DIR / "market_staging"
VERSION_SUFFIX_RE = re.compile(r"[-_]v?\d+(?:\.\d+)*$", re.IGNORECASE)
APP_VERSION = parseVersion(VERSION)
GITHUB_PROXY_SITES = ("https://gh-proxy.com",)
GITHUB_FILE_HOSTS = frozenset({"github.com", "raw.githubusercontent.com"})


def buildGitHubCandidates(url: str) -> tuple[str, ...]:
    if not cfg.useMarketGitHubMirror.value:
        return (url,)
    parsed = urlsplit(url)
    if parsed.scheme in {"http", "https"} and parsed.hostname in GITHUB_FILE_HOSTS:
        return (url, *(f"{site}/{url}" for site in GITHUB_PROXY_SITES))
    return (url,)


async def raceGitHub[T](url: str, fetch: Callable[[str], Awaitable[T]]) -> T:
    candidates = buildGitHubCandidates(url)
    if len(candidates) == 1:
        return await fetch(url)

    async def attempt(candidate: str) -> T:
        try:
            return await fetch(candidate)
        except Exception as e:
            logger.debug("请求 {} 失败: {}", candidate, repr(e))
            raise

    result, index, exceptions = await staggered_race(
        [lambda c=c: attempt(c) for c in candidates],
        STAGGER_DELAY,
    )
    if index is not None:
        return result
    raise next(e for e in exceptions if e is not None)


async def probeUrl(url: str) -> str:
    client = buildClient(headers={"Range": "bytes=0-0"}, timeout=10, shouldVerifySsl=True)
    try:
        resp = await client.get(url)
        try:
            resp.raise_for_status()
            return url
        finally:
            resp.close()
    finally:
        client.close()


@dataclass(frozen=True)
class FetchWork:
    workId: str
    token: object
    partPath: Path


@dataclass(frozen=True)
class StagedPack:
    zipPath: Path
    registryId: str


def findPackIds(dirs: Sequence[Path]) -> set[str]:
    packIds: set[str] = set()
    seenDirs: set[Path] = set()
    for folder in dirs:
        if not folder.is_dir():
            continue
        canonical = folder.resolve()
        if canonical in seenDirs:
            continue
        seenDirs.add(canonical)
        for item in folder.iterdir():
            if (
                item.is_dir()
                and not item.name.startswith(".")
                and not item.name.endswith("_pending")
                and (item / "manifest.toml").is_file()
            ):
                packIds.add(item.name)
    return packIds


def isUnsafeZipPath(raw: str) -> bool:
    norm = raw.replace("\\", "/")
    return (
        not norm
        or PurePosixPath(norm).is_absolute()
        or bool(PureWindowsPath(raw).drive)
        or ".." in norm.split("/")
    )


def inspectPackZip(zf: zipfile.ZipFile) -> tuple[str, str, dict[str, zipfile.ZipInfo]]:
    files: dict[str, zipfile.ZipInfo] = {}
    for member in zf.infolist():
        if isUnsafeZipPath(member.filename):
            raise TaskError("压缩包包含不安全路径：{path}", path=member.filename)
        if (member.external_attr >> 16) & 0o170000 == 0o120000:
            raise TaskError("压缩包不允许包含符号链接：{path}", path=member.filename)
        if not member.is_dir():
            files[PurePosixPath(member.filename.replace("\\", "/")).as_posix()] = member

    if not files:
        raise TaskError("压缩包为空")
    if "manifest.toml" in files:
        return "", "", files

    topDirs = {p.split("/", 1)[0] for p in files if "/" in p}
    if any("/" not in p for p in files) or len(topDirs) != 1:
        raise TaskError("压缩包须包含根目录或单层目录内的 manifest.toml")

    top = next(iter(topDirs))
    if f"{top}/manifest.toml" not in files:
        raise TaskError("压缩包缺少 manifest.toml")
    return f"{top}/", top, files


def extractPackZip(zipPath: Path, targetDir: Path) -> None:
    with zipfile.ZipFile(zipPath) as zf:
        prefix, _, files = inspectPackZip(zf)
        targetDir.mkdir(parents=True, exist_ok=True)
        canonicalTarget = targetDir.resolve()
        for normPath, member in files.items():
            rel = normPath.removeprefix(prefix)
            if not rel:
                continue
            dest = (canonicalTarget / rel).resolve()
            if not dest.is_relative_to(canonicalTarget):
                raise TaskError("压缩包包含不安全路径：{path}", path=member.filename)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(zf.read(member))


def parseCatalogPacks(data: object, registryId: str) -> list[MarketPack]:
    if not isinstance(data, dict) or not isinstance(data.get("packs"), list):
        return []
    return [pack for item in data["packs"] if (pack := MarketPack.fromDict(item, registryId)) is not None]


class MarketService:
    catalogChanged = Signal()
    packChanged = Signal(object)
    registryChanged = Signal()
    pendingChanged = Signal()

    def __init__(
        self,
        coroutineRunner: CoroutineRunner,
        *,
        marketDir: Path | None = None,
        cacheDir: Path | None = None,
        stagingDir: Path | None = None,
        officialDirs: Sequence[Path] | None = None,
        officialRepo: Repo = MARKET_REPO,
    ) -> None:
        self._coroutineRunner = coroutineRunner
        self._marketDir = (MARKET_FEATURES_DIR if marketDir is None else marketDir).resolve()
        self._cacheDir = MARKET_CACHE_DIR if cacheDir is None else cacheDir
        self._stagingDir = MARKET_STAGING_DIR if stagingDir is None else stagingDir
        self._officialIds = frozenset(findPackIds(
            (FEATURES_DIR, SEED_FEATURES_DIR) if officialDirs is None else officialDirs
        ))
        self._officialRepo = officialRepo

        self._packsByRegistry: dict[str, list[MarketPack]] = {}
        self._transfers: dict[str, PackTransfer] = {}
        self._fetches: dict[str, FetchWork] = {}
        self._stagedInstalls: dict[str, StagedPack] = {}
        self._stagedDeletes: set[str] = set()
        self._isRefreshing = False

        for registry in self.registries():
            if cached := self._loadCachedCatalog(registry.id):
                self._packsByRegistry[registry.id] = cached

    # ── Pure-read queries ──

    def registries(self) -> list[Registry]:
        isOfficialEnabled = True
        custom: list[Registry] = []
        for item in cfg.marketRegistries.value:
            regId = item["id"]
            isEnabled = bool(item.get("isEnabled", True))
            if regId == OFFICIAL_REGISTRY_ID:
                isOfficialEnabled = isEnabled
            elif url := item.get("url", ""):
                custom.append(Registry(
                    id=regId,
                    name=item.get("name") or urlsplit(url).netloc or url,
                    url=url,
                    isOfficial=False,
                    isEnabled=isEnabled,
                ))
        return [
            Registry(OFFICIAL_REGISTRY_ID, OFFICIAL_REGISTRY_NAME, "", isOfficial=True, isEnabled=isOfficialEnabled),
            *custom,
        ]

    def packs(self) -> list[MarketPack]:
        result: list[MarketPack] = []
        seen: set[str] = set()
        for registry in self.registries():
            if not registry.isEnabled:
                continue
            for pack in self._packsByRegistry.get(registry.id, ()):
                if pack.id not in seen:
                    seen.add(pack.id)
                    result.append(pack)
        result.sort(key=lambda p: (not p.isFeatured, -p.stars, p.id))
        return result

    def availableUpdates(self) -> list[MarketPack]:
        installed = {m.name: m for m in discoverManifests(self._marketDir)}
        if not installed:
            return []
        available = (self._officialIds | set(installed) | set(self._stagedInstalls)) - self._stagedDeletes
        updates: list[MarketPack] = []
        for pack in self.packs():
            if pack.id in self._stagedDeletes or pack.id in self._stagedInstalls:
                continue
            manifest = installed.get(pack.id)
            if manifest is not None and manifest.version and isNewer(manifest.version, pack.version):
                try:
                    self._checkCompatibility(pack.id, pack.gdMinVersion, pack.dependencies, available=available)
                    updates.append(pack)
                except TaskError:
                    pass
        return updates

    def canInstall(self, pack: MarketPack) -> bool:
        try:
            self._checkCompatibility(pack.id, pack.gdMinVersion, pack.dependencies)
        except TaskError:
            return False
        return True

    def isMarketPack(self, manifest: PackManifest) -> bool:
        return manifest.folder.parent.resolve() == self._marketDir

    def originOf(self, packId: str) -> str:
        if (staged := self._stagedInstalls.get(packId)) is not None:
            return staged.registryId or "local"
        return self._loadOrigins().get(packId, "local")

    def transferOf(self, packId: str) -> PackTransfer:
        return self._transfers.get(packId, PackTransfer(packId=packId, action=PackAction.IDLE))

    def hasPendingChanges(self) -> bool:
        return bool(self._stagedInstalls or self._stagedDeletes)

    def hasPendingRestart(
        self,
        featureService: FeatureService,
        updateService: UpdateService | None = None,
    ) -> bool:
        if self.hasPendingChanges():
            return True
        disabled = set(cfg.disabledPacks.value)
        for manifest in featureService.manifests():
            if updateService is not None and not self.isMarketPack(manifest):
                update = updateService.infoById(manifest.name)
                if update is not None and update.state == UpdateState.READY:
                    return True
            if featureService.isLoaded(manifest.name):
                if manifest.name in disabled:
                    return True
            elif manifest.name not in disabled and not disabled.intersection(featureService.dependenciesOf(manifest.name)):
                return True
        return False

    def validateZip(self, zipPath: Path, *, expectedPackId: str | None = None) -> PackManifest:
        if not zipPath.is_file():
            raise TaskError("压缩包不存在：{path}", path=zipPath)
        try:
            with zipfile.ZipFile(zipPath) as zf:
                prefix, nestedId, files = inspectPackZip(zf)
                manifestBytes = zf.read(files[f"{prefix}manifest.toml"])
        except zipfile.BadZipFile as e:
            raise TaskError("无效的 ZIP 压缩包：{detail}", detail=str(e)) from e

        try:
            parsed = tomllib.loads(manifestBytes.decode("utf-8"))
        except (UnicodeDecodeError, tomllib.TOMLDecodeError) as e:
            raise TaskError("manifest.toml 格式无效：{detail}", detail=str(e)) from e

        section = parsed.get("pack")
        if not isinstance(section, dict):
            raise TaskError("manifest.toml 缺少 [pack] 节")

        rawManifestId = section.get("id")
        manifestId = rawManifestId if isValidIdentifier(rawManifestId) else ""
        packId = expectedPackId or manifestId or nestedId or VERSION_SUFFIX_RE.sub("", zipPath.stem)

        entry = section.get("entry", "pack.py")
        if not isinstance(entry, str) or not entry.strip() or isUnsafeZipPath(entry):
            raise TaskError("manifest.toml 的 entry 无效")
        entryNorm = PurePosixPath(entry.replace("\\", "/")).as_posix()
        if not (
            f"{prefix}{entryNorm}" in files
            or (entryNorm.endswith(".py") and f"{prefix}{entryNorm[:-3]}.pyc" in files)
        ):
            raise TaskError("功能包入口文件不存在：{entry}", entry=entry)

        className = section.get("class")
        if not isValidIdentifier(className):
            raise TaskError("manifest.toml 缺少有效的 class 字段")

        rawDeps = section.get("dependencies", [])
        if not isinstance(rawDeps, list) or any(not isValidIdentifier(d) or d == packId for d in rawDeps):
            raise TaskError("manifest.toml 的 dependencies 无效")

        manifest = PackManifest.build(
            section,
            name=packId,
            className=className,
            entryPath=zipPath / entryNorm,
            folder=zipPath,
            dependencies=tuple(rawDeps),
        )
        self._checkCompatibility(manifest.name, manifest.gdMinVersion, manifest.dependencies)
        return manifest

    # ── Registry management ──

    def addRegistry(self, url: str, name: str = "") -> Registry:
        cleaned = url.strip()
        parsed = urlsplit(cleaned)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise TaskError("无效的市场源地址")
        if any(r.url == cleaned for r in self.registries() if not r.isOfficial):
            raise TaskError("该市场源已存在")

        registryId = f"reg_{hashlib.sha256(cleaned.encode('utf-8')).hexdigest()[:10]}"
        displayName = name.strip() or parsed.netloc
        items = [*cfg.marketRegistries.value, {"id": registryId, "name": displayName, "url": cleaned, "isEnabled": True}]
        cfg.set(cfg.marketRegistries, items)
        self.registryChanged.emit()
        return Registry(id=registryId, name=displayName, url=cleaned, isOfficial=False, isEnabled=True)

    def removeRegistry(self, registryId: str) -> None:
        if registryId == OFFICIAL_REGISTRY_ID:
            return
        items = [item for item in cfg.marketRegistries.value if item.get("id") != registryId]
        if len(items) == len(cfg.marketRegistries.value):
            return
        cfg.set(cfg.marketRegistries, items)
        self._packsByRegistry.pop(registryId, None)
        (self._cacheDir / f"{registryId}.json").unlink(missing_ok=True)
        self.registryChanged.emit()
        self.catalogChanged.emit()

    def setRegistryEnabled(self, registryId: str, isEnabled: bool) -> None:
        items = [dict(item) for item in cfg.marketRegistries.value]
        for item in items:
            if item.get("id") == registryId:
                item["isEnabled"] = isEnabled
                break
        else:
            if registryId != OFFICIAL_REGISTRY_ID:
                return
            items.insert(0, {"id": OFFICIAL_REGISTRY_ID, "isEnabled": isEnabled})
        cfg.set(cfg.marketRegistries, items)
        self.registryChanged.emit()
        self.catalogChanged.emit()

    # ── Network & Lifecycle ──

    def refresh(self) -> None:
        if self._isRefreshing:
            return
        self._isRefreshing = True
        enabled = [r for r in self.registries() if r.isEnabled]
        self._coroutineRunner.submit(
            self._fetchCatalogs(enabled),
            done=self._onRefreshDone,
            failed=self._onRefreshFailed,
        )

    def fetchReadme(
        self,
        pack: MarketPack,
        done: Callable[[str], object],
        failed: Callable[[Exception], object] | None = None,
        *,
        owner: QObject | None = None,
    ) -> str:
        return self._coroutineRunner.submit(
            self._fetchReadme(pack),
            done=done,
            failed=failed,
            owner=owner,
        )

    def install(self, pack: MarketPack) -> None:
        if self.transferOf(pack.id).action == PackAction.DOWNLOADING:
            return
        try:
            self._checkCompatibility(pack.id, pack.gdMinVersion, pack.dependencies)
        except TaskError as e:
            self._setTransfer(pack.id, PackAction.FAILED, error=e)
            return

        self._stagingDir.mkdir(parents=True, exist_ok=True)
        token = object()
        partPath = self._stagingDir / f"{pack.id}_{id(token)}.zip.part"
        self._setTransfer(pack.id, PackAction.DOWNLOADING, progress=0.0)

        workId = self._coroutineRunner.submit(
            self._fetchZip(
                pack,
                partPath,
                lambda p: self._coroutineRunner.post(self._onFetchProgress, pack.id, token, p),
            ),
            done=lambda path: self._onFetchDone(pack, token, path),
            failed=lambda err: self._onFetchFailed(pack, token, err, partPath),
        )
        self._fetches[pack.id] = FetchWork(workId, token, partPath)

    def cancel(self, packId: str) -> None:
        work = self._fetches.pop(packId, None)
        if work is None:
            return
        self._coroutineRunner.cancel(work.workId)
        with suppress(OSError):
            work.partPath.unlink(missing_ok=True)
        self._setTransfer(packId, PackAction.IDLE)

    def installFromFile(self, zipPath: Path) -> PackManifest:
        manifest = self.validateZip(zipPath)
        self._stagingDir.mkdir(parents=True, exist_ok=True)
        stagedZip = self._stagingDir / f"{manifest.name}.zip"
        shutil.copy2(zipPath, stagedZip)
        self._stageInstall(manifest.name, stagedZip, "local")
        return manifest

    def delete(self, packId: str) -> None:
        if packId in self._officialIds:
            raise TaskError("不能卸载官方功能包")

        staged = self._stagedInstalls.pop(packId, None)
        if staged is not None:
            staged.zipPath.unlink(missing_ok=True)
        self.cancel(packId)

        if not (self._marketDir / packId).is_dir():
            if staged is not None:
                self._setTransfer(packId, PackAction.IDLE)
                self.pendingChanged.emit()
            return

        self._stagedDeletes.add(packId)
        self._setTransfer(packId, PackAction.STAGED_DELETE)
        self.pendingChanged.emit()

    def apply(self) -> None:
        if not self.hasPendingChanges():
            return
        self._marketDir.mkdir(parents=True, exist_ok=True)

        for packId in list(self._stagedDeletes):
            (self._marketDir / f"{packId}.delete").write_text("", encoding="utf-8")

        origins = self._loadOrigins()
        hasOriginsChanged = False
        for packId, staged in list(self._stagedInstalls.items()):
            if not staged.zipPath.is_file():
                continue
            pendingDir = self._marketDir / f"{packId}_pending"
            if pendingDir.exists():
                shutil.rmtree(pendingDir)
            try:
                extractPackZip(staged.zipPath, pendingDir)
            except Exception as e:
                shutil.rmtree(pendingDir, ignore_errors=True)
                logger.opt(exception=e).error("暂存第三方 Pack 失败: {}", packId)
                continue
            staged.zipPath.unlink(missing_ok=True)
            if staged.registryId and staged.registryId != "local":
                origins[packId] = staged.registryId
                hasOriginsChanged = True
            elif packId in origins:
                del origins[packId]
                hasOriginsChanged = True
            logger.info("第三方 Pack 已暂存: {}", packId)

        if hasOriginsChanged:
            (self._marketDir / ".origins.json").write_text(
                json.dumps(origins, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )

        self._stagedInstalls.clear()
        self._stagedDeletes.clear()

    # ── Private ──

    def _setTransfer(
        self,
        packId: str,
        action: PackAction,
        *,
        progress: float = 0.0,
        error: TaskError | None = None,
    ) -> None:
        transfer = PackTransfer(packId, action, progress=progress, error=error)
        self._transfers[packId] = transfer
        self.packChanged.emit(transfer)

    def _stageInstall(self, packId: str, zipPath: Path, registryId: str) -> None:
        self._stagedInstalls[packId] = StagedPack(zipPath, registryId)
        self._stagedDeletes.discard(packId)
        self._setTransfer(packId, PackAction.STAGED_INSTALL, progress=100.0)
        self.pendingChanged.emit()

    def _checkCompatibility(
        self,
        packId: str,
        gdMinVersion: str,
        dependencies: Sequence[str],
        *,
        available: Collection[str] | None = None,
    ) -> None:
        if not isValidIdentifier(packId):
            raise TaskError("无效的功能包 ID：{packId}", packId=packId)
        if packId in self._officialIds:
            raise TaskError("功能包 ID 与官方功能包冲突：{packId}", packId=packId)
        if gdMinVersion and APP_VERSION < parseVersion(gdMinVersion):
            raise TaskError("功能包需要 Ghost Downloader ≥ {version}", version=gdMinVersion)
        if not dependencies:
            return

        if available is None:
            known = (self._officialIds | set(self._stagedInstalls)) - self._stagedDeletes
            if any(dep not in known for dep in dependencies):
                known |= findPackIds((self._marketDir,)) - self._stagedDeletes
            available = known
        if missing := [dep for dep in dependencies if dep not in available]:
            raise TaskError("缺少依赖功能包：{deps}", deps=", ".join(missing))

    def _loadOrigins(self) -> dict[str, str]:
        try:
            data = json.loads((self._marketDir / ".origins.json").read_text(encoding="utf-8"))
        except Exception:
            return {}
        return {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, str)} if isinstance(data, dict) else {}

    def _loadCachedCatalog(self, registryId: str) -> list[MarketPack]:
        try:
            data = json.loads((self._cacheDir / f"{registryId}.json").read_text(encoding="utf-8"))
        except Exception:
            return []
        return parseCatalogPacks(data, registryId)

    async def _fetchRegistryCatalog(self, registry: Registry) -> tuple[str, dict | None]:
        try:
            if registry.isOfficial:
                data, _ = await fetchJson(self._officialRepo, "main", "index.json")
            else:
                client = buildClient(timeout=15, shouldVerifySsl=True)
                try:
                    resp = await client.get(registry.url)
                    resp.raise_for_status()
                    data = await resp.json()
                finally:
                    client.close()
            if not isinstance(data, dict) or not isinstance(data.get("packs"), list):
                raise ValueError("市场源索引格式无效")
            return registry.id, data
        except Exception as e:
            logger.debug("拉取市场源 {} 失败，尝试读取离线快照: {}", registry.id, repr(e))
            return registry.id, None

    async def _fetchCatalogs(self, enabled: list[Registry]) -> list[tuple[str, dict | None]]:
        return list(await asyncio.gather(*(self._fetchRegistryCatalog(r) for r in enabled)))

    def _onRefreshDone(self, fetched: list[tuple[str, dict | None]]) -> None:
        self._isRefreshing = False
        currentIds = {r.id for r in self.registries()}
        for registryId, catalog in fetched:
            if registryId not in currentIds:
                continue
            if catalog is not None:
                self._cacheDir.mkdir(parents=True, exist_ok=True)
                (self._cacheDir / f"{registryId}.json").write_text(
                    json.dumps(catalog, ensure_ascii=False),
                    encoding="utf-8",
                )
                self._packsByRegistry[registryId] = parseCatalogPacks(catalog, registryId)
            elif registryId not in self._packsByRegistry and (cached := self._loadCachedCatalog(registryId)):
                self._packsByRegistry[registryId] = cached
        self.catalogChanged.emit()

        if cfg.autoUpdateMarketPacks.value:
            for pack in self.availableUpdates():
                self.install(pack)

    def _onRefreshFailed(self, error: Exception) -> None:
        self._isRefreshing = False
        logger.opt(exception=error).error("刷新市场目录失败")

    async def _fetchReadme(self, pack: MarketPack) -> str:
        _, baseRawUrl, _ = toRepoUrls(pack.repo, pack.branch, pack.readmePath)
        if not baseRawUrl:
            raise TaskError("未提供功能包仓库地址")
        readmeName = PurePosixPath((pack.readmePath or "README.md").replace("\\", "/")).name or "README.md"
        cachePath = self._cacheDir / "readme" / f"{pack.id}.md"

        async def fetchText(url: str) -> str:
            client = buildClient(timeout=15, shouldVerifySsl=True)
            try:
                resp = await client.get(url)
                try:
                    resp.raise_for_status()
                    return await resp.text()
                finally:
                    resp.close()
            finally:
                client.close()

        try:
            text = await raceGitHub(f"{baseRawUrl}/{readmeName}", fetchText)
            cachePath.parent.mkdir(parents=True, exist_ok=True)
            cachePath.write_text(text, encoding="utf-8")
            return text
        except Exception as e:
            if cachePath.is_file():
                return cachePath.read_text(encoding="utf-8")
            raise TaskError("无法获取功能包介绍") from e

    async def _fetchZip(
        self,
        pack: MarketPack,
        partPath: Path,
        onProgress: Callable[[float], None],
    ) -> Path:
        try:
            downloadUrl = (
                await raceGitHub(pack.downloadUrl, probeUrl)
                if len(buildGitHubCandidates(pack.downloadUrl)) > 1
                else pack.downloadUrl
            )
            await fetchFile(downloadUrl, partPath, onProgress=onProgress)
            expectedSha = parseChecksum(pack.sha256)
            if not expectedSha or await toChecksum(partPath, "sha256", lambda _: None) != expectedSha:
                raise TaskError("校验失败")
            return partPath
        except BaseException:
            partPath.unlink(missing_ok=True)
            raise

    def _onFetchProgress(self, packId: str, token: object, progress: float) -> None:
        work = self._fetches.get(packId)
        if work is None or work.token is not token:
            return
        self._setTransfer(packId, PackAction.DOWNLOADING, progress=progress)

    def _onFetchDone(self, pack: MarketPack, token: object, partPath: Path) -> None:
        work = self._fetches.get(pack.id)
        if work is None or work.token is not token:
            partPath.unlink(missing_ok=True)
            return
        self._fetches.pop(pack.id, None)
        try:
            self.validateZip(partPath, expectedPackId=pack.id)
            stagedZip = self._stagingDir / f"{pack.id}.zip"
            partPath.replace(stagedZip)
        except Exception as e:
            partPath.unlink(missing_ok=True)
            logger.opt(exception=e).error("安装第三方 Pack 失败: {}", pack.id)
            self._setTransfer(pack.id, PackAction.FAILED, error=toTaskError(e))
            return
        self._stageInstall(pack.id, stagedZip, pack.registryId)

    def _onFetchFailed(self, pack: MarketPack, token: object, error: Exception, partPath: Path) -> None:
        partPath.unlink(missing_ok=True)
        work = self._fetches.get(pack.id)
        if work is None or work.token is not token:
            return
        self._fetches.pop(pack.id, None)
        logger.opt(exception=error).error("安装第三方 Pack 失败: {}", pack.id)
        self._setTransfer(pack.id, PackAction.FAILED, error=toTaskError(error))
