from __future__ import annotations

import asyncio
import errno
import os
import sys
from asyncio import TaskGroup, CancelledError
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import field, dataclass
from pathlib import Path
from struct import unpack, pack

from loguru import logger
from wreq import HeaderMap

from app.client import buildClient, toEmulation
from app.config.cfg import cfg
from app.models.task import Task, TaskError, TaskStep, TaskStatus, SpecialFileSize
from app.platform.file_writer import FileWriter

STREAM_READ_TIMEOUT = 30
STALL_TAKEOVER_SECONDS = 5
MAX_BAD_RANGE_RESPONSES = 3
PERMANENT_STATUS = frozenset({400, 401, 403, 404, 405, 410, 451})
FATAL_IO_ERRNO = frozenset({errno.ENOSPC, errno.EDQUOT, errno.EROFS, errno.EIO})


class PermanentDownloadError(Exception):
    def __init__(self, status: int):
        super().__init__(f"HTTP {status}")
        self.status = status


class RangeNotSupportedError(Exception):
    pass


def matchRange(contentRange: bytes, start: int, end: int, total: int | None) -> bool:
    """RFC 9110 §14.4"""
    unit, _, spec = contentRange.strip().partition(b" ")
    span, _, size = spec.partition(b"/")
    first, _, last = span.partition(b"-")
    if unit.lower() != b"bytes" or not (first.isdigit() and last.isdigit() and size.isdigit()):
        return False
    return int(first) == start and start <= int(last) <= end and total in {None, int(size)}


@dataclass
class HttpSubworker:
    index: int
    start: int
    end: int
    receivedBytes: int = 0
    future: asyncio.Task | None = field(default=None, init=False, repr=False)
    speed: float = field(default=0.0, init=False, repr=False)
    lastSampleBytes: int = field(default=0, init=False, repr=False)
    stalledSeconds: int = field(default=0, init=False, repr=False)

    @property
    def position(self) -> int:
        return self.start + self.receivedBytes

    @property
    def remaining(self) -> int:
        return max(0, self.end - self.position + 1)


@dataclass(kw_only=True, eq=False)
class HttpTask(Task):
    packId: str = "http"
    canEdit = True

    def relink(self, newTask: Task) -> None:
        if newTask.packId not in {"http", "github", "zip", "ffmpeg"}:
            raise TaskError("该链接不能用于更换")
        old, new = self.steps[0], newTask.steps[0]
        if not new.canUseRangeRequests:
            raise TaskError("该链接不能用于更换")
        if self.fileSize <= 0 or new.fileSize != self.fileSize:
            raise TaskError("新链接的内容与原任务不同，请重新添加任务")
        if type(new) is not HttpTaskStep and newTask.packId != "github":
            new = HttpTaskStep(
                stepIndex=old.stepIndex,
                url=new.url,
                fileSize=new.fileSize,
                headers=dict(new.headers),
                clientProfile=new.clientProfile,
                userAgent=new.userAgent,
                subworkerCount=new.subworkerCount,
                canUseRangeRequests=new.canUseRangeRequests,
                lastModified=new.lastModified,
            )
        new.status = TaskStatus.PAUSED if old.status in {TaskStatus.RUNNING, TaskStatus.FAILED} else old.status
        new.progress, new.receivedBytes = old.progress, old.receivedBytes
        new._bindTask(self)
        self.url = newTask.url
        self.packId = "github" if newTask.packId == "github" or type(new) is not HttpTaskStep else "http"
        self.steps[0] = new
        self.updateStatus()


