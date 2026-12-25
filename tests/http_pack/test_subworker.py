from __future__ import annotations

import asyncio
from contextlib import suppress
import gzip
from pathlib import Path
from struct import pack

import pytest
from aiohttp import web

from app.models.task import SpecialFileSize, Task, TaskError, TaskStatus
from features.http_pack.task import HttpTask, HttpTaskStep
from tests.helpers import buildFileContent, buildRangeHandler, runStep


def buildStep(url: str, tmp_path: Path, *, fileSize: int, subworkerCount: int = 2,
             canUseRangeRequests: bool = True, userAgent: str = "") -> tuple[HttpTask, HttpTaskStep]:
    step = HttpTaskStep(stepIndex=0, url=url, fileSize=fileSize, subworkerCount=subworkerCount,
                        canUseRangeRequests=canUseRangeRequests, userAgent=userAgent, clientProfile="raw")
    task = HttpTask(name="test.bin", url=url, outputFolder=tmp_path, fileSize=fileSize, steps=[step])
    task.setStatus(TaskStatus.RUNNING)
    return task, step


def buildRangeRecorder(handler, ranges: list[str]):
    async def recording(request: web.Request) -> web.StreamResponse:
        ranges.append(request.headers.get("Range", ""))
        return await handler(request)
    return recording


def createRecord(path: Path, *subworkers: tuple[int, int, int]) -> None:
    Path(f"{path}.ghd").write_bytes(b"".join(pack("<QQQ", *subworker) for subworker in subworkers))


def buildFullBodyHandler(content: bytes):
    async def handler(request: web.Request) -> web.Response:
        return web.Response(body=content, headers={"Content-Length": str(len(content))})
    return handler


@pytest.mark.asyncio(loop_factories=["asyncio", "uvloop"])
@pytest.mark.parametrize("subworkerCount", [1, 2, 10])
async def test_run_writes_served_file(startServer, tmp_path, subworkerCount):
    content = buildFileContent(1000)
    url = await startServer(buildRangeHandler(content))
    task, step = buildStep(url, tmp_path, fileSize=1000, subworkerCount=subworkerCount)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_fails_on_403(startServer, tmp_path):
    async def forbidden(request):
        return web.Response(status=403, text="Forbidden")

    url = await startServer(forbidden)
    task, step = buildStep(url, tmp_path, fileSize=100, subworkerCount=1)

    with pytest.raises(TaskError, match="403"):
        await runStep(step)


async def test_run_without_range_support_fetches_whole_file(startServer, tmp_path):
    content = buildFileContent(500)
    url = await startServer(buildFullBodyHandler(content))
    task, step = buildStep(url, tmp_path, fileSize=500, subworkerCount=1, canUseRangeRequests=False)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_finishes_when_server_sends_trailers(startServer, tmp_path):
    content = buildFileContent(500)

    async def chunkedWithTrailers(request: web.Request) -> web.Response:
        # aiohttp 不支持发送 trailer，只能直接写原始响应
        request.transport.write(
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nTrailer: x-checksum\r\nConnection: close\r\n\r\n"
            + f"{len(content):x}\r\n".encode() + content + b"\r\n0\r\nx-checksum: abc\r\n\r\n"
        )
        request.transport.close()
        return web.Response()

    url = await startServer(chunkedWithTrailers)
    task, step = buildStep(url, tmp_path, fileSize=500, subworkerCount=1, canUseRangeRequests=False)

    async with asyncio.timeout(3):
        await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_finish_keeps_received_stream_as_file(startServer, tmp_path):
    async def endless(request: web.Request) -> web.StreamResponse:
        response = web.StreamResponse(status=200)
        response.enable_chunked_encoding()
        await response.prepare(request)
        while True:
            await response.write(b"x" * 1024)
            await asyncio.sleep(0.01)

    url = await startServer(endless)
    task, step = buildStep(url, tmp_path, fileSize=SpecialFileSize.UNKNOWN, subworkerCount=1,
                           canUseRangeRequests=False)
    run = asyncio.create_task(runStep(step))
    path = tmp_path / "test.bin"
    while step.receivedBytes == 0:
        await asyncio.sleep(0.01)

    step.finish()
    async with asyncio.timeout(3):
        await run

    assert task.status == TaskStatus.COMPLETED
    content = path.read_bytes()
    assert content and content == b"x" * len(content)


