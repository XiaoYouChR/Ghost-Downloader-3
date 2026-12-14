from __future__ import annotations

import asyncio
import json
import struct
import zipfile
from dataclasses import dataclass, field
from enum import StrEnum
from io import BytesIO
from pathlib import Path
from secrets import token_urlsafe
from typing import TYPE_CHECKING

from loguru import logger

from app.config.cfg import cfg, currentOutputFolder
from app.config.constants import LATEST_EXTENSION_VERSION, VERSION
from app.config.paths import EXTENSION_DIR
from app.models.task import MergeTaskOptions, PageTaskOptions, ResourceTaskOptions, Task, TaskError, TaskOptions, TaskStatus
from app.platform.filesystem import isExisting
from app.services.port_listener import ListenState, ListenStatus, PortListener
from app.services.websocket_stream import WebSocketStream, readHead
from app.signal import Signal
from app.update import isNewer

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable
    from app.services.coroutine_runner import CoroutineRunner
    from app.services.task_service import TaskService

PROTOCOL_VERSION = 2
CANDIDATE_PORTS = (14370, 24370, 34370, 44370, 38370)


@dataclass(frozen=True)
class PairRequest:
    requestId: str
    peerAddress: str
    extensionVersion: str
    stream: WebSocketStream = field(repr=False, compare=False)


@dataclass(eq=False)
class BrowserSession:
    stream: WebSocketStream = field(repr=False)
    installType: str = ""
    version: str = ""
    isSubscribing: bool = False
    lastSentSnapshot: str | None = field(default=None, repr=False)


class TaskAction(StrEnum):
    TOGGLE_PAUSE = "toggle_pause"
    CANCEL = "cancel"
    REMOVE = "remove"
    REDOWNLOAD = "redownload"
    OPEN_FILE = "open_file"
    OPEN_FOLDER = "open_folder"


def toTaskOptions(source: str, payload: dict) -> TaskOptions:
    rawPath = payload.get("path")
    outputFolder = Path(rawPath) if isinstance(rawPath, str) and rawPath else currentOutputFolder()

    def buildResource(item: dict, *, subworkerCount: int | None = None) -> ResourceTaskOptions:
        headers = item.get("headers") or {}
        url = item.get("url")
        name = item.get("filename")
        size = item.get("size")
        return ResourceTaskOptions(
            url=url if isinstance(url, str) else "",
            outputFolder=outputFolder,
            name=name if isinstance(name, str) else "",
            size=size if type(size) is int and size > 0 else 0,
            canUseRangeRequests=bool(item.get("supportsRange")),
            headers=headers,
            sourceUserAgent=headers.get("user-agent", ""),
            subworkerCount=subworkerCount if subworkerCount is not None else cfg.preBlockNum.value,
        )

    match source:
        case "resource_merge":
            resources = payload.get("resources") or []
            video = buildResource(resources[0]) if len(resources) > 0 else None
            audio = buildResource(resources[1]) if len(resources) > 1 else None
            return MergeTaskOptions(
                url=video.url if video else "",
                outputFolder=outputFolder,
                video=video,
                audio=audio,
            )
        case "page_media":
            headers = payload.get("headers") or {}
            url = payload.get("url")
            pageTitle = payload.get("pageTitle")
            return PageTaskOptions(
                url=url if isinstance(url, str) else "",
                outputFolder=outputFolder,
                pageTitle=pageTitle if isinstance(pageTitle, str) else "",
                headers=headers,
                sourceUserAgent=headers.get("user-agent", ""),
            )
        case "resource" | "download":
            preBlockNum = payload.get("preBlockNum")
            subworkerCount = preBlockNum if type(preBlockNum) is int and preBlockNum > 0 else cfg.preBlockNum.value
            return buildResource(payload, subworkerCount=subworkerCount)
        case _:
            raise ValueError(f"unsupported task source: {source}")


