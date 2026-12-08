from __future__ import annotations

import asyncio
import errno
import ssl
from asyncio import CancelledError, TaskGroup
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from struct import pack, unpack
from urllib.parse import unquote, urlparse

import aioftp
import certifi
from loguru import logger

from app.config.cfg import cfg
from app.models.task import Task, TaskError, TaskStep, TaskFile, TaskStatus, SpecialFileSize
from app.platform.file_writer import FileWriter
from app.platform.filesystem import toPosixPath

FATAL_IO_ERRNO = frozenset({errno.ENOSPC, errno.EDQUOT, errno.EROFS, errno.EIO})
FTP_CONNECTION_TIMEOUT = 15
FTP_SOCKET_TIMEOUT = 30
FTP_PATH_TIMEOUT = 30
FTP_RETRY_DELAY = 5
FTP_DEFAULT_PORT = 21
FTPS_DEFAULT_PORT = 990
PROXY_SCHEMES = frozenset({"socks4", "socks4a", "socks5", "socks5h"})


def toTaskError(error: Exception) -> TaskError:
    if isinstance(error, TaskError):
        return error
    if isinstance(error, TimeoutError):
        return TaskError("FTP 连接超时")
    if isinstance(error, aioftp.StatusCodeError):
        code = str(error.received_codes[-1])
        if code == "530":
            return TaskError("FTP 登录认证失败")
        if code == "550":
            return TaskError("FTP 路径不存在或无权访问")
        return TaskError("FTP 服务器返回了错误（{code}）", code=code)
    return TaskError("FTP 错误：{detail}", detail=str(error) or type(error).__name__)


@dataclass
class FtpConnectionInfo:
    scheme: str
    host: str
    port: int
    username: str
    password: str
    sourcePath: str
    hasPort: bool = False
    encoding: str = "utf-8"

    async def connect(self) -> aioftp.Client:
        from app.config.cfg import proxy

        scheme = self.scheme.lower()
        if scheme != "ftps":
            attempts = [(self.port, "plain")]
        elif not self.hasPort:
            attempts = [(FTP_DEFAULT_PORT, "explicit"), (FTPS_DEFAULT_PORT, "implicit")]
        elif self.port == FTPS_DEFAULT_PORT:
            attempts = [(self.port, "implicit")]
        else:
            attempts = [(self.port, "explicit"), (self.port, "implicit")]

        # 非 UTF-8 欢迎语会让 aioftp 握手时解码失败；纯 ASCII 凭据先用 latin-1 过登录
        handshakeEncoding = (
            "latin-1" if self.username.isascii() and self.password.isascii() else self.encoding
        )
        kwargs = {
            "connection_timeout": FTP_CONNECTION_TIMEOUT,
            "socket_timeout": FTP_SOCKET_TIMEOUT,
            "path_timeout": FTP_PATH_TIMEOUT,
            "encoding": handshakeEncoding,
        }

        url = proxy(PROXY_SCHEMES)
        if url:
            parsed = urlparse(url)
            if parsed.hostname and parsed.port:
                socksVersion = 4 if parsed.scheme in {"socks4", "socks4a"} else 5
                kwargs.update({
                    "socks_host": parsed.hostname,
                    "socks_port": parsed.port,
                    "socks_version": socksVersion,
                })
                # siosocks 禁止 SOCKS4 传认证，SOCKS5 传了 username 但 password 为 None 会崩溃
                if socksVersion == 5 and (parsed.username is not None or parsed.password is not None):
                    kwargs["username"] = unquote(parsed.username or "")
                    kwargs["password"] = unquote(parsed.password or "")

        for index, (port, mode) in enumerate(attempts):
            sslCtx = None
            if mode != "plain":
                sslCtx = ssl.create_default_context(cafile=certifi.where())
                if not cfg.shouldVerifySsl.value:
                    sslCtx.check_hostname = False
                    sslCtx.verify_mode = ssl.CERT_NONE
            client = aioftp.Client(
                **kwargs,
                ssl=sslCtx if mode == "implicit" else None,
            )
            try:
                await client.connect(self.host, port)
                if mode == "explicit":
                    await client.upgrade_to_tls(sslCtx)
                break
            except Exception as e:
                client.close()
                if isinstance(e, ssl.SSLCertVerificationError) or index == len(attempts) - 1:
                    raise toTaskError(e) from e
                logger.info(
                    "{}://{}:{} 使用 {} TLS 连接失败，尝试下一种模式: {}",
                    scheme, self.host, port, mode, repr(e),
                )

        try:
            await client.login(self.username, self.password)
            if self.encoding == "utf-8":
                # IIS / Serv-U 默认按本地代码页工作，需每条连接显式开启 UTF-8
                with suppress(aioftp.StatusCodeError):
                    await client.command("OPTS UTF8 ON", "2xx")
            client.encoding = self.encoding
            return client
        except Exception as e:
            client.close()
            raise toTaskError(e) from e


