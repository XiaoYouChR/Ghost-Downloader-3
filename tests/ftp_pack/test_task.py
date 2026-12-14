from __future__ import annotations

import asyncio
import socket
from contextlib import suppress
from dataclasses import dataclass
from urllib.parse import quote

import pytest

from app.models.pack import PackServices
from app.models.task import TaskError, TaskOptions, TaskStatus
from ftp_pack import task as ftpTask
from ftp_pack.pack import FtpPack
from tests.helpers import buildFileContent


@dataclass
class FtpServer:
    files: dict[str, bytes]
    banner: str = "ready"
    encoding: str = "utf-8"
    supportsUtf8: bool = True
    supportsMlst: bool = True
    supportsList: bool = True
    supportsSize: bool = True
    supportsRest: bool = True
    credentials: tuple[str, str] | None = None
    stallBanner: bool = False

    def _children(self, folder: str) -> list[tuple[str, str, int]]:
        prefix = "/" if folder == "/" else folder.rstrip("/") + "/"
        entries: dict[str, tuple[str, int]] = {}
        for path, data in self.files.items():
            if not path.startswith(prefix):
                continue
            rest = path[len(prefix):]
            if "/" in rest:
                entries.setdefault(rest.split("/", 1)[0], ("dir", 0))
            else:
                entries[rest] = ("file", len(data))
        return [(name, kind, size) for name, (kind, size) in sorted(entries.items())]

    def _isDir(self, path: str) -> bool:
        if path == "/":
            return True
        prefix = path.rstrip("/") + "/"
        return any(p.startswith(prefix) for p in self.files)

    async def handleClient(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        encoding = self.encoding
        user = ""
        offset = 0
        dataServers: list[asyncio.Server] = []
        dataConn: asyncio.Future[asyncio.StreamWriter] | None = None

        async def send(line: str) -> None:
            writer.write((line + "\r\n").encode(encoding))
            await writer.drain()

        async def openPassive() -> int:
            nonlocal dataConn
            fut: asyncio.Future[asyncio.StreamWriter] = asyncio.get_running_loop().create_future()
            dataConn = fut

            async def onData(_r: asyncio.StreamReader, w: asyncio.StreamWriter) -> None:
                if not fut.done():
                    fut.set_result(w)

            server = await asyncio.start_server(onData, "127.0.0.1", 0)
            dataServers.append(server)
            return server.sockets[0].getsockname()[1]

        async def transfer(payload: bytes) -> None:
            assert dataConn is not None
            dataWriter = await asyncio.wait_for(dataConn, timeout=5)
            try:
                dataWriter.write(payload)
                await dataWriter.drain()
            except (ConnectionResetError, BrokenPipeError):
                pass
            finally:
                dataWriter.close()
                with suppress(Exception):
                    await dataWriter.wait_closed()

        try:
            if self.stallBanner:
                await reader.read(1)
                return
            await send(f"220 {self.banner}")
            while rawLine := await reader.readline():
                try:
                    line = rawLine.decode(encoding).rstrip("\r\n")
                except UnicodeDecodeError:
                    await send("550 Invalid encoding")
                    continue
                cmd, _, arg = line.partition(" ")
                cmd = cmd.upper()

                if cmd == "USER":
                    user = arg
                    await send("331 Password required")
                elif cmd == "PASS":
                    if self.credentials is not None and (user, arg) != self.credentials:
                        await send("530 Login incorrect")
                    else:
                        await send("230 Logged in")
                elif cmd == "OPTS":
                    if arg.upper() == "UTF8 ON" and self.supportsUtf8:
                        encoding = "utf-8"
                        await send("200 UTF8 set to on")
                    else:
                        await send("502 Command not implemented")
                elif cmd == "TYPE":
                    await send("200 Type set")
                elif cmd == "REST":
                    if self.supportsRest:
                        offset = int(arg)
                        await send(f"350 Restarting at {offset}")
                    else:
                        await send("502 REST not supported")
                elif cmd == "SIZE":
                    if not self.supportsSize:
                        await send("502 SIZE not supported")
                    elif arg in self.files:
                        await send(f"213 {len(self.files[arg])}")
                    else:
                        await send("550 Not a regular file")
                elif cmd == "CWD":
                    if self._isDir(arg):
                        await send("250 Directory changed")
                    else:
                        await send("550 Not a directory")
                elif cmd == "MLST":
                    if not self.supportsMlst:
                        await send("502 MLST not supported")
                    elif arg in self.files:
                        await send(f"250-Listing\r\n type=file;size={len(self.files[arg])}; {arg}\r\n250 End")
                    elif self._isDir(arg):
                        kind = "cdir" if arg == "/" else "dir"
                        await send(f"250-Listing\r\n type={kind}; {arg}\r\n250 End")
                    else:
                        await send("550 No such file")
                elif cmd in {"EPSV", "PASV"}:
                    port = await openPassive()
                    if cmd == "EPSV":
                        await send(f"229 Entering Extended Passive Mode (|||{port}|)")
                    else:
                        await send(f"227 Entering Passive Mode (127,0,0,1,{port >> 8},{port & 255})")
                elif cmd == "MLSD":
                    if not self.supportsMlst:
                        await send("502 MLSD not supported")
                    elif not self._isDir(arg or "/"):
                        await send("550 Not a directory")
                    else:
                        lines = [
                            f"type={kind};size={size}; {name}\r\n"
                            for name, kind, size in self._children(arg or "/")
                        ]
                        await send("150 Opening data connection")
                        await transfer("".join(lines).encode(encoding))
                        await send("226 Transfer complete")
                elif cmd == "LIST":
                    if not self.supportsList:
                        await send("550 LIST denied")
                    elif not self._isDir(arg or "/"):
                        await send("550 Not a directory")
                    else:
                        lines = []
                        for name, kind, size in self._children(arg or "/"):
                            perm = "drwxr-xr-x" if kind == "dir" else "-rw-r--r--"
                            lines.append(f"{perm} 1 owner group {size} Jan 01 00:00 {name}\r\n")
                        await send("150 Opening data connection")
                        await transfer("".join(lines).encode(encoding))
                        await send("226 Transfer complete")
                elif cmd == "RETR":
                    if arg not in self.files:
                        offset = 0
                        await send("550 File not found")
                    else:
                        payload = self.files[arg][offset:]
                        offset = 0
                        await send("150 Opening data connection")
                        await transfer(payload)
                        await send("226 Transfer complete")
                elif cmd == "QUIT":
                    await send("221 Goodbye")
                    break
                else:
                    await send("502 Command not implemented")
        except (ConnectionResetError, BrokenPipeError, asyncio.CancelledError):
            pass
        finally:
            for server in dataServers:
                server.close()
            writer.close()
            with suppress(Exception):
                await writer.wait_closed()


@pytest.fixture
async def startFtpServer():
    servers: list[asyncio.Server] = []

    async def start(ftp: FtpServer) -> int:
        server = await asyncio.start_server(ftp.handleClient, "127.0.0.1", 0)
        servers.append(server)
        return server.sockets[0].getsockname()[1]

    yield start

    for server in servers:
        server.close()
        server.abort_clients()
        await server.wait_closed()


def registerFtpPack(engine):
    engine.featureService.register(
        FtpPack(PackServices(coroutineRunner=engine.coroutineRunner, speedMeter=engine.speedMeter))
    )
    return engine


@pytest.fixture
def engine(startEngine):
    return registerFtpPack(startEngine())


async def parseUrl(engine, url: str, downloadFolder):
    loop = asyncio.get_running_loop()
    future = loop.create_future()
    engine.coroutineRunner.submit(
        engine.featureService.parse(TaskOptions(url=url, outputFolder=downloadFolder)),
        done=lambda task: not future.done() and future.set_result(task),
        failed=lambda err: not future.done() and future.set_exception(err),
    )
    return await future


async def runToDone(engine, task) -> None:
    done = asyncio.Event()
    onDone = lambda t: t is task and done.set()
    engine.taskService.taskCompleted.connect(onDone)
    engine.taskService.taskFailed.connect(onDone)
    try:
        engine.taskService.add(task)
        await asyncio.wait_for(done.wait(), timeout=10)
    finally:
        engine.taskService.taskCompleted.disconnect(onDone)
        engine.taskService.taskFailed.disconnect(onDone)


class TestTransport:
    @pytest.fixture(params=["desktop", "android"])
    def engine(self, request, startEngine):
        return registerFtpPack(startEngine(request.param))

    async def test_run_downloads_file_across_subworkers(self, engine, startFtpServer, downloadFolder):
        content = buildFileContent(200_000)
        port = await startFtpServer(FtpServer(files={"/pub/data.bin": content}))

        task = await parseUrl(engine, f"ftp://127.0.0.1:{port}/pub/data.bin", downloadFolder)
        await runToDone(engine, task)

        assert task.canPause
        assert task.status == TaskStatus.COMPLETED
        assert (downloadFolder / "data.bin").read_bytes() == content
        assert not (downloadFolder / "data.bin.ghd").exists()

    async def test_run_downloads_folder_recursively(self, engine, startFtpServer, downloadFolder):
        a, b = buildFileContent(5_000), buildFileContent(7_000)
        port = await startFtpServer(FtpServer(files={"/pub/a.bin": a, "/pub/sub/b.bin": b}))

        task = await parseUrl(engine, f"ftp://127.0.0.1:{port}/pub", downloadFolder)
        await runToDone(engine, task)

        assert task.status == TaskStatus.COMPLETED
        assert (downloadFolder / "pub" / "a.bin").read_bytes() == a
        assert (downloadFolder / "pub" / "sub" / "b.bin").read_bytes() == b


async def test_run_downloads_utf8_file_after_opts_utf8(engine, startFtpServer, downloadFolder):
    content = buildFileContent(8_000)
    remote = "/pub/报告_✓.txt"
    port = await startFtpServer(
        FtpServer(files={remote: content}, encoding="gbk", supportsUtf8=True),
    )

    url = f"ftp://127.0.0.1:{port}{quote(remote)}"
    task = await parseUrl(engine, url, downloadFolder)
    await runToDone(engine, task)

    assert task.status == TaskStatus.COMPLETED
    assert (downloadFolder / "报告_✓.txt").read_bytes() == content


async def test_run_downloads_file_from_gbk_server(engine, startFtpServer, downloadFolder):
    content = buildFileContent(12_000)
    remote = "/资料/说明.txt"
    port = await startFtpServer(
        FtpServer(
            files={remote: content},
            banner="欢迎访问文件服务器",
            encoding="gbk",
            supportsUtf8=False,
            supportsMlst=False,
            supportsSize=False,
        ),
    )

    gbkQuoted = quote(remote.encode("gb18030"))
    task = await parseUrl(engine, f"ftp://127.0.0.1:{port}{gbkQuoted}", downloadFolder)
    await runToDone(engine, task)

    assert task.status == TaskStatus.COMPLETED
    assert (downloadFolder / "说明.txt").read_bytes() == content


async def test_run_downloads_file_via_size_when_mlst_and_list_fail(engine, startFtpServer, downloadFolder):
    content = buildFileContent(16_000)
    port = await startFtpServer(
        FtpServer(
            files={"/drop/archive.bin": content},
            supportsMlst=False,
            supportsList=False,
            supportsSize=True,
        ),
    )

    task = await parseUrl(engine, f"ftp://127.0.0.1:{port}/drop/archive.bin", downloadFolder)
    await runToDone(engine, task)

    assert task.name == "archive.bin"
    assert task.fileSize == len(content)
    assert task.status == TaskStatus.COMPLETED
    assert (downloadFolder / "archive.bin").read_bytes() == content


async def test_run_downloads_file_without_rest_support(engine, startFtpServer, downloadFolder):
    content = buildFileContent(50_000)
    port = await startFtpServer(FtpServer(files={"/pub/stream.bin": content}, supportsRest=False))

    task = await parseUrl(engine, f"ftp://127.0.0.1:{port}/pub/stream.bin", downloadFolder)
    assert not task.steps[0].canPause
    await runToDone(engine, task)

    assert task.status == TaskStatus.COMPLETED
    assert (downloadFolder / "stream.bin").read_bytes() == content


async def test_parse_invalid_credentials_fails(engine, startFtpServer, downloadFolder):
    port = await startFtpServer(FtpServer(files={"/a.bin": b"x"}, credentials=("alice", "secret")))

    with pytest.raises(TaskError, match="登录认证失败"):
        await parseUrl(engine, f"ftp://alice:wrong@127.0.0.1:{port}/a.bin", downloadFolder)


async def test_parse_refused_connection_fails(engine, downloadFolder):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        closedPort = s.getsockname()[1]

    with pytest.raises(TaskError, match="FTP 错误"):
        await parseUrl(engine, f"ftp://127.0.0.1:{closedPort}/a.bin", downloadFolder)


async def test_parse_stalled_server_times_out(engine, startFtpServer, downloadFolder, monkeypatch):
    monkeypatch.setattr(ftpTask, "FTP_CONNECTION_TIMEOUT", 0.2)
    monkeypatch.setattr(ftpTask, "FTP_SOCKET_TIMEOUT", 0.2)
    port = await startFtpServer(FtpServer(files={"/a.bin": b"x"}, stallBanner=True))

    with pytest.raises(TaskError, match="超时"):
        await asyncio.wait_for(
            parseUrl(engine, f"ftp://127.0.0.1:{port}/a.bin", downloadFolder),
            timeout=3,
        )
