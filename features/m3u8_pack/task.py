from __future__ import annotations

import asyncio
import os
import re
import sys
import time
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path

from loguru import logger

from app.client import buildClient, toEmulation
from app.config.cfg import cfg
from app.format import toBytes, toReadableSize
from app.models.task import Task, TaskError, TaskStep, TaskStatus, deletePlaceholder
from app.platform.filesystem import deletePath, splitStemExt, toPosixPath, toSafeFilename
from ffmpeg_pack.container import buildTimeSuffix
from .config import m3u8Config, m3u8Runtime
from .manifest import DrmInfo, MediaTrack, eqSelector
from .proxy import openProxy
from .vimeo import buildVimeoFiles, matchVimeoPlaylist

VOD_PROGRESS_PATTERN = re.compile(
    r"(\d+)/(\d+)\s+(\d+\.\d+)%\s+"
    r"(?:(?:(\d+\.\d+)(KB|MB|GB|B)/(\d+\.\d+)(KB|MB|GB|B))|-)?\s*"
    r"(\d+\.\d+)(GBps|MBps|KBps|Bps)"
)
DURATION_PART = r"(?:\d{2}h)?\d{2}m\d{2}s"
SPEED_PART = r"(\d+\.\d+)(GBps|MBps|KBps|Bps)"
LIVE_PROGRESS_PATTERN = re.compile(
    rf"({DURATION_PART})/({DURATION_PART})\s+\d+/\d+\s+(Recording|Waiting)\s+(\d+)%\s+(-|{SPEED_PART})"
)
LIVE_RECORD_PATTERN = re.compile(
    rf"({DURATION_PART})/({DURATION_PART})\s+\d+\.\d+(?:KB|MB|GB|B)\s+\d+/\d+\s+(Recording|Waiting)\s+(-|{SPEED_PART})"
)
MANIFEST_SUFFIXES = {".m3u8", ".m3u", ".mpd", ".ismc"}
IGNORED_OUTPUT_SUFFIXES = {".json", ".txt", ".log", ".tmp", ".ghd"}
MUX_FORMATS = {"mp4": "mp4", "m4a": "mp4", "mkv": "mkv", "mka": "mkv", "ts": "ts"}
OUTPUT_STEM = "output"
TIME_SUFFIX_RE = re.compile(r"\s*\[\d{2,}m\d{2}s-\d{2,}m\d{2}s\](?=(?:\(\d+\))?$)")
DECRYPTION_ENGINES = {
    "FFmpeg": "FFMPEG",
    "MP4Decrypt": "MP4DECRYPT",
    "Shaka Packager": "SHAKA_PACKAGER",
}

ERROR_HINTS = (
    ("response status code does not indicate success: 403",
     "服务器拒绝了请求（403），链接可能已失效（{detail}）"),
    ("response status code does not indicate success: 404",
     "资源不存在（404），链接可能已失效（{detail}）"),
    ("no such host is known",
     "无法解析域名，请检查网络连接（{detail}）"),
    ("connection refused",
     "连接被拒绝，请检查网络连接（{detail}）"),
    ("proxy connection failed",
     "代理连接失败，请检查代理设置（{detail}）"),
    ("the request was canceled due to the configured httpclient.timeout",
     "连接超时，请检查网络连接（{detail}）"),
    ("upstream timeout",
     "连接超时，请检查网络连接（{detail}）"),
    ("the ssl connection could not be established",
     "SSL 连接失败，请检查网络连接（{detail}）"),
    ("upstream connection failed",
     "连接失败，请检查网络连接（{detail}）"),
    ("response status code does not indicate success:",
     "服务器返回了错误（{detail}）"),
    ("notsupportedexception",
     "获取到的内容不是有效的播放列表，链接可能已失效（{detail}）"),
    ("filenotfoundexception",
     "缺少依赖程序（{detail}）"),
)

