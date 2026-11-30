from __future__ import annotations

import ast
import sys
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING

from app.config.cfg import BoolValidator, ConfigItem, OptionsConfigItem, OptionsValidator
from app.i18n import N

from app.config.serializers import PathSerializer
from app.config.paths import APP_DATA_DIR
from app.models.pack import BinaryRuntime, PackConfig, VersionInfo
from app.platform.android import IS_ANDROID
from app.platform.arch import MACHINE_ARCH
from app.platform.filesystem import findExecutable
from app.models.task import TaskError
from app.install import installArchive, installFile
from app.sources import Repo, fetchLatestRelease, fetchPypiFile, fetchPypiReleases, fetchReleaseAsset
from app.update import parseVersion

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from app.view.components.setting_card_group import CollapsibleSettingCardGroup

QJS_REPO = Repo("quickjs-ng/quickjs", mirrors={"gitcode": "XiaoYouChR/quickjs-mirror"})
QUALITY_VALUES = [0, 2160, 1440, 1080, 720, 480, 360]
QUALITY_LABELS = [N("YtDlpConfig", "最高"), "4K", "2K", "1080P", "720P", "480P", "360P"]
VIDEO_CODEC_VALUES = ["auto", "h264", "vp9", "av1"]
VIDEO_CODEC_LABELS = [N("YtDlpConfig", "自动"), N("YtDlpConfig", "H.264（兼容优先）"), "VP9", "AV1"]
AUDIO_QUALITY_VALUES = [0, 256, 160, 128, 64]
AUDIO_QUALITY_LABELS = [N("YtDlpConfig", "最高"), "256K", "160K", "128K", "64K"]


class YtDlpConfig(PackConfig):
    installFolder = ConfigItem("YtDlp", "InstallFolder", f"{APP_DATA_DIR}/YtDlp", serializer=PathSerializer(APP_DATA_DIR))
    userCookie = ConfigItem("YtDlp", "UserCookie", "")
    subtitleLanguages = ConfigItem("YtDlp", "SubtitleLanguages", "en")
    defaultQuality = OptionsConfigItem("YtDlp", "DefaultQuality", 0, OptionsValidator(QUALITY_VALUES))
    videoCodec = OptionsConfigItem("YtDlp", "VideoCodec", "auto", OptionsValidator(VIDEO_CODEC_VALUES))
    defaultAudioQuality = OptionsConfigItem("YtDlp", "DefaultAudioQuality", 0, OptionsValidator(AUDIO_QUALITY_VALUES))
    shouldEmbedMetadata = ConfigItem("YtDlp", "EmbedMetadata", True, BoolValidator())
    shouldEmbedChapters = ConfigItem("YtDlp", "EmbedChapters", True, BoolValidator())

    def settingGroups(self, parent: QWidget) -> list[CollapsibleSettingCardGroup]:
        from qfluentwidgets import ComboBoxSettingCard, FluentIcon, SwitchSettingCard
        from app.view.components.setting_card_group import CollapsibleSettingCardGroup
        from app.view.components.setting_cards import SelectFolderSettingCard

        group = CollapsibleSettingCardGroup(self.tr("YouTube 下载"), "ytdlp", parent)

        runtimeCard = self.createRuntimeCard(youTubeRuntime, group)
        cards = [runtimeCard]

        if not IS_ANDROID:
            installFolderCard = SelectFolderSettingCard(
                ytDlpConfig.installFolder, f"{APP_DATA_DIR}/YtDlp",
                self.tr("运行环境安装目录"),
                group,
            )
            installFolderCard.pathChanged.connect(runtimeCard._onInstallFolderChanged)
            cards.insert(0, installFolderCard)

        from .setting_cards import CookieSettingCard
        cards.append(CookieSettingCard(group))

        cards.extend([
            ComboBoxSettingCard(
                self.defaultQuality,
                FluentIcon.VIDEO,
                self.tr("默认画质"),
                self.tr("选择偏好的最高视频画质"),
                texts=[self.tr(x) for x in QUALITY_LABELS],
                parent=group,
            ),
            ComboBoxSettingCard(
                self.videoCodec,
                FluentIcon.CODE,
                self.tr("首选视频编码"),
                self.tr("选择同画质下优先使用的视频编码"),
                texts=[self.tr(x) for x in VIDEO_CODEC_LABELS],
                parent=group,
            ),
            ComboBoxSettingCard(
                self.defaultAudioQuality,
                FluentIcon.MUSIC,
                self.tr("默认音质"),
                self.tr("选择偏好的最高音质"),
                texts=[self.tr(x) for x in AUDIO_QUALITY_LABELS],
                parent=group,
            ),
            SwitchSettingCard(
                FluentIcon.INFO,
                self.tr("嵌入元数据"),
                self.tr("下载完成后将标题、作者等信息嵌入文件"),
                self.shouldEmbedMetadata,
                group,
            ),
            SwitchSettingCard(
                FluentIcon.BOOK_SHELF,
                self.tr("嵌入章节"),
                self.tr("下载完成后将章节标记嵌入文件"),
                self.shouldEmbedChapters,
                group,
            ),
        ])

        group.addSettingCards(cards)
        runtimeCard.refreshStatus()
        return [group]


ytDlpConfig = YtDlpConfig()


