from __future__ import annotations

import errno
from pathlib import Path
from struct import pack

import pytest
from aiohttp import web

from app.models.task import TaskError, TaskStatus
from app.platform.file_writer import FileWriter
from github_pack.pack import GitHubHttpTaskStep
from http_pack import task as httpTaskModule
from http_pack.task import HttpTask
from tests.helpers import buildFileContent, buildRangeHandler, runStep


async def test_fallback_resumes_progress_on_next_proxy_site(startServer, tmp_path):
    content = buildFileContent(1000)
    backupRanges: list[str] = []

    async def primaryFailing(request: web.Request) -> web.Response:
        return web.Response(status=403, text="Forbidden")

    backupHandler = buildRangeHandler(content)

    async def backupRecording(request: web.Request) -> web.StreamResponse:
        backupRanges.append(request.headers.get("Range", ""))
        return await backupHandler(request)

    primaryUrl = await startServer(primaryFailing)
    backupUrl = await startServer(backupRecording)

    path = tmp_path / "test.bin"
    path.write_bytes(content[:700] + bytes(300))
    Path(f"{path}.ghd").write_bytes(pack("<QQQ", 0, 500, 499) + pack("<QQQ", 500, 700, 999))

    step = GitHubHttpTaskStep(
        stepIndex=0,
        url=primaryUrl,
        fileSize=len(content),
        subworkerCount=2,
        canUseRangeRequests=True,
        clientProfile="raw",
        fallbackUrls=[backupUrl],
    )
    task = HttpTask(name="test.bin", url=primaryUrl, outputFolder=tmp_path, fileSize=len(content), steps=[step])
    task.setStatus(TaskStatus.RUNNING)

    await runStep(step)

    assert path.read_bytes() == content
    assert backupRanges == ["bytes=700-999"]
    assert not Path(f"{path}.ghd").exists()


async def test_fallback_stops_on_disk_full_without_consuming_backup_sites(startServer, tmp_path, monkeypatch):
    content = buildFileContent(1000)
    backupHits = 0

    class DiskFullWriter(FileWriter):

        async def write(self, offset: int, data) -> None:
            raise OSError(errno.ENOSPC, "No space left on device")

    async def backupHandler(request: web.Request) -> web.StreamResponse:
        nonlocal backupHits
        backupHits += 1
        return await buildRangeHandler(content)(request)

    monkeypatch.setattr(httpTaskModule, "FileWriter", DiskFullWriter)
    primaryUrl = await startServer(buildRangeHandler(content))
    backupUrl = await startServer(backupHandler)

    step = GitHubHttpTaskStep(
        stepIndex=0,
        url=primaryUrl,
        fileSize=len(content),
        subworkerCount=2,
        canUseRangeRequests=True,
        clientProfile="raw",
        fallbackUrls=[backupUrl],
    )
    task = HttpTask(name="test.bin", url=primaryUrl, outputFolder=tmp_path, fileSize=len(content), steps=[step])
    task.setStatus(TaskStatus.RUNNING)

    with pytest.raises(TaskError, match="磁盘空间不足"):
        await runStep(step)

    assert backupHits == 0
    assert step.fallbackUrls == [backupUrl]
