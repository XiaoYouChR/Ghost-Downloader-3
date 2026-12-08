from __future__ import annotations

import pytest
from aiohttp import web

from app.client import buildClient
from app.config.cfg import cfg, proxy
from app.platform.proxy import parseWindowsProxyServer

PROXY_ENV_NAMES = (
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "SOCKS_PROXY", "NO_PROXY",
    "http_proxy", "https_proxy", "all_proxy", "socks_proxy", "no_proxy",
)
SOCKS5_SCHEMES = frozenset({"socks5", "socks5h"})
FTP_SCHEMES = frozenset({"socks4", "socks4a", "socks5", "socks5h"})


def clearProxyEnv(monkeypatch) -> None:
    for name in PROXY_ENV_NAMES:
        monkeypatch.delenv(name, raising=False)


async def test_fetch_with_proxy_off_ignores_environment_proxy(config, startServer, monkeypatch):
    proxiedPaths: list[str] = []

    async def proxyHandler(request: web.Request) -> web.Response:
        proxiedPaths.append(request.path)
        return web.Response(status=502)

    async def targetHandler(request: web.Request) -> web.Response:
        return web.Response(text="direct")

    proxyUrl = (await startServer(proxyHandler)).removesuffix("/file")
    targetUrl = await startServer(targetHandler)
    clearProxyEnv(monkeypatch)
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.setenv(name, proxyUrl)

    client = buildClient()
    try:
        response = await client.get(targetUrl)
        assert await response.text() == "direct"
    finally:
        client.close()
    assert proxiedPaths == []


async def test_fetch_with_proxy_auto_routes_through_environment_proxy(config, startServer, monkeypatch):
    proxiedUrls: list[str] = []

    async def proxyHandler(request: web.Request) -> web.Response:
        proxiedUrls.append(str(request.url))
        return web.Response(text="via-proxy")

    async def targetHandler(request: web.Request) -> web.Response:
        return web.Response(text="direct")

    proxyUrl = (await startServer(proxyHandler)).removesuffix("/file")
    targetUrl = await startServer(targetHandler)
    clearProxyEnv(monkeypatch)
    monkeypatch.setenv("HTTP_PROXY", proxyUrl)
    cfg.set(cfg.proxyServer, "Auto")

    client = buildClient()
    try:
        response = await client.get(targetUrl)
        assert await response.text() == "via-proxy"
    finally:
        client.close()
    assert len(proxiedUrls) == 1


@pytest.mark.parametrize(
    ("env", "expectedDefault", "expectedSocks5", "expectedFtp"),
    [
        (
            {"HTTP_PROXY": "http://127.0.0.1:7890", "SOCKS_PROXY": "127.0.0.1:7891"},
            "http://127.0.0.1:7890",
            "socks5h://127.0.0.1:7891",
            "socks5h://127.0.0.1:7891",
        ),
        (
            {"HTTP_PROXY": "127.0.0.1:7890", "ALL_PROXY": "socks5://127.0.0.1:1080"},
            "http://127.0.0.1:7890",
            "socks5://127.0.0.1:1080",
            "socks5://127.0.0.1:1080",
        ),
        (
            {"SOCKS_PROXY": "socks://127.0.0.1:1080"},
            "socks5h://127.0.0.1:1080",
            "socks5h://127.0.0.1:1080",
            "socks5h://127.0.0.1:1080",
        ),
        (
            {"SOCKS_PROXY": "socks4://127.0.0.1:1080"},
            "socks4://127.0.0.1:1080",
            None,
            "socks4://127.0.0.1:1080",
        ),
        (
            {"HTTPS_PROXY": "http://127.0.0.1:7890", "NO_PROXY": "localhost,127.0.0.1"},
            "http://127.0.0.1:7890",
            None,
            None,
        ),
    ],
)
def test_load_auto_picks_matching_environment_proxy(
    config, monkeypatch, env, expectedDefault, expectedSocks5, expectedFtp,
):
    clearProxyEnv(monkeypatch)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    cfg.set(cfg.proxyServer, "Auto")

    assert proxy() == expectedDefault
    assert proxy(SOCKS5_SCHEMES) == expectedSocks5
    assert proxy(FTP_SCHEMES) == expectedFtp


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("127.0.0.1:7890", {"http": "127.0.0.1:7890"}),
        ("127.0.0.1:7890;", {"http": "127.0.0.1:7890"}),
        ("http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891;",
         {"http": "127.0.0.1:7890", "https": "127.0.0.1:7890", "socks": "127.0.0.1:7891"}),
        ("http=127.0.0.1:7890 socks=socks4://127.0.0.1:1080",
         {"http": "127.0.0.1:7890", "socks": "socks4://127.0.0.1:1080"}),
        ("socks=[::1]:1080", {"socks": "[::1]:1080"}),
        (" ; ", {}),
    ],
)
def test_parse_windows_proxy_server(raw, expected):
    assert parseWindowsProxyServer(raw) == expected