LOG_PATTERN = re.compile(r"\d{2}:\d{2}:\d{2}\.\d{3}\s+(INFO|WARN|ERROR)\s*:\s*")
MUX_FAILED_PATTERN = re.compile(r"\d{2}:\d{2}:\d{2}\.\d{3}\s+ERROR\s*:\s*Mux failed")
FAILED_PATTERN = re.compile(r"\d{2}:\d{2}:\d{2}\.\d{3}\s+ERROR\s*:\s*Failed\b")
UNHANDLED_PATTERN = re.compile(r"Unhandled exception:\s*\S+:\s*(.*)")
SELECTED_MARKER_PATTERN = re.compile(r"(?:Selected streams|已选择的流|已選擇的流)\s*:", re.IGNORECASE)
ENCRYPTED_STREAM_PATTERN = re.compile(r"\*(?:CENC|SAMPLE_AES(?:_CTR)?)\b")
DECRYPT_ACTIVITY_PATTERN = re.compile(r"(?:Decrypting|解密中|mp4decrypt|shaka-packager)", re.IGNORECASE)
CUE_TIME_PATTERN = re.compile(
    r"^(?P<start>(?:\d{1,2}:)?\d{2}:\d{2}[,.]\d{3})\s*-->\s*"
    r"(?P<end>(?:\d{1,2}:)?\d{2}:\d{2}[,.]\d{3})(?P<rest>.*)$"
)


def toBool(value: bool) -> str:
    return "true" if value else "false"


def isValidDecryptionKey(entry: str) -> bool:
    text = entry.strip()
    if not text:
        return False
    if ":" not in text:
        return True
    kid, key = text.split(":", 1)
    return bool(kid.strip() and key.strip())


def toHms(seconds: int) -> str:
    total = max(0, int(seconds))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d}"


def decodeText(data: bytes, fallbackEncoding: str = "") -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        encoding = fallbackEncoding or ("oem" if sys.platform == "win32" else "utf-8")
        return data.decode(encoding, errors="replace")


def lastMatch(pattern: re.Pattern[str], text: str) -> re.Match[str] | None:
    match = None
    for match in pattern.finditer(text):
        pass
    return match


def parseLogs(output: str) -> list[tuple[str, str]]:
    parts = LOG_PATTERN.split(output)
    return [(level, body.strip()) for level, body in zip(parts[1::2], parts[2::2]) if body.strip()]


def parseError(output: str, returncode: int, *, hasDecryptionKey: bool = True) -> TaskError | None:
    """输出表明失败时返回 TaskError，成功时返回 None。"""
    # N_m3u8DL-RE 0.6.0-beta 混流失败与其他 result == false 失败仍以 0 退出
    muxFailure = MUX_FAILED_PATTERN.search(output)
    if muxFailure:
        entries = parseLogs(output[:muxFailure.start()])
        return TaskError("合并音视频失败（{detail}）", detail=entries[-1][1] if entries else "")

    genericFailure = FAILED_PATTERN.search(output)
    if genericFailure:
        detail = parseDiagnostic(output[:genericFailure.start()])
        return TaskError("下载失败（{detail}）", detail=detail or "N_m3u8DL-RE")

    if returncode == 0:
        if not hasDecryptionKey:
            selected = SELECTED_MARKER_PATTERN.search(output)
            if (
                selected
                and ENCRYPTED_STREAM_PATTERN.search(output[selected.end():])
                and not DECRYPT_ACTIVITY_PATTERN.search(output[selected.end():])
            ):
                return TaskError("流受加密保护，请在编辑任务参数中填写解密密钥后重试")
        return None

    detail = parseDiagnostic(output)
    lowered = output.lower()
    for needle, message in ERROR_HINTS:
        if needle in lowered:
            return TaskError(message, detail=detail)

    return TaskError(
        "进程异常退出（{code}）：{detail}",
        code=returncode,
        detail=detail or "N_m3u8DL-RE",
    )


def toDiagnosticLine(raw: str) -> str:
    cut = raw.find("Unhandled exception:")
    if cut > 0:
        raw = raw[:cut].strip()
    return raw.splitlines()[0].strip() if raw else ""


def parseDiagnostic(output: str) -> str:
    lastError = ""
    lastWarn = ""
    for level, body in parseLogs(output):
        if level == "ERROR":
            lastError = body
        elif level == "WARN":
            lastWarn = body

    if detail := toDiagnosticLine(lastError):
        return detail
    match = UNHANDLED_PATTERN.search(output)
    unhandled = match.group(1).strip() if match else ""
    if unhandled and unhandled.lower() != "failed":
        return unhandled
    if detail := toDiagnosticLine(lastWarn):
        return detail
    return unhandled