class YouTubeRuntime(BinaryRuntime):
    name = "yt-dlp"
    canInstall = True
    title = N("BinaryRuntime", "YouTube 下载")
    description = N("BinaryRuntime", "支持 YouTube、Twitter 等数百个视频网站")
    icon = "GLOBE"
    isRecommended = True

    def installFolder(self) -> Path:
        return Path(ytDlpConfig.installFolder.value)

    def path(self) -> str:
        folder = self.installFolder()
        if not (folder / "yt_dlp" / "__init__.py").is_file():
            return ""
        return self.qjsPath()

    def isAppManaged(self) -> bool:
        return (self.installFolder() / "yt_dlp" / "__init__.py").is_file()

    def ytDlpFolder(self) -> Path:
        return self.installFolder()

    def qjsPath(self) -> str:
        if IS_ANDROID:
            from app.platform.android import nativeLibraryDir
            binary = Path(nativeLibraryDir()) / "libqjs.so"
            return str(binary) if binary.is_file() else ""
        return findExecutable(self.installFolder(), "qjs")

    async def probeVersion(self) -> VersionInfo:
        versionFile = self.installFolder() / "yt_dlp" / "version.py"
        if not versionFile.is_file():
            return VersionInfo("")

        ytDlpVersion = parseConstant(versionFile, "__version__")

        qjsPath = self.qjsPath()
        if qjsPath:
            import asyncio
            process = await asyncio.create_subprocess_exec(
                qjsPath, "--version",
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
            stdout, _ = await process.communicate()
            isQjsOk = process.returncode == 0
        else:
            isQjsOk = False

        return VersionInfo(
            version=ytDlpVersion,
            detail="QuickJS ✓" if isQjsOk else "",
        )

    async def fetchLatestVersion(self) -> str:
        version, _ = await fetchNightlyWheel()
        return version

    def installedPaths(self) -> list[Path]:
        folder = self.installFolder()
        paths = [folder / "yt_dlp", folder / "yt_dlp_ejs"]
        if not IS_ANDROID:
            paths.append(folder / ("qjs.exe" if sys.platform == "win32" else "qjs"))
        return paths

    async def install(self, version: str, onProgress: Callable[[float], None]) -> None:
        folder = self.installFolder()
        if not IS_ANDROID:
            qjsTag = (await fetchLatestRelease(QJS_REPO)).version
            qjsPath = folder / ("qjs.exe" if sys.platform == "win32" else "qjs")
            downloadPath = qjsPath.with_name(f"{qjsPath.name}.download")
            try:
                await fetchReleaseAsset(QJS_REPO, qjsTag, buildQjsAssetName(), downloadPath)
                if sys.platform != "win32":
                    downloadPath.chmod(downloadPath.stat().st_mode | 0o755)
                installFile(downloadPath, qjsPath)
            finally:
                downloadPath.unlink(missing_ok=True)

        _, wheelUrl = await fetchNightlyWheel()
        archive = folder / "yt_dlp.whl"
        await fetchPypiFile(wheelUrl, archive, onProgress)
        await installArchive(archive, folder, subtree="yt_dlp/")

        ejsInfoFile = folder / "yt_dlp" / "extractor" / "youtube" / "jsc" / "_builtin" / "vendor" / "_info.py"
        ejsVersion = parseConstant(ejsInfoFile, "VERSION")
        if ejsVersion:
            ejsUrl = await fetchEjsWheel(ejsVersion)
            ejsArchive = folder / "yt_dlp_ejs.whl"
            await fetchPypiFile(ejsUrl, ejsArchive)
            await installArchive(ejsArchive, folder, subtree="yt_dlp_ejs/")


def parseConstant(path: Path, name: str) -> str:
    if not path.is_file():
        return ""
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign):
                for target in node.targets:
                    if isinstance(target, ast.Name) and target.id == name:
                        if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                            return node.value.value
    except Exception:
        pass
    return ""


async def fetchEjsWheel(version: str) -> str:
    target = parseVersion(version)
    exact: str = ""
    compatible: dict[tuple[int, ...], str] = {}
    for releaseVersion, files in (await fetchPypiReleases("yt-dlp-ejs")).items():
        wheel = next((f for f in files if f["filename"].endswith("-py3-none-any.whl") and not f.get("yanked")), None)
        if not wheel:
            continue
        parsed = parseVersion(releaseVersion)
        if parsed == target:
            exact = wheel["url"]
            break
        if parsed[:2] == target[:2] and "dev" not in releaseVersion:
            compatible[parsed] = wheel["url"]
    if exact:
        return exact
    if compatible:
        return compatible[max(compatible)]
    raise TaskError("未找到 yt-dlp-ejs {version}", version=version)


async def fetchNightlyWheel() -> tuple[str, str]:
    nightlies = {}
    for version, files in (await fetchPypiReleases("yt-dlp")).items():
        if "dev" not in version:
            continue
        wheel = next((f for f in files if f["filename"].endswith("-py3-none-any.whl") and not f.get("yanked")), None)
        if wheel:
            nightlies[parseVersion(version)] = wheel["url"]
    if not nightlies:
        raise TaskError("未找到 yt-dlp nightly")
    latest = max(nightlies)
    year, month, day, time = latest[:4]
    return f"{year}.{month:02d}.{day:02d}.{time:06d}", nightlies[latest]


def buildQjsAssetName() -> str:
    if sys.platform == "win32":
        return "qjs-windows-x86_64.exe"
    elif sys.platform == "darwin":
        return f"qjs-darwin-{MACHINE_ARCH}"
    else:
        arch = "aarch64" if MACHINE_ARCH == "arm64" else "x86_64"
        return f"qjs-linux-{arch}"


youTubeRuntime = YouTubeRuntime()
