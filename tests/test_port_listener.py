from __future__ import annotations

import asyncio
import json
import socket

import pytest
import websockets
from websockets.exceptions import ConnectionClosed

from app.config.cfg import cfg
from app.services.browser_service import CANDIDATE_PORTS
from app.services.port_listener import ListenState, ListenStatus
from tests.helpers import probeFreePort, waitUntil


def createListener(host: str, port: int) -> socket.socket:
    sock = socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET)
    sock.bind((host, port))
    sock.listen()
    return sock


async def requestVersion(host: str, port: int) -> int:
    body = json.dumps({"jsonrpc": "2.0", "id": "v", "method": "aria2.getVersion", "params": []}).encode()
    reader, writer = await asyncio.open_connection(host, port)
    writer.write(f"POST /jsonrpc HTTP/1.1\r\nHost: x\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)
    statusLine = await asyncio.wait_for(reader.readline(), 3)
    writer.close()
    return int(statusLine.split()[1])


def isListening(listener) -> bool:
    return listener.listenState.status == ListenStatus.LISTENING


@pytest.mark.parametrize("platform", ["desktop", "android"])
class TestListening:
    async def test_start_listens_on_ipv4_and_ipv6(self, startEngine, platform):
        engine = startEngine(platform, settings={"aria2RpcPort": probeFreePort(), "isAria2RpcEnabled": True})
        listener = engine.aria2RpcService
        await waitUntil(lambda: isListening(listener))

        assert await requestVersion("127.0.0.1", listener.listenState.port) == 200
        assert await requestVersion("::1", listener.listenState.port) == 200

    async def test_start_on_taken_port_fails_until_port_changes(self, startEngine, platform):
        port = probeFreePort()
        occupier = createListener("127.0.0.1", port)
        try:
            engine = startEngine(platform, settings={"aria2RpcPort": port, "isAria2RpcEnabled": True})
            listener = engine.aria2RpcService
            await waitUntil(lambda: listener.listenState.status == ListenStatus.FAILED)

            assert (str(listener.listenState.error), listener.listenState.port) == (f"端口 {port} 被占用，请更换端口", port)
            cfg.set(cfg.aria2RpcPort, probeFreePort())
            await waitUntil(lambda: isListening(listener))
        finally:
            occupier.close()

    async def test_start_with_taken_ipv6_listens_on_ipv4(self, startEngine, platform):
        port = probeFreePort()
        occupier = createListener("::1", port)
        try:
            engine = startEngine(platform, settings={"aria2RpcPort": port, "isAria2RpcEnabled": True})
            listener = engine.aria2RpcService
            await waitUntil(lambda: isListening(listener))

            assert await requestVersion("127.0.0.1", port) == 200
        finally:
            occupier.close()

    async def test_start_and_stop_quickly_ends_listening(self, startEngine, platform):
        engine = startEngine(platform, settings={"aria2RpcPort": probeFreePort(), "isAria2RpcEnabled": False})
        listener = engine.aria2RpcService
        states: list[ListenState] = []
        listener.listenStateChanged.connect(states.append)
        cfg.set(cfg.isAria2RpcEnabled, True)
        for _ in range(50):
            cfg.set(cfg.isAria2RpcEnabled, False)
            cfg.set(cfg.isAria2RpcEnabled, True)
        await waitUntil(lambda: isListening(listener))
        await asyncio.sleep(0.1)

        assert isListening(listener)
        assert all(state.status != ListenStatus.FAILED for state in states)
        assert await requestVersion("127.0.0.1", listener.listenState.port) == 200

    async def test_stop_closes_served_connections(self, startEngine, platform):
        engine = startEngine(platform, settings={"aria2RpcPort": probeFreePort(), "isAria2RpcEnabled": True})
        listener = engine.aria2RpcService
        await waitUntil(lambda: isListening(listener))

        async with websockets.connect(f"ws://127.0.0.1:{listener.listenState.port}/jsonrpc") as ws:
            cfg.set(cfg.isAria2RpcEnabled, False)
            with pytest.raises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), 1)

        await waitUntil(lambda: listener.listenState.status == ListenStatus.OFF)


def probeCandidatePorts() -> list[int]:
    ports: list[int] = []
    for port in CANDIDATE_PORTS:
        try:
            sock = createListener("127.0.0.1", port)
        except OSError:
            continue
        sock.close()
        ports.append(port)
    return ports


async def test_start_on_taken_candidate_port_falls_back(startEngine):
    available = probeCandidatePorts()
    if len(available) < 2:
        pytest.skip("fewer than 2 candidate ports available on host")
    takenPort, expectedPort = available[0], available[1]
    occupier = createListener("127.0.0.1", takenPort)
    try:
        engine = startEngine(settings={"browserExtensionPort": takenPort, "isBrowserExtensionEnabled": False})
        statuses: list[ListenStatus] = []
        engine.browserService.listenStateChanged.connect(lambda state: statuses.append(state.status))

        cfg.set(cfg.isBrowserExtensionEnabled, True)
        await waitUntil(lambda: isListening(engine.browserService))
        await asyncio.sleep(0.05)

        assert engine.browserService.listenState.port == expectedPort
        assert cfg.browserExtensionPort.value == expectedPort
        assert statuses == [ListenStatus.LISTENING]
    finally:
        occupier.close()


async def test_start_with_auto_select_disabled_fails_without_fallback(startEngine):
    available = probeCandidatePorts()
    port = available[0] if available else probeFreePort()
    occupier = createListener("127.0.0.1", port)
    try:
        engine = startEngine(settings={
            "shouldAutoSelectBrowserPort": False,
            "browserExtensionPort": port,
            "isBrowserExtensionEnabled": True,
        })
        await waitUntil(lambda: engine.browserService.listenState.status == ListenStatus.FAILED)

        assert (str(engine.browserService.listenState.error), engine.browserService.listenState.port) == (
            f"端口 {port} 被占用，请更换端口", port,
        )
        assert cfg.browserExtensionPort.value == port
    finally:
        occupier.close()