def findOutputFile(folder: Path, preferredSuffix: str = "") -> Path | None:
    if not folder.is_dir():
        return None
    prefix = f"{OUTPUT_STEM}."
    preferred = preferredSuffix.lower()
    return max(
        (c for c in folder.iterdir()
         if c.is_file() and c.suffix.lower() not in IGNORED_OUTPUT_SUFFIXES
         and c.name.lower().startswith(prefix)),
        key=lambda c: (c.suffix.lower() == preferred, c.stat().st_mtime),
        default=None,
    )


def parseCueMillis(timestamp: str) -> int:
    hms, msText = timestamp.replace(",", ".").split(".")
    parts = [int(p) for p in hms.split(":")]
    if len(parts) == 2:
        hours, minutes, seconds = 0, parts[0], parts[1]
    else:
        hours, minutes, seconds = parts[0], parts[1], parts[2]
    return ((hours * 3600 + minutes * 60 + seconds) * 1000) + int(msText)


def formatCueMillis(ms: int, sep: str) -> str:
    clamped = max(0, ms)
    hours, rem = divmod(clamped, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    seconds, millis = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}{sep}{millis:03d}"


def trimSubtitle(content: str, startSeconds: int, endSeconds: int) -> str:
    """按 [startSeconds, endSeconds] 裁切并平移 SRT / WebVTT 时间轴。"""
    normalized = content.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    isVtt = normalized.lstrip().startswith("WEBVTT")
    sep = "." if isVtt else ","
    startMs = max(0, int(startSeconds)) * 1000
    endMs = int(endSeconds) * 1000 if endSeconds > 0 else None

    blocks = re.split(r"\n(?:[ \t]*\n)+", normalized.strip())
    headerBlocks: list[str] = []
    cueBlocks: list[str] = []
    cueIndex = 1

    for idx, block in enumerate(blocks):
        lines = block.split("\n")
        if isVtt and (idx == 0 or re.match(r"^(?:NOTE|STYLE|REGION)(?:[ \t]|$)", lines[0])):
            headerBlocks.append(block)
            continue
        timed = next(
            ((i, m) for i, line in enumerate(lines) if (m := CUE_TIME_PATTERN.match(line.strip()))),
            None,
        )
        if timed is None:
            continue

        timeLineIndex, match = timed
        cueStart = parseCueMillis(match.group("start"))
        cueEnd = parseCueMillis(match.group("end"))
        if cueEnd <= startMs:
            continue
        if endMs is not None and cueStart >= endMs:
            continue

        newStart = max(cueStart, startMs) - startMs
        newEnd = (min(cueEnd, endMs) if endMs is not None else cueEnd) - startMs
        if newEnd <= newStart:
            continue

        newTimeLine = f"{formatCueMillis(newStart, sep)} --> {formatCueMillis(newEnd, sep)}{match.group('rest')}"
        payload = lines[timeLineIndex + 1:]
        if isVtt:
            prefix = lines[:timeLineIndex]
            cueBlocks.append("\n".join([*prefix, newTimeLine, *payload]))
        else:
            cueBlocks.append("\n".join([str(cueIndex), newTimeLine, *payload]))
            cueIndex += 1

    if isVtt:
        if not headerBlocks:
            headerBlocks.append("WEBVTT")
        return "\n\n".join([*headerBlocks, *cueBlocks]) + "\n"
    return ("\n\n".join(cueBlocks) + "\n") if cueBlocks else ""


def toLegacyMediaTrack(data: dict) -> MediaTrack:
    if "selector" in data and "label" in data:
        return MediaTrack(
            selector=str(data["selector"]),
            label=str(data["label"]),
            bandwidth=int(data.get("bandwidth") or 0),
        )
    width = int(data.get("width") or 0)
    height = int(data.get("height") or 0)
    codecs = str(data.get("codecs") or "")
    frameRate = data.get("frameRate")
    parts = [f"{width}×{height}"] if width and height else []
    if codecs:
        parts.append(codecs)
    if frameRate:
        parts.append(f"{frameRate}fps")
    selector = f'res="^{width}x{height}$"' if width and height else "best"
    return MediaTrack(selector=selector, label=" · ".join(parts) or selector, bandwidth=int(data.get("bandwidth") or 0))


