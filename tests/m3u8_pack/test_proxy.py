from __future__ import annotations

import asyncio
import base64
import gzip
import os
import socket
import ssl
import tempfile
from contextlib import suppress
from urllib.parse import urlparse

import pytest
from aiohttp import web
from wreq import Client, Proxy
from wreq.redirect import Policy

from app.config.cfg import cfg
from m3u8_pack.proxy import openProxy

pytestmark = pytest.mark.asyncio(loop_factories=["asyncio", "uvloop"])

ORIGIN_CERT_PEM = """\
-----BEGIN CERTIFICATE-----
MIIBHTCBxKADAgECAgh6ICX9Zwk+RDAKBggqhkjOPQQDAjAUMRIwEAYDVQQDEwls
b2NhbGhvc3QwIBcNMjAwMTAxMDAwMDAwWhgPMjEyMDAxMDEwMDAwMDBaMBQxEjAQ
BgNVBAMTCWxvY2FsaG9zdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABNFHuldd
dD7SSVirnVH36vChxhvrjK4Mq//a4/vlX1wbWWvmHtWO5DMxVkWfT1MDL0Dn+4Hy
XXayOvWMCso6ID4wCgYIKoZIzj0EAwIDSAAwRQIgaGV5uaG1I6ThOBxgUwtu56IZ
42+TlOQ4LvdEOYNucrMCIQCHAaYUGRRb6ZfzBVZXHmJFHqLpIMLSvEDugcQF2SED
YA==
-----END CERTIFICATE-----
-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgt8WkI0Ix1aQpJbQg
39LgQyCrSa8OvU6JblpVyaaLt46hRANCAATRR7pXXXQ+0klYq51R9+rwocYb64yu
DKv/2uP75V9cG1lr5h7VjuQzMVZFn09TAy9A5/uB8l12sjr1jArKOiA+
-----END PRIVATE KEY-----
"""


async def noopWait() -> None:
    pass


def noopSpeed(_: int) -> None:
    pass


@pytest.fixture
async def startHttpsServer():
    runners: list[web.AppRunner] = []
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=False, encoding="ascii") as f:
        f.write(ORIGIN_CERT_PEM)
        certPath = f.name
    try:
        ctx.load_cert_chain(certPath)
    finally:
        with suppress(OSError):
            os.unlink(certPath)

    async def start(handler):
        app = web.Application()
        app.router.add_route("*", "/{path:.*}", handler)
        runner = web.AppRunner(app)
        await runner.setup()
        runners.append(runner)
        site = web.TCPSite(runner, "127.0.0.1", 0, ssl_context=ctx)
        await site.start()
        port = runner.addresses[0][1]
        return f"https://127.0.0.1:{port}/file"

    yield start

    for runner in runners:
        await runner.cleanup()


def basicAuthHeader(proxyUrl: str) -> str:
    parsed = urlparse(proxyUrl)
    raw = f"{parsed.username}:{parsed.password}".encode()
    return "Basic " + base64.b64encode(raw).decode()


async def sendRawProxyRequest(proxyUrl: str, payload: bytes) -> bytes:
    parsed = urlparse(proxyUrl)
    reader, writer = await asyncio.open_connection(parsed.hostname, parsed.port)
    try:
        writer.write(payload)
        await writer.drain()
        return await reader.readuntil(b"\r\n\r\n")
    finally:
        writer.close()
        with suppress(OSError):
            await writer.wait_closed()


async def test_open_forwards_http_and_https_requests(config, startServer, startHttpsServer, monkeypatch):
    monkeypatch.setattr(cfg.shouldVerifySsl, "value", False)
    httpBody = b"plain-segment-bytes"
    httpsBody = b"tls-segment-bytes-0123456789"

    async def httpHandler(_: web.Request) -> web.Response:
        return web.Response(body=httpBody)

    async def httpsHandler(request: web.Request) -> web.Response:
        return web.Response(body=httpsBody + request.path.encode())

    httpUrl = await startServer(httpHandler)
    httpsBase = (await startHttpsServer(httpsHandler)).removesuffix("/file")

    async with openProxy(noopSpeed, noopWait) as proxyUrl:
        client = Client(proxies=[Proxy.all(proxyUrl)], tls_verify=False)
        try:
            httpResp = await client.get(httpUrl)
            assert httpResp.status.as_int() == 200
            assert bytes(await httpResp.bytes()) == httpBody
            assert httpResp.headers.get("content-length") == str(len(httpBody)).encode()

            httpsResp1 = await client.get(f"{httpsBase}/seg1")
            assert httpsResp1.status.as_int() == 200
            assert bytes(await httpsResp1.bytes()) == httpsBody + b"/seg1"
            assert httpsResp1.headers.get("content-length") == str(len(httpsBody) + 5).encode()

            httpsResp2 = await client.get(f"{httpsBase}/seg2")
            assert httpsResp2.status.as_int() == 200
            assert bytes(await httpsResp2.bytes()) == httpsBody + b"/seg2"
        finally:
            client.close()


