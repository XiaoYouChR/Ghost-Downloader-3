from __future__ import annotations

import asyncio
import base64
import hmac
import os
import secrets
import ssl
import tempfile
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from functools import cache
from urllib.parse import urlparse

import wreq
from loguru import logger
from wreq import Client, Method
from wreq.redirect import Policy

from app.client import buildClient, matchIdentityPreset, toEmulation
from app.config.cfg import cfg

LOOPBACK_CERT_PEM = """\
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

METHODS = {
    "GET": Method.GET,
    "HEAD": Method.HEAD,
    "POST": Method.POST,
    "PUT": Method.PUT,
    "DELETE": Method.DELETE,
    "OPTIONS": Method.OPTIONS,
    "PATCH": Method.PATCH,
}
HOP_BY_HOP_HEADERS = frozenset({
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade", "proxy-connection",
})
STRIPPED_REQUEST_HEADERS = HOP_BY_HOP_HEADERS | {"host", "user-agent"}
AUTH_REQUIRED = (
    b"HTTP/1.1 407 Proxy Authentication Required\r\n"
    b'Proxy-Authenticate: Basic realm="gd"\r\n'
    b"Content-Length: 0\r\n"
    b"Connection: close\r\n\r\n"
)


@dataclass(frozen=True, slots=True)
class Proxy:
    auth: bytes
    headers: dict[str, str]
    sourceUserAgent: str
    readTimeout: int | None
    reportSpeed: Callable[[int], None]
    waitForSpeedLimit: Callable[[], Awaitable[None]]
    clients: dict[tuple[str, str, str], Client]
    connections: set[asyncio.Task]


@cache
def createSslContext() -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=False, encoding="ascii") as f:
        f.write(LOOPBACK_CERT_PEM)
        certPath = f.name
    try:
        ctx.load_cert_chain(certPath)
    finally:
        with suppress(OSError):
            os.unlink(certPath)
    return ctx


def toBadGatewayReason(error: Exception) -> str:
    if isinstance(error, wreq.TimeoutError):
        return "Upstream timeout"
    if isinstance(error, wreq.TlsError):
        return "The SSL connection could not be established"
    if isinstance(error, wreq.ProxyConnectionError):
        return "Proxy connection failed"
    lowered = str(error).lower()
    if "certificate" in lowered or "ssl" in lowered or "tls" in lowered:
        return "The SSL connection could not be established"
    if "dns" in lowered or "resolve" in lowered or "lookup" in lowered or "no such host" in lowered:
        return "No such host is known"
    if "refused" in lowered:
        return "Connection refused"
    if isinstance(error, wreq.ConnectionError):
        return "Upstream connection failed"
    return "Bad Gateway"


async def readRequestHead(reader: asyncio.StreamReader) -> tuple[str, list[tuple[str, str]]] | None:
    try:
        raw = await reader.readuntil(b"\r\n\r\n")
    except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError, ssl.SSLError):
        return None
    lines = raw.decode("latin1").split("\r\n")
    headers: list[tuple[str, str]] = []
    for line in lines[1:]:
        if line:
            name, sep, value = line.partition(":")
            if sep:
                headers.append((name.strip(), value.strip()))
    return lines[0], headers


async def forwardRequest(
    requestLine: str,
    headers: list[tuple[str, str]],
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    scheme: str,
    defaultHost: str,
    proxy: Proxy,
) -> bool:
    parts = requestLine.split(" ", 2)
    if len(parts) < 2:
        return False
    methodName, target = parts[0].upper(), parts[1]
    method = METHODS.get(methodName)
    if method is None:
        writer.write(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        await writer.drain()
        return False

    headerMap = {name.lower(): value for name, value in headers}
    body = b""
    if rawLength := headerMap.get("content-length"):
        length = int(rawLength)
        if length > 0:
            body = await reader.readexactly(length)

    if target.startswith(("http://", "https://")):
        url = target
    else:
        url = f"{scheme}://{headerMap.get('host') or defaultHost}{target}"

    preset = matchIdentityPreset((urlparse(url).hostname or "").lower())
    presetProfile = preset["clientProfile"] if preset else ""
    profile = presetProfile or cfg.clientProfile.value
    userAgent = preset["userAgent"] if preset else ""
    sourceUserAgent = "" if presetProfile else proxy.sourceUserAgent
    key = (profile, userAgent, sourceUserAgent)
    client = proxy.clients.get(key)
    if client is None:
        client = buildClient(
            emulation=toEmulation(profile, sourceUserAgent),
            headers=proxy.headers or None,
            userAgent=userAgent or None,
            sourceUserAgent=sourceUserAgent,
            readTimeout=proxy.readTimeout,
        )
        proxy.clients[key] = client

    forwardHeaders = {
        name: value for name, value in headers
        if (lowered := name.lower()) not in STRIPPED_REQUEST_HEADERS and not lowered.startswith("sec-ch-ua")
    }
    hasAcceptEncoding = "accept-encoding" in headerMap
    hasRange = "range" in headerMap
    shouldDecompress = not hasAcceptEncoding and not hasRange and methodName != "HEAD"
    if not hasAcceptEncoding and hasRange:
        forwardHeaders["Accept-Encoding"] = "identity"

    requestKwargs: dict = {
        "headers": forwardHeaders,
        "redirect": Policy.none(),
        "gzip": shouldDecompress,
        "brotli": shouldDecompress,
        "deflate": shouldDecompress,
        "zstd": shouldDecompress,
    }
    if body:
        requestKwargs["body"] = body

    try:
        response = await client.request(method, url, **requestKwargs)
    except Exception as error:
        logger.warning("代理转发失败 {}: {}", url, repr(error))
        reason = toBadGatewayReason(error)
        writer.write(f"HTTP/1.1 502 {reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode("ascii"))
        await writer.drain()
        return False

    try:
        async with response:
            statusText = str(response.status)
            statusCode = response.status.as_int()

            responseHeaders: list[tuple[str, str]] = []
            hasContentLength = False
            for rawName, rawValue in response.headers:
                name = bytes(rawName).decode("latin1")
                value = bytes(rawValue).decode("latin1")
                lowered = name.lower()
                if lowered in HOP_BY_HOP_HEADERS:
                    continue
                if lowered == "content-length":
                    hasContentLength = True
                responseHeaders.append((name, value))

            hasBody = methodName != "HEAD" and statusCode not in (204, 304) and not (100 <= statusCode < 200)
            isChunked = hasBody and not hasContentLength

            lines = [f"HTTP/1.1 {statusText}", *(f"{name}: {value}" for name, value in responseHeaders)]
            if isChunked:
                lines.append("Transfer-Encoding: chunked")
            writer.write(("\r\n".join(lines) + "\r\n\r\n").encode("latin1"))
            await writer.drain()

            if hasBody:
                async with response.stream() as stream:
                    async for chunk in stream:
                        if not isinstance(chunk, (bytes, bytearray, memoryview)) or not chunk:
                            continue
                        if isChunked:
                            writer.write(f"{len(chunk):x}\r\n".encode("ascii"))
                            writer.write(chunk)
                            writer.write(b"\r\n")
                        else:
                            writer.write(chunk)
                        await writer.drain()
                        proxy.reportSpeed(len(chunk))
                        await proxy.waitForSpeedLimit()
                if isChunked:
                    writer.write(b"0\r\n\r\n")
                    await writer.drain()
    except Exception as error:
        logger.warning("代理流式回写中断 {}: {}", url, repr(error))
        return False

    connectionTokens = {token.strip().lower() for token in headerMap.get("connection", "").split(",")}
    return "close" not in connectionTokens


async def onConnect(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    proxy: Proxy,
    serverSlot: list[asyncio.Server],
) -> None:
    task = asyncio.current_task()
    if task is not None:
        proxy.connections.add(task)
    try:
        if not serverSlot or not serverSlot[0].is_serving():
            return
        head = await readRequestHead(reader)
        if head is None:
            return
        requestLine, headers = head
        parts = requestLine.split(" ", 2)
        if len(parts) < 2:
            return
        methodName, target = parts[0].upper(), parts[1]
        auth = next((value for name, value in headers if name.lower() == "proxy-authorization"), "")
        if not hmac.compare_digest(auth.encode("latin1"), proxy.auth):
            writer.write(AUTH_REQUIRED)
            await writer.drain()
            return

        if methodName == "CONNECT":
            writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            await writer.drain()
            await writer.start_tls(createSslContext())
            scheme, defaultHost = "https", target[:-4] if target.endswith(":443") else target
            head = await readRequestHead(reader)
        else:
            scheme, defaultHost = "http", ""

        while head is not None and await forwardRequest(head[0], head[1], reader, writer, scheme, defaultHost, proxy):
            head = await readRequestHead(reader)
    except (asyncio.IncompleteReadError, ConnectionError, ssl.SSLError):
        pass
    finally:
        if task is not None:
            proxy.connections.discard(task)
        writer.close()


@asynccontextmanager
async def openProxy(
    reportSpeed: Callable[[int], None],
    waitForSpeedLimit: Callable[[], Awaitable[None]],
    *,
    headers: Mapping[str, str] | None = None,
    readTimeout: int | None = None,
) -> AsyncIterator[str]:
    token = secrets.token_hex(16)
    cleanHeaders = {k: v.strip() for k, v in (headers or {}).items() if v.strip()}
    sourceUserAgent = next((v for k, v in cleanHeaders.items() if k.lower() == "user-agent"), "")
    proxy = Proxy(
        auth=b"Basic " + base64.b64encode(f"gd:{token}".encode()),
        headers=cleanHeaders,
        sourceUserAgent=sourceUserAgent,
        readTimeout=readTimeout,
        reportSpeed=reportSpeed,
        waitForSpeedLimit=waitForSpeedLimit,
        clients={},
        connections=set(),
    )
    serverSlot: list[asyncio.Server] = []
    server = await asyncio.start_server(
        lambda reader, writer: onConnect(reader, writer, proxy, serverSlot),
        host="127.0.0.1",
        port=0,
    )
    serverSlot.append(server)
    port = server.sockets[0].getsockname()[1]
    try:
        yield f"http://gd:{token}@127.0.0.1:{port}"
    finally:
        try:
            serverSlot.clear()
            server.close()
            for task in list(proxy.connections):
                task.cancel()
            if proxy.connections:
                await asyncio.gather(*list(proxy.connections), return_exceptions=True)
            if abortClients := getattr(server, "abort_clients", None):
                abortClients()
            with suppress(TimeoutError):
                await asyncio.wait_for(server.wait_closed(), timeout=0.5)
        finally:
            for client in proxy.clients.values():
                client.close()
            proxy.clients.clear()