@dataclass(kw_only=True)
class HttpTaskStep(TaskStep):
    url: str = ""
    fileSize: int = 0
    headers: dict[str, str] = field(default_factory=dict)
    clientProfile: str = ""
    userAgent: str = ""
    subworkerCount: int = 8
    canUseRangeRequests: bool = False
    httpByteOffset: int = 0
    lastModified: str = ""
    filePath: str = ""
    isAccelerated: bool = False
    isFinishing: bool = field(default=False, init=False, repr=False)
    isSingleSubworker: bool = False
    subworkers: list[HttpSubworker] = field(default_factory=list, repr=False)

    def rangeStep(self, start: int, end: int, path: Path) -> HttpTaskStep:
        isSmall = end - start < cfg.maxReassignSize.value * 1024
        step = HttpTaskStep(
            stepIndex=self.stepIndex,
            url=self.url,
            headers=dict(self.headers),
            clientProfile=self.clientProfile,
            userAgent=self.userAgent,
            subworkerCount=1 if isSmall else self.subworkerCount,
            isSingleSubworker=self.isSingleSubworker,
            canUseRangeRequests=True,
            httpByteOffset=start,
            fileSize=end - start,
            filePath=str(path),
        )
        step._bindTask(self.task)
        return step

    @property
    def canPause(self) -> bool:
        return self.canUseRangeRequests

    def finish(self) -> None:
        """可从任意线程调用，读循环在下一个数据块或读超时时收尾。"""
        self.isFinishing = True

    def setOptions(self, options: dict) -> None:
        if "headers" in options:
            self.headers = options["headers"]
        if "clientProfile" in options:
            self.clientProfile = options["clientProfile"]
        if "userAgent" in options:
            self.userAgent = options["userAgent"]
        if "isSingleSubworker" in options:
            self.isSingleSubworker = options["isSingleSubworker"]
        if self.isSingleSubworker:
            self.subworkerCount = 1
        elif "subworkerCount" in options:
            self.subworkerCount = options["subworkerCount"]

    @property
    def outputPath(self) -> str:
        return self.filePath or self.task.outputPath

    @property
    def recordPath(self) -> Path:
        return Path(f"{self.outputPath}.ghd")

    def _loadRecord(self) -> list[HttpSubworker]:
        if not self.recordPath.exists():
            return []
        try:
            subworkers = []
            with open(self.recordPath, "rb") as f:
                index = 0
                while data := f.read(24):
                    start, position, end = unpack("<QQQ", data)
                    subworkers.append(HttpSubworker(
                        index=index, start=start, end=end,
                        receivedBytes=position - start,
                    ))
                    index += 1
            return subworkers
        except Exception as e:
            logger.opt(exception=e).error("恢复下载分片失败 {}", self.outputPath)
            return []

    def _buildSubworkers(self) -> list[HttpSubworker]:
        if not self.canUseRangeRequests:
            return [HttpSubworker(index=0, start=0, end=SpecialFileSize.NOT_SUPPORTED)]

        if self.fileSize == SpecialFileSize.UNKNOWN:
            return [HttpSubworker(index=0, start=0, end=SpecialFileSize.UNKNOWN)]

        # 其余分片待首个响应到达后再拆分
        return [HttpSubworker(index=0, start=0, end=self.fileSize - 1)]

    def _deleteRecord(self) -> None:
        try:
            if self.recordPath.is_file() or self.recordPath.is_symlink():
                self.recordPath.unlink()
        except Exception as e:
            logger.opt(exception=e).error("删除进度文件失败 {}", self.recordPath)

    def _startSubworker(self, subworker: HttpSubworker) -> None:
        subworker.future = self._taskGroup.create_task(self._runSubworker(subworker, self._writer))

    def _splitSlowest(self, count: int = 2, minSize: int = 2) -> list[HttpSubworker]:
        candidates = [sw for sw in self.subworkers if sw.remaining >= minSize]
        if not candidates:
            return []
        slowest = max(
            candidates,
            key=lambda sw: (
                sw.stalledSeconds >= 2,
                sw.remaining / sw.speed if sw.speed > 0 else 0.0,
                sw.remaining,
            ),
        )
        remainingBytes = slowest.remaining
        count = min(count, remainingBytes)
        if count < 2:
            return []

        base, remainder = divmod(remainingBytes, count)
        oldEnd = slowest.end
        slowest.end = slowest.position + base + remainder - 1

        newSubworkers = []
        start = slowest.end + 1
        for _ in range(count - 1):
            newSubworkers.append(HttpSubworker(index=len(self.subworkers) + len(newSubworkers), start=start, end=start + base - 1))
            start += base
        newSubworkers[-1].end = oldEnd
        index = self.subworkers.index(slowest) + 1
        self.subworkers[index:index] = newSubworkers
        return newSubworkers

    def _mergeRight(self, subworker: HttpSubworker, until: int) -> None:
        """右侧分片尚未收到数据时顺流并入，并立即取消其挂起任务。"""
        while subworker.end < until:
            index = self.subworkers.index(subworker) + 1
            if index >= len(self.subworkers) or self.subworkers[index].receivedBytes:
                return
            right = self.subworkers.pop(index)
            subworker.end = right.end
            future, right.future = right.future, None
            if future is not None and not future.done():
                future.cancel()

    def _reassignSubworker(self, callerSpeed: float) -> HttpSubworker | None:
        if self.isSingleSubworker or self.fileSize <= 0:
            return None
        if newSubworkers := self._splitSlowest(minSize=cfg.maxReassignSize.value * 1024):
            return newSubworkers[0]
        if cfg.isSpeedLimitEnabled.value or callerSpeed <= 0:
            return None
        candidates = [
            sw for sw in self.subworkers
            if sw.remaining > 0 and sw.future is not None and not sw.future.done() and (
                sw.stalledSeconds >= STALL_TAKEOVER_SECONDS
                or (sw.speed > 0 and sw.remaining / sw.speed >= STALL_TAKEOVER_SECONDS and callerSpeed >= sw.speed * 4)
            )
        ]
        if not candidates:
            return None
        victim = max(candidates, key=lambda sw: (sw.stalledSeconds, sw.remaining / max(sw.speed, 1.0)))
        future, victim.future = victim.future, None
        victim.speed = 0.0
        victim.stalledSeconds = 0
        future.cancel()
        return victim

    def _autoSpeedUp(self) -> None:
        if self.isSingleSubworker or self.isAccelerated or not cfg.autoSpeedUp.value:
            return

        self._speedHistory.append(self.speed)
        if len(self._speedHistory) > 5:
            self._speedHistory.pop(0)
        if len(self._speedHistory) < 5:
            return

        avgSpeed = sum(self._speedHistory) / len(self._speedHistory)
        if avgSpeed == 0:
            return

        maxDeviation = max(abs(s - avgSpeed) / avgSpeed for s in self._speedHistory)
        if maxDeviation > 0.15:
            return

        activeWorkers = sum(1 for sw in self.subworkers if sw.future is not None and not sw.future.done())
        if self._accelCheckTime == 0:
            if not activeWorkers:
                return
            self._accelInitialWorkers = activeWorkers
            self._accelInitialSpeed = avgSpeed
            self._accelCheckTime = asyncio.get_running_loop().time()
            minSize = cfg.maxReassignSize.value * 1024
            for _ in range(4):
                if newSubworkers := self._splitSlowest(minSize=minSize):
                    self._startSubworker(newSubworkers[0])
        else:
            elapsed = asyncio.get_running_loop().time() - self._accelCheckTime
            if elapsed <= 5:
                return

            workerRatio = (activeWorkers - self._accelInitialWorkers) / self._accelInitialWorkers
            speedRatio = (avgSpeed - self._accelInitialSpeed) / self._accelInitialSpeed

            # 新分片均被拒绝时，同样视为加速无效
            if workerRatio <= 0 or speedRatio < 0.8 * workerRatio:
                self.isAccelerated = True
                logger.info("自动加速已禁用，subworker 增加比: {:.2%}, 速度提升比: {:.2%}",
                            workerRatio, speedRatio)
            else:
                self._accelCheckTime = 0
                logger.info("继续自动加速，subworker 增加比: {:.2%}, 速度提升比: {:.2%}",
                            workerRatio, speedRatio)

    async def _supervise(self, writer: FileWriter) -> None:
        recordFile = None
        if self.canUseRangeRequests:
            recordFile = open(self.recordPath, "r+b" if self.recordPath.exists() else "wb")
        try:
            for sw in self.subworkers:
                sw.lastSampleBytes = sw.receivedBytes
            self.receivedBytes = sum(sw.receivedBytes for sw in self.subworkers)
            while True:
                if recordFile is not None and self.canUseRangeRequests:
                    data = tuple(
                        val for sw in self.subworkers
                        for val in (sw.start, sw.position, sw.end)
                    )
                    await writer.flush()
                    recordFile.seek(0)
                    recordFile.write(pack("<" + "Q" * len(data), *data))
                    recordFile.flush()
                    recordFile.truncate()

                isLimited = cfg.isSpeedLimitEnabled.value
                for sw in self.subworkers:
                    delta = sw.receivedBytes - sw.lastSampleBytes
                    sw.lastSampleBytes = sw.receivedBytes
                    sw.speed = delta if sw.speed == 0 else (sw.speed + delta) / 2
                    sw.stalledSeconds = 0 if isLimited or delta > 0 or sw.remaining == 0 else sw.stalledSeconds + 1

                receivedBytes = sum(sw.receivedBytes for sw in self.subworkers)
                self.speed = receivedBytes - self.receivedBytes
                self.receivedBytes = receivedBytes
                if self.fileSize > 0:
                    self.progress = (receivedBytes / self.fileSize) * 100
                else:
                    self.progress = 0

                self._autoSpeedUp()
                await asyncio.sleep(1)
        except CancelledError:
            pass
        finally:
            self.receivedBytes = sum(sw.receivedBytes for sw in self.subworkers)
            if self.fileSize > 0:
                self.progress = (self.receivedBytes / self.fileSize) * 100
            if recordFile is not None:
                recordFile.close()

    async def _runSubworker(self, subworker: HttpSubworker, writer: FileWriter) -> None:
        if self.canUseRangeRequests and self.fileSize == SpecialFileSize.UNKNOWN:
            badRangeCount = 0
            while True:
                client = buildClient(
                    emulation=self._emulation,
                    headers=self.headers or None,
                    userAgent=self.userAgent or None,
                    sourceUserAgent=self._sourceUa,
                    readTimeout=STREAM_READ_TIMEOUT,
                )
                try:
                    httpPos = self.httpByteOffset + subworker.position
                    headers = {"range": f"bytes={httpPos}-", "accept-encoding": "identity"}
                    response = await client.get(self._effectiveUrl, headers=headers)
                    try:
                        status = response.status.as_int()
                        if status in PERMANENT_STATUS or response.headers.contains_key("cf-mitigated"):
                            raise PermanentDownloadError(status)
                        if status == 200:
                            if not subworker.receivedBytes:
                                raise RangeNotSupportedError()
                            badRangeCount += 1
                            if badRangeCount >= MAX_BAD_RANGE_RESPONSES:
                                raise TaskError("服务器返回了异常的范围响应")
                            raise Exception("范围请求返回异常响应，状态码：200")
                        if status != 206:
                            raise Exception(f"服务器拒绝了范围请求，状态码：{status}")
                        badRangeCount = 0
                        async for chunk in response.stream():
                            # 服务器发送 HTTP trailer 时，wreq 在流末尾以 HeaderMap 交出
                            if isinstance(chunk, HeaderMap) or not chunk:
                                continue
                            await writer.write(subworker.position, chunk)
                            subworker.receivedBytes += len(chunk)
                            self._reportSpeed(len(chunk))
                            await self._waitForSpeedLimit()
                    finally:
                        response.close()
                    return
                except CancelledError:
                    raise
                except (PermanentDownloadError, RangeNotSupportedError, TaskError):
                    raise
                except Exception as e:
                    if isinstance(e, OSError) and e.errno in FATAL_IO_ERRNO:
                        raise
                    logger.opt(exception=e).error("下载分片失败，将在 5 秒后重试 {}", self.outputPath)
                    await asyncio.sleep(5)
                finally:
                    client.close()

        elif not self.canUseRangeRequests:
            while True:
                client = buildClient(
                    emulation=self._emulation,
                    headers=self.headers or None,
                    userAgent=self.userAgent or None,
                    sourceUserAgent=self._sourceUa,
                    readTimeout=STREAM_READ_TIMEOUT,
                )
                try:
                    response = await client.get(self._effectiveUrl)
                    try:
                        status = response.status.as_int()
                        if status in PERMANENT_STATUS or response.headers.contains_key("cf-mitigated"):
                            raise PermanentDownloadError(status)
                        if status != 200:
                            raise Exception(f"服务器返回了异常状态码：{status}")
                        await writer.truncate(0)
                        subworker.receivedBytes = 0
                        async for chunk in response.stream():
                            if isinstance(chunk, HeaderMap) or not chunk:
                                continue
                            await writer.write(subworker.receivedBytes, chunk)
                            subworker.receivedBytes += len(chunk)
                            self._reportSpeed(len(chunk))
                            await self._waitForSpeedLimit()
                            if self.isFinishing:
                                break
                    finally:
                        response.close()
                    await writer.truncate(subworker.receivedBytes)
                    return
                except CancelledError:
                    raise
                except PermanentDownloadError:
                    raise
                except Exception as e:
                    if isinstance(e, OSError) and e.errno in FATAL_IO_ERRNO:
                        raise
                    if self.isFinishing:
                        await writer.truncate(subworker.receivedBytes)
                        return
                    if subworker.receivedBytes > 0:
                        await writer.truncate(subworker.receivedBytes)
                        raise TaskError("连接已中断，已下载的内容已保留（{detail}）", detail=str(e) or type(e).__name__) from e
                    logger.opt(exception=e).error("下载分片失败，将在 5 秒后重试 {}", self.outputPath)
                    await asyncio.sleep(5)
                finally:
                    client.close()

        else:
            current = asyncio.current_task()
            client = None
            callerSpeed = 0.0
            try:
                while subworker is not None:
                    subworker.future = current
                    initialBytes = subworker.receivedBytes
                    badRangeCount = 0
                    try:
                        while True:
                            if subworker.future is not current:
                                return
                            self._mergeRight(subworker, subworker.position)
                            if subworker.position > subworker.end:
                                break
                            if client is None:
                                client = buildClient(
                                    emulation=self._emulation,
                                    headers=self.headers or None,
                                    userAgent=self.userAgent or None,
                                    sourceUserAgent=self._sourceUa,
                                    readTimeout=STREAM_READ_TIMEOUT,
                                )
                            try:
                                # https://github.com/XiaoYouChR/Ghost-Downloader-3/issues/888
                                shouldConfirmFileSize = isinstance(self.task, HttpTask) and self.subworkers == [subworker] and subworker.position == 0
                                httpPos = self.httpByteOffset + subworker.position
                                # 请求至 Step 末尾，以便直接并入右侧分片
                                httpEnd = self.httpByteOffset + self.fileSize - 1
                                headers = {"accept-encoding": "identity"}
                                if not shouldConfirmFileSize:
                                    headers["range"] = f"bytes={httpPos}-{httpEnd}"
                                async with await client.get(self._effectiveUrl, headers=headers) as response:
                                    # 请求在途时可能已被左侧并入或接管，先于状态码检查直接丢弃响应
                                    if subworker.future is not current:
                                        return
                                    status = response.status.as_int()
                                    if status in PERMANENT_STATUS or response.headers.contains_key("cf-mitigated"):
                                        raise PermanentDownloadError(status)
                                    if shouldConfirmFileSize:
                                        if status != 200:
                                            raise Exception(f"服务器返回了异常状态码：{status}")
                                        length = bytes(response.headers.get("content-length") or b"")
                                        if length.isdigit():
                                            self.fileSize = self.task.fileSize = int(length)
                                            if self.fileSize == 0:
                                                await writer.truncate(0)
                                                return
                                            subworker.end = self.fileSize - 1
                                            await writer.truncate(self.fileSize)
                                        else:
                                            # 缺少 Content-Length 时无法校验 Range
                                            self.canUseRangeRequests = False
                                            self.fileSize = self.task.fileSize = SpecialFileSize.UNKNOWN
                                            subworker.end = sys.maxsize
                                    else:
                                        total = self.fileSize if isinstance(self.task, HttpTask) else None
                                        if status == 206 and matchRange(bytes(response.headers.get("content-range") or b""), httpPos, httpEnd, total):
                                            self._isRangeConfirmed = True
                                            badRangeCount = 0
                                        elif status in {200, 206}:
                                            if not subworker.receivedBytes and self.subworkers[0] is not subworker:
                                                raise Exception(f"范围请求返回异常响应，状态码：{status}")
                                            # 已证实 206、局部区间下载，或已有进度时仅收到 200 -> 绝不清盘，重试满上限后保进度报错
                                            if self._isRangeConfirmed or self.httpByteOffset > 0 or (
                                                status == 200 and any(sw.receivedBytes > 0 for sw in self.subworkers)
                                            ):
                                                badRangeCount += 1
                                                if badRangeCount >= MAX_BAD_RANGE_RESPONSES:
                                                    raise TaskError("服务器返回了异常的范围响应")
                                                raise Exception(f"范围请求返回异常响应，状态码：{status}")
                                            raise RangeNotSupportedError()
                                        else:
                                            raise Exception(f"服务器拒绝了范围请求，状态码：{status}")
                                    self._effectiveUrl = str(response.url)
                                    if not self.isSingleSubworker and len(self.subworkers) == 1 and self.canUseRangeRequests:
                                        for newSw in self._splitSlowest(self.subworkerCount):
                                            self._startSubworker(newSw)
                                    async with response.stream() as streamer:
                                        async for chunk in streamer:
                                            if isinstance(chunk, HeaderMap) or not chunk:
                                                continue
                                            if subworker.future is not current:
                                                return
                                            self._mergeRight(subworker, subworker.position + len(chunk))
                                            remaining = subworker.remaining
                                            if remaining <= 0:
                                                break
                                            view = memoryview(chunk)[:remaining] if len(chunk) > remaining else chunk
                                            await writer.write(subworker.position, view)
                                            if subworker.future is not current:
                                                return
                                            subworker.receivedBytes += len(view)
                                            self._reportSpeed(len(view))
                                            await self._waitForSpeedLimit()
                                            if subworker.position > subworker.end or self.isFinishing:
                                                break

                                if not self.canUseRangeRequests:
                                    await writer.truncate(subworker.position)
                                    return
                                if subworker.position > subworker.end:
                                    subworker.receivedBytes = subworker.end - subworker.start + 1

                            except (CancelledError, PermanentDownloadError, RangeNotSupportedError, TaskError):
                                raise
                            except Exception as e:
                                if client is not None:
                                    client.close()
                                    client = None
                                if subworker.future is not current:
                                    return
                                if isinstance(e, OSError) and e.errno in FATAL_IO_ERRNO:
                                    raise
                                if self.isFinishing and not self.canUseRangeRequests:
                                    await writer.truncate(subworker.position)
                                    return
                                if not self.canUseRangeRequests:
                                    if subworker.receivedBytes > 0:
                                        await writer.truncate(subworker.position)
                                        raise TaskError("连接已中断，已下载的内容已保留（{detail}）", detail=str(e) or type(e).__name__) from e
                                    raise RangeNotSupportedError() from e
                                # 服务器限流时仅拒绝新连接，尚未收到数据的分片留待左侧分片并入
                                if not subworker.receivedBytes and self.subworkers[0] is not subworker:
                                    logger.info("分片请求失败，留待左侧分片并入 {}: {}", self.outputPath, e)
                                    return
                                logger.opt(exception=e).error("下载分片失败，将在 5 秒后重试 {}", self.outputPath)
                                await asyncio.sleep(5)
                    except CancelledError:
                        if subworker.future is not current:
                            return
                        raise
                    finally:
                        if subworker.future is current:
                            subworker.future = None

                    if subworker.receivedBytes > initialBytes:
                        callerSpeed = subworker.speed or max(callerSpeed, subworker.receivedBytes - initialBytes)
                    subworker = self._reassignSubworker(callerSpeed)
            finally:
                if client is not None:
                    client.close()

    async def run(
        self,
        reportSpeed: Callable[[int], None],
        waitForSpeedLimit: Callable[[], Awaitable[None]],
    ) -> None:
        self._reportSpeed = reportSpeed
        self._waitForSpeedLimit = waitForSpeedLimit
        self._speedHistory: list[int] = []
        self._accelCheckTime = 0
        shouldDeleteRecord = False

        profile = self.clientProfile or cfg.clientProfile.value
        self._sourceUa = (
            next((v for k, v in self.headers.items() if k.lower() == "user-agent"), "")
            if profile == "auto" and not self.userAgent else ""
        )
        self._emulation = toEmulation(profile, self._sourceUa)
        self._effectiveUrl = self.url
        self.isFinishing = False

        self.subworkers = self._loadRecord() if self.canUseRangeRequests else []
        isResuming = bool(self.subworkers)
        if not isResuming:
            self._deleteRecord()
            self.subworkers = self._buildSubworkers()

        try:
            async with FileWriter(self.outputPath) as writer:
                self._writer = writer
                if not isResuming and self.fileSize > 0:
                    try:
                        await writer.truncate(self.fileSize)
                    except Exception as e:
                        logger.opt(exception=e).error("{} 预分配文件大小失败", self.outputPath)

                while True:
                    self._isRangeConfirmed = False
                    supervisor = asyncio.create_task(self._supervise(writer))
                    try:
                        try:
                            self._taskGroup = TaskGroup()
                            async with self._taskGroup:
                                if self.isSingleSubworker:
                                    for subworker in self.subworkers:
                                        await self._runSubworker(subworker, writer)
                                else:
                                    for subworker in list(self.subworkers):
                                        self._startSubworker(subworker)
                                    if isResuming:
                                        for newSw in self._splitSlowest(self.subworkerCount - len(self.subworkers) + 1):
                                            self._startSubworker(newSw)
                        finally:
                            if not supervisor.done():
                                supervisor.cancel()
                            with suppress(CancelledError, OSError):
                                await supervisor

                        break
                    except CancelledError:
                        self.setStatus(TaskStatus.PAUSED)
                        raise
                    except ExceptionGroup as eg:
                        for exc in eg.exceptions:
                            if isinstance(exc, PermanentDownloadError):
                                raise TaskError("服务器返回了错误（{status}）", status=exc.status) from eg
                            if isinstance(exc, OSError) and exc.errno in FATAL_IO_ERRNO:
                                raise TaskError("磁盘空间不足") from eg
                            if isinstance(exc, TaskError):
                                raise exc from eg
                        if any(isinstance(e, RangeNotSupportedError) for e in eg.exceptions):
                            if isResuming:
                                # https://github.com/XiaoYouChR/Ghost-Downloader-3/issues/377
                                logger.warning("续传的范围对不上，重新下载 {}", self.outputPath)
                                isResuming = False
                            else:
                                logger.warning("服务器不支持范围请求，降级为单流下载 {}", self.outputPath)
                                self.canUseRangeRequests = False
                            self.subworkers = self._buildSubworkers()
                            await writer.truncate(0)
                            self._deleteRecord()
                            self._speedHistory.clear()
                            self._accelCheckTime = 0
                            continue
                        raise eg.exceptions[0] from eg

            shouldDeleteRecord = True
        except OSError as e:
            if e.errno in FATAL_IO_ERRNO:
                raise TaskError("磁盘空间不足") from e
            raise
        finally:
            self._writer = None
            if shouldDeleteRecord:
                self._deleteRecord()
                if cfg.shouldPreserveLastModified.value and self.lastModified:
                    try:
                        from email.utils import parsedate_to_datetime
                        mtime = parsedate_to_datetime(self.lastModified).timestamp()
                        os.utime(self.outputPath, (mtime, mtime))
                    except Exception as e:
                        logger.opt(exception=e).warning("设置文件修改时间失败 {}", self.outputPath)
