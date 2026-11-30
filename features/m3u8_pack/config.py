from __future__ import annotations

import sys
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING

from app.config.cfg import (
    BoolValidator,
    ConfigItem,
    OptionsConfigItem,
    OptionsValidator,
    RangeConfigItem,
    RangeValidator,
)
from app.i18n import N

from app.config.serializers import PathSerializer
from app.config.paths import APP_DATA_DIR
from app.install import installArchive
from app.models.pack import BinaryRuntime, PackConfig
from app.platform.android import IS_ANDROID, nativeLibraryDir
from app.platform.arch import MACHINE_ARCH
from app.platform.filesystem import findExecutable
from app.models.task import TaskError
from app.sources import Repo, fetchLatestRelease, fetchReleaseAsset

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from app.view.components.setting_card_group import CollapsibleSettingCardGroup

M3U8_REPO = Repo("nilaoda/N_m3u8DL-RE", mirrors={"gitcode": "XiaoYouChR/N_m3u8DL-RE-mirror"})


class M3U8Config(PackConfig):
    installFolder = ConfigItem("M3U8", "InstallFolder", f"{APP_DATA_DIR}/M3U8DL", serializer=PathSerializer(APP_DATA_DIR))
    associateFileTypes = ConfigItem("M3U8", "AssociateFileTypes", False, BoolValidator())
    outputFormat = OptionsConfigItem("M3U8", "OutputFormat", "mp4", OptionsValidator(["mp4", "mkv"]))
    subtitleFormat = OptionsConfigItem("M3U8", "SubtitleFormat", "SRT", OptionsValidator(["SRT", "VTT"]))
    defaultAudioSelection = OptionsConfigItem("M3U8", "DefaultAudioSelection", "all", OptionsValidator(["all", "best"]))
    subtitleLanguages = ConfigItem("M3U8", "SubtitleLanguages", "")
    adKeyword = ConfigItem("M3U8", "AdKeyword", "")
    shouldOmitDateInfo = ConfigItem("M3U8", "NoDateInfo", False, BoolValidator())
    shouldAllowHlsMultiExtMap = ConfigItem("M3U8", "AllowHlsMultiExtMap", False, BoolValidator())
    threadCount = RangeConfigItem("M3U8", "ThreadCount", 8, RangeValidator(1, 64))
    retryCount = RangeConfigItem("M3U8", "RetryCount", 3, RangeValidator(0, 20))
    requestTimeout = RangeConfigItem("M3U8", "RequestTimeout", 100, RangeValidator(5, 600))
    shouldConcurrentDownload = ConfigItem("M3U8", "ConcurrentDownload", True, BoolValidator())
    shouldCheckSegmentsCount = ConfigItem("M3U8", "CheckSegmentsCount", True, BoolValidator())
    shouldAppendUrlParams = ConfigItem("M3U8", "AppendUrlParams", False, BoolValidator())
    decryptionEngine = OptionsConfigItem(
        "M3U8", "DecryptionEngine", "FFmpeg",
        OptionsValidator(["FFmpeg", "MP4Decrypt", "Shaka Packager"]),
    )
    decryptionBinaryPath = ConfigItem("M3U8", "DecryptionBinaryPath", "", serializer=PathSerializer(APP_DATA_DIR))
    decryptionKeyFile = ConfigItem("M3U8", "DecryptionKeyFile", "", serializer=PathSerializer(APP_DATA_DIR))
    shouldUseMp4RealTimeDecryption = ConfigItem("M3U8", "MP4RealTimeDecryption", False, BoolValidator())
    liveWaitTime = RangeConfigItem("M3U8", "LiveWaitTime", 0, RangeValidator(0, 100000))
    liveTakeCount = RangeConfigItem("M3U8", "LiveTakeCount", 0, RangeValidator(0, 1000))

    def settingGroups(self, parent: QWidget) -> list[CollapsibleSettingCardGroup]:
        from qfluentwidgets import ComboBoxSettingCard, FluentIcon, RangeSettingCard, SwitchSettingCard
        from app.view.components.setting_card_group import CollapsibleSettingCardGroup
        from app.view.components.setting_cards import (
            SelectFolderSettingCard, LineEditSettingCard, SelectFileCard, SpinBoxSettingCard,
        )

        m3u8Group = CollapsibleSettingCardGroup(self.tr("M3U8 下载"), "m3u8", parent)
        installFolderCard = SelectFolderSettingCard(
            self.installFolder, f"{APP_DATA_DIR}/M3U8DL",
            self.tr("N_m3u8DL-RE 安装目录"),
            m3u8Group,
        )
        runtimeCard = self.createRuntimeCard(m3u8Runtime, m3u8Group)
        decryptionBinaryPathCard = SelectFileCard(
            FluentIcon.COMMAND_PROMPT, self.tr("解密引擎二进制路径"),
            self.tr("MP4Decrypt / Shaka Packager 可执行文件路径，留空则从 PATH 查找"),
            configItem=self.decryptionBinaryPath, parent=m3u8Group,
        )
        decryptionBinaryPathCard.setEnabled(self.decryptionEngine.value != "FFmpeg")

        cards = [
            installFolderCard,
            runtimeCard,
            ComboBoxSettingCard(self.outputFormat, FluentIcon.VIDEO, self.tr("输出容器"),
                self.tr("点播下载完成后优先使用 ffmpeg 混流为指定容器"), texts=["MP4", "MKV"], parent=m3u8Group),
            ComboBoxSettingCard(self.subtitleFormat, FluentIcon.DICTIONARY, self.tr("字幕格式"),
                self.tr("字幕输出格式"), texts=["SRT", "VTT"], parent=m3u8Group),
            ComboBoxSettingCard(self.defaultAudioSelection, FluentIcon.MUSIC, self.tr("默认音轨"),
                self.tr("存在独立音轨时的默认选择策略"), texts=[self.tr("全部音轨"), self.tr("最佳音轨")], parent=m3u8Group),
            LineEditSettingCard(FluentIcon.LANGUAGE, self.tr("默认字幕语言"),
                self.tr("逗号分隔的语言代码前缀，留空则默认不勾选字幕"),
                self.subtitleLanguages, m3u8Group, placeholder="zh,en"),
            LineEditSettingCard(FluentIcon.REMOVE, self.tr("广告过滤"),
                self.tr("匹配广告分片 URL 的正则表达式"), self.adKeyword, m3u8Group, placeholder=self.tr("正则表达式")),
            SwitchSettingCard(FluentIcon.DATE_TIME, self.tr("不写入日期信息"),
                self.tr("混流时不写入日期信息"), self.shouldOmitDateInfo, m3u8Group),
            SwitchSettingCard(FluentIcon.MOVIE, self.tr("允许 HLS 多初始化分片"),
                self.tr("允许 HLS 包含多个 EXT-X-MAP，存在风险"), self.shouldAllowHlsMultiExtMap, m3u8Group),
            RangeSettingCard(self.threadCount, FluentIcon.CLOUD, self.tr("分片线程数"),
                self.tr("传给 N_m3u8DL-RE 的下载线程数"), m3u8Group),
            RangeSettingCard(self.retryCount, FluentIcon.SYNC, self.tr("分片重试次数"),
                self.tr("单个分片下载失败时的最大重试次数"), m3u8Group),
            SpinBoxSettingCard(FluentIcon.HISTORY, self.tr("请求超时"), self.tr("HTTP 请求超时时间"),
                " s", self.requestTimeout, m3u8Group, 5),
            SwitchSettingCard(FluentIcon.PAUSE, self.tr("并发下载音视频"),
                self.tr("同时下载已选择的音频、视频和字幕轨道"), self.shouldConcurrentDownload, m3u8Group),
            SwitchSettingCard(FluentIcon.SEARCH, self.tr("校验分片数量"),
                self.tr("下载完成后检查实际分片数是否与预期一致"), self.shouldCheckSegmentsCount, m3u8Group),
            SwitchSettingCard(FluentIcon.LINK, self.tr("追加 URL 参数"),
                self.tr("把输入链接上的 Query 参数追加到分片请求"), self.shouldAppendUrlParams, m3u8Group),
            ComboBoxSettingCard(self.decryptionEngine, FluentIcon.CERTIFICATE, self.tr("解密引擎"),
                self.tr("调用的第三方解密程序"), texts=["FFmpeg", "MP4Decrypt", "Shaka Packager"], parent=m3u8Group),
            decryptionBinaryPathCard,
            SelectFileCard(FluentIcon.DOCUMENT, self.tr("默认密钥文件"),
                self.tr("每行一条 KID:KEY 的文本文件，留空则不默认加载"),
                configItem=self.decryptionKeyFile, parent=m3u8Group),
            SwitchSettingCard(FluentIcon.FINGERPRINT, self.tr("MP4 实时解密"),
                self.tr("下载 MP4 分片时实时解密"), self.shouldUseMp4RealTimeDecryption, m3u8Group),
            SpinBoxSettingCard(FluentIcon.STOP_WATCH, self.tr("直播刷新等待时间"),
                self.tr("两次拉取直播清单之间的等待秒数，0 为自动"), " s", self.liveWaitTime, m3u8Group, 1),
            SpinBoxSettingCard(FluentIcon.DOWNLOAD, self.tr("直播开录首次取片数"),
                self.tr("首次开始录制时从直播窗口取走的分片数量，0 为自动"), "", self.liveTakeCount, m3u8Group, 1),
        ]
        m3u8Group.addSettingCards(cards)

        def onDecryptionEngineChanged(engine: str) -> None:
            decryptionBinaryPathCard.setEnabled(engine != "FFmpeg")

        def disconnectEngine() -> None:
            from contextlib import suppress
            with suppress(RuntimeError):
                self.decryptionEngine.valueChanged.disconnect(onDecryptionEngineChanged)

        self.decryptionEngine.valueChanged.connect(onDecryptionEngineChanged)
        decryptionBinaryPathCard.destroyed.connect(disconnectEngine)
        installFolderCard.pathChanged.connect(runtimeCard._onInstallFolderChanged)
        runtimeCard.refreshStatus()
        return [m3u8Group]


