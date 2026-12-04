from __future__ import annotations

import asyncio
import errno
from pathlib import Path

import pytest

from app.config.cfg import cfg
from app.models.task import Task, TaskStatus
from app.services.task_service import NameConflictChoice
from tests.conftest import FakeStep
from tests.helpers import waitUntil


@pytest.fixture
def conflicts(engine):
    cfg.set(cfg.nameConflict, NameConflictChoice.ASK.value)
    shown = []
    engine.nameConflictQueue.conflictChanged.connect(shown.append)
    return shown


def buildTask(name: str = "a.zip") -> Task:
    return Task(name=name, url=f"http://test/{name}", packId="test", steps=[FakeStep(stepIndex=0)])


def buildVideoTask() -> Task:
    return Task(name="a.mp4", url="http://test/a.mp4", packId="test",
                steps=[FakeStep(stepIndex=0), FakeStep(stepIndex=1, sideSuffix="en.srt")])


def createUserFile(engine, task: Task, name: str | None = None) -> Path:
    _, folder = engine.categoryService.outputFolderOf(task)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / (name or task.name)
    path.write_bytes(b"mine")
    return path


async def addAll(engine, tasks: list[Task]) -> None:
    for task in tasks:
        engine.taskService.add(task)
    await asyncio.sleep(0)


async def addCompleted(engine, task: Task) -> None:
    engine.taskService.add(task)
    await waitUntil(lambda: task.status == TaskStatus.COMPLETED)


async def test_add_asks_conflicts_one_by_one(engine, conflicts,
                                                                                       downloadFolder):
    tasks = [buildTask() for _ in range(3)]
    takenPath = createUserFile(engine, tasks[0])

    await addAll(engine, tasks)

    assert [(c.task, c.takenPath, c.restCount) for c in conflicts] == [(tasks[0], takenPath, 2)]
    assert engine.taskService.tasks == []
    assert [p.name for p in downloadFolder.iterdir()] == ["a.zip"]


async def test_add_asks_about_taken_side_file(engine, conflicts):
    task = buildVideoTask()
    takenPath = createUserFile(engine, task, "a.en.srt")

    await addAll(engine, [task])

    assert [(c.task, c.takenPath) for c in conflicts] == [(task, takenPath)]


async def test_add_while_asking_waits(engine, conflicts):
    first, second = buildTask(), buildTask()
    createUserFile(engine, first)
    await addAll(engine, [first])

    await addAll(engine, [second])

    assert [c.task for c in conflicts] == [first]


async def test_add_skips_conflict_gone_before_its_turn(engine, conflicts):
    first, second = buildTask("a.zip"), buildTask("b.zip")
    createUserFile(engine, first)
    secondPath = createUserFile(engine, second)
    await addAll(engine, [first, second])
    secondPath.unlink()

    engine.nameConflictQueue.setChoice(first.taskId, NameConflictChoice.KEEP_BOTH, False)

    assert second.name == "b.zip"
    assert engine.taskService.taskById(second.taskId) is second
    assert conflicts[-1] is None


async def test_replace_recycles_user_file(engine, conflicts, recycleBin):
    task = buildTask()
    takenPath = createUserFile(engine, task)
    await addAll(engine, [task])

    engine.nameConflictQueue.setChoice(task.taskId, NameConflictChoice.OVERWRITE, False)

    assert recycleBin.paths == [takenPath]
    assert task.name == "a.zip"
    assert engine.taskService.taskById(task.taskId) is task
    assert conflicts[-1] is None


async def test_replace_without_recycle_bin_keeps_both(engine, conflicts, recycleBin):
    recycleBin.isAvailable = False
    overwriteFailed = []
    engine.taskService.overwriteFailed.connect(overwriteFailed.append)
    task = buildTask()
    takenPath = createUserFile(engine, task)
    await addAll(engine, [task])

    engine.nameConflictQueue.setChoice(task.taskId, NameConflictChoice.OVERWRITE, False)

    assert takenPath.read_bytes() == b"mine"
    assert task.name == "a(1).zip"
    assert overwriteFailed == [task]


async def test_add_answer_for_all_covers_shown_conflicts_only(engine, conflicts):
    tasks = [buildTask() for _ in range(3)]
    late = buildTask()
    createUserFile(engine, tasks[0])
    await addAll(engine, tasks)
    await addAll(engine, [late])

    engine.nameConflictQueue.setChoice(tasks[0].taskId, NameConflictChoice.KEEP_BOTH, True)

    assert [task.name for task in tasks] == ["a(1).zip", "a(2).zip", "a(3).zip"]
    assert (conflicts[-1].task, conflicts[-1].restCount) == (late, 0)