def toDraftSummary(task: M3U8Task, liveLabel: str) -> str:
    if task.isLive:
        return liveLabel
    if task.duration <= 0:
        return "--"

    if task.isTrimmed:
        effectiveEnd = task.endTime or task.duration
        seconds = (effectiveEnd - task.startTime) if effectiveEnd > task.startTime else task.duration
    else:
        seconds = task.duration
    h, rem = divmod(max(1, seconds), 3600)
    m, s = divmod(rem, 60)
    durationText = f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"

    step = task.mainStep
    selectVideo = step.selectVideo if step else "best"
    selectAudio = step.selectAudio if step else "all"

    bandwidth = 0
    if selectVideo != "none" and task.streams:
        matched = None if selectVideo in ("", "best") else next((t for t in task.streams if t.selector == selectVideo), None)
        bandwidth += (matched or task.streams[0]).bandwidth
    if selectAudio != "none" and task.audioTracks:
        if selectAudio == "all":
            bandwidth += sum(t.bandwidth for t in task.audioTracks)
        elif selectAudio in ("", "best"):
            bandwidth += task.audioTracks[0].bandwidth
        else:
            matched = next((t for t in task.audioTracks if t.selector == selectAudio), None)
            if matched:
                bandwidth += matched.bandwidth

    if bandwidth > 0:
        approxBytes = int(seconds * bandwidth / 8)
        if approxBytes > 0:
            return f"{durationText} · ~{toReadableSize(approxBytes)}"
    return durationText


@dataclass(kw_only=True, eq=False)
class M3U8Task(Task):
    packId: str = "m3u8"
    canEdit = True
    isLive: bool = False
    duration: int = 0
    startTime: int = 0
    endTime: int = 0
    baseName: str = ""
    streams: list[MediaTrack] = field(default_factory=list)
    audioTracks: list[MediaTrack] = field(default_factory=list)
    drm: DrmInfo = field(default_factory=DrmInfo)
    subtitleLanguages: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.streams = [s if isinstance(s, MediaTrack) else toLegacyMediaTrack(s) for s in self.streams]
        self.audioTracks = [a if isinstance(a, MediaTrack) else toLegacyMediaTrack(a) for a in self.audioTracks]
        if isinstance(self.drm, dict):
            self.drm = DrmInfo(
                systems=tuple(self.drm.get("systems") or ()),
                kids=tuple(self.drm.get("kids") or ()),
            )
        if self.isLive:
            self.duration = 0
        super().__post_init__()
        if not self.baseName:
            stem, ext = splitStemExt(self.name)
            cleanStem = TIME_SUFFIX_RE.sub("", stem)
            self.baseName = toSafeFilename(f"{cleanStem}{ext}", fallback=self.name)
        # 直播流不存在断点：PAUSED/RUNNING 只可能是退出竞争或崩溃残留，
        # 录制在进程结束的一刻就已终结，加载时校正为已完成
        if self.isLive and self.status in {TaskStatus.PAUSED, TaskStatus.RUNNING}:
            for step in self.steps:
                if isinstance(step, M3U8TaskStep) and step.status != TaskStatus.COMPLETED:
                    step.moveOutput()
                    step.status = TaskStatus.COMPLETED
                    step.progress = 100
                    step.speed = 0
                    step.error = None
            self.updateStatus()

    @property
    def mainStep(self) -> M3U8TaskStep | None:
        step = self.steps[0] if self.steps else None
        return step if isinstance(step, M3U8TaskStep) else None

    @property
    def isTrimmed(self) -> bool:
        return self.startTime > 0 or self.endTime > 0

    @property
    def hasDecryptionKey(self) -> bool:
        step = self.mainStep
        if step is None:
            return False
        return any(isValidDecryptionKey(k) for k in step.decryptionKeys) or bool(step.decryptionKeyFile.strip())

    def _applyTrimName(self) -> None:
        if not self.isTrimmed:
            self.name = self.baseName
            return
        stem, ext = splitStemExt(self.baseName)
        timeSuffix = buildTimeSuffix(self.startTime, self.endTime)
        self.name = toSafeFilename(f"{stem} {timeSuffix}{ext}", fallback=self.baseName)

    def isStepSelected(self, step: TaskStep, selectedIndexes: set[int]) -> bool:
        if isinstance(step, M3U8SubtitleStep):
            return step.key in self.subtitleLanguages
        return True

    def setName(self, name: str) -> None:
        suffix = Path(name).suffix
        if suffix.lower() in MANIFEST_SUFFIXES:
            targetSuffix = Path(self.name).suffix or (".ts" if self.isLive else ".mp4")
            name = f"{name[:-len(suffix)]}{targetSuffix}"
        super().setName(name)
        stem, ext = splitStemExt(self.name)
        cleanStem = TIME_SUFFIX_RE.sub("", stem)
        self.baseName = toSafeFilename(f"{cleanStem}{ext}", fallback=self.name)
        if self.isTrimmed:
            self._applyTrimName()

    def setTimeRange(self, startTime: int, endTime: int) -> None:
        start = max(0, int(startTime))
        end = max(0, int(endTime))
        if self.duration > 0:
            end = min(end, self.duration) if end > 0 else self.duration
        if (start == 0 and (end == 0 or (self.duration > 0 and end >= self.duration))) or (0 < end <= start):
            self.startTime = 0
            self.endTime = 0
        else:
            self.startTime = start
            self.endTime = end

        self._applyTrimName()
        self.updateStatus()

    def setOptions(self, options: dict) -> None:
        mainStep = self.mainStep
        sanitized = dict(options)
        prevTracks = (mainStep.selectVideo, mainStep.selectAudio) if mainStep else None
        previousPartPath = self.partPath

        if mainStep is not None and ("selectVideo" in sanitized or "selectAudio" in sanitized):
            nextVideo = sanitized.get("selectVideo", mainStep.selectVideo) or "best"
            nextAudio = sanitized.get("selectAudio", mainStep.selectAudio) or "all"
            if not self.audioTracks and nextVideo == "none":
                nextVideo = mainStep.selectVideo if mainStep.selectVideo not in ("", "none") else "best"
            if nextVideo == "none" and nextAudio == "none":
                if mainStep.selectVideo not in ("", "none"):
                    nextVideo = mainStep.selectVideo
                elif mainStep.selectAudio not in ("", "none"):
                    nextAudio = mainStep.selectAudio
                else:
                    nextVideo = "best"
            if "selectVideo" in sanitized or nextVideo != mainStep.selectVideo:
                sanitized["selectVideo"] = nextVideo
            if "selectAudio" in sanitized or nextAudio != mainStep.selectAudio:
                sanitized["selectAudio"] = nextAudio

        previousPaths = [(step, step.outputPath) for step in self.steps]
        super().setOptions(sanitized)

        if mainStep is not None and prevTracks is not None and (mainStep.selectVideo, mainStep.selectAudio) != prevTracks:
            if mainStep.status in {TaskStatus.PAUSED, TaskStatus.FAILED} or mainStep.progress > 0 or mainStep.receivedBytes > 0:
                mainStep.reset()
                deletePath(previousPartPath / "tmp")
                if self.partPath != previousPartPath:
                    deletePath(self.partPath / "tmp")

        if "subtitleLanguages" in sanitized:
            self.subtitleLanguages = list(sanitized["subtitleLanguages"])
        for step, previousPath in previousPaths:
            if step.status == TaskStatus.COMPLETED or bool(previousPath) == bool(step.outputPath):
                continue
            if previousPath:
                # 取消未下完的字幕时不留半截文件
                step.reset()
                deletePath(Path(previousPath))
            else:
                self.completedAt = 0
        self.updateStatus()


