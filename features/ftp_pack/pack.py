from __future__ import annotations

from contextlib import suppress
from pathlib import PurePosixPath
from typing import TYPE_CHECKING
from urllib.parse import unquote, unquote_to_bytes, urlparse

import aioftp
from loguru import logger

from app.i18n import N
from app.models.pack import FeaturePack, TaskParser, UriScheme
from .config import ftpConfig
from app.models.task import Task, TaskError, TaskOptions, SpecialFileSize
from app.platform.filesystem import toSafeFilename
from .task import (
    FTP_DEFAULT_PORT,
    PROXY_SCHEMES,
    FtpConnectionInfo,
    FtpFile,
    FtpStep,
    FtpTask,
    toTaskError,
)

if TYPE_CHECKING:
    from PySide6.QtWidgets import QWidget
    from app.view.cards.draft_cards import DraftCard
    from app.view.cards.task_cards import TaskCard
    from app.view.components.option_cards import OptionCard


async def probePath(client: aioftp.Client, path: PurePosixPath, isFolder: bool) -> tuple[str, int]:
    if path == PurePosixPath("/"):
        return "dir", SpecialFileSize.UNKNOWN
    if isFolder:
        await client.command(f"CWD {path}", "2xx")
        return "dir", SpecialFileSize.UNKNOWN

    # 不少站点禁用 MLST/LIST，且 vsftpd 等要求先切 TYPE I 才允许 SIZE
    await client.command("TYPE I", "200")
    try:
        _, info = await client.command(f"SIZE {path}", "213")
        return "file", max(int(info[-1].strip()), 0) or SpecialFileSize.UNKNOWN
    except aioftp.StatusCodeError as e:
        if not e.received_codes[-1].matches("5xx"):
            raise
        sizeCode = e.received_codes[-1]

    try:
        await client.command(f"CWD {path}", "2xx")
        return "dir", SpecialFileSize.UNKNOWN
    except aioftp.StatusCodeError:
        # 仅在服务器不支持 SIZE（50x）时回退 stat，550 说明路径不存在或无权访问
        if not sizeCode.matches("50x"):
            raise

    info = await client.stat(path)
    if info["type"] in {"dir", "cdir", "pdir"}:
        return "dir", SpecialFileSize.UNKNOWN
    if info["type"] != "file":
        raise TaskError("当前 FTP 路径既不是普通文件，也不是目录")
    return "file", max(int(info.get("size") or 0), 0) or SpecialFileSize.UNKNOWN


class FtpParser(TaskParser):
    priority = 95

    def match(self, options: TaskOptions) -> bool:
        return urlparse(options.url).scheme.lower() in {"ftp", "ftps"}

    async def parse(self, options: TaskOptions) -> Task:
        url = options.url.strip()
        parsed = urlparse(url)
        scheme = parsed.scheme.lower()

        rawPath = unquote_to_bytes(parsed.path or "/")
        try:
            pathText = rawPath.decode("utf-8")
        except UnicodeDecodeError:
            pathText = rawPath.decode("gb18030", errors="replace")
        sourcePath = PurePosixPath(pathText)
        isFolder = pathText.endswith("/")

        username = unquote(parsed.username) if parsed.username else "anonymous"
        password = (
            unquote(parsed.password)
            if parsed.password is not None
            else ("" if parsed.username else "anon@")
        )
        connectionInfo = FtpConnectionInfo(
            scheme=scheme,
            host=parsed.hostname or "",
            port=parsed.port or FTP_DEFAULT_PORT,
            username=username,
            password=password,
            sourcePath=str(sourcePath),
            hasPort=parsed.port is not None,
        )

        for encoding in ("utf-8", "gb18030"):
            connectionInfo.encoding = encoding
            client = await connectionInfo.connect()
            try:
                sourceType, sourceSize = await probePath(client, sourcePath, isFolder)
                if sourceType == "file":
                    files = [FtpFile(
                        index=0,
                        remotePath=str(sourcePath),
                        relativePath=sourcePath.name or "ftp_file",
                        size=sourceSize,
                    )]
                else:
                    files = []
                    async for remotePath, info in client.list(sourcePath, recursive=True):
                        if info["type"] != "file":
                            continue
                        relPath = (
                            str(remotePath.relative_to(sourcePath))
                            if sourcePath in remotePath.parents
                            else remotePath.name
                        )
                        files.append(FtpFile(
                            index=len(files),
                            remotePath=str(remotePath),
                            relativePath=relPath,
                            size=max(int(info.get("size") or 0), 0) or SpecialFileSize.UNKNOWN,
                        ))
                    if not files:
                        raise TaskError("该 FTP 目录中没有可下载的普通文件")

                # REST 1 会留存偏移状态，必须放在 LIST 之后再探测，避免影响目录列表
                try:
                    await client.command("TYPE I", "200")
                    await client.command("REST 1", "350")
                    canUseRangeRequests = True
                except Exception as e:
                    logger.info("FTP 服务器不支持 REST 断点续传: {}", repr(e))
                    canUseRangeRequests = False

                with suppress(Exception):
                    await client.quit()
            except (aioftp.StatusCodeError, UnicodeDecodeError, ValueError) as e:
                # aioftp 的 parse_list_line 会把解码失败包成 ValueError
                if encoding == "utf-8" and (
                    isinstance(e, (UnicodeDecodeError, ValueError))
                    or (not str(sourcePath).isascii() and e.received_codes[-1].matches("550"))
                ):
                    continue
                raise toTaskError(e) from e
            except Exception as e:
                raise toTaskError(e) from e
            finally:
                client.close()

            if len(files) == 1:
                name = toSafeFilename(PurePosixPath(files[0].relativePath).name, fallback="ftp_download")
            else:
                name = toSafeFilename(sourcePath.name or connectionInfo.host, fallback="ftp_download")

            steps = [
                FtpStep(
                    stepIndex=i + 1,
                    fileIndex=file.index,
                    remotePath=file.remotePath,
                    fileSize=file.size,
                    canUseRangeRequests=canUseRangeRequests,
                    subworkerCount=options.subworkerCount,
                )
                for i, file in enumerate(files)
            ]
            return FtpTask(
                name=name,
                url=url,
                fileSize=sum(f.size for f in files),
                outputFolder=options.outputFolder,
                steps=steps,
                connectionInfo=connectionInfo,
                sourceType=sourceType,
                files=files,
            )

        raise AssertionError("unreachable")


class FtpPack(FeaturePack):
    packId = "ftp"
    capturedLinks = N("FtpPack", "FTP / FTPS 链接")
    config = ftpConfig
    proxySchemes = PROXY_SCHEMES
    parsers = [FtpParser]

    def taskCardClass(self, task: Task) -> type[TaskCard] | None:
        from .cards import FtpTaskCard
        return FtpTaskCard

    def draftCardClass(self, task: Task) -> type[DraftCard] | None:
        from .cards import FtpDraftCard
        return FtpDraftCard

    def uriSchemes(self) -> list[UriScheme]:
        return [UriScheme("ftp", "FTP"), UriScheme("ftps", "FTPS")]

    def optionCards(self, task: Task, parent: QWidget | None = None) -> list[OptionCard]:
        from app.view.components.option_cards import OutputFolderCard, SubworkerCountCard
        step = task.steps[0] if task.steps else None
        if step is None:
            return []
        return [
            OutputFolderCard(parent, initial=task.outputFolder),
            SubworkerCountCard(parent, initial=step.subworkerCount),
        ]
