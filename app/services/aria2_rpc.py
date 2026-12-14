from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from http import HTTPStatus
from pathlib import Path, PureWindowsPath
from secrets import token_hex
from typing import TYPE_CHECKING, Any

from loguru import logger

from app.config.cfg import cfg, currentOutputFolder
from app.config.constants import VERSION
from app.models.task import TaskError, TaskOptions, toTaskError
from app.platform.filesystem import toSafeFilename
from app.services.port_listener import PortListener
from app.services.websocket_stream import WebSocketStream, readHead
from app.signal import Signal

if TYPE_CHECKING:
    from app.models.task import Task
    from app.services.coroutine_runner import CoroutineRunner

JSONRPC_INVALID_REQUEST = -32600
ARIA2_ERROR = 1
MAX_REQUEST_SIZE = 2 * 1024 * 1024


class RpcError(Exception):
    def __init__(self, message: str, code: int = ARIA2_ERROR) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class RpcRequest:
    method: str
    path: str
    headers: dict[str, str]


def parseRequest(head: bytes) -> RpcRequest | None:
    lines = head.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ")
    if len(parts) != 3:
        return None
    headers = {}
    for line in lines[1:]:
        name, sep, value = line.partition(":")
        if sep:
            headers[name.strip().lower()] = value.strip()
    return RpcRequest(parts[0], parts[1].split("?")[0].split("#")[0], headers)


def buildHttpResponse(status: int, body: bytes = b"", headers: dict[str, str] | None = None) -> bytes:
    lines = [
        f"HTTP/1.1 {status} {HTTPStatus(status).phrase}",
        "Access-Control-Allow-Origin: *",
        f"Content-Length: {len(body)}",
        "Connection: close",
        *(f"{name}: {value}" for name, value in (headers or {}).items()),
    ]
    return ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1") + body


def toHeaders(options: dict) -> dict[str, str]:
    raw = options.get("header")
    if isinstance(raw, str):
        lines = [raw]
    elif isinstance(raw, list):
        lines = [h for h in raw if isinstance(h, str)]
    else:
        lines = []
    headers: dict[str, str] = {}
    for line in lines:
        name, sep, value = line.partition(":")
        if sep:
            headers[name.strip()] = value.strip()

    names = {name.lower() for name in headers}
    for optionKey, headerName in (("user-agent", "User-Agent"), ("referer", "Referer")):
        value = options.get(optionKey)
        if isinstance(value, str) and value and optionKey not in names:
            headers[headerName] = value
    return headers


def parseTarget(options: dict, defaultFolder: Path) -> tuple[Path, str]:
    directory = options.get("dir")
    if isinstance(directory, str) and directory:
        path = Path(directory)
        folder = path if path.is_absolute() else defaultFolder / path
    else:
        folder = defaultFolder

    out = options.get("out")
    if not isinstance(out, str) or not out:
        return folder, ""

    stripped = out.lstrip("/\\")
    rawParts = [part for part in stripped.replace("\\", "/").split("/") if part]
    if not rawParts:
        return folder, ""
    if PureWindowsPath(stripped).drive or any(part == ".." for part in rawParts):
        raise RpcError("Invalid out path.")

    isFolderOnly = out.endswith(("/", "\\")) or rawParts[-1] == "."
    parts = [part for part in rawParts if part != "."]
    if not parts:
        return folder, ""

    folderParts, name = (parts, "") if isFolderOnly else (parts[:-1], parts[-1])
    for part in folderParts:
        folder = folder / toSafeFilename(part, fallback="_")
    return folder, name