async def test_cancel_skips_only_asked_task(engine, conflicts):
    first, second = buildTask(), buildTask()
    createUserFile(engine, first)
    await addAll(engine, [first, second])

    engine.nameConflictQueue.cancel(first.taskId)

    assert engine.taskService.taskById(first.taskId) is None
    assert conflicts[-1].task is second


async def test_add_ignores_late_reply(engine, conflicts):
    first, second = buildTask(), buildTask()
    createUserFile(engine, first)
    await addAll(engine, [first, second])
    engine.nameConflictQueue.setChoice(first.taskId, NameConflictChoice.KEEP_BOTH, False)

    engine.nameConflictQueue.setChoice(first.taskId, NameConflictChoice.OVERWRITE, False)
    engine.nameConflictQueue.cancel(first.taskId)

    assert first.name == "a(1).zip"
    assert conflicts[-1].task is second


async def test_add_keeps_both_when_unfinished_task_holds_name(engine, conflicts):
    first, second = buildTask(), buildTask()
    engine.taskService.add(first, autoStart=False)

    await addAll(engine, [second])

    assert second.name == "a(1).zip"
    assert conflicts == []


async def test_add_numbers_each_new_task(engine):
    tasks = [buildTask() for _ in range(3)]

    await addAll(engine, tasks)

    assert [task.name for task in tasks] == ["a.zip", "a(1).zip", "a(2).zip"]


async def test_add_numbering_skips_taken_names(engine):
    createUserFile(engine, buildTask(), "a.zip")
    await addAll(engine, [buildTask("a(1).zip")])
    task = buildTask()

    await addAll(engine, [task])

    assert task.name == "a(2).zip"


@pytest.mark.parametrize(("name", "numbered"), [
    ("archive.tar.gz", "archive(1).tar.gz"),
    ("my.report.v2.pdf", "my.report.v2(1).pdf"),
    (".gitignore", ".gitignore(1)"),
    ("README", "README(1)"),
])
async def test_add_puts_number_before_extension(engine, name, numbered):
    createUserFile(engine, buildTask(name))
    task = buildTask(name)

    await addAll(engine, [task])

    assert task.name == numbered


async def test_add_keeps_folder_with_same_name(engine):
    task = buildTask("download")
    _, folder = engine.categoryService.outputFolderOf(task)
    (folder / "download").mkdir()

    await addAll(engine, [task])

    assert task.name == "download(1)"
    assert (folder / "download").is_dir()


async def test_add_numbers_whole_task_for_taken_side_file(engine, downloadFolder):
    task = buildVideoTask()
    createUserFile(engine, task, "a.en.srt")

    await addAll(engine, [task])

    assert task.name == "a(1).mp4"
    assert (downloadFolder / "a.en.srt").read_bytes() == b"mine"
    assert (downloadFolder / "a(1).en.srt").exists()


async def test_add_checks_only_category_folder(engine, downloadFolder):
    cfg.set(cfg.isCategoryEnabled, True)
    (downloadFolder / "a.zip").write_bytes(b"mine")
    task = buildTask()

    await addAll(engine, [task])

    assert task.name == "a.zip"
    assert Path(task.outputPath).parent != downloadFolder


async def test_add_takes_name_of_finished_task_with_deleted_file(engine, downloadFolder):
    old = buildTask()
    await addCompleted(engine, old)
    Path(old.outputPath).unlink()
    new = buildTask()

    await addAll(engine, [new])

    assert new.name == "a.zip"
    assert engine.taskService.taskById(old.taskId) is None


async def test_replace_finished_task(engine, recycleBin):
    cfg.set(cfg.nameConflict, NameConflictChoice.OVERWRITE.value)
    old = buildTask()
    await addCompleted(engine, old)
    new = buildTask()

    await addAll(engine, [new])

    assert new.name == "a.zip"
    assert recycleBin.paths == [Path(old.outputPath)]
    assert engine.taskService.taskById(old.taskId) is None


