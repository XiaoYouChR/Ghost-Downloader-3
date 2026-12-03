from __future__ import annotations

import json
from pathlib import Path

from app.models.serialization import fromDict, toDict
from app.models.task import Task, TaskStatus
from m3u8_pack.manifest import DrmInfo, MediaTrack
from m3u8_pack.task import M3U8SubtitleStep, M3U8Task, M3U8TaskStep, isValidDecryptionKey, toDraftSummary


def buildTask(
    name: str = "test.mp4",
    *,
    isLive: bool = False,
    duration: int = 0,
    outputFolder: Path = Path("."),
    streams: list[MediaTrack] | None = None,
    audioTracks: list[MediaTrack] | None = None,
) -> M3U8Task:
    task = M3U8Task(
        name=name,
        url="http://test",
        fileSize=1,
        outputFolder=outputFolder,
        isLive=isLive,
        duration=duration,
        streams=list(streams or []),
        audioTracks=list(audioTracks or []),
    )
    task.addStep(M3U8TaskStep(stepIndex=1))
    return task


def test_set_name_replaces_manifest_suffix():
    vod = buildTask()
    vod.setName("clip.m3u8")
    assert vod.name == "clip.mp4"

    vod.setName("clip.MPD")
    assert vod.name == "clip.mp4"

    vod.setName("clip.ismc")
    assert vod.name == "clip.mp4"

    live = buildTask("live.ts", isLive=True)
    live.setName("channel.m3u8")
    assert live.name == "channel.ts"


def test_set_name_strips_manifest_suffix_before_output_suffix():
    vod = buildTask()
    vod.setName("index.m3u8.mp4")
    assert vod.name == "index.mp4"

    vod.setName("manifest.MPD.mp4")
    assert vod.name == "manifest.mp4"

    live = buildTask("live.ts", isLive=True)
    live.setName("index.m3u8.ts")
    assert live.name == "index.ts"


def test_set_name_keeps_non_manifest_suffix():
    task = buildTask()
    task.setName("clip.mkv")
    assert task.name == "clip.mkv"

    task.setName("clip")
    assert task.name == "clip"


def test_set_time_range_and_set_name_preserve_and_restore_base_name():
    task = buildTask("clip.mp4", duration=300)

    task.setTimeRange(30, 120)
    assert task.isTrimmed
    assert (task.startTime, task.endTime) == (30, 120)
    assert task.baseName == "clip.mp4"
    assert task.name == "clip [00m30s-02m00s].mp4"

    # Browser title override keeps the active Trim suffix and updates baseName.
    task.setName("Browser Title.mp4")
    assert task.baseName == "Browser Title.mp4"
    assert task.name == "Browser Title [00m30s-02m00s].mp4"

    task.setName("Renamed.m3u8")
    assert task.baseName == "Renamed.mp4"
    assert task.name == "Renamed [00m30s-02m00s].mp4"

    # Clearing Trim restores baseName.
    task.setTimeRange(0, 300)
    assert not task.isTrimmed
    assert (task.startTime, task.endTime) == (0, 0)
    assert task.name == "Renamed.mp4"

    # Invalid range (end <= start) clears Trim as well.
    task.setTimeRange(10, 60)
    assert task.isTrimmed
    task.setTimeRange(60, 10)
    assert not task.isTrimmed
    assert task.name == "Renamed.mp4"

    # Open-ended start >= duration resolves end to duration and clears Trim.
    task.setTimeRange(10, 60)
    task.setTimeRange(300, 0)
    assert not task.isTrimmed
    assert (task.startTime, task.endTime) == (0, 0)

    task.setTimeRange(10, 60)
    task.setTimeRange(400, 0)
    assert not task.isTrimmed
    assert (task.startTime, task.endTime) == (0, 0)

    # KEEP_BOTH conflict suffix "(1)" does not duplicate the trim range.
    task.setTimeRange(10, 30)
    task.setName("video [00m10s-00m30s](1).mp4")
    assert task.baseName == "video(1).mp4"
    assert task.name == "video(1) [00m10s-00m30s].mp4"

    # Unknown duration keeps open-ended trim range.
    unknownDuration = buildTask("unknown.mp4", duration=0)
    unknownDuration.setTimeRange(30, 0)
    assert unknownDuration.isTrimmed
    assert (unknownDuration.startTime, unknownDuration.endTime) == (30, 0)


