from __future__ import annotations

import asyncio
import inspect
import json
from dataclasses import asdict, dataclass, field
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING

from loguru import logger

from app.config.cfg import addRecentFolder, cfg, currentOutputFolder, removeRecentFolder
from app.config.constants import CHROME_WEBSTORE_URL, EDGE_ADDONS_URL, FIREFOX_ADDONS_URL
from app.platform.file_watcher import InotifyFileWatcher
from app.platform.filesystem import deletePath, isExisting
from app.services.port_listener import ListenStatus
from app.services.task_service import NameConflictChoice

if TYPE_CHECKING:
    from app.models.task import Task
    from app.services.task_draft import TaskDraft


@dataclass
class DraftAdapter:
    flowKey: str
    draft: TaskDraft
    options: dict = field(default_factory=dict)
    names: dict[str, str] = field(default_factory=dict)
    parseIds: list[str] = field(default_factory=list)
    probes: dict[tuple[str, str], asyncio.Task] = field(default_factory=dict)
    probeErrors: dict[tuple[str, str], dict] = field(default_factory=dict)
    addError: dict | None = None


def deletePermanently(path: Path) -> bool:
    deletePath(path)
    return True


class Bridge:
    def __init__(self, flows, crxPath: Path):
        from app.config.paths import APP_DATA_DIR

        logger.add(f"{APP_DATA_DIR}/GhostDownloader.log", rotation="512 KB", retention=3)
        cfg.load(f"{APP_DATA_DIR}/UserConfig.json")

        from app.engine import Engine
        from app.services.coroutine_runner import CoroutineRunner

        loop = asyncio.new_event_loop()
        self._loop = loop
        self._coroutineRunner = CoroutineRunner(
            dispatcher=loop.call_soon_threadsafe,
            isAlive=None,
            loop=loop,
        )
        self._engine = Engine(
            self._coroutineRunner, InotifyFileWatcher(loop, self._coroutineRunner.post),
            loadCrx=crxPath.read_bytes,
            deleteRecoverably=deletePermanently,
        )
        self._isTasksPending = False
        self._missingTaskIds: set[str] = set()
        self._categoryService = self._engine.categoryService
        self._speedMeter = self._engine.speedMeter
        self._taskService = self._engine.taskService
        self._nameConflictQueue = self._engine.nameConflictQueue
        self._runtimeStatusService = self._engine.runtimeStatusService
        self._featureService = self._engine.featureService
        self._browserService = self._engine.browserService
        self._aria2RpcService = self._engine.aria2RpcService

        from app.models.pack import PackServices

        self._flows = flows
        self._packAdapters: dict = {}
        self._packStates: dict = {}
        self._loadPacks(PackServices(
            coroutineRunner=self._coroutineRunner,
            speedMeter=self._speedMeter,
        ))

        from app.services.update_service import UpdateService

        self._updateService = UpdateService(self._coroutineRunner)
        self._lastUpdatePercent: int | None = None
        self._releaseNotes: dict[str, dict] = {}
        self._checksumTickWorkId: str | None = None
        self._pendingTasks: set[asyncio.Task] = set()
        self._editTasks: dict[str, asyncio.Task] = {}
        self._confirmingDraftId: str | None = None

        cfg.load(f"{APP_DATA_DIR}/UserConfig.json")

        self._drafts = {
            "main": self._buildDraftAdapter("main", "draftState"),
            "overlay": self._buildDraftAdapter("overlay", "draftOverlay"),
        }

        self._browserService.pairRequestChanged.connect(self._emitPairRequest)
        self._browserService.connectionChanged.connect(self._emitBrowserExtension)
        self._browserService.listenStateChanged.connect(self._emitBrowserExtension)
        self._browserService.listenStateChanged.connect(self._emitKeepAlive)
        self._browserService.taskDraftRequested.connect(self._onTaskDraftRequested)
        self._browserService.extensionUpdated.connect(self._onExtensionUpdated)
        self._aria2RpcService.taskDraftRequested.connect(self._onTaskDraftRequested)
        self._aria2RpcService.parseFailed.connect(self._onParseFailed)
        self._aria2RpcService.listenStateChanged.connect(self._emitAria2Rpc)
        self._aria2RpcService.listenStateChanged.connect(self._emitKeepAlive)

        self._coroutineRunner.start()

    def request(self, name: str, *args):
        return asyncio.run_coroutine_threadsafe(self._run(name, args), self._loop).result()

    async def _run(self, name: str, args: tuple):
        result = getattr(self, name)(*args)
        if inspect.isawaitable(result):
            result = await result
        return json.dumps(result, ensure_ascii=False)

    def _setState(self, key: str, value) -> None:
        self._flows.setState(key, json.dumps(value, ensure_ascii=False))

    def _buildDraftAdapter(self, draftId: str, flowKey: str) -> DraftAdapter:
        from app.services.task_draft import TaskDraft

        taskDraft = TaskDraft(self._coroutineRunner, self._featureService, self._taskService.add)
        adapter = DraftAdapter(flowKey=flowKey, draft=taskDraft)
        taskDraft.addFailed.connect(partial(self._onDraftAddFailed, draftId=draftId))
        taskDraft.parseSucceeded.connect(partial(self._onDraftParseSucceeded, draftId=draftId))
        taskDraft.itemsCleared.connect(partial(self._onDraftCleared, draftId=draftId))
        return adapter

    def _draftById(self, draftId: str = "main") -> DraftAdapter:
        return self._drafts[draftId]

    def activate(self):
        from app.config.paths import APP_DATA_DIR

        self._engine.start()
        self._setupFlows()
        self._emitBrowserExtension()
        self._emitAria2Rpc()
        self._loop.call_later(2.0, self._runStartupChecks)
        logger.info("Engine started, dataDir={}", APP_DATA_DIR)

    def _runStartupChecks(self):
        from app.config.paths import APP_DATA_DIR

        for path in (APP_DATA_DIR / "cache").glob("*.apk"):
            path.unlink(missing_ok=True)
        if cfg.shouldCheckUpdateAtStartup.value:
            self._updateService.check()
            for runtime in self._featureService.runtimes():
                if runtime.canInstall and runtime.isAppManaged():
                    self._runtimeStatusService.refreshStatus(runtime)

    def _onFileDisappeared(self, task):
        self._missingTaskIds.add(task.taskId)

    def _clearMissing(self, task):
        self._missingTaskIds.discard(task.taskId)

    def _setupFlows(self):
        from app.models.task import TaskStatus

        self._missingTaskIds = {
            t.taskId for t in self._taskService.tasks
            if t.status == TaskStatus.COMPLETED and t.hasOutputFile and not isExisting(t.outputPath)
        }
        self._taskService.fileDisappeared.connect(self._onFileDisappeared)
        self._taskService.taskRemoved.connect(self._missingTaskIds.discard)
        self._taskService.taskStarted.connect(self._clearMissing)
        self._taskService.taskCompleted.connect(self._clearMissing)

        for signal in (
            self._taskService.taskAdded,
            self._taskService.taskRemoved,
            self._taskService.taskStarted,
            self._taskService.taskPaused,
            self._taskService.taskCompleted,
            self._taskService.taskFailed,
            self._taskService.tasksAllCompleted,
            self._taskService.seedingStarted,
            self._taskService.seedingStopped,
            self._taskService.queueChanged,
            self._taskService.fileDisappeared,
        ):
            signal.connect(self._onTasksChanged)

        self._taskService.taskCompleted.connect(self._onTaskCompleted)
        self._taskService.checksumStarted.connect(self._onChecksumStarted)
        self._taskService.checksumCompleted.connect(self._onChecksumCompleted)
        self._taskService.checksumStopped.connect(self._onChecksumStopped)
        self._taskService.taskFailed.connect(self._onTaskFailed)
        self._taskService.diskSpaceInsufficient.connect(self._onDiskSpaceInsufficient)
        self._nameConflictQueue.conflictChanged.connect(self._onNameConflictChanged)
        self._taskService.overwriteFailed.connect(self._onOverwriteFailed)
        self._taskService.editFailed.connect(self._onTaskEditFailed)

        self._speedMeter.speedChanged.connect(self._emitKeepAlive)
        self._speedMeter.speedChanged.connect(self._emitTaskProgress)

        self._runtimeStatusService.statusChanged.connect(lambda _: self._emitRuntimes())

        self._categoryService.categoriesChanged.connect(self._emitCategoryState)
        cfg.isCategoryEnabled.valueChanged.connect(self._emitCategoryState)
        cfg.downloadFolder.valueChanged.connect(self._emitCategoryState)

        for item in cfg.byName.values():
            item.valueChanged.connect(self._emitSettings)
            if item.restart:
                item.valueChanged.connect(self._onRestartSettingChanged)

        for draftId, adapter in self._drafts.items():
            emit = partial(self._emitDraft, draftId)
            for signal in (adapter.draft.itemsChanged, adapter.draft.itemsCleared):
                signal.connect(emit)
            cfg.preBlockNum.valueChanged.connect(emit)
            onFolderChanged = partial(self._onDraftDefaultFolderChanged, draftId)
            for item in (cfg.downloadFolder, cfg.shouldUseLastFolder, cfg.lastOutputFolder):
                item.valueChanged.connect(onFolderChanged)

        self._updateService.changed.connect(self._onUpdateChanged)
        cfg.ignoredUpdateVersion.valueChanged.connect(lambda _: self._emitUpdate())

        self._emitPairRequest()
        self._emitCategoryState()
        self._emitSettings()
        self._emitTasks()
        for draftId in self._drafts:
            self._emitDraft(draftId)
        self._emitUpdate()

        for packId in self._packStates:
            self._emitPackStates(packId)

    def _emitKeepAlive(self, *_args):
        self._setState("keepAlive", self.keepAlive())

    def _emitNotice(self, kind: str, **fields):
        self._flows.sendEvent("notice", json.dumps({"kind": kind, **fields}, ensure_ascii=False))

    def _onTaskCompleted(self, task):
        category = self._categoryService.categoryById(self._categoryService.categoryOf(task))
        self._emitNotice("taskCompleted", taskId=task.taskId, name=task.name,
                         path=str(task.outputPath), folder=str(task.outputFolder),
                         icon=category.icon if category else "DOCUMENT")

    def _onTaskFailed(self, task):
        error = task.lastError
        self._emitNotice("taskFailed", taskId=task.taskId, name=task.name,
                         **(error.toDict() if error else {"message": "", "params": {}}))

    def _onTaskEditFailed(self, task, error):
        logger.warning("无法修改 {}：{}", task.name, error)
        self._emitNotice("taskEditFailed", taskId=task.taskId, name=task.name,
                         **(error.toDict() if error else {"message": "", "params": {}}))

    def _onDiskSpaceInsufficient(self, free: int, needed: int):
        self._emitNotice("diskSpace", free=free, needed=needed)

    def _onOverwriteFailed(self, task):
        self._emitNotice("overwriteFailed", name=task.name)

    def _onParseFailed(self, url: str, error):
        self._emitNotice("parseFailed", url=url, **error.toDict())

    def _onNameConflictChanged(self, conflict):
        payload = None if conflict is None else {
            "taskId": conflict.task.taskId,
            "name": conflict.takenPath.name,
            "isFolder": conflict.isFolder,
            "existingSize": conflict.existingSize,
            "modifiedAt": conflict.modifiedAt,
            "newSize": max(conflict.task.fileSize, 0),
            "restCount": conflict.restCount,
        }
        self._setState("nameConflict", payload)

    def setNameConflictChoice(self, taskId: str, choice: str, isAppliedToRest: bool):
        if choice:
            self._nameConflictQueue.setChoice(taskId, NameConflictChoice(choice), isAppliedToRest)
        else:
            self._nameConflictQueue.cancel(taskId)

    def _onDraftDefaultFolderChanged(self, draftId: str, *_args):
        target = self._draftById(draftId)
        if "outputFolder" not in target.options:
            folder = currentOutputFolder()
            for item in target.draft.items():
                if item.task is not None:
                    item.task.setOptions({"outputFolder": folder})
            target.addError = None
        self._emitDraft(draftId)

    def _onTaskDraftRequested(self, tasks, error, draftId: str = "main"):
        target = self._draftById(draftId)
        if error is not None:
            target.addError = error.toDict()
        target.draft.addParsedTasks(tasks)
        if error is not None:
            self._emitNotice("addFailed", count=len(tasks), **error.toDict())
        else:
            self._emitNotice("draftTaken", count=len(tasks), name=tasks[0].name if len(tasks) == 1 else "")

    def _onDraftAddFailed(self, tasks, error, draftId: str = "main"):
        if self._confirmingDraftId == draftId:
            target = self._draftById(draftId)
            target.addError = error.toDict()
            target.draft.addParsedTasks(tasks)
            return
        self._onTaskDraftRequested(tasks, error, "main")

    def _onExtensionUpdated(self, version: str):
        self._emitNotice("extensionUpdated", version=version)

    def _emitSettings(self, *_args):
        self._setState("settings", self.settings())

    def _emitRuntimes(self):
        self._setState("runtimes", self.runtimes())

    def _emitCategoryState(self, *_args):
        self._setState("categoryState", self.categoryState())

    def _onTasksChanged(self, *_args):
        if self._isTasksPending:
            return
        self._isTasksPending = True
        self._coroutineRunner.post(self._emitTasks)

    def _emitTasks(self):
        self._isTasksPending = False
        self._setState("tasks", self.tasks())
        self._emitTaskProgress()
        self._emitKeepAlive()

    def _emitTaskProgress(self, *_args):
        self._setState("taskProgress", self.taskProgress())

    def _emitDraft(self, draftId: str = "main", *_args):
        target = self._draftById(draftId)
        self._setState(target.flowKey, self.draft(draftId))

    def _loadPacks(self, services):
        import importlib
        import sys

        from app.config.constants import VERSION
        from app.config.paths import FEATURES_DIR
        from app.loader import orderedByDependency
        from app.models.pack import PackManifest
        from app.update import parseVersion

        if str(FEATURES_DIR) not in sys.path:
            sys.path.insert(0, str(FEATURES_DIR))

        appVersion = parseVersion(VERSION)
        manifests = []
        for packDir in sorted(FEATURES_DIR.iterdir()):
            if not packDir.is_dir() or packDir.name.startswith((".", "_")):
                continue
            manifest = PackManifest.fromDir(packDir)
            if manifest is None:
                continue
            if manifest.gdMinVersion and appVersion < parseVersion(manifest.gdMinVersion):
                logger.warning("跳过 FeaturePack {}：需要 GD ≥ {}", manifest.name, manifest.gdMinVersion)
                continue
            manifests.append(manifest)

        for manifest in orderedByDependency(manifests):
            try:
                module = importlib.import_module(f"{manifest.name}.{manifest.entryPath.stem}")
                PackClass = getattr(module, manifest.className)
                pack = PackClass(services)
                pack.manifest = manifest
                self._featureService.register(pack)

                try:
                    adapter = importlib.import_module(f"{manifest.name}.android")
                    declared = adapter.init(pack) if hasattr(adapter, 'init') else {}
                    self._packAdapters[pack.packId] = adapter
                    for name, signal in declared.items():
                        if not hasattr(adapter, name):
                            logger.warning("FeaturePack {} 声明的状态 {} 没有对应投影函数",
                                           manifest.name, name)
                            continue
                        signal.connect(partial(self._emitPackState, pack.packId, name))
                        self._packStates.setdefault(pack.packId, []).append(name)
                except ImportError:
                    pass

                logger.success("加载 FeaturePack: {}", manifest.name)
            except Exception as e:
                logger.opt(exception=e).error("加载 FeaturePack 失败: {}", manifest.name)

    def _taskFields(self, task: Task) -> dict:
        from app.models.task import TaskStatus
        return {
            "id": task.taskId,
            "packId": task.packId or "",
            "canEdit": task.canEdit,
            "categoryId": task.category or "",
            "outputPath": str(task.outputPath),
            "outputFolder": str(task.outputFolder),
            "hasOutputFile": task.hasOutputFile,
            "isOutputFolder": task.isOutputFolder,
            "isFileMissing": (task.taskId in self._missingTaskIds
                              and task.status == TaskStatus.COMPLETED and task.hasOutputFile),
            "name": task.name,
            "url": task.url,
            "status": task.status.name,
            "fileSize": task.fileSize,
            "createdAt": task.createdAt,
            "completedAt": task.completedAt,
            "error": task.lastError.toDict() if task.status == TaskStatus.FAILED and task.lastError else None,
            **self._adapterFields(task, 'taskFields'),
            "canPause": task.canPause,
            "canSeed": task.canSeed,
            "isSeeding": task.isSeeding,
        }

    def _allFields(self, task: Task) -> dict:
        progress, speed, received = task.currentSnapshot()
        fields = self._taskFields(task)
        fields["progress"] = progress
        fields["speed"] = speed
        fields["received"] = received
        fields["checksums"] = task.checksums
        fields["checksumProgress"] = self._taskService.checksumProgress(task)
        return fields

    def _queueOrder(self) -> dict:
        return {taskId: i for i, taskId in enumerate(self._taskService.waitingOrder())}

    def _listFields(self, task: Task) -> dict:
        fields = self._allFields(task)
        fields["fileCount"] = len(task.files) if task.files else 0
        fields["selectedFileCount"] = sum(f.selected for f in task.files) if task.files else 0
        return fields

    def tasks(self) -> list[dict]:
        order = self._queueOrder()
        result = []
        for t in self._taskService.tasks:
            fields = self._listFields(t)
            fields["queueOrder"] = order.get(t.taskId)
            result.append(fields)
        return result

    def taskProgress(self) -> dict[str, dict]:
        from app.models.task import TaskStatus
        return {
            t.taskId: self._listFields(t)
            for t in self._taskService.tasks
            if t.status == TaskStatus.RUNNING or t.isSeeding or self._taskService.checksumProgress(t) is not None
        }

    def pause(self, taskId: str):
        from app.models.task import TaskStatus
        task = self._taskService.taskById(taskId)
        if task and (task.status == TaskStatus.WAITING or (task.status == TaskStatus.RUNNING and task.canPause)):
            self._taskService.pause(task)

    def pauseTasks(self, taskIds: str):
        from app.models.task import TaskStatus
        tasks = [t for taskId in json.loads(taskIds) if (t := self._taskService.taskById(taskId)) is not None]
        for task in tasks:
            if task.status == TaskStatus.WAITING:
                self._taskService.pause(task)
        for task in tasks:
            if task.status == TaskStatus.RUNNING and task.canPause:
                self._taskService.pause(task)

    def resume(self, taskId: str):
        task = self._taskService.taskById(taskId)
        if task:
            self._taskService.start(task)

    def pauseAll(self):
        self._taskService.pauseAll()

    def resumeAll(self):
        self._taskService.startAll()

    def startSeeding(self, taskId: str):
        task = self._taskService.taskById(taskId)
        if task and task.canSeed and not task.isSeeding:
            self._taskService.startSeeding(task)

    def stopSeeding(self, taskId: str):
        task = self._taskService.taskById(taskId)
        if task and task.isSeeding:
            self._taskService.stopSeeding(task)

    def finishTask(self, taskId: str):
        task = self._taskService.taskById(taskId)
        if task is None:
            return
        adapter = self._packAdapters.get(task.packId)
        finish = getattr(adapter, "finish", None)
        if finish is not None:
            finish(task)

    def delete(self, taskIds: str, shouldDeleteFiles: bool):
        cfg.set(cfg.shouldDeleteFilesOnRemove, shouldDeleteFiles)
        for taskId in json.loads(taskIds):
            task = self._taskService.taskById(taskId)
            if task:
                self._taskService.delete(task, shouldDeleteFiles)

    def _taskFiles(self, task: Task) -> list[dict]:
        if not task.files:
            return []
        adapter = self._packAdapters.get(task.packId)
        filePath = getattr(adapter, "filePath", None)
        displayPaths = {f.index: (filePath(task, f) if filePath else task.toDisplayPath(f)) for f in task.files}
        groups = self._fileGroups(task, displayPaths)
        fileFields = self._fileFields(task)
        return [
            {
                "index": f.index,
                "path": displayPaths[f.index],
                "groups": groups.get(f.index, []),
                "categoryId": self._categoryService.matchByName(f.relativePath),
                "size": f.size,
                "isSelected": f.selected,
                "isCompleted": f.completed,
                "progress": f.downloadedBytes / f.size * 100 if f.size > 0 else 0,
                "packFields": fileFields.get(f.index, {}),
            }
            for f in task.files
        ]

    def taskDetail(self, taskId: str) -> dict:
        from app.models.task import TaskStatus

        task = self._taskService.taskById(taskId)
        if task is None:
            return {}
        if task.status == TaskStatus.COMPLETED and task.hasOutputFile:
            isMissing = not isExisting(task.outputPath)
            if isMissing != (task.taskId in self._missingTaskIds):
                self._missingTaskIds.add(task.taskId) if isMissing else self._missingTaskIds.discard(task.taskId)
                self._onTasksChanged()
        return {
            "task": self._listFields(task),
            "files": self._taskFiles(task),
            "packDetail": self._adapterFields(task, "detailFields"),
            "canRenameFiles": hasattr(self._packAdapters.get(task.packId), "setFileName"),
        }

    def taskFiles(self, taskId: str) -> list[dict]:
        task = self._taskService.taskById(taskId)
        return self._taskFiles(task) if task is not None else []

    async def taskPackState(self, taskId: str, name: str):
        task = self._taskService.taskById(taskId)
        if task is None:
            return None
        adapter = self._packAdapters.get(task.packId)
        fn = getattr(adapter, name, None) if adapter else None
        if fn is None:
            return None
        result = fn(task)
        return await result if inspect.isawaitable(result) else result

    def setTaskName(self, taskId: str, name: str):
        task = self._taskService.taskById(taskId)
        if task is None:
            return
        task.setName(name.strip())
        self._taskService.flush()
        self._onTasksChanged()

    def applyTaskFileEdits(self, taskId: str, payload: str):
        task = self._taskService.taskById(taskId)
        if task is None:
            return
        edits = json.loads(payload)
        self._applyFileEdits(task, edits)
        selected = {int(i) for i in edits.get("selected", [])}
        self._taskService.updateSelection(task, selected)
        self._onTasksChanged()

    def taskOptions(self, taskId: str) -> dict:
        task = self._taskService.taskById(taskId)
        if task is None:
            raise ValueError("Task no longer exists")
        return self._options(task)

    async def applyTaskEdit(self, taskId: str, values: str) -> None:
        from app.models.task import TaskOptions
        previous = self._editTasks.get(taskId)
        if previous is not None and not previous.done():
            previous.cancel()
        currentTask = asyncio.current_task()
        if currentTask is not None:
            self._editTasks[taskId] = currentTask
        try:
            parsed = toTaskOptionPayload(json.loads(values))
            task = self._taskService.taskById(taskId)
            if task is None:
                raise ValueError("Task no longer exists")

            current = toTaskOptionPayload(self._options(task))
            diff = {k: v for k, v in parsed.items() if k in current and v != current[k]}
            if not diff:
                return

            newUrl = diff.pop("url", None)
            if newUrl and newUrl != task.url:
                newTask = await asyncio.wait_for(self._featureService.parse(
                    TaskOptions.fromOptions({**current, **parsed, "url": newUrl})), 60)
                self._taskService.edit(task, {**current, **parsed}, newTask)
            else:
                self._taskService.edit(task, diff, None)
            if "outputFolder" in diff:
                addRecentFolder(diff["outputFolder"])
            self._onTasksChanged()
        finally:
            if self._editTasks.get(taskId) is currentTask:
                self._editTasks.pop(taskId, None)

    def cancelTaskEdit(self, taskId: str) -> None:
        pending = self._editTasks.get(taskId)
        if pending is not None and not pending.done():
            pending.cancel()

    def categoryState(self) -> dict:
        return {"isEnabled": cfg.isCategoryEnabled.value, "defaultFolder": cfg.downloadFolder.value,
                "categories": [asdict(c) for c in self._categoryService.categories()]}

    def setTaskCategory(self, taskIds: str, categoryId: str):
        changed = False
        for taskId in json.loads(taskIds):
            task = self._taskService.taskById(taskId)
            if task is not None:
                self._taskService.setCategory(task, categoryId)
                changed = True
        if changed:
            self._onTasksChanged()

    def moveToFront(self, taskIds: str):
        self._taskService.moveToFront(json.loads(taskIds))

    def redownload(self, taskId: str):
        task = self._taskService.taskById(taskId)
        if task:
            self._taskService.redownload(task)

    def parse(self, urls: str, draftId: str = "main"):
        target = self._draftById(draftId)
        urlList = [u.strip() for u in urls.splitlines() if u.strip()]
        if target.addError is not None and urlList != target.draft.urls():
            target.addError = None
        target.draft.setUrls(urlList)
        active = set(target.draft.urls())
        self._clearProbes(target, keep=active)

    def submitTasks(self, payload: str, draftId: str = "main") -> bool:
        from app.models.task import TaskOptions

        entries = [e for e in json.loads(payload) if e.get("url")]
        if not entries:
            return False

        if cfg.shouldDraftTakenDownload.value:
            target = self._draftById(draftId)
            hasResolved = any(item.task is not None for item in target.draft.items())
            if not hasResolved and all((e.get("headers") or {}) == (entries[0].get("headers") or {}) for e in entries):
                for entry in entries:
                    if name := (entry.get("name") or ""):
                        target.names[entry["url"]] = name
                target.draft.setBaseOptions({
                    **target.options,
                    **buildHeaderOptions(entries[0].get("headers") or {}),
                })
                target.draft.setUrls([*target.draft.urls(), *(e["url"] for e in entries)])
                target.draft.setBaseOptions(target.options)
            else:
                for entry in entries:
                    headers = entry.get("headers") or {}
                    if not headers:
                        if name := (entry.get("name") or ""):
                            target.names[entry["url"]] = name
                        target.draft.setUrls([*target.draft.urls(), entry["url"]])
                    else:
                        options = TaskOptions.fromOptions({
                            **target.options,
                            **buildHeaderOptions(headers),
                            "url": entry["url"],
                        })
                        target.parseIds.append(self._coroutineRunner.submit(
                            self._featureService.parse(options),
                            done=self._onDraftTaskParsed,
                            failed=self._onDraftTaskParseFailed,
                            name=entry.get("name") or "",
                            url=entry["url"],
                            draftId=draftId,
                        ))
            return True

        for entry in entries:
            options = TaskOptions(
                url=entry["url"],
                **buildHeaderOptions(entry.get("headers") or {}),
            )
            self._pendingTasks.add(
                self._loop.create_task(self._addTask(options, entry.get("name") or ""))
            )
        self._emitKeepAlive()
        return False

    async def _addTask(self, options, name: str):
        from app.models.task import TaskError, toTaskError

        try:
            task = await self._featureService.parse(options)
        except Exception as e:
            logger.warning("Task parse failed: {}", e)
            self._onParseFailed(options.url, toTaskError(e))
        else:
            applyTaskName(task, name)
            try:
                self._taskService.add(task)
            except TaskError as e:
                self._onTaskDraftRequested([task], e)
        finally:
            self._pendingTasks.discard(asyncio.current_task())
            self._emitKeepAlive()

    def _onDraftTaskParsed(self, task, name: str, draftId: str = "main", **_):
        applyTaskName(task, name)
        self._draftById(draftId).draft.addParsedTasks([task])

    def _onDraftTaskParseFailed(self, error, url: str, **_):
        from app.models.task import toTaskError

        logger.warning("Draft task parse failed: {}", error)
        self._onParseFailed(url, toTaskError(error))

    def _clearProbes(self, target: DraftAdapter, url: str | None = None, keep: set[str] | None = None):
        for key in list(target.probes):
            if (url is not None and key[0] != url) or (keep is not None and key[0] in keep):
                continue
            target.probes.pop(key).cancel()
        for key in list(target.probeErrors):
            if (url is not None and key[0] != url) or (keep is not None and key[0] in keep):
                continue
            target.probeErrors.pop(key, None)

    def _onDraftParseSucceeded(self, url: str, task, draftId: str = "main"):
        target = self._draftById(draftId)
        applyTaskName(task, target.names.pop(url, ""))
        self._clearProbes(target, url=url)
        autoProbe = getattr(self._packAdapters.get(task.packId), "AUTO_PROBE", None)
        if autoProbe:
            self._coroutineRunner.submit(self.probeDraft(url, autoProbe, draftId))

    def _onDraftCleared(self, draftId: str = "main"):
        target = self._draftById(draftId)
        for parseId in target.parseIds:
            self._coroutineRunner.cancel(parseId)
        target.parseIds.clear()
        target.names.clear()
        target.addError = None
        self._clearProbes(target)

    def moveDraft(self, fromId: str = "overlay", toId: str = "main"):
        src, dst = self._draftById(fromId), self._draftById(toId)
        options = src.options.copy()
        addError = src.addError
        resolved = [(item.task, item.categoryOverride) for item in src.draft.items() if item.task is not None]
        unresolved = [
            (item.url, src.names.get(item.url, ""), item.categoryOverride)
            for item in src.draft.items() if item.task is None
        ]
        inFlightProbes = [
            (url, kind) for (url, kind), work in src.probes.items()
            if not work.done()
        ]
        self.clearDraft(fromId)
        if addError is not None:
            dst.addError = addError
        if options:
            dst.options.update(options)
            dst.draft.setBaseOptions(dst.options)
        if resolved:
            dst.draft.addParsedTasks([task for task, _ in resolved])
            for task, category in resolved:
                if category is not None:
                    dst.draft.setUrlCategory(task.url, category)
        if unresolved:
            for url, name, _ in unresolved:
                if name:
                    dst.names[url] = name
            dst.draft.setUrls([*dst.draft.urls(), *(url for url, _, _ in unresolved)])
            for url, _, category in unresolved:
                if category is not None:
                    dst.draft.setUrlCategory(url, category)
        for url, kind in inFlightProbes:
            if dst.draft.taskByUrl(url) is not None:
                self._coroutineRunner.submit(self.probeDraft(url, kind, toId))

    def draft(self, draftId: str = "main") -> dict:
        target = self._draftById(draftId)
        result = []
        for item in target.draft.items():
            task = item.task
            categoryId, _ = self._categoryService.outputFolderOf(task) if task else (None, "")
            adapter = self._packAdapters.get(task.packId) if task else None
            result.append({
                "url": item.url,
                "isParsing": task is None and item.error is None,
                "name": "" if task is None else task.name,
                "categoryChoice": task.category if task else None,
                "categoryId": categoryId or "",
                "outputFolder": str(task.outputFolder) if task else "",
                "fileSize": 0 if task is None else task.fileSize,
                "sizeText": "",
                "files": [] if task is None else self._taskFiles(task),
                "error": item.error.toDict() if item.error else None,
                "canSelectFiles": task is not None,
                "canRenameFiles": hasattr(adapter, "setFileName"),
                "canEdit": task.canEdit if task else False,
                "hasConflict": task is not None and self._taskService.probeConflict(task) is not None,
                "probingKinds": [
                    kind for (u, kind), work in target.probes.items()
                    if u == item.url and not work.done()
                ],
                "probeErrors": {
                    kind: err for (u, kind), err in target.probeErrors.items()
                    if u == item.url
                },
                "packId": task.packId if task else "",
                "packFields": {},
                **self._adapterFields(task, "draftFields"),
            })
        return {
            "items": result,
            "outputFolder": str(target.options.get("outputFolder") or currentOutputFolder()),
            "subworkerCount": target.options.get("subworkerCount", cfg.preBlockNum.value),
            "addError": target.addError,
        }

    def setDraftOutputFolder(self, folder, draftId: str = "main"):
        target = self._draftById(draftId)
        folder = Path(folder)
        if target.options.get("outputFolder") == folder and target.addError is None:
            return
        target.addError = None
        target.options["outputFolder"] = folder
        target.draft.setBaseOptions(target.options)

    def setDraft(self, draftId: str, url: str, action: str, *args):
        target = self._draftById(draftId)
        target.addError = None

        def mutate(task):
            if action == "setName":
                task.setName(str(args[0]).strip())
            elif action == "setSelection":
                task.setSelection([int(i) for i in str(args[0]).split(",") if i])
            elif action == "applyFileEdits":
                self._applyFileEdits(task, json.loads(args[0]))
            else:
                adapter = self._packAdapters.get(task.packId)
                fn = getattr(adapter, action, None) if adapter else None
                if fn:
                    fn(task, *args)

        if action == "setCategory":
            target.draft.setUrlCategory(url, args[0])
        else:
            target.draft.update(url, mutate)

    async def probeDraft(self, url: str, kind: str, draftId: str = "main"):
        from app.models.task import toTaskError

        target = self._draftById(draftId)
        task = target.draft.taskByUrl(url)
        adapter = self._packAdapters.get(task.packId) if task else None
        fn = getattr(adapter, "probe", None) if adapter else None
        if fn is None:
            return
        key = (url, kind)
        work = target.probes.get(key)
        if work is None or work.done():
            target.probeErrors.pop(key, None)

            async def run():
                apply = None
                failure = None
                try:
                    apply = await asyncio.to_thread(fn, url, kind)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    logger.warning("Draft probe failed ({}, {}): {}", url, kind, exc)
                    failure = toTaskError(exc).toDict()
                finally:
                    if target.probes.get(key) is work:
                        target.probes.pop(key, None)
                if target.draft.taskByUrl(url) is not task:
                    return
                if failure is not None:
                    target.probeErrors[key] = failure
                    self._emitDraft(draftId)
                else:
                    target.draft.update(url, apply)

            work = asyncio.create_task(run())
            target.probes[key] = work
            self._emitDraft(draftId)
        await asyncio.shield(work)

    async def draftPreview(self, url: str, draftId: str = "main") -> dict:
        task = self._draftById(draftId).draft.taskByUrl(url)
        if task is None:
            return {"sheets": []}
        adapter = self._packAdapters.get(task.packId)
        if adapter is None or not hasattr(adapter, "probePreview"):
            return {"sheets": []}
        return await adapter.probePreview(task)

    def draftOptions(self, url: str, draftId: str = "main") -> dict:
        task = self._draftById(draftId).draft.taskByUrl(url)
        if task is None:
            raise ValueError("Draft no longer exists")
        options = self._options(task, isDraft=True)
        options.pop("url", None)
        return options

    def applyDraftEdit(self, url: str, values: str, draftId: str = "main"):
        target = self._draftById(draftId)
        target.addError = None
        options = toTaskOptionPayload(json.loads(values))
        target.draft.update(url, lambda task: task.setOptions(options))

    def setDraftSubworkerCount(self, count, draftId: str = "main"):
        target = self._draftById(draftId)
        count = int(count)
        if target.options.get("subworkerCount") == count:
            return
        target.options["subworkerCount"] = count
        target.draft.setBaseOptions(target.options)

    def confirmDraft(self, autoStart=True, draftId: str = "main", shouldNotify: bool = False) -> list[str]:
        target = self._draftById(draftId)
        hadError = target.addError is not None
        target.addError = None
        if not shouldNotify:
            self._confirmingDraftId = draftId
        try:
            if target.draft.canConfirm():
                target.draft.confirm(autoStart=autoStart)
        finally:
            self._confirmingDraftId = None
        remaining = target.draft.urls()
        if not remaining:
            target.options.clear()
            target.draft.setBaseOptions({})
        elif hadError and target.addError is None:
            self._emitDraft(draftId)
        return remaining

    def clearDraft(self, draftId: str = "main"):
        target = self._draftById(draftId)
        target.options.clear()
        target.draft.clear()
        target.draft.setBaseOptions({})

    def refreshDraft(self, url: str = "", draftId: str = "main"):
        target = self._draftById(draftId)
        if url:
            self._clearProbes(target, url=url)
            target.draft.refresh(url)
        else:
            for item in target.draft.items():
                if item.error is not None:
                    self._clearProbes(target, url=item.url)
            target.draft.refreshFailed()

    def matchUrls(self, text: str) -> list[str]:
        return [
            url for line in text.splitlines()
            if (url := line.strip()) and self._featureService.match(url)
        ]

    def parseHeaders(self, text: str) -> list[dict]:
        from app.headers import parseHeaders
        return [{"name": name, "value": value} for name, value in parseHeaders(text)]

    def removeRecentFolder(self, folder: str):
        removeRecentFolder(folder)

    def settings(self) -> dict:
        return {name: item.value for name, item in cfg.byName.items()}

    def setSetting(self, name: str, value):
        cfg.set(cfg.byName[name], value)

    def _onRestartSettingChanged(self, _value):
        self._emitNotice("restartRequired")

    def settingRanges(self) -> dict:
        from app.config.cfg import RangeValidator
        return {
            name: {"min": item.validator.min, "max": item.validator.max}
            for name, item in cfg.byName.items()
            if isinstance(item.validator, RangeValidator)
        }

    def addCategory(self, categoryJson: str):
        from app.services.category_service import Category
        category = Category.fromDict(json.loads(categoryJson))
        self._categoryService.addCategory(category)

    def updateCategory(self, categoryJson: str):
        from app.services.category_service import Category
        self._categoryService.updateCategory(Category.fromDict(json.loads(categoryJson)))

    def removeCategory(self, categoryId: str):
        self._categoryService.removeCategory(categoryId)

    def reorderCategories(self, categoryIds: str):
        self._categoryService.reorder(json.loads(categoryIds))

    def resetCategories(self):
        self._categoryService.reset()

    def clientProfiles(self) -> list[dict]:
        from app.client import profileFamilies, profileVersions
        return [
            {"family": family, "versions": profileVersions(family)}
            for family in profileFamilies()
        ]

    def defaultHeaders(self) -> dict:
        from app.config.cfg import BASE_HEADERS
        return BASE_HEADERS

    def setIdentityOrder(self, index: int, target: int):
        presets = list(cfg.identityPresets.value)
        if not (0 <= index < len(presets) and 0 <= target < len(presets)):
            return
        presets.insert(target, presets.pop(index))
        self.setSetting("identityPresets", presets)

    def addIdentityPreset(self, presetJson: str):
        self.setSetting("identityPresets", [*cfg.identityPresets.value, json.loads(presetJson)])

    def updateIdentityPreset(self, index: int, presetJson: str):
        presets = list(cfg.identityPresets.value)
        if not 0 <= index < len(presets):
            return
        presets[index] = json.loads(presetJson)
        self.setSetting("identityPresets", presets)

    def removeIdentityPreset(self, index: int):
        presets = list(cfg.identityPresets.value)
        if 0 <= index < len(presets):
            del presets[index]
            self.setSetting("identityPresets", presets)

    def addHeadersPreset(self, presetJson: str):
        self.setSetting("headersPresets", [*cfg.headersPresets.value, json.loads(presetJson)])

    def updateHeadersPreset(self, index: int, presetJson: str):
        presets = list(cfg.headersPresets.value)
        if not 0 <= index < len(presets):
            return
        presets[index] = json.loads(presetJson)
        self.setSetting("headersPresets", presets)

    def removeHeadersPreset(self, index: int):
        presets = list(cfg.headersPresets.value)
        if 0 <= index < len(presets) and len(presets) > 1:
            del presets[index]
            current = cfg.currentHeadersPreset.value
            adjusted = current - 1 if index < current else (0 if index == current else current)
            cfg.set(cfg.currentHeadersPreset, adjusted, save=False)
            self.setSetting("headersPresets", presets)

    def runtimes(self) -> list[dict]:
        from app.update import isNewer

        result = []
        for runtime in self._featureService.runtimes():
            status = self._runtimeStatusService.status(runtime)
            isInstalled = bool(status.path)
            hasUpdate = (
                isInstalled
                and runtime.canInstall
                and runtime.isAppManaged()
                and bool(status.latestVersion)
                and (not status.version or isNewer(status.version, status.latestVersion))
            )
            result.append({
                "id": runtime.runtimeId,
                "name": runtime.name,
                "title": runtime.title,
                "description": runtime.description,
                "canInstall": runtime.canInstall,
                "isInstalled": isInstalled,
                "hasUpdate": hasUpdate,
                "isBusy": status.isBusy,
                "isInstalling": status.isInstalling,
                "progress": status.progress,
                "version": status.version,
                "detail": status.detail,
                "latestVersion": status.latestVersion,
                "error": status.error.toDict() if status.error else None,
            })
        return result

    def refreshRuntimes(self):
        for runtime in self._featureService.runtimes():
            if not self._runtimeStatusService.status(runtime).isInstalling:
                self._runtimeStatusService.refreshStatus(runtime)

    def installRuntime(self, runtimeId: str):
        runtime = self._runtimeById(runtimeId)
        if runtime:
            self._runtimeStatusService.install(runtime)

    def cancelRuntimeInstall(self, runtimeId: str):
        runtime = self._runtimeById(runtimeId)
        if runtime:
            self._runtimeStatusService.cancelInstall(runtime)

    def _runtimeById(self, runtimeId: str):
        return next(
            (r for r in self._featureService.runtimes() if r.runtimeId == runtimeId),
            None,
        )

    def checksumAlgorithms(self) -> dict:
        from app.checksum import ALGORITHMS, COMMON_ALGORITHMS
        return {
            "common": list(COMMON_ALGORITHMS),
            "others": [a for a in ALGORITHMS if a not in COMMON_ALGORITHMS],
        }

    def startChecksum(self, taskId: str, algorithm: str):
        task = self._taskService.taskById(taskId)
        if task:
            self._taskService.startChecksum(task, algorithm)

    def cancelChecksum(self, taskId: str):
        task = self._taskService.taskById(taskId)
        if task:
            self._taskService.cancelChecksum(task)

    def matchChecksum(self, taskId: str, expected: str) -> str | None:
        from app.checksum import matchChecksum
        task = self._taskService.taskById(taskId)
        return matchChecksum(task.checksums, expected) if task else None

    def _onChecksumStarted(self, task):
        self._onTasksChanged()
        if self._checksumTickWorkId is None:
            self._checksumTickWorkId = self._coroutineRunner.submit(self._refreshChecksumProgress())

    def _onChecksumCompleted(self, task, algorithm: str):
        self._onChecksumEnded()
        self._emitNotice("checksumCompleted", taskId=task.taskId, name=task.name, algorithm=algorithm)

    def _onChecksumStopped(self, task, error):
        self._onChecksumEnded()
        if error is not None:
            self._emitNotice("checksumFailed", taskId=task.taskId, name=task.name, **error.toDict())

    def _onChecksumEnded(self):
        self._onTasksChanged()
        if any(self._taskService.checksumProgress(t) is not None for t in self._taskService.tasks):
            return
        if self._checksumTickWorkId is not None:
            self._coroutineRunner.cancel(self._checksumTickWorkId)
            self._checksumTickWorkId = None

    async def _refreshChecksumProgress(self):
        while True:
            await asyncio.sleep(1)
            self._emitTaskProgress()

    def browserExtension(self) -> dict:
        sessions = self._browserService.sessions
        state = self._browserService.listenState
        if state.status == ListenStatus.OFF:
            status = "idle"
        elif state.status == ListenStatus.FAILED:
            status = "failed"
        elif sessions:
            status = "connected"
        else:
            status = "listening"
        return {
            "status": status,
            "error": state.error.toDict() if state.error else None,
            "token": cfg.browserExtensionPairToken.value,
            "installType": sessions[0].installType if sessions else "",
            "extensionVersion": sessions[0].version if sessions else "",
            "chromeWebstore": CHROME_WEBSTORE_URL,
            "edgeAddons": EDGE_ADDONS_URL,
            "firefoxAddons": FIREFOX_ADDONS_URL,
        }

    def _emitAria2Rpc(self, *_args):
        state = self._aria2RpcService.listenState
        self._setState("aria2Rpc", {
            "status": state.status, "port": state.port,
            "error": state.error.toDict() if state.error else None,
        })

    def _emitBrowserExtension(self, *_args):
        self._setState("browserExtension", self.browserExtension())

    def regenerateBrowserToken(self):
        self._browserService.regenerateToken()
        self._emitBrowserExtension()

    def setBrowserPairApproval(self, requestId: str, isApproved: bool):
        if isApproved:
            self._browserService.approvePair(requestId)
        else:
            self._browserService.rejectPair(requestId)

    async def installBrowserExtension(self) -> dict:
        from app.models.task import toTaskError
        try:
            return {"folder": str(await self._browserService.install())}
        except Exception as e:
            return {"error": toTaskError(e).toDict()}

    def _emitPairRequest(self, request=None):
        payload = request and {
            "requestId": request.requestId,
            "peerAddress": request.peerAddress,
            "extensionVersion": request.extensionVersion,
        }
        self._setState("pairRequest", payload)

    def keepAlive(self) -> dict:
        from app.models.task import TaskStatus

        running = [t for t in self._taskService.tasks
                   if t.status in (TaskStatus.RUNNING, TaskStatus.WAITING)]
        if running:
            snapshots = [t.currentSnapshot() for t in running]
            return {
                "reason": "downloading",
                "count": len(running),
                "progress": sum(s[0] for s in snapshots) / len(running),
                "speed": sum(s[1] for s in snapshots),
            }

        seeding = sum(t.isSeeding for t in self._taskService.tasks)
        if seeding:
            return {"reason": "seeding", "count": seeding}

        if any(s.listenState.status == ListenStatus.LISTENING
               for s in (self._aria2RpcService, self._browserService)):
            return {"reason": "serving"}
        if (
            self._pendingTasks
            or (cfg.isBrowserExtensionEnabled.value and self._browserService.listenState.status == ListenStatus.OFF)
            or (cfg.isAria2RpcEnabled.value and self._aria2RpcService.listenState.status == ListenStatus.OFF)
        ):
            return {"reason": "starting"}
        return {"reason": ""}

    def _emitPackStates(self, packId: str):
        for name in self._packStates.get(packId, ()):
            self._emitPackState(packId, name)

    def _emitPackState(self, packId: str, name: str, *_args):
        self._setState(f"pack:{packId}:{name}", self.packState(packId, name))

    def packState(self, packId: str, name: str) -> dict:
        adapter = self._packAdapters.get(packId)
        fn = getattr(adapter, name, None) if adapter else None
        return fn() if fn else {}

    async def requestPack(self, packId: str, action: str, *args):
        adapter = self._packAdapters.get(packId)
        fn = getattr(adapter, action, None) if adapter else None
        if fn is None:
            return None
        result = fn(*args)
        if inspect.iscoroutine(result):
            result = await result
        self._emitPackStates(packId)
        return result

    def packInfos(self) -> list[dict]:
        result = []
        for pack in self._featureService.packs:
            m = pack.manifest
            if m is None:
                continue
            result.append({
                "name": type(pack).__name__,
                "version": m.version,
                "capturedLinks": pack.capturedLinks or "",
            })
        return result

    def _onUpdateChanged(self, info):
        from app.services.update_service import UpdateState

        if info.targetId != "app":
            return
        if info.state == UpdateState.DOWNLOADING:
            percent = int(info.progress)
            if percent == self._lastUpdatePercent:
                return
            self._lastUpdatePercent = percent
        else:
            self._lastUpdatePercent = None
        self._emitUpdate()
        if info.state == UpdateState.AVAILABLE:
            from app.platform.android import isUnmeteredNetwork

            if isUnmeteredNetwork() and cfg.ignoredUpdateVersion.value != info.latestVersion:
                self._updateService.download("app")

    def _emitUpdate(self):
        info = self._updateService.infoById("app")
        self._setState("update", {
            "state": info.state.name.lower() if info else "idle",
            "version": info.latestVersion if info else "",
            "progress": info.progress if info else 0,
            "error": info.error.toDict() if info and info.error else None,
            "ignoredVersion": cfg.ignoredUpdateVersion.value,
        })

    def checkUpdate(self):
        self._updateService.check()

    def downloadUpdate(self, targetId: str = "app"):
        self._updateService.download(targetId)

    def applyUpdate(self) -> bool:
        return self._updateService.apply()

    async def releaseNotes(self, version: str) -> dict:
        if version not in self._releaseNotes:
            from app.update import APP_REPO, fetchRelease, parseVersion

            cleanVersion = version.lstrip("vV")
            fallbackUrl = f"https://github.com/{APP_REPO.name}/releases/tag/v{cleanVersion}"
            try:
                release = await fetchRelease()
                if parseVersion(release.version) != parseVersion(cleanVersion):
                    raise ValueError("release version mismatch")
                self._releaseNotes[version] = {
                    "version": release.version,
                    "publishedAt": release.publishedAt or "",
                    "body": release.body or "",
                    "releaseUrl": release.pageUrl or fallbackUrl,
                    "prerelease": release.prerelease,
                }
            except Exception as e:
                logger.debug("获取更新说明失败: {}", repr(e))
                return {
                    "version": version,
                    "publishedAt": "",
                    "body": "",
                    "releaseUrl": fallbackUrl,
                    "prerelease": False,
                }
        return self._releaseNotes[version]

    def _options(self, task: Task, *, isDraft: bool = False) -> dict:
        adapter = self._packAdapters.get(task.packId) if task is not None else None
        method = "draftEditFields" if isDraft and adapter and hasattr(adapter, "draftEditFields") else "editFields"
        return {
            "name": task.name,
            "outputFolder": str(task.outputFolder),
            "packId": task.packId or "",
            **self._adapterFields(task, method),
        }

    def _adapterFields(self, task: Task | None, method: str) -> dict:
        if task is None:
            return {}
        adapter = self._packAdapters.get(task.packId)
        fn = getattr(adapter, method, None) if adapter else None
        return fn(task) if fn else {}

    def _fileGroups(self, task: Task | None, displayPaths: dict[int, str] | None = None) -> dict[int, list[str]]:
        if task is None:
            return {}
        adapter = self._packAdapters.get(task.packId)
        fn = getattr(adapter, 'fileGroups', None) if adapter else None
        if fn is not None:
            return fn(task)
        return {
            f.index: (displayPaths[f.index] if displayPaths else f.relativePath).split('/')[:-1]
            for f in task.files or []
        }

    def _fileFields(self, task: Task | None) -> dict[int, dict]:
        if task is None:
            return {}
        adapter = self._packAdapters.get(task.packId)
        fn = getattr(adapter, 'fileFields', None) if adapter else None
        return fn(task) if fn is not None else {}

    def _applyFileEdits(self, task: Task, edits: dict):
        adapter = self._packAdapters.get(task.packId)
        fn = getattr(adapter, 'applyFileEdits', None) if adapter else None
        if fn is not None:
            fn(task, edits)

    def packUis(self) -> dict:
        result = {}
        for packId, adapter in self._packAdapters.items():
            uiClass = getattr(adapter, 'UI_CLASS', None)
            if uiClass is None:
                continue
            pack = self._featureService.packById(packId)
            entry = {"uiClass": uiClass}
            if pack and pack.config:
                entry["configClass"] = pack.config.__class__.__name__
            result[packId] = entry
        return result

    def flush(self):
        self._taskService.flush()


