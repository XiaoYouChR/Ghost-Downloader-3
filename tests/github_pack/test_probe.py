from __future__ import annotations

import asyncio

import pytest
from aiohttp import web

from app.models.task import RemoteFile, ResourceTaskOptions, TaskOptions
from github_pack.probe import matchFile, probeUrls

ASSET_URL = "https://github.com/o/r/releases/download/v1/a.tar.gz"
RAW_URL = "https://raw.githubusercontent.com/o/r/main/README.md"
ARCHIVE_URL = "https://github.com/o/r/archive/refs/heads/main.zip"
CODELOAD_URL = "https://codeload.github.com/o/r/zip/refs/heads/main"


def buildFile(*, fileSize: int = 100, canUseRangeRequests: bool = True, contentType: str = "") -> RemoteFile:
    return RemoteFile(name="a", fileSize=fileSize, canUseRangeRequests=canUseRangeRequests, contentType=contentType)


@pytest.mark.parametrize("originalUrl, file, expected", [
    (ASSET_URL, buildFile(), True),
    (RAW_URL, buildFile(contentType="text/plain"), True),
    (ASSET_URL, buildFile(canUseRangeRequests=False), False),
    (ASSET_URL, buildFile(fileSize=0), False),
    (ARCHIVE_URL, buildFile(canUseRangeRequests=False, fileSize=0, contentType="application/zip"), True),
    (CODELOAD_URL, buildFile(canUseRangeRequests=False, fileSize=0, contentType="application/zip"), True),
    (ARCHIVE_URL, buildFile(contentType="application/zip"), True),
    (ARCHIVE_URL, buildFile(canUseRangeRequests=False, contentType="text/html"), False),
    (ARCHIVE_URL, buildFile(canUseRangeRequests=False, contentType="text/plain"), False),
])
def test_match_real_file_response(originalUrl, file, expected):
    assert matchFile(originalUrl, file) is expected


def buildSiteHandler(*, delay: float = 0, status: int = 206, contentType: str = "application/octet-stream",
                     requests: list | None = None, gate: asyncio.Event | None = None,
                     seen: asyncio.Event | None = None):
    async def handler(request: web.Request) -> web.Response:
        if requests is not None:
            requests.append(request.headers.copy())
        if seen is not None:
            seen.set()
        if gate is not None:
            await gate.wait()
        if delay:
            await asyncio.sleep(delay)
        headers = {"Content-Type": contentType}
        if status == 206:
            headers["Content-Range"] = "bytes 1-1/100"
        return web.Response(status=status, body=b"x", headers=headers)
    return handler


async def test_probe_picks_first_site_with_real_file(startServer):
    fakeSeen = asyncio.Event()
    slowGate = asyncio.Event()
    slow = await startServer(buildSiteHandler(gate=slowGate))
    fake = await startServer(buildSiteHandler(status=200, contentType="text/plain", seen=fakeSeen))
    good = await startServer(buildSiteHandler(gate=fakeSeen, delay=0.05))

    try:
        winner, file, fallbackUrls = await probeUrls(TaskOptions(url=ASSET_URL), [slow, fake, good])
    finally:
        slowGate.set()

    assert winner == good
    assert file.fileSize == 100
    assert fallbackUrls == [slow]


async def test_probe_fails_without_real_file(startServer):
    fake = await startServer(buildSiteHandler(status=200, contentType="text/html"))
    denied = await startServer(buildSiteHandler(status=403))

    with pytest.raises(Exception):
        await probeUrls(TaskOptions(url=ASSET_URL), [fake, denied])


async def test_probe_known_resource_too(startServer):
    fakeDone = asyncio.Event()
    fake = await startServer(buildSiteHandler(status=200, contentType="text/html", seen=fakeDone))
    good = await startServer(buildSiteHandler(gate=fakeDone))
    options = ResourceTaskOptions(url=ASSET_URL, name="a.tar.gz", size=100, canUseRangeRequests=True)

    winner, _, _ = await probeUrls(options, [fake, good])

    assert winner == good


async def test_probe_sends_no_credentials_to_proxy_site(startServer):
    directRequests, proxyRequests = [], []
    directSeen, proxySeen = asyncio.Event(), asyncio.Event()
    direct = await startServer(buildSiteHandler(requests=directRequests, seen=directSeen, gate=proxySeen))
    proxy = await startServer(buildSiteHandler(requests=proxyRequests, seen=proxySeen, gate=directSeen))
    headers = {"Authorization": "token t", "Cookie": "c=1", "X-Other": "1"}

    await probeUrls(TaskOptions(url=direct, headers=headers), [proxy, direct])

    assert directRequests[0]["Authorization"] == "token t"
    assert "Authorization" not in proxyRequests[0]
    assert "Cookie" not in proxyRequests[0]
    assert proxyRequests[0]["X-Other"] == "1"