async def test_add_keeps_both_when_unfinished_task_holds_part_path(engine):
    old = buildTask()
    engine.taskService.add(old, autoStart=False)
    old.partPath.write_bytes(b"old progress")
    Path(old.outputPath).unlink()
    new = buildTask()

    engine.taskService.add(new, autoStart=False, choice=NameConflictChoice.OVERWRITE)

    assert new.name == "a(1).zip"
    assert engine.taskService.taskById(old.taskId) is old
    assert old.partPath.read_bytes() == b"old progress"


@pytest.mark.parametrize("isFolder", [False, True])
async def test_add_keeps_user_part_path_and_numbers_task(engine, isFolder):
    task = buildTask("project.bin")
    _, folder = engine.categoryService.outputFolderOf(task)
    partPath = folder / "project.bin.ghd"
    if isFolder:
        partPath.mkdir()
        (partPath / "keep.txt").write_bytes(b"mine")
    else:
        partPath.write_bytes(b"mine")

    engine.taskService.add(task, autoStart=False)

    assert task.name == "project(1).bin"
    assert not (folder / "project.bin").exists()
    if isFolder:
        assert (partPath / "keep.txt").read_bytes() == b"mine"
    else:
        assert partPath.read_bytes() == b"mine"


@pytest.mark.parametrize("isFolder", [False, True])
async def test_add_asks_about_taken_part_path(engine, conflicts, isFolder):
    task = buildTask("project.bin")
    _, folder = engine.categoryService.outputFolderOf(task)
    takenPath = folder / "project.bin.ghd"
    if isFolder:
        takenPath.mkdir()
    else:
        takenPath.write_bytes(b"mine")

    await addAll(engine, [task])

    assert [(c.task, c.takenPath, c.isFolder) for c in conflicts] == [(task, takenPath, isFolder)]
    assert not (folder / "project.bin").exists()


@pytest.mark.parametrize("isFolder", [False, True])
async def test_replace_recycles_user_part_path(engine, conflicts, recycleBin, isFolder):
    task = buildTask("project.bin")
    _, folder = engine.categoryService.outputFolderOf(task)
    takenPath = folder / "project.bin.ghd"
    if isFolder:
        takenPath.mkdir()
        (takenPath / "keep.txt").write_bytes(b"mine")
    else:
        takenPath.write_bytes(b"mine")
    await addAll(engine, [task])

    engine.nameConflictQueue.setChoice(task.taskId, NameConflictChoice.OVERWRITE, False)

    assert recycleBin.paths == [takenPath]
    assert task.name == "project.bin"
    assert engine.taskService.taskById(task.taskId) is task


async def test_replace_part_path_without_recycle_bin_keeps_both(engine, conflicts, recycleBin):
    recycleBin.isAvailable = False
    overwriteFailed = []
    engine.taskService.overwriteFailed.connect(overwriteFailed.append)
    task = buildTask("project.bin")
    _, folder = engine.categoryService.outputFolderOf(task)
    takenPath = folder / "project.bin.ghd"
    takenPath.write_bytes(b"mine")
    await addAll(engine, [task])

    engine.nameConflictQueue.setChoice(task.taskId, NameConflictChoice.OVERWRITE, False)

    assert takenPath.read_bytes() == b"mine"
    assert task.name == "project(1).bin"
    assert overwriteFailed == [task]


@pytest.mark.parametrize("hasOutputFile", [False, True])
async def test_add_with_global_overwrite_keeps_user_part_path_and_numbers_task(engine, recycleBin, hasOutputFile):
    cfg.set(cfg.nameConflict, NameConflictChoice.OVERWRITE.value)
    task = buildTask("project.bin")
    _, folder = engine.categoryService.outputFolderOf(task)
    partPath = folder / "project.bin.ghd"
    partPath.write_bytes(b"mine")
    if hasOutputFile:
        (folder / "project.bin").write_bytes(b"user output")

    await addAll(engine, [task])

    assert task.name == "project(1).bin"
    assert recycleBin.paths == []
    assert partPath.read_bytes() == b"mine"
    if hasOutputFile:
        assert (folder / "project.bin").read_bytes() == b"user output"
    else:
        assert not (folder / "project.bin").exists()