async def test_run_falls_back_when_range_is_ignored(startServer, tmp_path):
    content = buildFileContent(500)
    url = await startServer(buildFullBodyHandler(content))
    task, step = buildStep(url, tmp_path, fileSize=500, subworkerCount=2)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_sends_user_agent_on_every_request(startServer, tmp_path):
    userAgents = []
    content = buildFileContent(40_000)
    handler = buildSlowHandler(content)

    async def recording(request):
        userAgents.append(request.headers.get("User-Agent"))
        return await handler(request)

    url = await startServer(recording)
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=2, userAgent="GhostTest/1.0")

    await runStep(step)

    assert userAgents.count("GhostTest/1.0") == len(userAgents) >= 2


async def test_run_reports_speed_adding_up_to_file_size(startServer, tmp_path):
    content = buildFileContent(1000)
    url = await startServer(buildRangeHandler(content))
    task, step = buildStep(url, tmp_path, fileSize=1000, subworkerCount=2)

    assert sum(await runStep(step)) == 1000


async def test_run_splits_slow_range_when_another_finishes(startServer, tmp_path):
    size = 2_000_000
    content = buildFileContent(size)
    ranges = []
    slowHalfStarted = asyncio.Event()

    async def slowSecondHalf(request: web.Request) -> web.StreamResponse:
        ranges.append(request.headers.get("Range", ""))
        if "Range" not in request.headers:
            # 回环上 1 MB 只需几毫秒，比新连接还快；真实网络中慢分片早已开始收数据
            response = web.StreamResponse(status=200, headers={"Content-Length": str(size)})
            await response.prepare(request)
            await slowHalfStarted.wait()
            await response.write(content)
            return response
        if request.headers["Range"] != f"bytes={size // 2}-{size - 1}":
            return await buildRangeHandler(content)(request)
        response = web.StreamResponse(status=206, headers={
            "Content-Range": f"bytes {size // 2}-{size - 1}/{size}", "Content-Length": str(size // 2)})
        await response.prepare(request)
        for offset in range(size // 2, size, 65536):
            await response.write(content[offset:min(offset + 65536, size)])
            await asyncio.sleep(0.05)
            slowHalfStarted.set()
        return response

    url = await startServer(slowSecondHalf)
    task, step = buildStep(url, tmp_path, fileSize=size, subworkerCount=2)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert len(ranges) > 2


@pytest.mark.asyncio(loop_factories=["asyncio", "uvloop"])
async def test_resume_requests_only_missing_bytes(startServer, tmp_path):
    content = buildFileContent(1000)
    ranges = []
    url = await startServer(buildRangeRecorder(buildRangeHandler(content), ranges))
    path = tmp_path / "test.bin"
    path.write_bytes(content[:700] + bytes(300))
    createRecord(path, (0, 500, 499), (500, 700, 999))
    task, step = buildStep(url, tmp_path, fileSize=1000, subworkerCount=2)

    await runStep(step)

    assert path.read_bytes() == content
    assert ranges == ["bytes=700-999"]
    assert not Path(f"{path}.ghd").exists()


@pytest.mark.parametrize("subworkerCount", [1, 4])
async def test_resume_with_new_thread_count_keeps_finished_bytes(startServer, tmp_path, subworkerCount):
    content = buildFileContent(1000)
    ranges = []
    url = await startServer(buildRangeRecorder(buildRangeHandler(content), ranges))
    path = tmp_path / "test.bin"
    path.write_bytes(content[:500] + bytes(500))
    createRecord(path, (0, 500, 499), (500, 500, 999))
    task, step = buildStep(url, tmp_path, fileSize=1000, subworkerCount=subworkerCount)

    await runStep(step)

    assert path.read_bytes() == content
    assert all(int(r.removeprefix("bytes=").split("-")[0]) >= 500 for r in ranges)


@pytest.mark.parametrize("record, fileSize", [
    (b"\xff" * 7, 1000),
    (pack("<QQQ", 0, 450, 494) + pack("<QQQ", 495, 495, 989), 990),
])
async def test_resume_from_unusable_record_starts_over(startServer, tmp_path, record, fileSize):
    content = buildFileContent(1000)
    url = await startServer(buildRangeHandler(content))
    path = tmp_path / "test.bin"
    path.write_bytes(bytes(1000))
    Path(f"{path}.ghd").write_bytes(record)
    task, step = buildStep(url, tmp_path, fileSize=fileSize, subworkerCount=2)

    await runStep(step)

    assert path.read_bytes() == content


async def test_run_corrects_size_from_browser(startServer, tmp_path):
    content = buildFileContent(1000)
    url = await startServer(buildRangeHandler(content))
    task, step = buildStep(url, tmp_path, fileSize=990, subworkerCount=4)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert task.fileSize == 1000


async def test_run_segment_keeps_its_size(startServer, tmp_path):
    content = buildFileContent(1000)
    url = await startServer(buildRangeHandler(content))
    step = HttpTaskStep(stepIndex=0, url=url, fileSize=300, httpByteOffset=200,
                        subworkerCount=2, canUseRangeRequests=True, clientProfile="raw")
    task = Task(name="test.bin", url=url, packId="ffmpeg", outputFolder=tmp_path, fileSize=300, steps=[step])
    task.setStatus(TaskStatus.RUNNING)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content[200:500]
    assert step.fileSize == 300


def buildSlowHandler(content: bytes, *, hasLength: bool = True):
    async def handler(request: web.Request) -> web.StreamResponse:
        rangeHeader = request.headers.get("Range")
        if rangeHeader is None:
            start, end, status, headers = 0, len(content) - 1, 200, {}
        else:
            first, _, last = rangeHeader.removeprefix("bytes=").partition("-")
            start, end, status = int(first), int(last) if last else len(content) - 1, 206
            headers = {"Content-Range": f"bytes {start}-{end}/{len(content)}"}
        response = web.StreamResponse(status=status, headers=headers)
        if hasLength:
            response.content_length = end - start + 1
        else:
            response.enable_chunked_encoding()
        await response.prepare(request)
        for offset in range(start, end + 1, 1024):
            await response.write(content[offset:min(offset + 1024, end + 1)])
            await asyncio.sleep(0.005)
        return response
    return handler


async def test_run_writes_original_bytes_when_range_counts_compressed_bytes(startServer, tmp_path):
    # https://github.com/XiaoYouChR/Ghost-Downloader-3/issues/888
    content = buildFileContent(20_000)
    compressed = gzip.compress(content)
    fullBody = buildSlowHandler(content, hasLength=False)
    compressedRange = buildRangeHandler(compressed)

    async def handler(request: web.Request) -> web.StreamResponse:
        if "Range" in request.headers:
            return await compressedRange(request)
        return await fullBody(request)

    url = await startServer(handler)
    task, step = buildStep(url, tmp_path, fileSize=len(compressed), subworkerCount=4)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_writes_original_bytes_when_range_total_disagrees(startServer, tmp_path):
    content = buildFileContent(20_000)
    compressed = gzip.compress(content)
    fullBody = buildSlowHandler(content)
    compressedRange = buildRangeHandler(compressed)

    async def handler(request: web.Request) -> web.StreamResponse:
        if "Range" in request.headers:
            return await compressedRange(request)
        return await fullBody(request)

    url = await startServer(handler)
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=4)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_sends_one_request_per_subworker(startServer, tmp_path):
    content = buildFileContent(40_000)
    ranges = []
    url = await startServer(buildRangeRecorder(buildSlowHandler(content), ranges))
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=4)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert len(ranges) == 4


async def test_run_finishes_without_waiting_when_server_rejects_extra_requests(startServer, tmp_path):
    # EdgeOne 限流时返回 567
    content = buildFileContent(40_000)
    slow = buildSlowHandler(content)
    requestCount = 0

    async def rateLimited(request: web.Request) -> web.StreamResponse:
        nonlocal requestCount
        requestCount += 1
        if requestCount in {3, 4}:
            return web.Response(status=567, text="<html>blocked</html>")
        return await slow(request)

    url = await startServer(rateLimited)
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=4)

    async with asyncio.timeout(4):
        await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_retries_first_request_after_server_error(startServer, tmp_path):
    content = buildFileContent(1000)
    handler = buildRangeHandler(content)
    requestCount = 0

    async def failingOnce(request: web.Request) -> web.StreamResponse:
        nonlocal requestCount
        requestCount += 1
        if requestCount == 1:
            return web.Response(status=503, text="busy")
        return await handler(request)

    url = await startServer(failingOnce)
    task, step = buildStep(url, tmp_path, fileSize=1000, subworkerCount=2)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_writes_file_when_content_range_has_non_ascii_digits(startServer, tmp_path):
    content = buildFileContent(1000)
    fullBody = buildFullBodyHandler(content)

    async def handler(request: web.Request) -> web.StreamResponse:
        if "Range" not in request.headers:
            return await fullBody(request)
        first, _, last = request.headers["Range"].removeprefix("bytes=").partition("-")
        body = content[int(first):int(last) + 1]
        # aiohttp 无法发送非 ASCII 响应头
        request.transport.write(
            f"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {first}-{last}/1".encode()
            + b"\xb2\r\n" + f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode() + body
        )
        request.transport.close()
        return web.Response()

    url = await startServer(handler)
    task, step = buildStep(url, tmp_path, fileSize=1000, subworkerCount=2)

    async with asyncio.timeout(4):
        await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_keeps_received_bytes_when_lengthless_response_breaks(startServer, tmp_path):
    content = buildFileContent(20_000)
    compressed = gzip.compress(content)
    compressedRange = buildRangeHandler(compressed)
    fullGets = 0

    async def breaksOnce(request: web.Request) -> web.StreamResponse:
        nonlocal fullGets
        if "Range" in request.headers:
            return await compressedRange(request)
        fullGets += 1
        response = web.StreamResponse()
        response.enable_chunked_encoding()
        await response.prepare(request)
        await response.write(content[:5000])
        request.transport.close()
        return response

    url = await startServer(breaksOnce)
    task, step = buildStep(url, tmp_path, fileSize=len(compressed), subworkerCount=4)

    with pytest.raises(TaskError, match="连接已中断"):
        await runStep(step)

    assert fullGets == 1
    assert step.receivedBytes == 5000
    assert (tmp_path / "test.bin").read_bytes() == content[:5000]


async def test_run_keeps_received_bytes_when_non_range_stream_breaks(startServer, tmp_path):
    content = buildFileContent(8000)
    requests = 0

    async def liveEnded(request: web.Request) -> web.StreamResponse:
        nonlocal requests
        requests += 1
        if requests > 1:
            return web.Response(status=404)
        response = web.StreamResponse(status=200)
        response.enable_chunked_encoding()
        await response.prepare(request)
        await response.write(content)
        request.transport.close()
        return response

    url = await startServer(liveEnded)
    task, step = buildStep(url, tmp_path, fileSize=SpecialFileSize.UNKNOWN, subworkerCount=1,
                           canUseRangeRequests=False)

    with pytest.raises(TaskError, match="连接已中断"):
        await runStep(step)

    assert requests == 1
    assert step.receivedBytes == len(content)
    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_does_not_truncate_existing_file_on_permanent_error(startServer, tmp_path):
    existing = buildFileContent(4096)
    path = tmp_path / "test.bin"
    path.write_bytes(existing)

    async def gone(request: web.Request) -> web.Response:
        return web.Response(status=404)

    url = await startServer(gone)
    task, step = buildStep(url, tmp_path, fileSize=SpecialFileSize.UNKNOWN, subworkerCount=1,
                           canUseRangeRequests=False)

    with pytest.raises(TaskError, match="404"):
        await runStep(step)

    assert path.read_bytes() == existing


async def test_run_stops_speed_up_when_server_rejects_new_connections(startServer, tmp_path):
    # 自动加速约每 10 秒判定一次，24 MB 保证在精确 50ms 定时器的 Linux/macOS 上也越过第二次脉冲窗口
    content = buildFileContent(24 * 1024 * 1024)
    requestCount = rejectedCount = 0

    async def steadyThenRejecting(request: web.Request) -> web.StreamResponse:
        nonlocal requestCount, rejectedCount
        requestCount += 1
        if requestCount > 2:
            rejectedCount += 1
            return web.Response(status=567, text="<html>blocked</html>")
        first, _, last = request.headers.get("Range", "bytes=0-").removeprefix("bytes=").partition("-")
        start, end = int(first), int(last) if last else len(content) - 1
        headers = {"Content-Range": f"bytes {start}-{end}/{len(content)}"} if "Range" in request.headers else {}
        response = web.StreamResponse(status=206 if headers else 200, headers=headers)
        response.content_length = end - start + 1
        await response.prepare(request)
        for offset in range(start, end + 1, 32768):
            await response.write(content[offset:min(offset + 32768, end + 1)])
            await asyncio.sleep(0.05)
        return response

    url = await startServer(steadyThenRejecting)
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=2)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert step.isAccelerated is True
    assert 0 < rejectedCount <= 4