def subtitleChoices(task: M3U8Task) -> list[tuple[str, str]]:
    return [(step.key, step.name or step.key) for step in task.steps if isinstance(step, M3U8SubtitleStep)]


@dataclass(kw_only=True)
class M3U8TaskStep(TaskStep):
    headers: dict[str, str] = field(default_factory=dict)
    subtitleFormat: str = "SRT"
    selectVideo: str = "best"
    selectAudio: str = "all"
    decryptionKeys: list[str] = field(default_factory=list)
    decryptionKeyFile: str = ""
    muxImports: list[str] = field(default_factory=list)
    recordLimit: str = ""
    shouldAppendUrlParams: bool = False
    liveStatus: str = field(default="", repr=False)
    liveElapsed: str = field(default="", repr=False)

    @property
    def canPause(self) -> bool:
        return not self.task.isLive

    @property
    def outputPath(self) -> str:
        return toPosixPath(self.task.outputFolder / self.task.name)

    @property
    def _saveFolder(self) -> Path:
        return self.task.partPath

    @property
    def _tempFolder(self) -> str:
        return toPosixPath(self._saveFolder / "tmp")

    def setOptions(self, options: dict) -> None:
        for key in ("headers", "recordLimit", "decryptionKeys", "decryptionKeyFile", "muxImports"):
            if key in options:
                setattr(self, key, options[key])
        if "selectVideo" in options:
            self.selectVideo = options["selectVideo"] or "best"
        if "selectAudio" in options:
            self.selectAudio = options["selectAudio"] or "all"

    def terminate(self) -> None:
        self._stopping = True
        if self._process is not None and self._process.returncode is None:
            self._process.terminate()

    async def _writeVimeoFiles(self) -> str:
        client = buildClient(emulation=toEmulation(cfg.clientProfile.value), headers=self.headers)
        try:
            response = await client.get(self.task.url)
            response.raise_for_status()
            body = await response.text()
            playlistUrl = str(response.url)
        finally:
            client.close()
        folder = self.task.partPath / "vimeo"
        folder.mkdir(parents=True, exist_ok=True)
        for name, data in buildVimeoFiles(body, playlistUrl).items():
            (folder / name).write_bytes(data)
        return toPosixPath(folder / "master.m3u8")

    def buildCommand(self, source: str, proxyUrl: str = "") -> list[str]:
        args = [source, *self._buildTransferArgs(proxyUrl)]

        if self.selectVideo == "none":
            args.append("--drop-video=for=all")
        else:
            args.append(f"--select-video={self.selectVideo or 'best'}")

        if self.selectAudio == "none":
            args.append("--drop-audio=for=all")
        else:
            args.append(f"--select-audio={self.selectAudio or 'all'}")

        # 精简 FFmpeg 没有字幕编码器，字幕混进成品必然失败；点播字幕由 M3U8SubtitleStep 作为 Side File 下载
        args.append("--drop-subtitle=for=all")

        if self.task.isTrimmed and not self.task.isLive:
            endSec = self.task.endTime or self.task.duration
            rangeEnd = toHms(endSec) if endSec > 0 else ""
            args.append(f"--custom-range={toHms(self.task.startTime)}-{rangeEnd}")

        if self.task.isLive:
            args.append("--live-real-time-merge=true")
            args.append("--live-keep-segments=false")
            # Without pipe mux the container follows the segment format and can differ from the Name.
            args.append("--live-pipe-mux=true")
            if m3u8Config.liveWaitTime.value > 0:
                args.append(f"--live-wait-time={m3u8Config.liveWaitTime.value}")
            if m3u8Config.liveTakeCount.value > 0:
                args.append(f"--live-take-count={m3u8Config.liveTakeCount.value}")
            if self.recordLimit:
                args.append(f"--live-record-limit={self.recordLimit}")
        else:
            suffix = Path(self.task.name).suffix.lstrip(".").lower()
            muxFormat = MUX_FORMATS.get(suffix, "mp4")
            args.append(f"--mux-after-done=format={muxFormat}:muxer=ffmpeg")

        for imp in self.muxImports:
            text = imp.strip()
            if text:
                args.append(f"--mux-import={text}")
        return args

    def _buildTransferArgs(self, proxyUrl: str = "") -> list[str]:
        args = [
            f"--save-dir={toPosixPath(self._saveFolder)}",
            f"--save-name={OUTPUT_STEM}",
            f"--tmp-dir={self._tempFolder}",
            f"--thread-count={m3u8Config.threadCount.value}",
            f"--download-retry-count={m3u8Config.retryCount.value}",
            f"--http-request-timeout={m3u8Config.requestTimeout.value}",
            f"--concurrent-download={toBool(m3u8Config.shouldConcurrentDownload.value)}",
            f"--append-url-params={toBool(self.shouldAppendUrlParams or m3u8Config.shouldAppendUrlParams.value)}",
            f"--check-segments-count={toBool(m3u8Config.shouldCheckSegmentsCount.value)}",
            "--del-after-done=true",
            f"--sub-format={self.subtitleFormat}",
            "--write-meta-json=false",
            "--no-log=true",
            "--no-ansi-color=true",
            "--disable-update-check=true",
        ]

        if m3u8Config.adKeyword.value:
            args.append(f"--ad-keyword={m3u8Config.adKeyword.value}")
        if m3u8Config.shouldOmitDateInfo.value:
            args.append("--no-date-info=true")
        if m3u8Config.shouldAllowHlsMultiExtMap.value:
            args.append("--allow-hls-multi-ext-map=true")

        args.append("--use-system-proxy=false")
        if proxyUrl:
            args.append(f"--custom-proxy={proxyUrl}")

        from ffmpeg_pack.config import ffmpegRuntime
        ffmpegPath = ffmpegRuntime.path()
        if ffmpegPath:
            args.append(f"--ffmpeg-binary-path={ffmpegPath}")

        engine = m3u8Config.decryptionEngine.value
        args.append(f"--decryption-engine={DECRYPTION_ENGINES.get(engine, 'FFMPEG')}")
        args.append(f"--mp4-real-time-decryption={toBool(m3u8Config.shouldUseMp4RealTimeDecryption.value)}")
        decryptionBinary = m3u8Config.decryptionBinaryPath.value.strip()
        if engine != "FFmpeg" and decryptionBinary:
            args.append(f"--decryption-binary-path={toPosixPath(Path(decryptionBinary))}")
        for key in self.decryptionKeys:
            text = key.strip()
            if isValidDecryptionKey(text):
                args.append(f"--key={text}")
        keyFile = self.decryptionKeyFile.strip()
        if keyFile:
            args.append(f"--key-text-file={toPosixPath(Path(keyFile))}")

        return args

    def buildProcessEnv(self) -> dict[str, str] | None:
        # 不设置 RE_LIVE_PIPE_TMP_DIR：上游 PipeUtil.CreatePipe 在非 Windows 下始终在 Path.GetTempPath() 建 FIFO
        # 且 mkfifo 参数未加引号，只有 StartPipeMux 读取该变量，设置会导致 ffmpeg 找不到管道而卡死
        engine = m3u8Config.decryptionEngine.value
        decryptionBinary = m3u8Config.decryptionBinaryPath.value.strip()
        if engine != "FFmpeg" and decryptionBinary:
            # N_m3u8DL-RE 0.6.0-beta 会覆盖 --decryption-binary-path 并从 PATH 搜索可执行文件
            binaryDir = str(Path(decryptionBinary).parent)
            currentPath = os.environ.get("PATH", "")
            pathValue = f"{binaryDir}{os.pathsep}{currentPath}" if currentPath else binaryDir
            return {**os.environ, "PATH": pathValue}
        return None

    def parseOutputLine(self, line: str) -> None:
        text = line.strip()
        if not text:
            return

        if vodMatch := lastMatch(VOD_PROGRESS_PATTERN, text):
            self.progress = float(vodMatch.group(3))
            if vodMatch.group(4):
                self.receivedBytes = toBytes(vodMatch.group(4), vodMatch.group(5))
                if self is self.task.mainStep:
                    totalSize = toBytes(vodMatch.group(6), vodMatch.group(7))
                    if totalSize > 0:
                        self.task.fileSize = totalSize
            self.speed = toBytes(vodMatch.group(8), vodMatch.group(9))
            return

        if liveMatch := lastMatch(LIVE_PROGRESS_PATTERN, text):
            self.liveElapsed = liveMatch.group(1)
            self.liveStatus = liveMatch.group(3)
            self.progress = float(liveMatch.group(4))
            self.speed = 0 if liveMatch.group(5) == "-" else toBytes(liveMatch.group(6), liveMatch.group(7))
            return

        if recordMatch := lastMatch(LIVE_RECORD_PATTERN, text):
            self.liveElapsed = recordMatch.group(1)
            self.liveStatus = recordMatch.group(3)
            self.speed = 0 if recordMatch.group(4) == "-" else toBytes(recordMatch.group(5), recordMatch.group(6))

    async def _readOutput(self, stream: asyncio.StreamReader) -> str:
        rawChunks: list[bytes] = []
        buffer = ""
        while True:
            chunk = await stream.read(4096)
            if not chunk:
                break
            rawChunks.append(chunk)
            buffer += chunk.decode("utf-8", errors="ignore")
            buffer = buffer.replace("\r\n", "\n").replace("\r", "\n")
            lines = buffer.split("\n")
            buffer = lines.pop()
            for line in lines:
                self.parseOutputLine(line)
            # NonAnsiWriter 可能剥掉换行符，进度更新堆积在 buffer 里
            self.parseOutputLine(buffer)
            if len(buffer) > 8192:
                buffer = buffer[-4096:]
        if buffer.strip():
            self.parseOutputLine(buffer)
        return decodeText(b"".join(rawChunks))

    def moveOutput(self) -> bool:
        target = Path(self.outputPath)
        if target.is_file() and target.stat().st_size > 0:
            self.task.fileSize = max(self.task.fileSize, target.stat().st_size)
            return True
        found = findOutputFile(self._saveFolder, target.suffix)
        if found is None:
            return False
        for attempt in range(5):
            try:
                os.replace(found, target)
                break
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(0.1)
        self.task.fileSize = max(self.task.fileSize, target.stat().st_size)
        return True

    async def run(
        self,
        reportSpeed: Callable[[int], None],
        waitForSpeedLimit: Callable[[], Awaitable[None]],
    ) -> None:
        self._stopping = False
        self._process = None

        execPath = m3u8Runtime.path()
        if not execPath:
            raise TaskError("{name} 未安装，请在设置中安装", name="N_m3u8DL-RE")

        Path(self._tempFolder).mkdir(parents=True, exist_ok=True)
        env = self.buildProcessEnv()

        outputTask = None
        async with openProxy(
            reportSpeed,
            waitForSpeedLimit,
            headers=self.headers,
            readTimeout=m3u8Config.requestTimeout.value,
        ) as proxyUrl:
            try:
                source = await self._writeVimeoFiles() if matchVimeoPlaylist(self.task.url) else self.task.url
                command = self.buildCommand(source, proxyUrl)
                self._process = await asyncio.create_subprocess_exec(
                    execPath, *command,
                    cwd=Path(execPath).parent,
                    env=env,
                    stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                )
                outputTask = asyncio.create_task(self._readOutput(self._process.stdout))

                await self._process.wait()
                output = await outputTask

                error = parseError(output, self._process.returncode, hasDecryptionKey=self.task.hasDecryptionKey)
                if error is not None and not self._stopping:
                    if output:
                        logger.warning("N_m3u8DL-RE output:\n{}", output[-8192:])
                    raise error

                if not self.moveOutput():
                    raise TaskError(
                        "未找到输出文件：{detail}",
                        detail=parseDiagnostic(output) or "N_m3u8DL-RE",
                    )
            except asyncio.CancelledError:
                if self._process is not None and self._process.returncode is None:
                    self._process.terminate()
                    try:
                        await asyncio.wait_for(self._process.wait(), timeout=3)
                    except asyncio.TimeoutError:
                        self._process.kill()
                        await self._process.wait()
                if outputTask is not None and not outputTask.done():
                    outputTask.cancel()
                    with suppress(asyncio.CancelledError):
                        await outputTask
                if self.task.isLive:
                    try:
                        await asyncio.to_thread(self.moveOutput)
                    except PermissionError:
                        logger.warning("直播录制停止后移动输出文件失败（文件被占用）: {}", self.outputPath)
                    self.setStatus(TaskStatus.COMPLETED)
                else:
                    self.setStatus(TaskStatus.PAUSED)
                raise


