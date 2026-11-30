from __future__ import annotations

from pathlib import Path
from struct import pack

from aiohttp import web

from app.models.task import TaskStatus
from github_pack.pack import GitHubHttpTaskStep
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