async def test_run_exits_subworker_absorbed_during_write(startServer, tmp_path, monkeypatch):
    from app.platform.file_writer import FileWriter
    from features.http_pack import task as httpTaskModule

    content = buildFileContent(20_000)
    midpoint = len(content) // 2
    rightWriting = asyncio.Event()
    leftAbsorbed = asyncio.Event()

    class CoordinatedWriter(FileWriter):

        async def write(self, offset: int, data) -> None:
            if offset == midpoint and not rightWriting.is_set():
                rightWriting.set()
                await leftAbsorbed.wait()
            await super().write(offset, data)
            if offset < midpoint <= offset + len(data):
                leftAbsorbed.set()

    async def chunkedRange(request: web.Request) -> web.StreamResponse:
        first, _, last = request.headers.get("Range", f"bytes=0-{len(content) - 1}").removeprefix("bytes=").partition("-")
        start, end = int(first), int(last) if last else len(content) - 1
        headers = {"Content-Range": f"bytes {start}-{end}/{len(content)}"} if "Range" in request.headers else {}
        response = web.StreamResponse(status=206 if headers else 200, headers=headers)
        response.content_length = end - start + 1
        await response.prepare(request)
        if start == 0:
            await rightWriting.wait()
        for offset in range(start, end + 1, 4096):
            await response.write(content[offset:min(offset + 4096, end + 1)])
            await asyncio.sleep(0)
        return response

    monkeypatch.setattr(httpTaskModule, "FileWriter", CoordinatedWriter)
    url = await startServer(chunkedRange)
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=2)

    async with asyncio.timeout(3):
        await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_keeps_progress_and_pausable_when_tail_subworker_gets_200(startServer, tmp_path):
    size = 2_000_000
    content = buildFileContent(size)
    fullGets = 0
    slowHalfStarted = asyncio.Event()

    async def tailReturns200(request: web.Request) -> web.StreamResponse:
        nonlocal fullGets
        if "Range" not in request.headers:
            fullGets += 1
            response = web.StreamResponse(status=200, headers={"Content-Length": str(size)})
            await response.prepare(request)
            await slowHalfStarted.wait()
            await response.write(content)
            return response
        if request.headers["Range"] != f"bytes={size // 2}-{size - 1}":
            return web.Response(status=200, body=content, headers={"Content-Length": str(size)})
        response = web.StreamResponse(status=206, headers={
            "Content-Range": f"bytes {size // 2}-{size - 1}/{size}", "Content-Length": str(size // 2)})
        await response.prepare(request)
        for offset in range(size // 2, size, 65536):
            await response.write(content[offset:min(offset + 65536, size)])
            await asyncio.sleep(0.05)
            slowHalfStarted.set()
        return response

    url = await startServer(tailReturns200)
    task, step = buildStep(url, tmp_path, fileSize=size, subworkerCount=2)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert task.canPause is True
    assert fullGets == 1


@pytest.mark.parametrize("lateStatus", [200, 403, 567])
async def test_run_ignores_error_from_subworker_absorbed_in_flight(startServer, tmp_path, lateStatus):
    content = buildFileContent(20_000)
    fullBody = buildFullBodyHandler(content)

    async def lateResponse(request: web.Request) -> web.StreamResponse:
        if "Range" not in request.headers:
            return await fullBody(request)
        await asyncio.sleep(0.2)
        if lateStatus == 200:
            return web.Response(status=200, body=content, headers={"Content-Length": str(len(content))})
        return web.Response(status=lateStatus, text="Forbidden")

    url = await startServer(lateResponse)
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=2)

    async with asyncio.timeout(3):
        await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert task.canPause is True


async def test_run_retries_and_preserves_progress_when_active_subworker_gets_200(startServer, tmp_path):
    content = buildFileContent(20_000)
    rangeAttempts = 0
    secondHalfReceived = asyncio.Event()

    async def glitchOnce(request: web.Request) -> web.StreamResponse:
        nonlocal rangeAttempts
        if "Range" not in request.headers:
            response = web.StreamResponse(status=200, headers={"Content-Length": str(len(content))})
            await response.prepare(request)
            await secondHalfReceived.wait()
            await response.write(content)
            return response
        rangeAttempts += 1
        first, _, last = request.headers["Range"].removeprefix("bytes=").partition("-")
        start, end = int(first), int(last) if last else len(content) - 1
        if rangeAttempts == 1:
            response = web.StreamResponse(status=206, headers={
                "Content-Range": f"bytes {start}-{end}/{len(content)}",
                "Content-Length": str(end - start + 1),
            })
            await response.prepare(request)
            await response.write(content[start:start + 4096])
            await asyncio.sleep(0.05)
            secondHalfReceived.set()
            request.transport.close()
            return response
        if rangeAttempts == 2:
            return web.Response(status=200, body=content, headers={"Content-Length": str(len(content))})
        return await buildRangeHandler(content)(request)

    url = await startServer(glitchOnce)
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=2)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert task.canPause is True
    assert rangeAttempts == 3


async def test_resume_fails_keeping_record_when_server_returns_200(startServer, tmp_path):
    content = buildFileContent(1000)
    url = await startServer(buildFullBodyHandler(content))
    path = tmp_path / "test.bin"
    path.write_bytes(content[:700] + bytes(300))
    createRecord(path, (0, 500, 499), (500, 700, 999))
    task, step = buildStep(url, tmp_path, fileSize=1000, subworkerCount=2)

    with pytest.raises(TaskError, match="范围响应"):
        await runStep(step)

    assert task.canPause is True
    assert Path(f"{path}.ghd").exists()
    assert path.read_bytes()[:700] == content[:700]


async def test_run_keeps_progress_on_unknown_size_range_when_reconnect_gets_200(startServer, tmp_path):
    content = buildFileContent(10_000)
    attempts = 0

    async def unknownSizeWith200Glitch(request: web.Request) -> web.StreamResponse:
        nonlocal attempts
        attempts += 1
        first = int(request.headers["Range"].removeprefix("bytes=").partition("-")[0])
        if attempts == 1:
            response = web.StreamResponse(status=206, headers={"Content-Range": f"bytes {first}-{len(content) - 1}/*"})
            response.content_length = len(content) - first
            await response.prepare(request)
            await response.write(content[first:first + 4000])
            request.transport.close()
            return response
        if attempts == 2:
            return web.Response(status=200, body=content, headers={"Content-Length": str(len(content))})
        body = content[first:]
        return web.Response(
            status=206,
            body=body,
            headers={"Content-Range": f"bytes {first}-{len(content) - 1}/*", "Content-Length": str(len(body))},
        )

    url = await startServer(unknownSizeWith200Glitch)
    task, step = buildStep(url, tmp_path, fileSize=SpecialFileSize.UNKNOWN, subworkerCount=1)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert task.canPause is True
    assert attempts == 3


async def test_resume_keeps_record_when_first_subworker_is_empty_and_gets_200(startServer, tmp_path):
    content = buildFileContent(1000)
    url = await startServer(buildFullBodyHandler(content))
    path = tmp_path / "test.bin"
    path.write_bytes(bytes(500) + content[500:800] + bytes(200))
    createRecord(path, (0, 0, 499), (500, 800, 999))
    task, step = buildStep(url, tmp_path, fileSize=1000, subworkerCount=2)

    with pytest.raises(TaskError, match="范围响应"):
        await runStep(step)

    assert task.canPause is True
    assert Path(f"{path}.ghd").exists()
    assert path.read_bytes()[500:800] == content[500:800]


async def test_run_range_step_does_not_fall_back_to_full_file_on_200(startServer, tmp_path):
    content = buildFileContent(1000)
    url = await startServer(buildFullBodyHandler(content))
    step = HttpTaskStep(stepIndex=0, url=url, fileSize=300, httpByteOffset=200,
                        subworkerCount=2, canUseRangeRequests=True, clientProfile="raw")
    task = Task(name="test.bin", url=url, packId="zip", outputFolder=tmp_path, fileSize=300, steps=[step])
    task.setStatus(TaskStatus.RUNNING)

    with pytest.raises(TaskError, match="范围响应"):
        await runStep(step)

    assert step.canUseRangeRequests is True


async def test_run_single_byte_range_step_reads_only_one_byte(startServer, tmp_path):
    content = buildFileContent(1000)
    url = await startServer(buildRangeHandler(content))
    step = HttpTaskStep(stepIndex=0, url=url, fileSize=1, httpByteOffset=500,
                        subworkerCount=1, canUseRangeRequests=True, clientProfile="raw")
    task = Task(name="test.bin", url=url, packId="zip", outputFolder=tmp_path, fileSize=1, steps=[step])
    task.setStatus(TaskStatus.RUNNING)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content[500:501]


async def test_run_matches_emulation_from_header_user_agent(config, startServer, tmp_path):
    content = buildFileContent(500)
    seen: dict[str, str] = {}

    async def recording(request: web.Request) -> web.StreamResponse:
        seen.update({k.lower(): v for k, v in request.headers.items()})
        return await buildRangeHandler(content)(request)

    url = await startServer(recording)
    chromeUa = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
    )
    step = HttpTaskStep(
        stepIndex=0, url=url, fileSize=500, subworkerCount=1,
        canUseRangeRequests=True, headers={"user-agent": chromeUa},
    )
    task = HttpTask(name="test.bin", url=url, outputFolder=tmp_path, fileSize=500, steps=[step])
    task.setStatus(TaskStatus.RUNNING)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert seen["user-agent"] == chromeUa
    assert '"Google Chrome";v="140"' in seen.get("sec-ch-ua", "")


@pytest.mark.parametrize("clientProfile", ["raw", ""])
async def test_run_overrides_browser_headers_when_user_agent_is_set(config, startServer, tmp_path, clientProfile):
    content = buildFileContent(500)
    seen: dict[str, str] = {}

    async def recording(request: web.Request) -> web.StreamResponse:
        seen.update({k.lower(): v for k, v in request.headers.items()})
        return await buildRangeHandler(content)(request)

    url = await startServer(recording)
    step = HttpTaskStep(
        stepIndex=0, url=url, fileSize=500, subworkerCount=1, canUseRangeRequests=True,
        clientProfile=clientProfile, userAgent="pan.baidu.com",
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36",
            "sec-ch-ua": '"Google Chrome";v="140"',
            "sec-ch-ua-mobile": "?0",
            "cookie": "sid=abc",
            "referer": "https://pan.baidu.com/",
        },
    )
    task = HttpTask(name="test.bin", url=url, outputFolder=tmp_path, fileSize=500, steps=[step])
    task.setStatus(TaskStatus.RUNNING)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert seen["user-agent"] == "pan.baidu.com"
    assert not any(k.startswith("sec-ch-ua") for k in seen)
    assert seen["cookie"] == "sid=abc"
    assert seen["referer"] == "https://pan.baidu.com/"