async def test_open_rejects_unauthenticated_request(config, startServer):
    hit = False

    async def handler(_: web.Request) -> web.Response:
        nonlocal hit
        hit = True
        return web.Response(text="secret")

    targetUrl = await startServer(handler)
    parsedTarget = urlparse(targetUrl)

    async with openProxy(noopSpeed, noopWait) as proxyUrl:
        noAuth = await sendRawProxyRequest(
            proxyUrl,
            f"GET {targetUrl} HTTP/1.1\r\nHost: {parsedTarget.netloc}\r\n\r\n".encode("latin1"),
        )
        assert noAuth.startswith(b"HTTP/1.1 407 ")

        wrongAuth = await sendRawProxyRequest(
            proxyUrl,
            (
                f"CONNECT {parsedTarget.netloc} HTTP/1.1\r\n"
                f"Host: {parsedTarget.netloc}\r\n"
                "Proxy-Authorization: Basic d3Jvbmc6dG9rZW4=\r\n\r\n"
            ).encode("latin1"),
        )
        assert wrongAuth.startswith(b"HTTP/1.1 407 ")

        nonAsciiAuth = await sendRawProxyRequest(
            proxyUrl,
            (
                f"GET {targetUrl} HTTP/1.1\r\n"
                f"Host: {parsedTarget.netloc}\r\n"
                "Proxy-Authorization: Basic \xff\xfe\r\n\r\n"
            ).encode("latin1"),
        )
        assert nonAsciiAuth.startswith(b"HTTP/1.1 407 ")
    assert not hit


async def test_open_applies_headers_identity_preset_and_strips_downstream_ua(config, startServer, monkeypatch):
    seen: dict[str, str] = {}

    async def handler(request: web.Request) -> web.Response:
        seen.update({k.lower(): v for k, v in request.headers.items()})
        return web.Response(text="ok")

    targetUrl = await startServer(handler)
    monkeypatch.setattr(
        cfg.identityPresets,
        "value",
        [{
            "name": "LocalTest",
            "isEnabled": True,
            "clientProfile": "",
            "userAgent": "PresetAgent/2.0",
            "hosts": ["127.0.0.1"],
        }],
    )

    async with openProxy(
        noopSpeed,
        noopWait,
        headers={"Referer": "https://origin.example/watch", "Cookie": "sid=abc"},
    ) as proxyUrl:
        client = Client(proxies=[Proxy.all(proxyUrl)], tls_verify=False)
        try:
            resp = await client.get(
                targetUrl,
                headers={
                    "User-Agent": "LegacyChrome/78.0",
                    "Sec-Ch-Ua": '"Fake";v="78"',
                    "Range": "bytes=0-1",
                },
            )
            assert resp.status.as_int() == 200
            await resp.bytes()
        finally:
            client.close()

    assert seen["user-agent"] == "PresetAgent/2.0"
    assert "sec-ch-ua" not in seen
    assert seen["referer"] == "https://origin.example/watch"
    assert seen["cookie"] == "sid=abc"
    assert seen["range"] == "bytes=0-1"