def test_set_options_enforces_track_selection_invariants():
    videoOnly = buildTask(
        streams=[MediaTrack(selector='res="^1920x1080$"', label="1920×1080", bandwidth=5_000_000)],
        audioTracks=[],
    )
    videoOnly.setOptions({"selectVideo": "none"})
    assert videoOnly.steps[0].selectVideo == "best"

    withAudio = buildTask(
        streams=[MediaTrack(selector='res="^1920x1080$"', label="1920×1080", bandwidth=5_000_000)],
        audioTracks=[MediaTrack(selector='lang="^en$"', label="English", bandwidth=192_000)],
    )
    # Dropping both at once keeps video enabled.
    withAudio.setOptions({"selectVideo": "none", "selectAudio": "none"})
    assert withAudio.steps[0].selectVideo == "best"
    assert withAudio.steps[0].selectAudio == "none"

    # Once audio is dropped, dropping video is rejected.
    withAudio.setOptions({"selectVideo": "none"})
    assert withAudio.steps[0].selectVideo == "best"
    assert withAudio.steps[0].selectAudio == "none"

    # Once video is dropped (with audio active), dropping audio is rejected.
    withAudio.setOptions({"selectAudio": "all"})
    withAudio.setOptions({"selectVideo": "none"})
    assert withAudio.steps[0].selectVideo == "none"
    withAudio.setOptions({"selectAudio": "none"})
    assert withAudio.steps[0].selectAudio == "all"

    # Submitting both as "none" while already audio-only must not escape into double "none".
    withAudio.setOptions({"selectVideo": "none", "selectAudio": "none"})
    assert withAudio.steps[0].selectVideo == "none"
    assert withAudio.steps[0].selectAudio == "all"


def test_set_options_on_paused_track_change_resets_progress_and_deletes_tmp(tmp_path: Path):
    streams = [
        MediaTrack(selector='res="^1920x1080$"', label="1920×1080", bandwidth=5_000_000),
        MediaTrack(selector='res="^1280x720$"', label="1280×720", bandwidth=2_500_000),
    ]
    audios = [
        MediaTrack(selector='lang="^en$"', label="English", bandwidth=192_000),
        MediaTrack(selector='lang="^ja$"', label="Japanese", bandwidth=192_000),
    ]
    task = buildTask("clip.mp4", outputFolder=tmp_path, streams=streams, audioTracks=audios)
    step = task.steps[0]
    step.status = TaskStatus.PAUSED
    step.progress = 42.5
    step.receivedBytes = 1024
    tmpDir = task.partPath / "tmp"
    tmpDir.mkdir(parents=True)
    (tmpDir / "seg0.ts").write_bytes(b"partial")

    # Non-track option change preserves progress and temp segments.
    task.setOptions({"headers": {"Referer": "https://example.com"}})
    assert step.progress == 42.5
    assert tmpDir.exists()

    # Changing selectVideo resets step and deletes partPath / "tmp".
    task.setOptions({"selectVideo": streams[1].selector})
    assert step.selectVideo == streams[1].selector
    assert step.status == TaskStatus.WAITING
    assert step.progress == 0
    assert step.receivedBytes == 0
    assert not tmpDir.exists()

    # Changing selectAudio on a PAUSED task also resets step and deletes partPath / "tmp".
    step.status = TaskStatus.PAUSED
    step.progress = 20.0
    step.receivedBytes = 512
    tmpDir.mkdir(parents=True)
    (tmpDir / "seg1.ts").write_bytes(b"partial")

    task.setOptions({"selectAudio": audios[1].selector})
    assert step.selectAudio == audios[1].selector
    assert step.status == TaskStatus.WAITING
    assert step.progress == 0
    assert step.receivedBytes == 0
    assert not tmpDir.exists()

    # Changing track on a FAILED task while also changing outputFolder cleans old and new tmp/.
    newFolder = tmp_path / "moved"
    newFolder.mkdir()
    oldTmp = task.partPath / "tmp"
    oldTmp.mkdir(parents=True)
    (oldTmp / "old.ts").write_bytes(b"old")
    newTmp = newFolder / f"{task.name}.ghd" / "tmp"
    newTmp.mkdir(parents=True)
    (newTmp / "stale.ts").write_bytes(b"stale")
    step.status = TaskStatus.FAILED
    step.progress = 0
    step.receivedBytes = 0

    task.setOptions({"outputFolder": newFolder, "selectVideo": streams[0].selector})
    assert step.status == TaskStatus.WAITING
    assert not oldTmp.exists()
    assert not newTmp.exists()