class Aria2RpcService(PortListener):
    taskDraftRequested = Signal(list, object)
    parseFailed = Signal(str, object)

    def __init__(
        self,
        coroutineRunner: CoroutineRunner,
        parse: Callable[[TaskOptions], Awaitable[Task]],
        addTask: Callable[..., bool],
    ) -> None:
        super().__init__(coroutineRunner)
        self._parse = parse
        self._addTask = addTask
        self._sessionId = token_hex(20)

    def start(self) -> None:
        cfg.isAria2RpcEnabled.valueChanged.connect(self._onConfigChanged)
        cfg.aria2RpcPort.valueChanged.connect(self._onConfigChanged)
        self._onConfigChanged()

    def stop(self) -> None:
        cfg.isAria2RpcEnabled.valueChanged.disconnect(self._onConfigChanged)
        cfg.aria2RpcPort.valueChanged.disconnect(self._onConfigChanged)
        super().stop()

    def _onConfigChanged(self, *_) -> None:
        if cfg.isAria2RpcEnabled.value:
            self._listen((cfg.aria2RpcPort.value,))
        else:
            self._close()

    def _submitTask(self, options: TaskOptions, name: str) -> None:
        self._coroutineRunner.submit(
            self._parse(options),
            done=self._onTaskParsed, failed=self._onTaskParseFailed,
            name=name, url=options.url,
        )

    def _onTaskParsed(self, task: Task, name: str, **_) -> None:
        if name:
            task.setName(name)
        if cfg.shouldDraftTakenDownload.value:
            self.taskDraftRequested.emit([task], None)
            return
        try:
            self._addTask(task)
        except TaskError as e:
            self.taskDraftRequested.emit([task], e)

    def _onTaskParseFailed(self, error, url: str, **_) -> None:
        logger.warning("Aria2 RPC task parse failed: {}", error)
        self.parseFailed.emit(url, toTaskError(error))

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        head = await readHead(reader)
        request = parseRequest(head) if head else None
        if request is None:
            return

        if request.path == "/jsonrpc" and request.method == "GET" and request.headers.get("upgrade", "").lower() == "websocket":
            stream = await WebSocketStream.open(reader, writer, head, maxSize=MAX_REQUEST_SIZE)
            if stream is None:
                return
            async for message in stream.messages():
                await stream.send(json.dumps(await self._runMessage(message), ensure_ascii=False))
            return

        if request.method == "OPTIONS":
            headers = {}
            if "origin" in request.headers and "access-control-request-method" in request.headers:
                headers = {
                    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
                    "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers", ""),
                    "Access-Control-Max-Age": "1728000",
                }
            writer.write(buildHttpResponse(200, headers=headers))
        elif request.path != "/jsonrpc" or request.method != "POST":
            writer.write(buildHttpResponse(404))
        else:
            try:
                length = 0 if "transfer-encoding" in request.headers else int(request.headers.get("content-length", "0"))
                if not 0 <= length <= MAX_REQUEST_SIZE:
                    return
                body = await reader.readexactly(length)
            except (ValueError, asyncio.IncompleteReadError):
                return
            response = await self._runMessage(body)
            if isinstance(response, list) or "error" not in response:
                status = 200
            elif response["error"]["code"] in (ARIA2_ERROR, JSONRPC_INVALID_REQUEST):
                status = 400
            else:
                status = 500
            payload = json.dumps(response, ensure_ascii=False).encode("utf-8")
            writer.write(buildHttpResponse(status, payload, {"Content-Type": "application/json-rpc"}))
        await writer.drain()

    async def _runMessage(self, message: bytes) -> dict | list:
        try:
            data = json.loads(message)
        except ValueError:
            return {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error."}}
        if isinstance(data, list):
            items = [item for item in data if isinstance(item, dict)]
        elif isinstance(data, dict):
            items = [data]
        else:
            return {"jsonrpc": "2.0", "id": None, "error": {"code": JSONRPC_INVALID_REQUEST, "message": "Invalid Request."}}

        responses = []
        for item in items:
            rpcId = item.get("id")
            try:
                method = item.get("method")
                params = item.get("params", [])
                if "id" not in item or not isinstance(method, str):
                    raise RpcError("Invalid Request.", JSONRPC_INVALID_REQUEST)
                if not isinstance(params, list):
                    raise RpcError("Invalid params.", -32602)
                result = await self._runMethod(method, params)
                responses.append({"jsonrpc": "2.0", "id": rpcId, "result": result})
            except RpcError as e:
                responses.append({"jsonrpc": "2.0", "id": rpcId, "error": {"code": e.code, "message": str(e)}})
        return responses if isinstance(data, list) else responses[0]

    async def _runMethod(self, method: Any, params: list) -> Any:
        if method == "system.multicall":
            if not params or not isinstance(params[0], list):
                raise RpcError("The parameter at 0 has wrong type.")
            results = []
            for call in params[0]:
                call = call if isinstance(call, dict) else {}
                callParams = call.get("params")
                try:
                    value = await self._runMethod(
                        call.get("methodName"), callParams if isinstance(callParams, list) else []
                    )
                    results.append([value])
                except RpcError as e:
                    results.append({"code": e.code, "message": str(e)})
            return results

        token = ""
        if params and isinstance(params[0], str) and params[0].startswith("token:"):
            token, params = params[0].removeprefix("token:"), params[1:]
        if (secret := cfg.aria2RpcToken.value) and token != secret:
            await asyncio.sleep(1)
            raise RpcError("Unauthorized")

        match method:
            case "aria2.getVersion":
                return {"version": VERSION, "enabledFeatures": ["HTTPS"]}
            case "aria2.getGlobalOption":
                return {"dir": str(currentOutputFolder())}
            case "aria2.getSessionInfo":
                return {"sessionId": self._sessionId}
            case "aria2.addUri":
                if not params:
                    raise RpcError("The parameter at 0 is required but missing.")
                if not isinstance(params[0], list):
                    raise RpcError("The parameter at 0 has wrong type.")
                uris = [uri for uri in params[0] if isinstance(uri, str)]
                if not uris:
                    raise RpcError("URI is not provided.")
                options = params[1] if len(params) > 1 else {}
                if not isinstance(options, dict):
                    raise RpcError("The parameter at 1 has wrong type.")

                outputFolder, name = parseTarget(options, currentOutputFolder())
                taskOptions = TaskOptions(
                    url=uris[0],
                    headers=toHeaders(options),
                    outputFolder=outputFolder,
                    clientProfile="" if cfg.aria2RpcEmulateFingerprint.value else "raw",
                )
                self._coroutineRunner.post(self._submitTask, taskOptions, name)
                return token_hex(8)
            case _:
                raise RpcError(f"No such method: {method}")