async def test_open_preserves_browser_user_agent_under_auto_profile(config, startServer, monkeypatch):
    seen: dict[str, str] = {}

    async def handler(request: web.Request) -> web.Response:
        seen.update({k.lower(): v for k, v in request.headers.items()})
        return web.Response(text="ok")

    targetUrl = await startServer(handler)
    monkeypatch.setattr(cfg.clientProfile, "value", "auto")
    monkeypatch.setattr(cfg.identityPresets, "value", [])
    browserUa = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    )
    browserChUa = '"Chromium";v="131", "Google Chrome";v="131"'

    async with openProxy(
        noopSpeed,
        noopWait,
        headers={"User-Agent": browserUa, "Sec-Ch-Ua": browserChUa, "Referer": "https://site.example/"},
    ) as proxyUrl:
        client = Client(proxies=[Proxy.all(proxyUrl)], tls_verify=False)
        try:
            resp = await client.get(
                targetUrl,
                headers={"User-Agent": "LegacyChrome/78.0", "Sec-Ch-Ua": '"Fake";v="78"'},
            )
            assert resp.status.as_int() == 200
            await resp.bytes()
        finally:
            client.close()

    assert seen["user-agent"] == browserUa
    assert seen["sec-ch-ua"] == browserChUa
    assert seen["referer"] == "https://site.example/"


async def test_open_handles_accept_encoding_passthrough_decompress_and_range_identity(config, startServer):
    plain = b"#EXTM3U\n#EXT-X-VERSION:3\n" + (b"segment-line\n" * 40)
    compressed = gzip.compress(plain)
    seenAcceptEncoding: list[str] = []

    async def handler(request: web.Request) -> web.Response:
        if request.path == "/redirect":
            return web.Response(status=302, headers={"Location": "/final"})
        seenAcceptEncoding.append(request.headers.get("Accept-Encoding", ""))
        if request.path == "/gzip":
            return web.Response(body=compressed, headers={"Content-Encoding": "gzip"})
        return web.Response(body=plain)

    baseUrl = (await startServer(handler)).removesuffix("/file")

    async with openProxy(noopSpeed, noopWait) as proxyUrl:
        parsedProxy = urlparse(proxyUrl)
        auth = basicAuthHeader(proxyUrl)

        client = Client(proxies=[Proxy.all(proxyUrl)], tls_verify=False, redirect=Policy.none())
        try:
            redir = await client.get(f"{baseUrl}/redirect")
            assert redir.status.as_int() == 302
            assert redir.headers.get("location") == b"/final"
            await redir.bytes()

            gzResp = await client.get(f"{baseUrl}/gzip", headers={"Accept-Encoding": "gzip, deflate, br"}, gzip=False)
            assert gzResp.status.as_int() == 200
            assert gzResp.headers.get("content-encoding") == b"gzip"
            assert gzResp.headers.get("content-length") == str(len(compressed)).encode()
            assert bytes(await gzResp.bytes()) == compressed
        finally:
            client.close()

        reader, writer = await asyncio.open_connection(parsedProxy.hostname, parsedProxy.port)
        try:
            target = urlparse(f"{baseUrl}/gzip")
            writer.write(
                f"GET {baseUrl}/gzip HTTP/1.1\r\nHost: {target.netloc}\r\nProxy-Authorization: {auth}\r\nConnection: close\r\n\r\n".encode()
            )
            await writer.drain()
            raw = await reader.read()
        finally:
            writer.close()
            with suppress(OSError):
                await writer.wait_closed()

        head, _, chunkedBody = raw.partition(b"\r\n\r\n")
        assert head.startswith(b"HTTP/1.1 200 ")
        assert b"content-encoding" not in head.lower()
        assert b"transfer-encoding: chunked" in head.lower()
        assert plain in chunkedBody

        rangeResp = await sendRawProxyRequest(
            proxyUrl,
            f"GET {baseUrl}/plain HTTP/1.1\r\nHost: {target.netloc}\r\nRange: bytes=0-10\r\nProxy-Authorization: {auth}\r\nConnection: close\r\n\r\n".encode(),
        )
        assert rangeResp.startswith(b"HTTP/1.1 200 ")

    assert seenAcceptEncoding[0] == "gzip, deflate, br"
    assert "gzip" in seenAcceptEncoding[1]
    assert seenAcceptEncoding[2] == "identity"


