from __future__ import annotations

from pathlib import Path

import pytest

from ed2k_pack.config import kelpieRuntime
from ed2k_pack.task import ED2kTask, ED2kTaskStep
from tests.helpers import waitUntil


def buildED2kTask(folder: Path, name: str = "payload.bin") -> ED2kTask:
    return ED2kTask(
        name=name,
        url=f"ed2k://|file|{name}|1024|0123456789ABCDEF0123456789ABCDEF|/",
        outputFolder=folder,
        fileSize=1024,
        steps=[ED2kTaskStep(stepIndex=0)],
    )


@pytest.mark.parametrize("shouldDeleteFiles", [False, True])
async def test_delete_ed2k_task_removes_placeholder_and_keeps_unowned_part(engine, downloadFolder, monkeypatch,
                                                                           shouldDeleteFiles):
    monkeypatch.setattr(kelpieRuntime, "path", lambda: "")
    task = buildED2kTask(downloadFolder)
    engine.taskService.add(task, autoStart=False)
    task.partPath.write_bytes(b"progress")

    engine.taskService.delete(task, shouldDeleteFiles=shouldDeleteFiles)
    await waitUntil(lambda: engine.taskService.taskById(task.taskId) is None)

    assert not Path(task.outputPath).exists()
    assert not task.partPath.exists()
