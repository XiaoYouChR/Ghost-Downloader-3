from __future__ import annotations

import asyncio

import pytest
from aiohttp import web

from app.config.cfg import cfg
from app.models.pack import PackServices
from app.models.task import ResourceTaskOptions, TaskOptions
from http_pack.pack import HttpPack
from http_pack.task import HttpTask
from tests.helpers import buildFileContent, buildRangeHandler

CONTENT = buildFileContent(1000)


@pytest.fixture(params=["desktop", "android"])
def engine(startEngine, request):
    return startEngine(request.param)


@pytest.fixture
def http(engine):
    services = PackServices(coroutineRunner=engine.coroutineRunner, speedMeter=engine.speedMeter)
    engine.featureService.register(HttpPack(services))
    return engine.featureService


def buildNamedHandler(name: str, requests: list[web.Request] | None = None):
    rangeHandler = buildRangeHandler(CONTENT)

    async def handler(request: web.Request) -> web.Response:
        if requests is not None:
            requests.append(request)
        response = await rangeHandler(request)
        response.headers["Content-Disposition"] = f'attachment; filename="{name}"'
        return response
    return handler


async def test_parse_unclaimed_link_adds_plain_file(http, startServer):
    url = await startServer(buildNamedHandler("report.bin"))

    task = await http.parse(TaskOptions(url=f"{url}?id=1"))

    assert isinstance(task, HttpTask)
    assert task.name == "report.bin"
    assert task.fileSize == len(CONTENT)
    assert task.url == f"{url}?id=1"


async def test_parse_many_links_to_one_server(http, startServer):
    url = await startServer(buildNamedHandler("report.bin"))

    tasks = await asyncio.wait_for(
        asyncio.gather(*(http.parse(TaskOptions(url=f"{url}?id={i}")) for i in range(12))), 10)

    assert [task.name for task in tasks] == ["report.bin"] * 12


async def test_parse_resource_with_size_sends_no_request(http, startServer):
    requests = []
    url = await startServer(buildNamedHandler("a.zip", requests))

    task = await http.parse(ResourceTaskOptions(url=url, name="a.zip", size=len(CONTENT), canUseRangeRequests=True))

    assert task.name == "a.zip"
    assert requests == []


async def test_parse_applies_identity_preset_over_browser_headers(http, startServer, monkeypatch):
    requests: list[web.Request] = []
    url = await startServer(buildNamedHandler("preset.bin", requests))
    monkeypatch.setattr(
        cfg.identityPresets,
        "value",
        [{
            "name": "LocalPreset",
            "isEnabled": True,
            "clientProfile": "raw",
            "userAgent": "pan.baidu.com",
            "hosts": ["127.0.0.1"],
        }],
    )
    browserUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36"

    task = await http.parse(ResourceTaskOptions(
        url=url,
        headers={
            "user-agent": browserUa,
            "sec-ch-ua": '"Google Chrome";v="140"',
            "cookie": "sid=xyz",
        },
        sourceUserAgent=browserUa,
    ))

    assert isinstance(task, HttpTask)
    assert len(requests) == 1
    seen = {k.lower(): v for k, v in requests[0].headers.items()}
    assert seen["user-agent"] == "pan.baidu.com"
    assert not any(k.startswith("sec-ch-ua") for k in seen)
    assert seen["cookie"] == "sid=xyz"
