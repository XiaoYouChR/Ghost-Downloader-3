from __future__ import annotations

import asyncio
import os
import ssl
import struct
import tempfile
from contextlib import suppress

import pytest

from app.client import buildClient, toEmulation

pytestmark = pytest.mark.asyncio(loop_factories=["asyncio", "uvloop"])

H2_PREFACE = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"
FRAME_SETTINGS = 4
SETTING_HEADER_TABLE_SIZE = 1
SETTING_INITIAL_WINDOW_SIZE = 4
SETTING_MAX_HEADER_LIST_SIZE = 6

TEST_CERT_PEM = """\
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


@pytest.fixture
async def captureHttp2Settings():
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.set_alpn_protocols(["h2"])
    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=False, encoding="ascii") as f:
        f.write(TEST_CERT_PEM)
        certPath = f.name
    try:
        ctx.load_cert_chain(certPath)
    finally:
        with suppress(OSError):
            os.unlink(certPath)

    async def capture(client) -> dict[int, int]:
        captured: asyncio.Future[dict[int, int]] = asyncio.get_running_loop().create_future()

        async def onConnect(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            try:
                preface = await reader.readexactly(len(H2_PREFACE))
                assert preface == H2_PREFACE
                header = await reader.readexactly(9)
                length = int.from_bytes(header[:3], "big")
                assert header[3] == FRAME_SETTINGS
                payload = await reader.readexactly(length)
                settings = dict(struct.unpack("!HI", payload[i:i + 6]) for i in range(0, length, 6))
                if not captured.done():
                    captured.set_result(settings)
            except Exception as e:
                if not captured.done():
                    captured.set_exception(e)
            finally:
                writer.close()
                with suppress(OSError):
                    await writer.wait_closed()

        server = await asyncio.start_server(onConnect, "127.0.0.1", 0, ssl=ctx)
        port = server.sockets[0].getsockname()[1]
        try:
            async with asyncio.timeout(5):
                with suppress(Exception):
                    await client.get(f"https://127.0.0.1:{port}/")
                return await captured
        finally:
            server.close()
            await server.wait_closed()

    return capture


@pytest.mark.parametrize(
    "profile, sourceUa, expectedTableSize",
    [
        ("auto", "", 65536),
        ("firefox", "", 65536),
        ("Firefox152", "", 65536),
        ("firefox-android", "", 4096),
        ("auto", "Mozilla/5.0 (Android 13; Mobile; rv:135.0) Gecko/135.0 Firefox/135.0", 4096),
    ],
)
async def test_fetch_firefox_uses_large_http2_window(
    config, captureHttp2Settings, profile, sourceUa, expectedTableSize,
):
    client = buildClient(emulation=toEmulation(profile, sourceUa), shouldVerifySsl=False)
    try:
        settings = await captureHttp2Settings(client)
    finally:
        client.close()

    assert settings[SETTING_INITIAL_WINDOW_SIZE] == 6 * 1024 * 1024
    assert settings[SETTING_HEADER_TABLE_SIZE] == expectedTableSize


async def test_fetch_chrome_keeps_native_http2_settings(config, captureHttp2Settings):
    client = buildClient(emulation=toEmulation("chrome"), shouldVerifySsl=False)
    try:
        settings = await captureHttp2Settings(client)
    finally:
        client.close()

    assert settings[SETTING_INITIAL_WINDOW_SIZE] == 6 * 1024 * 1024
    assert settings[SETTING_MAX_HEADER_LIST_SIZE] == 262144