@dataclass(kw_only=True)
class M3U8SubtitleStep(M3U8TaskStep):
    """清单中的一路字幕，作为 Side File 由 N_m3u8DL-RE 单独下载。"""
    language: str = ""
    name: str = ""
    selector: str = ""

    @property
    def key(self) -> str:
        return self.language or self.name

    @property
    def outputPath(self) -> str:
        if self.key not in self.task.subtitleLanguages:
            return ""
        suffix = f"{toSafeFilename(self.key, fallback='subtitle')}.{self.subtitleFormat.lower()}"
        return str(self.task.toSidePath(None, suffix))

    @property
    def _saveFolder(self) -> Path:
        return self.task.partPath / f"subtitle{self.stepIndex}"

    def buildCommand(self, source: str, proxyUrl: str = "") -> list[str]:
        selector = self.selector or (
            eqSelector("lang", self.language) if self.language else eqSelector("name", self.name)
        )
        # 不传 --sub-only（会覆盖 --select-subtitle）与 --custom-range（单分片字幕会 0 片失败）
        return [source, *self._buildTransferArgs(proxyUrl), f"--select-subtitle={selector}:for=best"]

    def moveOutput(self) -> bool:
        target = Path(self.outputPath)
        found = findOutputFile(self._saveFolder, target.suffix)
        if found is None or found.suffix.lower() != target.suffix.lower():
            # 清单里的字幕已下架时只少一个 Side File，不算任务失败
            deletePlaceholder(target)
            return True
        if self.task.isTrimmed:
            text = found.read_text(encoding="utf-8-sig", errors="replace")
            trimmed = trimSubtitle(text, self.task.startTime, self.task.endTime)
            found.write_text(trimmed, encoding="utf-8")
        os.replace(found, target)
        return True