def test_has_decryption_key_rejects_incomplete_entries():
    assert isValidDecryptionKey("00112233445566778899aabbccddeeff") is True
    assert isValidDecryptionKey("kid:key") is True
    assert isValidDecryptionKey("   ") is False
    assert isValidDecryptionKey("aabbccdd:") is False
    assert isValidDecryptionKey(":11223344") is False
    assert isValidDecryptionKey(":") is False

    task = buildTask("drm.mp4")
    step = task.steps[0]
    step.decryptionKeys = ["", "aabbccdd:", ":11223344", "  "]
    step.decryptionKeyFile = "   "
    assert task.hasDecryptionKey is False

    step.decryptionKeys = ["aabbccdd:", "aabbccdd:11223344"]
    assert task.hasDecryptionKey is True


def test_to_draft_summary_formats_modes_without_mutating_file_size():
    live = buildTask("live.ts", isLive=True)
    assert toDraftSummary(live, "直播") == "直播"
    assert live.fileSize == 1

    unknown = buildTask("unknown.mp4", duration=0)
    assert toDraftSummary(unknown, "直播") == "--"
    assert unknown.fileSize == 1

    durationOnly = buildTask("nodata.mp4", duration=125)
    assert toDraftSummary(durationOnly, "直播") == "02:05"
    assert durationOnly.fileSize == 1

    # 8 * 1024 * 1024 bps = 1 MB/s -> 600s = 600.00 MB; audio = 0.25 MB/s -> 600s = 150.00 MB
    vod = buildTask(
        "movie.mp4",
        duration=600,
        streams=[MediaTrack(selector='res="^1920x1080$"', label="1920×1080", bandwidth=8 * 1024 * 1024)],
        audioTracks=[MediaTrack(selector='lang="^en$"', label="English", bandwidth=2 * 1024 * 1024)],
    )
    assert toDraftSummary(vod, "直播") == "10:00 · ~750.00 MB"
    assert vod.fileSize == 1

    vod.setTimeRange(60, 120)
    assert toDraftSummary(vod, "直播") == "01:00 · ~75.00 MB"
    assert vod.fileSize == 1

    # Open-ended trim (endTime == 0) uses duration as effective end.
    vod.startTime = 120
    vod.endTime = 0
    assert toDraftSummary(vod, "直播") == "08:00 · ~600.00 MB"


