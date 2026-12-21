"""Android projection of existing HTTP task & edit options."""
from __future__ import annotations

from typing import TYPE_CHECKING

from app.models.task import SpecialFileSize, TaskStatus

from .task import HttpTaskStep

if TYPE_CHECKING:
    from app.models.task import Task


def finishableStep(task: Task) -> HttpTaskStep | None:
    for step in task.steps:
        if (step.status == TaskStatus.RUNNING and isinstance(step, HttpTaskStep)
                and not step.canUseRangeRequests and step.fileSize == SpecialFileSize.UNKNOWN):
            return step
    return None


def taskFields(task: Task) -> dict:
    return {"canFinish": finishableStep(task) is not None}


def finish(task: Task) -> None:
    if step := finishableStep(task):
        step.finish()


def editFields(task: Task) -> dict:
    if not task.steps:
        return {}
    step = task.steps[0]
    return {
        "url": task.url,
        "headers": dict(step.headers),
        "clientProfile": step.clientProfile,
        "userAgent": step.userAgent,
        "subworkerCount": step.subworkerCount,
    }
