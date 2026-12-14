from __future__ import annotations

import asyncio

import pytest

from app.models.task import Task, TaskStatus
from app.services import speed_meter
from tests.conftest import FakeSeedingTask, FakeStep
from tests.helpers import waitUntil


@pytest.fixture(autouse=True)
def setFastTick(monkeypatch):
    monkeypatch.setattr(speed_meter, "TICK_INTERVAL", 0.05)


def speedsOf(engine) -> list[int]:
    speeds = []
    engine.speedMeter.speedChanged.connect(speeds.append)
    return speeds


async def test_pause_last_task_stops_meter(engine):
    task = Task(name="a.zip", url="http://test/a.zip", packId="test", steps=[FakeStep(stepIndex=0, outcome="hang")])
    engine.taskService.add(task)
    await waitUntil(lambda: task.status == TaskStatus.RUNNING)
    speeds = speedsOf(engine)

    engine.taskService.pause(task)

    assert speeds == [0]
    await asyncio.sleep(0.12)
    assert speeds == [0]


async def test_run_seeding_ticks_until_stopped(engine):
    task = FakeSeedingTask(name="a.iso", url="magnet:?xt=urn:btih:a", packId="test", steps=[FakeStep(stepIndex=0)])
    engine.taskService.add(task)
    await waitUntil(lambda: task.isSeeding)
    speeds = speedsOf(engine)

    await waitUntil(lambda: len(speeds) >= 2)

    speeds.clear()
    engine.taskService.stopSeeding(task)

    assert speeds == [0]
    await asyncio.sleep(0.12)
    assert speeds == [0]
