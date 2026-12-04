from __future__ import annotations

from pathlib import Path
from struct import pack

import aioftp
import pytest

from app.models.task import SpecialFileSize, TaskStatus
from features.ftp_pack.task import FtpConnectionInfo, FtpFile, FtpStep, FtpTask
from tests.helpers import buildFileContent, runStep


@pytest.fixture
async def startFtpServer(tmp_path):
    servers = []

    async def start(files: dict[str, bytes]):
        root = tmp_path / f"ftp_root_{len(servers)}"
        root.mkdir(parents=True, exist_ok=True)
        for name, data in files.items():
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)

        server = aioftp.Server([aioftp.User("anonymous", "anon@", base_path=root)])
        await server.start("127.0.0.1", 0)
        servers.append(server)
        port = server.server.sockets[0].getsockname()[1]
        return port

    yield start

    for server in servers:
        await server.close()


def buildFtpTask(port: int, tmp_path: Path, *, remoteName: str = "test.bin", fileSize: int,
                 subworkerCount: int = 2) -> tuple[FtpTask, FtpStep]:
    step = FtpStep(
        stepIndex=1,
        fileIndex=0,
        remotePath=f"/{remoteName}",
        fileSize=fileSize,
        canUseRangeRequests=True,
        subworkerCount=subworkerCount,
    )
    task = FtpTask(
        name=remoteName,
        url=f"ftp://127.0.0.1:{port}/{remoteName}",
        outputFolder=tmp_path,
        fileSize=fileSize,
        steps=[step],
        files=[FtpFile(index=0, remotePath=f"/{remoteName}", relativePath=remoteName, size=fileSize)],
        connectionInfo=FtpConnectionInfo(
            scheme="ftp",
            host="127.0.0.1",
            port=port,
            username="anonymous",
            password="anon@",
            sourcePath=f"/{remoteName}",
            hasPort=True,
        ),
    )
    task.setStatus(TaskStatus.RUNNING)
    return task, step


def createRecord(path: Path, *subworkers: tuple[int, int, int]) -> None:
    Path(f"{path}.ghd").write_bytes(b"".join(pack("<QQQ", *subworker) for subworker in subworkers))


async def test_resume_writes_only_missing_bytes(startFtpServer, tmp_path):
    content = buildFileContent(1000)
    port = await startFtpServer({"test.bin": content})
    path = tmp_path / "test.bin"
    path.write_bytes(content[:700] + bytes(300))
    createRecord(path, (0, 500, 499), (500, 700, 999))
    _, step = buildFtpTask(port, tmp_path, fileSize=1000, subworkerCount=2)

    await runStep(step)

    assert path.read_bytes() == content
    assert not Path(f"{path}.ghd").exists()


@pytest.mark.parametrize(("existingSize", "record"), [
    (None, ((0, 100, 99),)),
    (0, ((0, 100, 99),)),
    (None, ((0, 50, 99),)),
    (20, ((0, 50, 99),)),
    (200, ((0, 50, 99),)),
])
async def test_resume_starts_over_when_target_file_is_missing_or_mismatched(startFtpServer, tmp_path, existingSize,
                                                                           record):
    content = buildFileContent(100)
    port = await startFtpServer({"test.bin": content})
    path = tmp_path / "test.bin"
    if existingSize is not None:
        path.write_bytes(b"\xaa" * existingSize)
    createRecord(path, *record)
    task, step = buildFtpTask(port, tmp_path, fileSize=100, subworkerCount=2)

    await runStep(step)

    assert task.status == TaskStatus.COMPLETED
    assert path.read_bytes() == content
    assert not Path(f"{path}.ghd").exists()


@pytest.mark.parametrize("recordBytes", [
    b"\xff" * 7,
    pack("<QQQ", 0, 50, 59) + pack("<QQQ", 50, 60, 99),
    pack("<QQQ", 0, 40, 39) + pack("<QQQ", 50, 50, 99),
    pack("<QQQ", 0, 60, 49) + pack("<QQQ", 50, 50, 99),
])
async def test_resume_starts_over_when_record_is_invalid(startFtpServer, tmp_path, recordBytes):
    content = buildFileContent(100)
    port = await startFtpServer({"test.bin": content})
    path = tmp_path / "test.bin"
    path.write_bytes(bytes(100))
    Path(f"{path}.ghd").write_bytes(recordBytes)
    _, step = buildFtpTask(port, tmp_path, fileSize=100, subworkerCount=2)

    await runStep(step)

    assert path.read_bytes() == content
    assert not Path(f"{path}.ghd").exists()


@pytest.mark.parametrize("existingBytes", ["prefix", b"", b"short", None])
async def test_resume_unknown_size_validates_target_file(startFtpServer, tmp_path, existingBytes):
    content = buildFileContent(1000)
    port = await startFtpServer({"test.bin": content})
    path = tmp_path / "test.bin"
    if existingBytes == "prefix":
        path.write_bytes(content[:400])
    elif existingBytes is not None:
        path.write_bytes(existingBytes)
    createRecord(path, (0, 400, 0))
    _, step = buildFtpTask(port, tmp_path, fileSize=SpecialFileSize.UNKNOWN, subworkerCount=1)

    await runStep(step)

    assert path.read_bytes() == content
    assert not Path(f"{path}.ghd").exists()