def applyTaskName(task, name: str) -> None:
    if not name:
        return
    from app.platform.filesystem import splitStemExt

    existingSuffix = splitStemExt(task.name)[1]
    if existingSuffix and not name.lower().endswith(existingSuffix.lower()):
        task.setName(name + existingSuffix)
    else:
        task.setName(name)


def buildHeaderOptions(rawHeaders: dict[str, str]) -> dict:
    from app.config.cfg import currentHeaders

    rawLower = {k.lower() for k in rawHeaders}
    headers = {
        **{k: v for k, v in currentHeaders().items() if k.lower() not in rawLower},
        **rawHeaders,
    }
    sourceUserAgent = next(
        (v for k, v in rawHeaders.items() if k.lower() == "user-agent"), "",
    )
    return {"headers": headers, "sourceUserAgent": sourceUserAgent}


def toTaskOptionPayload(payload: dict) -> dict:
    options = dict(payload)
    packFields = options.pop("packFields", None)
    if isinstance(packFields, dict):
        options.update(packFields)
    options.pop("packId", None)
    options.pop("name", None)
    folder = options.get("outputFolder")
    if isinstance(folder, str):
        if folder:
            options["outputFolder"] = Path(folder)
        else:
            options.pop("outputFolder", None)
    return options


_bridge: Bridge | None = None


def start(flows, crxPath: str):
    global _bridge
    _bridge = Bridge(flows, Path(crxPath))
    return _bridge.request("packUis")
