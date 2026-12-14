from __future__ import annotations

from app.models.task import TaskOptions
from ed2k_pack import pack as packModule
from ed2k_pack.pack import ED2kPack
from http_pack.pack import HttpPack

ED2K = "ed2k://|file|[SubGroup] Show 01.mkv|1024|0123456789ABCDEF0123456789ABCDEF|/"


class FakeED2kSession:
    def __init__(self):
        self.closed = False

    def open(self, coroutineRunner=None, createKelpie=None) -> None:
        pass

    async def close(self) -> None:
        self.closed = True

    def isActive(self, task) -> bool:
        return False


def test_match_bracketed_link_accepts_active_and_passive(buildFeatureService, monkeypatch):
    monkeypatch.setattr(packModule, "ed2kSession", FakeED2kSession())
    features = buildFeatureService(ED2kPack, HttpPack)

    assert features.match(ED2K)
    assert features.matchPassive(ED2K)


async def test_parse_bracketed_link_keeps_name(buildFeatureService, monkeypatch):
    monkeypatch.setattr(packModule, "ed2kSession", FakeED2kSession())
    features = buildFeatureService(ED2kPack, HttpPack)

    task = await features.parse(TaskOptions(url=ED2K))

    assert task.name == "[SubGroup] Show 01.mkv"