async def test_open_handles_head_no_content_and_chunked_stream(config, startServer):
    async def handler(request: web.Request) -> web.StreamResponse:
        if request.path == "/empty":
            return web.Response(status=204)
        if request.path == "/chunked":
            resp = web.StreamResponse(status=200)
            await resp.prepare(request)
            await resp.write(b"part-1-")
            await resp.write(b"part-2")
            await resp.write_eof()
            return resp
        return web.Response(body=b"0123456789")

    baseUrl = (await startServer(handler)).removesuffix("/file")

    async with openProxy(noopSpeed, noopWait) as proxyUrl:
        client = Client(proxies=[Proxy.all(proxyUrl)], tls_verify=False)
        try:
            headResp = await client.head(f"{baseUrl}/file")
            assert headResp.status.as_int() == 200
            assert headResp.headers.get("content-length") == b"10"
            assert bytes(await headResp.bytes()) == b""

            noContent = await client.get(f"{baseUrl}/empty")
            assert noContent.status.as_int() == 204
            assert bytes(await noContent.bytes()) == b""

            chunked = await client.get(f"{baseUrl}/chunked")
            assert chunked.status.as_int() == 200
            assert bytes(await chunked.bytes()) == b"part-1-part-2"
        finally:
            client.close()


async def test_open_returns_502_with_diagnostic_reason_on_upstream_failure(config, startHttpsServer, monkeypatch):
    with socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        closedPort = unused.getsockname()[1]

    async def httpsHandler(_: web.Request) -> web.Response:
        return web.Response(text="ok")

    httpsUrl = await startHttpsServer(httpsHandler)
    monkeypatch.setattr(cfg.shouldVerifySsl, "value", True)

    async with openProxy(noopSpeed, noopWait) as proxyUrl:
        auth = basicAuthHeader(proxyUrl)
        refusedHead = await sendRawProxyRequest(
            proxyUrl,
            (
                f"GET http://127.0.0.1:{closedPort}/a.m3u8 HTTP/1.1\r\n"
                f"Host: 127.0.0.1:{closedPort}\r\n"
                f"Proxy-Authorization: {auth}\r\nConnection: close\r\n\r\n"
            ).encode(),
        )
        assert refusedHead.startswith(b"HTTP/1.1 502 Connection refused\r\n")

        client = Client(proxies=[Proxy.all(proxyUrl)], tls_verify=False)
        try:
            sslResp = await client.get(httpsUrl)
            assert sslResp.status.as_int() == 502
            await sslResp.bytes()
        finally:
            client.close()


async def test_open_reports_speed_and_waits_for_speed_limit(config, startServer):
    chunkSize = 64 * 1024
    chunkCount = 8
    totalBytes = chunkSize * chunkCount

    async def streamHandler(request: web.Request) -> web.StreamResponse:
        resp = web.StreamResponse(status=200)
        await resp.prepare(request)
        for _ in range(chunkCount):
            await resp.write(b"x" * chunkSize)
            await asyncio.sleep(0)
        await resp.write_eof()
        return resp

    targetUrl = await startServer(streamHandler)
    reported: list[int] = []
    gate = asyncio.Event()
    waitEntered = asyncio.Event()

    async def waitLimit() -> None:
        waitEntered.set()
        await gate.wait()

    async with openProxy(reported.append, waitLimit) as proxyUrl:
        client = Client(proxies=[Proxy.all(proxyUrl)], tls_verify=False)
        try:
            async def fetchAll() -> bytes:
                resp = await client.get(targetUrl)
                return bytes(await resp.bytes())

            bodyTask = asyncio.create_task(fetchAll())
            await asyncio.wait_for(waitEntered.wait(), timeout=5)
            await asyncio.sleep(0.05)
            assert not bodyTask.done()
            assert 0 < sum(reported) < totalBytes
            gate.set()
            body = await asyncio.wait_for(bodyTask, timeout=5)
        finally:
            client.close()

    assert len(body) == totalBytes
    assert sum(reported) == totalBytes


async def test_open_closes_listener_on_exit(config):
    async with openProxy(noopSpeed, noopWait) as proxyUrl:
        parsed = urlparse(proxyUrl)
        reader, writer = await asyncio.open_connection(parsed.hostname, parsed.port)
        writer.write(
            f"CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nProxy-Authorization: {basicAuthHeader(proxyUrl)}\r\n\r\n".encode()
        )
        await writer.drain()
        line = await reader.readuntil(b"\r\n\r\n")
        assert line.startswith(b"HTTP/1.1 200 ")

    writer.close()
    with suppress(OSError):
        await writer.wait_closed()

    with pytest.raises(OSError):
        await asyncio.open_connection(parsed.hostname, parsed.port)