async def test_run_strips_browser_ua_and_client_hints_when_profile_is_explicit(config, startServer, tmp_path):
    content = buildFileContent(500)
    seen: dict[str, str] = {}

    async def recording(request: web.Request) -> web.StreamResponse:
        seen.update({k.lower(): v for k, v in request.headers.items()})
        return await buildRangeHandler(content)(request)

    url = await startServer(recording)
    step = HttpTaskStep(
        stepIndex=0, url=url, fileSize=500, subworkerCount=1, canUseRangeRequests=True,
        clientProfile="firefox",
        headers={
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36",
            "sec-ch-ua": '"Google Chrome";v="140"',
            "cookie": "sid=abc",
            "referer": "https://origin.example/",
        },
    )
    task = HttpTask(name="test.bin", url=url, outputFolder=tmp_path, fileSize=500, steps=[step])
    task.setStatus(TaskStatus.RUNNING)

    await runStep(step)

    assert (tmp_path / "test.bin").read_bytes() == content
    assert "Firefox/" in seen["user-agent"]
    assert not any(k.startswith("sec-ch-ua") for k in seen)
    assert seen["cookie"] == "sid=abc"
    assert seen["referer"] == "https://origin.example/"


async def test_run_cancels_absorbed_subworker_without_waiting_for_slow_response(startServer, tmp_path):
    content = buildFileContent(20_000)
    fullBody = buildFullBodyHandler(content)
    done = asyncio.Event()

    async def slowSecondRange(request: web.Request) -> web.StreamResponse:
        if "Range" not in request.headers:
            return await fullBody(request)
        with suppress(TimeoutError):
            await asyncio.wait_for(done.wait(), timeout=10)
        return await buildRangeHandler(content)(request)

    url = await startServer(slowSecondRange)
    task, step = buildStep(url, tmp_path, fileSize=len(content), subworkerCount=2)

    try:
        async with asyncio.timeout(2):
            await runStep(step)
    finally:
        done.set()

    assert (tmp_path / "test.bin").read_bytes() == content