def toTaskSummary(task: Task) -> dict:
    progress, speed, receivedBytes = task.currentSnapshot()
    outputPath = Path(task.outputPath)
    return {
        "taskId": task.taskId,
        "name": task.name,
        "status": task.status.name.lower(),
        "progress": round(progress, 2),
        "receivedBytes": receivedBytes,
        "fileSize": task.fileSize,
        "speed": speed,
        "createdAt": task.createdAt,
        "canPause": task.canPause,
        "canOpenFile": isExisting(outputPath),
        "canOpenFolder": isExisting(outputPath.parent),
        "packName": task.packId,
    }


class BrowserService(PortListener):
    pairRequestChanged = Signal(object)
    connectionChanged = Signal()
    protocolMismatched = Signal()
    taskDraftRequested = Signal(list, object)
    extensionUpdated = Signal(str)

    def __init__(
        self,
        coroutineRunner: CoroutineRunner,
        taskService: TaskService,
        speedChanged: Signal,
        parse: Callable[[TaskOptions], Awaitable[Task]],
        loadCrx: Callable[[], bytes],
    ) -> None:
        super().__init__(coroutineRunner)
        self._taskService = taskService
        self._speedChanged = speedChanged
        self._parse = parse
        self._loadCrx = loadCrx
        self._sessions: list[BrowserSession] = []
        self._pairRequest: PairRequest | None = None
        self._isSnapshotScheduled = False
        self._hasUpdatedExtension = False
        if not cfg.browserExtensionPairToken.value:
            cfg.set(cfg.browserExtensionPairToken, token_urlsafe(16))

    @property
    def sessions(self) -> tuple[BrowserSession, ...]:
        return tuple(self._sessions)

    def start(self) -> None:
        cfg.isBrowserExtensionEnabled.valueChanged.connect(self._onConfigChanged)
        cfg.browserExtensionPort.valueChanged.connect(self._onConfigChanged)
        cfg.shouldAutoSelectBrowserPort.valueChanged.connect(self._onConfigChanged)
        ts = self._taskService
        for signal in (
            ts.taskAdded, ts.taskRemoved, ts.taskStarted, ts.taskPaused,
            ts.taskCompleted, ts.taskFailed, ts.seedingStarted, ts.seedingStopped,
            ts.queueChanged, ts.fileDisappeared, self._speedChanged,
        ):
            signal.connect(self._onTasksChanged)
        self._onConfigChanged()

    def stop(self) -> None:
        cfg.isBrowserExtensionEnabled.valueChanged.disconnect(self._onConfigChanged)
        cfg.browserExtensionPort.valueChanged.disconnect(self._onConfigChanged)
        cfg.shouldAutoSelectBrowserPort.valueChanged.disconnect(self._onConfigChanged)
        ts = self._taskService
        for signal in (
            ts.taskAdded, ts.taskRemoved, ts.taskStarted, ts.taskPaused,
            ts.taskCompleted, ts.taskFailed, ts.seedingStarted, ts.seedingStopped,
            ts.queueChanged, ts.fileDisappeared, self._speedChanged,
        ):
            signal.disconnect(self._onTasksChanged)
        super().stop()

    async def install(self) -> Path:
        def unpack() -> Path:
            crx = self._loadCrx()
            headerSize = struct.unpack_from("<I", crx, 8)[0]
            EXTENSION_DIR.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(BytesIO(crx[12 + headerSize:])) as zf:
                zf.extractall(EXTENSION_DIR)
            return EXTENSION_DIR

        return await asyncio.to_thread(unpack)

    def regenerateToken(self) -> str:
        token = token_urlsafe(16)
        cfg.set(cfg.browserExtensionPairToken, token)
        sessions, self._sessions = self._sessions, []
        for session in sessions:
            self._coroutineRunner.submit(session.stream.close())
        if sessions:
            self.connectionChanged.emit()
        return token

    def approvePair(self, requestId: str) -> None:
        if self._pairRequest is None or self._pairRequest.requestId != requestId:
            return
        stream = self._pairRequest.stream
        self._pairRequest = None
        self.pairRequestChanged.emit(None)
        self._send(stream, {
            "type": "pair_result",
            "requestId": requestId,
            "ok": True,
            "token": cfg.browserExtensionPairToken.value,
            "message": "配对成功",
        })

    def rejectPair(self, requestId: str) -> None:
        if self._pairRequest is None or self._pairRequest.requestId != requestId:
            return
        stream = self._pairRequest.stream
        self._pairRequest = None
        self.pairRequestChanged.emit(None)
        self._send(stream, {
            "type": "pair_result",
            "requestId": requestId,
            "ok": False,
            "message": "已拒绝配对请求",
        })

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        head = await readHead(reader)
        stream = await WebSocketStream.open(reader, writer, head, maxSize=2**20) if head else None
        if stream is None:
            return
        host, port = writer.get_extra_info("peername")[:2]
        peerAddress = f"{host}:{port}"
        session = BrowserSession(stream=stream)
        try:
            async for message in stream.messages():
                self._coroutineRunner.post(self._onMessage, session, peerAddress, message)
        finally:
            self._coroutineRunner.post(self._onDisconnected, session)

    def _onListenStateChanged(self, state: ListenState) -> None:
        if (
            state.status == ListenStatus.LISTENING
            and cfg.isBrowserExtensionEnabled.value
            and cfg.shouldAutoSelectBrowserPort.value
            and cfg.browserExtensionPort.value != state.port
        ):
            cfg.set(cfg.browserExtensionPort, state.port)

    def _onConfigChanged(self, *_) -> None:
        if not cfg.isBrowserExtensionEnabled.value:
            self._close()
            return
        port = cfg.browserExtensionPort.value
        ports = (port, *(p for p in CANDIDATE_PORTS if p != port)) if cfg.shouldAutoSelectBrowserPort.value else (port,)
        self._listen(ports)

    def _onTasksChanged(self, *_) -> None:
        if self._isSnapshotScheduled or not any(s.isSubscribing for s in self._sessions):
            return
        self._isSnapshotScheduled = True
        self._coroutineRunner.post(self._sendSnapshots)

    def _sendSnapshots(self) -> None:
        self._isSnapshotScheduled = False
        subscribers = [s for s in self._sessions if s.isSubscribing]
        if not subscribers:
            return
        tasks = sorted(self._taskService.tasks, key=lambda t: t.createdAt, reverse=True)
        snapshot = json.dumps({
            "type": "task_snapshot",
            "tasks": [toTaskSummary(t) for t in tasks],
        }, ensure_ascii=False)
        for session in subscribers:
            if session.lastSentSnapshot == snapshot:
                continue
            session.lastSentSnapshot = snapshot
            self._coroutineRunner.submit(session.stream.send(snapshot))

    def _onMessage(self, session: BrowserSession, peerAddress: str, message: bytes) -> None:
        try:
            data = json.loads(message)
        except ValueError:
            self._send(session.stream, {"type": "error", "message": "无效的消息格式", "code": "bad_request"})
            return

        if not isinstance(data, dict):
            self._send(session.stream, {"type": "error", "message": "无效的消息结构", "code": "bad_request"})
            return

        match data.get("type"):
            case "pair_request":
                rawRequestId = data.get("requestId")
                requestId = rawRequestId if isinstance(rawRequestId, str) else ""
                if self._pairRequest is not None and self._pairRequest.stream is not session.stream:
                    self._send(session.stream, {
                        "type": "pair_result",
                        "requestId": requestId,
                        "ok": False,
                        "message": "已有配对请求待处理",
                    })
                    return
                extensionVersion = data.get("extensionVersion")
                self._pairRequest = PairRequest(
                    requestId=requestId,
                    peerAddress=peerAddress,
                    extensionVersion=extensionVersion if isinstance(extensionVersion, str) else "",
                    stream=session.stream,
                )
                self.pairRequestChanged.emit(self._pairRequest)
            case "hello":
                self._onHello(session, data)
            case "subscribe_tasks" | "create_task" | "task_action" as msgType:
                if session not in self._sessions:
                    self._send(session.stream, {
                        "type": "error", "message": "请先完成握手认证", "code": "unauthorized",
                    })
                    self._coroutineRunner.submit(session.stream.close())
                    return
                if msgType == "subscribe_tasks":
                    session.isSubscribing = True
                    session.lastSentSnapshot = None
                    self._sendSnapshots()
                elif msgType == "create_task":
                    self._onCreateTask(session.stream, data)
                else:
                    self._onTaskAction(session.stream, data)
            case _:
                self._send(session.stream, {"type": "error", "message": "未知的消息类型", "code": "bad_request"})

    def _onDisconnected(self, session: BrowserSession) -> None:
        if self._pairRequest is not None and self._pairRequest.stream is session.stream:
            self._pairRequest = None
            self.pairRequestChanged.emit(None)
        if session in self._sessions:
            self._sessions.remove(session)
            self.connectionChanged.emit()

    def _onHello(self, session: BrowserSession, data: dict) -> None:
        requestId = data.get("requestId")
        extra = {"requestId": requestId} if isinstance(requestId, str) and requestId else {}

        protocolVersion = data.get("protocolVersion")
        if type(protocolVersion) is not int or protocolVersion != PROTOCOL_VERSION:
            self._send(session.stream, {
                "type": "error", "message": "协议版本不匹配", "code": "protocol_mismatch", **extra,
            })
            self._coroutineRunner.submit(session.stream.close())
            self.protocolMismatched.emit()
            return

        if data.get("token") != cfg.browserExtensionPairToken.value:
            self._send(session.stream, {
                "type": "error", "message": "配对令牌无效", "code": "unauthorized", **extra,
            })
            self._coroutineRunner.submit(session.stream.close())
            return

        version = data.get("extensionVersion")
        installType = data.get("installType")
        session.version = version if isinstance(version, str) else ""
        session.installType = installType if isinstance(installType, str) else ""
        if session not in self._sessions:
            self._sessions.append(session)
        self.connectionChanged.emit()

        self._send(session.stream, {
            "type": "hello_ack",
            "protocolVersion": PROTOCOL_VERSION,
            "appVersion": VERSION,
            "capabilities": {
                "taskSnapshots": True,
                "taskActions": [a.value for a in TaskAction],
            },
        })

        if (
            session.installType == "development"
            and isNewer(session.version, LATEST_EXTENSION_VERSION)
            and not self._hasUpdatedExtension
        ):
            self._hasUpdatedExtension = True

            def onInstalled(_path: Path) -> None:
                if session not in self._sessions:
                    return
                self._send(session.stream, {"type": "reload"})
                self.extensionUpdated.emit(LATEST_EXTENSION_VERSION)

            def onFailed(error: Exception) -> None:
                self._hasUpdatedExtension = False
                logger.warning("Browser extension extract failed: {}", error)

            self._coroutineRunner.submit(self.install(), done=onInstalled, failed=onFailed)

    def _onCreateTask(self, stream: WebSocketStream, data: dict) -> None:
        requestId = data.get("requestId")
        payload = data.get("payload")
        if not isinstance(requestId, str) or not requestId or not isinstance(payload, dict):
            self._send(stream, {"type": "error", "message": "无效的请求", "code": "bad_request"})
            return

        rawSource = data.get("source")
        source = rawSource if isinstance(rawSource, str) else "resource"
        if source not in {"download", "resource", "resource_merge", "page_media"}:
            self._send(stream, {"type": "error", "message": "未知的任务来源", "code": "bad_request"})
            return

        try:
            options = toTaskOptions(source, payload)
        except Exception as e:
            self._send(stream, {
                "type": "create_task_result", "requestId": requestId, "status": "rejected", "message": repr(e),
            })
            return

        rawTitle = data.get("title")
        title = rawTitle if isinstance(rawTitle, str) else ""
        draft = data.get("draft")
        decryptionKeys = payload.get("decryptionKeys") or []

        def onParseFailed(error: Exception, **_) -> None:
            self._send(stream, {
                "type": "create_task_result", "requestId": requestId, "status": "rejected", "message": str(error),
            })

        self._coroutineRunner.submit(
            self._parse(options),
            done=self._onTaskParsed,
            failed=onParseFailed,
            stream=stream,
            requestId=requestId,
            title=title,
            draft=draft,
            decryptionKeys=decryptionKeys,
        )

    def _onTaskParsed(
        self,
        task: Task,
        stream: WebSocketStream,
        requestId: str,
        title: str,
        draft: bool | None = None,
        decryptionKeys: list | None = None,
    ) -> None:
        if decryptionKeys:
            task.setOptions({"decryptionKeys": decryptionKeys})

        if title:
            existingSuffix = Path(task.name).suffix
            if existingSuffix and not title.lower().endswith(existingSuffix.lower()):
                task.setName(title + existingSuffix)
            else:
                task.setName(title)

        shouldDraft = draft if draft is not None else cfg.shouldDraftTakenDownload.value
        if shouldDraft:
            self._send(stream, {
                "type": "create_task_result", "requestId": requestId, "status": "drafted", "taskId": task.taskId,
            })
            self.taskDraftRequested.emit([task], None)
            return

        try:
            isAdded = self._taskService.add(task)
        except TaskError as e:
            self._send(stream, {
                "type": "create_task_result", "requestId": requestId, "status": "drafted", "taskId": task.taskId,
            })
            self.taskDraftRequested.emit([task], e)
            return

        status = "created" if isAdded else "drafted"
        self._send(stream, {
            "type": "create_task_result", "requestId": requestId, "status": status, "taskId": task.taskId,
        })

    def _onTaskAction(self, stream: WebSocketStream, data: dict) -> None:
        from app.platform.desktop import openFile, revealInFolder

        requestId = data.get("requestId")
        if not isinstance(requestId, str) or not requestId:
            self._send(stream, {"type": "error", "message": "缺少 requestId", "code": "bad_request"})
            return

        def reply(ok: bool, message: str = "") -> None:
            extra = {"message": message} if message else {}
            self._send(stream, {"type": "task_action_result", "requestId": requestId, "ok": ok, **extra})

        try:
            action = TaskAction(data.get("action"))
        except ValueError:
            reply(False, "不支持的操作")
            return

        taskId = data.get("taskId")
        task = self._taskService.taskById(taskId) if isinstance(taskId, str) else None
        if task is None:
            reply(False, "任务不存在")
            return

        try:
            match action:
                case TaskAction.TOGGLE_PAUSE:
                    if task.status == TaskStatus.RUNNING:
                        if not task.canPause:
                            reply(False, "当前任务不支持暂停")
                            return
                        self._taskService.pause(task)
                    elif task.status == TaskStatus.COMPLETED:
                        reply(False, "任务已完成")
                        return
                    else:
                        self._taskService.start(task)
                case TaskAction.CANCEL:
                    self._taskService.delete(task, shouldDeleteFiles=True)
                case TaskAction.REMOVE:
                    self._taskService.delete(task, shouldDeleteFiles=False)
                case TaskAction.REDOWNLOAD:
                    self._taskService.redownload(task)
                case TaskAction.OPEN_FILE:
                    path = Path(task.outputPath)
                    if not isExisting(path):
                        reply(False, "文件尚未生成")
                        return
                    openFile(path)
                case TaskAction.OPEN_FOLDER:
                    path = Path(task.outputPath)
                    if not isExisting(path.parent):
                        reply(False, "目录不存在")
                        return
                    revealInFolder(path)

            reply(True)
        except Exception as e:
            logger.opt(exception=e).error("Browser task action failed")
            reply(False, repr(e))

    def _send(self, stream: WebSocketStream, payload: dict) -> None:
        self._coroutineRunner.submit(stream.send(json.dumps(payload, ensure_ascii=False)))
