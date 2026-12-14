from __future__ import annotations

import asyncio
import errno
import socket
import sys
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING

from loguru import logger

from app.models.task import TaskError
from app.signal import Signal

if TYPE_CHECKING:
    from app.services.coroutine_runner import CoroutineRunner

ADDR_IN_USE_ERRNOS = {e for e in (errno.EADDRINUSE, getattr(errno, "WSAEADDRINUSE", None)) if e is not None}
PERMISSION_ERRNOS = {e for e in (errno.EACCES, getattr(errno, "WSAEACCES", None)) if e is not None}
CONFLICT_ERRNOS = ADDR_IN_USE_ERRNOS | PERMISSION_ERRNOS


class ListenStatus(StrEnum):
    OFF = "off"
    LISTENING = "listening"
    FAILED = "failed"


@dataclass(frozen=True)
class ListenState:
    status: ListenStatus = ListenStatus.OFF
    port: int = 0
    error: TaskError | None = None


def toListenError(error: OSError, port: int) -> TaskError:
    if error.errno in ADDR_IN_USE_ERRNOS:
        return TaskError("端口 {port} 被占用，请更换端口", port=port)
    if error.errno in PERMISSION_ERRNOS:
        return TaskError("没有权限监听端口 {port}，请更换端口", port=port)
    return TaskError("无法监听端口 {port}，详情见日志", port=port)


def createSocket(host: str, port: int) -> socket.socket:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        if sys.platform == "win32":
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if family == socket.AF_INET6:
            sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        sock.bind((host, port))
        sock.listen()
        sock.setblocking(False)
    except OSError:
        sock.close()
        raise
    return sock


class PortListener:
    listenStateChanged = Signal(object)

    def __init__(self, coroutineRunner: CoroutineRunner) -> None:
        self._coroutineRunner = coroutineRunner
        self._listenState = ListenState()
        self._servers: list[asyncio.Server] = []
        self._connections: set[asyncio.Task] = set()
        self._lock: asyncio.Lock | None = None

    @property
    def listenState(self) -> ListenState:
        return self._listenState

    def start(self) -> None:
        raise NotImplementedError

    def stop(self) -> None:
        self._close()

    def _listen(self, ports: tuple[int, ...]) -> None:
        self._coroutineRunner.submit(self._run(ports), done=self._setListenState)

    def _close(self) -> None:
        self._listen(())

    def _onListenStateChanged(self, state: ListenState) -> None:
        pass

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        raise NotImplementedError

    def _setListenState(self, state: ListenState) -> None:
        if state == self._listenState:
            return
        self._listenState = state
        self._onListenStateChanged(state)
        self.listenStateChanged.emit(state)

    async def _run(self, ports: tuple[int, ...]) -> ListenState:
        if self._lock is None:
            self._lock = asyncio.Lock()
        async with self._lock:
            if ports and self._servers and self._servers[0].sockets[0].getsockname()[1] == ports[0]:
                return ListenState(ListenStatus.LISTENING, ports[0])
            servers, self._servers = self._servers, []
            for server in servers:
                server.close()
            connections = list(self._connections)
            for task in connections:
                task.cancel()
            if connections:
                await asyncio.gather(*connections, return_exceptions=True)
            for server in servers:
                await server.wait_closed()
            if not ports:
                return ListenState()
            return await self._open(ports)

    async def _open(self, ports: tuple[int, ...]) -> ListenState:
        for index, candidate in enumerate(ports):
            try:
                ipv4 = createSocket("127.0.0.1", candidate)
                break
            except OSError as e:
                if index + 1 < len(ports) and e.errno in CONFLICT_ERRNOS:
                    logger.info("Port 127.0.0.1:{} unavailable ({}), trying next candidate port", candidate, e)
                    continue
                logger.error("Port listener failed to bind 127.0.0.1:{}: {}", ports[0], e)
                return ListenState(ListenStatus.FAILED, ports[0], error=toListenError(e, ports[0]))

        boundPort = ipv4.getsockname()[1]
        sockets = [ipv4]
        try:
            sockets.append(createSocket("::1", boundPort))
        except OSError as e:
            logger.warning("Port listener failed to bind [::1]:{}: {}", boundPort, e)

        for sock in sockets:
            self._servers.append(await asyncio.start_server(self._onConnection, sock=sock))
        return ListenState(ListenStatus.LISTENING, boundPort)

    async def _onConnection(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if not self._servers:
            writer.close()
            return
        task = asyncio.current_task()
        self._connections.add(task)
        try:
            await self._serve(reader, writer)
        except asyncio.CancelledError:
            pass
        except Exception as e:
            logger.opt(exception=e).warning("Port listener connection failed")
        finally:
            self._connections.discard(task)
            writer.close()