m3u8Config = M3U8Config()


class M3U8Runtime(BinaryRuntime):
    name = "N_m3u8DL-RE"
    binaryName = "N_m3u8DL-RE"
    canInstall = not IS_ANDROID
    title = N("BinaryRuntime", "M3U8 / 直播下载")
    description = N("BinaryRuntime", "支持 HLS、DASH 等流媒体协议，可录制直播流")
    icon = "MEDIA"
    isRecommended = True

    def installFolder(self) -> Path:
        return Path(m3u8Config.installFolder.value)

    def path(self) -> str:
        if IS_ANDROID:
            nativeDir = nativeLibraryDir()
            if not nativeDir:
                return ""
            binary = Path(nativeDir) / "libnm3u8dlre.so"
            return str(binary) if binary.exists() else ""
        return findExecutable(self.installFolder(), "N_m3u8DL-RE")

    async def fetchLatestVersion(self) -> str:
        return (await fetchLatestRelease(M3U8_REPO)).version

    def installedPaths(self) -> list[Path]:
        suffix = ".exe" if sys.platform == "win32" else ""
        return [self.installFolder() / f"N_m3u8DL-RE{suffix}"]

    async def install(self, version: str, onProgress: Callable[[float], None]) -> None:
        platformMap = {"win32": "win", "darwin": "osx", "linux": "linux"}
        if sys.platform not in platformMap:
            raise TaskError("当前平台暂不支持一键安装 N_m3u8DL-RE: {platform}", platform=sys.platform)
        arch = "arm64" if MACHINE_ARCH == "arm64" else "x64"
        target = f"{platformMap[sys.platform]}-{arch}"

        release = await fetchLatestRelease(M3U8_REPO)
        extension = ".zip" if sys.platform == "win32" else ".tar.gz"
        assetName = next(
            (asset.name for asset in release.assets if target in asset.name and asset.name.endswith(extension)),
            "",
        )
        if not assetName:
            raise TaskError("未找到适配 {target} 的 N_m3u8DL-RE 安装包", target=target)

        archive = self.installFolder() / assetName
        await fetchReleaseAsset(M3U8_REPO, release.version, assetName, archive, onProgress)
        await installArchive(archive, self.installFolder())


m3u8Runtime = M3U8Runtime()