async def test_run_splits_slower_range_by_eta(config, startServer, tmp_path):
    size = 3_000_000
    third = size // 3
    content = buildFileContent(size)
    reassignedStarts: list[int] = []
    reassigned = asyncio.Event()

    async def unequalRanges(request: web.Request) -> web.StreamResponse:
        if "Range" not in request.headers:
            response = web.StreamResponse(status=200, headers={"Content-Length": str(size)})
            await response.prepare(request)
            await response.write(content[:third - 100_000])
            await asyncio.sleep(3.3)
            with suppress(ConnectionResetError):
                await response.write(content[third - 100_000:])
            return response

        start = int(request.headers["Range"].removeprefix("bytes=").partition("-")[0])
        if start == third:
            # 先快下 350 KB 使剩余量小于 #2，随后停滞满 2 秒，验证按 ETA 优先拆分它而非按剩余字节拆 #2
            response = web.StreamResponse(status=206, headers={
                "Content-Range": f"bytes {start}-{size - 1}/{size}",
                "Content-Length": str(size - start),
            })
            await response.prepare(request)
            await response.write(content[start:start + 350_000])
            with suppress(TimeoutError):
                await asyncio.wait_for(reassigned.wait(), timeout=6)
            with suppress(ConnectionResetError):
                await response.write(content[start + 350_000:])
            return response
        if start == 2 * third:
            # 剩余量大于 #1，但保持稳定出流
            await asyncio.sleep(1.8)
            response = web.StreamResponse(status=206, headers={
                "Content-Range": f"bytes {start}-{size - 1}/{size}",
                "Content-Length": str(size - start),
            })
            await response.prepare(request)
            offset = start
            while offset < size and not reassigned.is_set():
                end = min(offset + 100_000, size)
                with suppress(ConnectionResetError):
                    await response.write(content[offset:end])
                offset = end
                await asyncio.sleep(0.5)
            if offset < size:
                with suppress(ConnectionResetError):
                    await response.write(content[offset:])
            return response

        reassignedStarts.append(start)
        reassigned.set()
        return await buildRangeHandler(content)(request)

    url = await startServer(unequalRanges)
    task, step = buildStep(url, tmp_path, fileSize=size, subworkerCount=3)

    try:
        async with asyncio.timeout(10):
            await runStep(step)
    finally:
        reassigned.set()

    assert (tmp_path / "test.bin").read_bytes() == content
    assert reassignedStarts and third < reassignedStarts[0] < 2 * third