async def test_add_with_apply_to_rest_overwrite_keeps_later_user_part_path(engine, conflicts, recycleBin):
    first, second = buildTask("a.zip"), buildTask("project.bin")
    firstTaken = createUserFile(engine, first)
    _, folder = engine.categoryService.outputFolderOf(second)
    secondPart = folder / "project.bin.ghd"
    secondPart.write_bytes(b"mine")
    await addAll(engine, [first, second])

    engine.nameConflictQueue.setChoice(first.taskId, NameConflictChoice.OVERWRITE, True)

    assert first.name == "a.zip"
    assert second.name == "project(1).bin"
    assert recycleBin.paths == [firstTaken]
    assert secondPart.read_bytes() == b"mine"


@pytest.mark.parametrize(("existingName", "addedName", "expectedName"), [
    ("project.bin", "project.bin.ghd", "project.bin(1).ghd"),
    ("project.bin.ghd", "project.bin", "project(1).bin"),
])
async def test_add_keeps_both_when_name_collides_with_unfinished_part_path(engine, conflicts, existingName, addedName,
                                                                           expectedName):
    first = buildTask(existingName)
    engine.taskService.add(first, autoStart=False)
    second = buildTask(addedName)

    engine.taskService.add(second, autoStart=False, choice=NameConflictChoice.OVERWRITE)

    assert second.name == expectedName
    assert conflicts == []


async def test_add_does_not_recycle_user_file_when_part_path_is_held(engine, downloadFolder, recycleBin):
    (downloadFolder / "project.bin").write_bytes(b"mine")
    holder = buildTask("project.bin.ghd")
    engine.taskService.add(holder, autoStart=False)
    incoming = buildTask("project.bin")

    engine.taskService.add(incoming, autoStart=False, choice=NameConflictChoice.OVERWRITE)

    assert incoming.name == "project(1).bin"
    assert (downloadFolder / "project.bin").read_bytes() == b"mine"
    assert recycleBin.paths == []


async def test_resume_paused_task_keeps_its_name(engine, startEngine, recycleBin, downloadFolder):
    cfg.set(cfg.nameConflict, NameConflictChoice.OVERWRITE.value)
    saved = buildTask()
    engine.taskService.add(saved, autoStart=False)
    saved.partPath.write_bytes(b"progress")
    engine.taskService.pause(saved)
    restarted = startEngine()
    new = buildTask()

    await addAll(restarted, [new])

    assert new.name == "a(1).zip"
    assert recycleBin.paths == []
    assert (downloadFolder / "a.zip.ghd").read_bytes() == b"progress"

    resumed = restarted.taskService.taskById(saved.taskId)
    restarted.taskService.delete(resumed, shouldDeleteFiles=False)
    assert not (downloadFolder / "a.zip.ghd").exists()


UNSUPPORTED_SYMLINK_ERRNOS = {
    getattr(errno, name, None) for name in ("EOPNOTSUPP", "ENOTSUP", "ENOSYS")
} - {None}
UNSUPPORTED_SYMLINK_WINERRORS = frozenset({1314, 1, 50})


def createSymlink(link: Path, target: str) -> None:
    try:
        link.symlink_to(target)
    except NotImplementedError:
        pytest.skip("当前环境不支持创建符号链接")
    except OSError as e:
        if getattr(e, "winerror", None) in UNSUPPORTED_SYMLINK_WINERRORS or e.errno in UNSUPPORTED_SYMLINK_ERRNOS:
            pytest.skip("当前环境缺少创建符号链接权限或文件系统不支持符号链接")
        raise


async def test_add_and_delete_keep_dangling_symlink_part_path(engine, downloadFolder):
    link = downloadFolder / "project.bin.ghd"
    createSymlink(link, "missing_target")
    task = buildTask("project.bin")

    engine.taskService.add(task, autoStart=False, choice=NameConflictChoice.KEEP_BOTH)
    assert task.name == "project(1).bin"

    engine.taskService.delete(task, shouldDeleteFiles=False)
    await waitUntil(lambda: engine.taskService.taskById(task.taskId) is None)

    assert link.is_symlink()
    assert link.readlink() == Path("missing_target")


async def test_add_asks_about_dangling_symlink_part_path(engine, conflicts, downloadFolder):
    link = downloadFolder / "project.bin.ghd"
    createSymlink(link, "missing_target")
    task = buildTask("project.bin")

    await addAll(engine, [task])

    assert [(c.task, c.takenPath, c.isFolder) for c in conflicts] == [(task, link, False)]
    engine.nameConflictQueue.setChoice(task.taskId, NameConflictChoice.KEEP_BOTH, False)
    assert task.name == "project(1).bin"
    assert link.is_symlink()