def test_save_and_load_preserves_tracks_and_drm(tmp_path: Path):
    task = M3U8Task(
        name="movie.mp4",
        url="https://cdn.example/movie.mpd",
        fileSize=1,
        outputFolder=tmp_path,
        duration=300,
        streams=[MediaTrack(selector='id="^v1080$"', label="1920×1080 · H.264 · 6.0 Mbps", bandwidth=6_000_000)],
        audioTracks=[MediaTrack(selector='id="^a_en$"', label="English · AAC · 2.0", bandwidth=192_000)],
        drm=DrmInfo(systems=("Widevine", "PlayReady"), kids=("aabbccddeeff00112233445566778899",)),
        subtitleLanguages=["zh-CN"],
    )
    task.addStep(
        M3U8TaskStep(
            stepIndex=1,
            selectVideo='id="^v1080$"',
            selectAudio='id="^a_en$"',
            decryptionKeys=["aabbccddeeff00112233445566778899:00112233445566778899aabbccddeeff"],
        )
    )
    task.addStep(
        M3U8SubtitleStep(stepIndex=2, language="zh-CN", name="简体中文", selector='id="^s_zh$"')
    )
    task.setTimeRange(15, 75)

    payload = json.dumps(toDict(task))
    restored = fromDict(payload, Task)

    assert isinstance(restored, M3U8Task)
    assert restored.name == "movie [00m15s-01m15s].mp4"
    assert restored.baseName == "movie.mp4"
    assert restored.duration == 300
    assert (restored.startTime, restored.endTime) == (15, 75)
    assert restored.streams == task.streams
    assert restored.audioTracks == task.audioTracks
    assert restored.drm == task.drm
    assert restored.subtitleLanguages == ["zh-CN"]
    assert restored.hasDecryptionKey is True
    assert isinstance(restored.steps[0], M3U8TaskStep)
    assert restored.steps[0].selectVideo == 'id="^v1080$"'
    assert restored.steps[0].selectAudio == 'id="^a_en$"'
    assert isinstance(restored.steps[1], M3U8SubtitleStep)
    assert restored.steps[1].selector == 'id="^s_zh$"'


def test_load_legacy_dict_maps_streams_and_filters_removed_fields(tmp_path: Path):
    legacy = {
        "type": "M3U8Task",
        "name": "legacy.mp4",
        "url": "https://cdn.example/index.m3u8",
        "fileSize": 1,
        "outputFolder": str(tmp_path),
        "status": "PAUSED",
        "isLive": False,
        "streams": [
            {"width": 1920, "height": 1080, "codecs": "avc1.640028", "frameRate": 30},
            {"width": 1280, "height": 720, "codecs": "avc1.4d401f"},
        ],
        "steps": [
            {
                "type": "M3U8TaskStep",
                "stepIndex": 1,
                "status": "PAUSED",
                "selectVideo": "",
                "shouldAutoSelect": True,
                "maxSpeed": 10,
                "speedUnit": "M",
                "shouldBinaryMerge": True,
                "shouldDeleteTemp": True,
                "customMuxAfterDone": "format=mp4",
            }
        ],
    }

    restored = fromDict(legacy, Task)

    assert isinstance(restored, M3U8Task)
    assert restored.baseName == "legacy.mp4"
    assert len(restored.streams) == 2
    assert all(isinstance(stream, MediaTrack) for stream in restored.streams)
    assert restored.streams[0].selector == 'res="^1920x1080$"'
    assert "1920×1080" in restored.streams[0].label
    assert restored.streams[1].selector == 'res="^1280x720$"'
    assert isinstance(restored.steps[0], M3U8TaskStep)

    args = restored.steps[0].buildCommand("https://cdn.example/index.m3u8")
    assert "--select-video=best" in args
    assert "--auto-select" not in args


def test_load_running_live_completes_with_output(tmp_path: Path):
    target = tmp_path / "live.ts"
    target.write_bytes(b"")
    part = tmp_path / "live.ts.ghd"
    part.mkdir()

    probe = M3U8Task(name="live.ts", url="http://test", fileSize=1, outputFolder=tmp_path, isLive=True)
    probeStep = M3U8TaskStep(stepIndex=1)
    probe.addStep(probeStep)
    saveName = next(a.removeprefix("--save-name=") for a in probeStep.buildCommand("http://test") if a.startswith("--save-name="))
    (part / f"{saveName}.ts").write_bytes(b"recorded-stream")

    step = M3U8TaskStep(stepIndex=1, status=TaskStatus.RUNNING)
    task = M3U8Task(
        name="live.ts",
        url="http://test",
        fileSize=1,
        outputFolder=tmp_path,
        isLive=True,
        status=TaskStatus.RUNNING,
        steps=[step],
    )

    assert task.status == TaskStatus.COMPLETED
    assert target.read_bytes() == b"recorded-stream"