async def test_run_takes_over_stalled_tail_subworker(config, startServer, tmp_path):
    size = 900_000
    half = size // 2
    content = buildFileContent(size)
    tailInitial = 32_768
    takeoverRanges: list[str] = []
    done = asyncio.Event()

    async def stalledTail(request: web.Request) -> web.StreamResponse:
        if "Range" not in request.headers:
            response = web.StreamResponse(status=200, headers={"Content-Length": str(size)})
            await response.prepare(request)
            # 维持出流并等到右侧尾段停滞满 5 秒后收尾触发接管
            for offset in range(0, half, 75_000):
                await response.write(content[offset:min(offset + 75_000, half)])
                await asyncio.sleep(1.0)
            with suppress(ConnectionResetError):
                await response.write(content[half:])
            return response

        rangeHeader = request.headers["Range"]
        start = int(rangeHeader.removeprefix("bytes=").partition("-")[0])
        if start == half:
            response = web.StreamResponse(status=206, headers={
                "Content-Range": f"bytes {start}-{size - 1}/{size}",
                "Content-Length": str(size - start),
            })
            await response.prepare(request)
            await response.write(content[start:start + tailInitial])
            with suppress(TimeoutError):
                await asyncio.wait_for(done.wait(), timeout=30)
            return response

        takeoverRanges.append(rangeHeader)
        return await buildRangeHandler(content)(request)

    url = await startServer(stalledTail)
    task, step = buildStep(url, tmp_path, fileSize=size, subworkerCount=2)

    try:
        async with asyncio.timeout(12):
            await runStep(step)
    finally:
        done.set()

    assert (tmp_path / "test.bin").read_bytes() == content
    assert takeoverRanges == [f"bytes={half + tailInitial}-{size - 1}"]