@dataclass
class FtpSubworker:
    index: int
    start: int
    end: int
    receivedBytes: int = 0

    @property
    def position(self) -> int:
        return self.start + self.receivedBytes


@dataclass(kw_only=True)
class FtpFile(TaskFile):
    remotePath: str

    def __post_init__(self) -> None:
        self.remotePath = toPosixPath(self.remotePath)
        self.relativePath = toPosixPath(self.relativePath)


@dataclass(kw_only=True)
class FtpStep(TaskStep):
    fileIndex: int
    remotePath: str
    fileSize: int = 0
    canUseRangeRequests: bool = False
    isAccelerated: bool = False
    subworkerCount: int = 8

    @property
    def canPause(self) -> bool:
        return self.canUseRangeRequests

    @property
    def outputPath(self) -> str:
        return toPosixPath(self.task.toFilePath(self.fileIndex))

    @property
    def recordPath(self) -> Path:
        return Path(f"{self.outputPath}.ghd")

    def setOptions(self, options: dict) -> None:
        if "subworkerCount" in options:
            self.subworkerCount = options["subworkerCount"]

    def setStatus(self, status: TaskStatus) -> None:
        if status == TaskStatus.COMPLETED and self.fileSize > 0:
            self.receivedBytes = self.fileSize
        super().setStatus(status)

    @classmethod
    def fromFile(cls, file: TaskFile, task: Task) -> FtpStep:
        ftpFile: FtpFile = file
        return cls(
            stepIndex=file.index + 1,
            fileIndex=file.index,
            remotePath=ftpFile.remotePath,
            fileSize=file.size,
            canUseRangeRequests=True,
            subworkerCount=cfg.preBlockNum.value,
        )

    def _loadRecord(self) -> list[FtpSubworker]:
        if not self.recordPath.exists():
            return []
        try:
            subworkers = []
            with open(self.recordPath, "rb") as f:
                index = 0
                while data := f.read(24):
                    start, position, end = unpack("<QQQ", data)
                    subworkers.append(FtpSubworker(
                        index=index, start=start, end=end,
                        receivedBytes=position - start,
                    ))
                    index += 1
            return subworkers
        except Exception as e:
            logger.opt(exception=e).error("恢复 FTP 下载分片失败 {}", self.outputPath)
            return []

    def _buildSubworkers(self) -> list[FtpSubworker]:
        if not self.canUseRangeRequests:
            return [FtpSubworker(index=0, start=0, end=SpecialFileSize.NOT_SUPPORTED)]

        if self.fileSize <= 0:
            return [FtpSubworker(index=0, start=0, end=SpecialFileSize.UNKNOWN)]

        count = min(self.subworkerCount, self.fileSize)
        chunkSize = self.fileSize // count
        if chunkSize <= 0:
            return [FtpSubworker(index=0, start=0, end=max(0, self.fileSize - 1))]

        subworkers = []
        start = 0
        for i in range(count - 1):
            end = start + chunkSize - 1
            subworkers.append(FtpSubworker(index=i, start=start, end=end))
            start = end + 1
        subworkers.append(FtpSubworker(index=count - 1, start=start, end=self.fileSize - 1))
        return subworkers

    def _deleteRecord(self) -> None:
        try:
            if self.recordPath.is_file() or self.recordPath.is_symlink():
                self.recordPath.unlink()
        except Exception as e:
            logger.opt(exception=e).error("删除进度文件失败 {}", self.recordPath)

    def _reassignSubworker(self) -> None:
        if self.task.status != TaskStatus.RUNNING or self.fileSize <= 0:
            return

        slowest = max(self._subworkers, key=lambda sw: sw.end - sw.position + 1)
        remainingBytes = slowest.end - slowest.position + 1
        if remainingBytes < cfg.maxReassignSize.value * 1024:
            return

        base = remainingBytes // 2
        remainder = remainingBytes % 2
        oldEnd = slowest.end
        slowest.end = slowest.position + base + remainder - 1

        newSubworker = FtpSubworker(
            index=len(self._subworkers),
            start=slowest.end + 1,
            end=oldEnd,
        )
        self._subworkers.insert(self._subworkers.index(slowest) + 1, newSubworker)
        self._taskGroup.create_task(self._runSubworker(newSubworker, self._writer))

    def _autoSpeedUp(self) -> None:
        if self.isAccelerated or not cfg.autoSpeedUp.value:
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

        if self._accelCheckTime == 0:
            self._accelInitialWorkers = len(self._subworkers)
            self._accelInitialSpeed = avgSpeed
            self._accelCheckTime = asyncio.get_running_loop().time()
            for _ in range(4):
                self._reassignSubworker()
        else:
            elapsed = asyncio.get_running_loop().time() - self._accelCheckTime
            if elapsed <= 5:
                return

            workerRatio = (len(self._subworkers) - self._accelInitialWorkers) / self._accelInitialWorkers
            speedRatio = (avgSpeed - self._accelInitialSpeed) / self._accelInitialSpeed

            if speedRatio < 0.8 * workerRatio:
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
            self.receivedBytes = sum(sw.receivedBytes for sw in self._subworkers)
            while True:
                if recordFile is not None:
                    data = tuple(
                        val for sw in self._subworkers
                        for val in (sw.start, sw.position, sw.end)
                    )
                    await writer.flush()
                    recordFile.seek(0)
                    recordFile.write(pack("<" + "Q" * len(data), *data))
                    recordFile.flush()
                    recordFile.truncate()

                receivedBytes = sum(sw.receivedBytes for sw in self._subworkers)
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
            self.receivedBytes = sum(sw.receivedBytes for sw in self._subworkers)
            if self.fileSize > 0:
                self.progress = (self.receivedBytes / self.fileSize) * 100
            if recordFile is not None:
                recordFile.close()

    def _closeTransfer(self, client: aioftp.Client | None, stream):
        with suppress(Exception):
            if stream is not None:
                stream.close()
        if client is not None:
            client.close()

    async def _runSubworker(self, subworker: FtpSubworker, writer: FileWriter) -> None:
        ftpTask = self.task

        if self.canUseRangeRequests and self.fileSize <= 0:
            while True:
                client = None
                stream = None
                try:
                    client = await ftpTask.connectionInfo.connect()
                    stream = await client.download_stream(
                        PurePosixPath(self.remotePath),
                        offset=subworker.position,
                    )
                    while True:
                        chunk = await stream.read(65536)
                        if not chunk:
                            return
                        await writer.write(subworker.position, chunk)
                        subworker.receivedBytes += len(chunk)
                        self._reportSpeed(len(chunk))
                        await self._waitForSpeedLimit()
                except Exception as e:
                    if isinstance(e, OSError) and e.errno in FATAL_IO_ERRNO:
                        raise
                    if self.task.status != TaskStatus.RUNNING:
                        raise CancelledError
                    logger.opt(exception=e).error("{} 的未知大小分片连接中断，5 秒后重试", self.outputPath)
                    await asyncio.sleep(FTP_RETRY_DELAY)
                finally:
                    self._closeTransfer(client, stream)

        elif not self.canUseRangeRequests:
            while True:
                client = None
                stream = None
                try:
                    client = await ftpTask.connectionInfo.connect()
                    stream = await client.download_stream(PurePosixPath(self.remotePath))
                    await writer.truncate(0)
                    subworker.receivedBytes = 0
                    while True:
                        chunk = await stream.read(65536)
                        if not chunk:
                            await writer.truncate(subworker.receivedBytes)
                            return
                        await writer.write(subworker.receivedBytes, chunk)
                        subworker.receivedBytes += len(chunk)
                        self._reportSpeed(len(chunk))
                        await self._waitForSpeedLimit()
                except Exception as e:
                    if isinstance(e, OSError) and e.errno in FATAL_IO_ERRNO:
                        raise
                    if self.task.status != TaskStatus.RUNNING:
                        raise CancelledError
                    if subworker.receivedBytes > 0:
                        await writer.truncate(subworker.receivedBytes)
                        raise TaskError("连接已中断，已下载的内容已保留（{detail}）", detail=str(e) or type(e).__name__) from e
                    logger.opt(exception=e).error("{} 不支持断点续传，将在 5 秒后重试", self.outputPath)
                    await asyncio.sleep(FTP_RETRY_DELAY)
                finally:
                    self._closeTransfer(client, stream)

        else:
            while subworker.position <= subworker.end:
                client = None
                stream = None
                try:
                    client = await ftpTask.connectionInfo.connect()
                    stream = await client.download_stream(
                        PurePosixPath(self.remotePath),
                        offset=subworker.position,
                    )
                    while (remaining := subworker.end - subworker.position + 1) > 0:
                        chunk = await stream.read(min(65536, remaining))
                        if not chunk:
                            raise RuntimeError("FTP 数据流提前结束")
                        remaining = subworker.end - subworker.position + 1
                        if remaining <= 0:
                            break
                        view = memoryview(chunk)[:remaining] if len(chunk) > remaining else chunk
                        await writer.write(subworker.position, view)
                        chunkSize = len(view)
                        subworker.receivedBytes += chunkSize
                        self._reportSpeed(chunkSize)
                        await self._waitForSpeedLimit()
                    break
                except Exception as e:
                    if isinstance(e, OSError) and e.errno in FATAL_IO_ERRNO:
                        raise
                    if self.task.status != TaskStatus.RUNNING:
                        raise CancelledError
                    logger.opt(exception=e).error("{} 的分片连接中断，5 秒后重试", self.outputPath)
                    await asyncio.sleep(FTP_RETRY_DELAY)
                finally:
                    self._closeTransfer(client, stream)

            if subworker.position > subworker.end:
                subworker.receivedBytes = subworker.end - subworker.start + 1

            self._reassignSubworker()

    async def run(
        self,
        reportSpeed: Callable[[int], None],
        waitForSpeedLimit: Callable[[], Awaitable[None]],
    ) -> None:
        self._reportSpeed = reportSpeed
        self._waitForSpeedLimit = waitForSpeedLimit
        self._subworkers: list[FtpSubworker] = []
        self._speedHistory: list[int] = []
        self._accelCheckTime = 0.0
        shouldDeleteRecord = False

        restored = False
        if self.canUseRangeRequests:
            loaded = self._loadRecord()
            if loaded:
                self._subworkers = loaded
                restored = True

        if not restored:
            if not self.canUseRangeRequests:
                self._deleteRecord()
            self._subworkers = self._buildSubworkers()

        try:
            async with FileWriter(self.outputPath) as writer:
                self._writer = writer
                if not restored and self.fileSize > 0:
                    try:
                        await writer.truncate(self.fileSize)
                    except Exception as e:
                        logger.opt(exception=e).error("{} 预分配文件大小失败", self.outputPath)

                supervisor = asyncio.create_task(self._supervise(writer))
                try:
                    self._taskGroup = TaskGroup()
                    async with self._taskGroup:
                        for subworker in list(self._subworkers):
                            self._taskGroup.create_task(self._runSubworker(subworker, writer))
                except CancelledError:
                    self.setStatus(TaskStatus.PAUSED)
                    raise
                except ExceptionGroup as eg:
                    for exc in eg.exceptions:
                        if isinstance(exc, OSError) and exc.errno in FATAL_IO_ERRNO:
                            raise TaskError("磁盘空间不足") from eg
                        if isinstance(exc, TaskError):
                            raise exc from eg
                    raise eg.exceptions[0] from eg
                finally:
                    if not supervisor.done():
                        supervisor.cancel()
                    with suppress(CancelledError, OSError):
                        await supervisor

            shouldDeleteRecord = True
        except OSError as e:
            if e.errno in FATAL_IO_ERRNO:
                raise TaskError("磁盘空间不足") from e
            raise
        finally:
            self._writer = None
            if shouldDeleteRecord:
                self._deleteRecord()


@dataclass(kw_only=True, eq=False)
class FtpTask(Task):
    packId: str = "ftp"
    canEdit = True
    fileType = FtpFile
    connectionInfo: FtpConnectionInfo
    sourceType: str = "file"

    def __post_init__(self) -> None:
        if isinstance(self.connectionInfo, dict):
            self.connectionInfo = FtpConnectionInfo(**self.connectionInfo)
        super().__post_init__()
        # 旧存档中被取消勾选的文件没有 Step，按 files 补建
        if self.files:
            existing = {s.fileIndex for s in self.steps}
            for file in self.files:
                if file.index not in existing:
                    self.addStep(FtpStep.fromFile(file, self))

    @property
    def countSelected(self) -> int:
        return sum(1 for file in self.files if file.selected)


