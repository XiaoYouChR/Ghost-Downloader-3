from __future__ import annotations

import os
from pathlib import Path

import pytest

from app.config.cfg import cfg
from app.format import toBytes
from m3u8_pack.config import m3u8Config
from m3u8_pack.task import M3U8SubtitleStep, M3U8Task, M3U8TaskStep


def buildStep(name: str = "test.mp4", outputFolder: Path = Path("."), *, isLive: bool = False) -> M3U8TaskStep:
    task = M3U8Task(name=name, url="http://test", fileSize=1, outputFolder=outputFolder, isLive=isLive)
    step = M3U8TaskStep(stepIndex=1)
    task.addStep(step)
    return step


def saveNameOf(step: M3U8TaskStep) -> str:
    return next(a.removeprefix("--save-name=") for a in step.buildCommand("http://test") if a.startswith("--save-name="))


@pytest.mark.parametrize("line, progress, speed, received, total, liveElapsed, liveStatus", [
    ("Vid 1280x720 | 2000 Kbps ━━━━━━ 6/6857 0.09% 3.12MB/3.48GB1.55MBps01:27:07",
     0.09, toBytes("1.55", "MBps"), toBytes("3.12", "MB"), toBytes("3.48", "GB"), "", ""),
    ("Vid 1280x720 | 2000 Kbps ━━━━━━ 0/6857 0.00% -191.58KBps --:--:--",
     0.0, toBytes("191.58", "KBps"), None, None, "", ""),
    ("Vid 1280x720 | 2000 Kbps ━━━━━━ 0/6857 0.00% -0.00Bps(9) --:--:--",
     0.0, 0, None, None, "", ""),
    ("12/64 18.75% 12.34MB/56.78MB 1.23MBps 00:01:30",
     18.75, toBytes("1.23", "MBps"), toBytes("12.34", "MB"), toBytes("56.78", "MB"), "", ""),
    (
        "Vid 1280x720 | 1650 Kbps | 30 ━━━━━━ 3/155 1.94% -0.00Bps00:00:37"
        "Vid 1280x720 | 1650 Kbps | 30 ━━━━━━ 100/155 64.52% 71.82MB/148.43MB40.83MBps00:00:02",
        64.52, toBytes("40.83", "MBps"), toBytes("71.82", "MB"), toBytes("148.43", "MB"), "", "",
    ),
    ("Vid ━━━━━━ 01m30s/02m00s 125/250 Recording 50% 1.55MBps",
     50, toBytes("1.55", "MBps"), None, None, "01m30s", "Recording"),
    ("Vid ━━━━━━ 00m00s/00m00s 0/0 Waiting 0% -",
     0, 0, None, None, "00m00s", "Waiting"),
    ("Vid ━━━━━━ 02h10m00s/02h15m30s 5.12GB 9000/9500 Recording 30.00MBps",
     0, toBytes("30.00", "MBps"), None, None, "02h10m00s", "Recording"),
    ("Vid ━━━━━━ 00m10s/00m30s 0.50MB 5/15 Recording -",
     0, 0, None, None, "00m10s", "Recording"),
])
def test_parse_output_line_updates_progress_and_speed(line, progress, speed, received, total, liveElapsed, liveStatus):
    step = buildStep()
    step.parseOutputLine(line)
    assert step.progress == pytest.approx(progress)
    assert step.speed == speed
    if received is not None:
        assert step.receivedBytes == received
    if total is not None:
        assert step.task.fileSize == total
    if liveElapsed:
        assert step.liveElapsed == liveElapsed
    if liveStatus:
        assert step.liveStatus == liveStatus


def test_build_command_passes_proxy_without_static_speed_limit_or_headers(monkeypatch):
    monkeypatch.setattr(cfg.isSpeedLimitEnabled, "value", True)
    monkeypatch.setattr(cfg.speedLimitation, "value", 1150976)
    step = buildStep()
    step.headers = {"Referer": "https://example.com/watch", "Cookie": "sid=secret"}

    args = step.buildCommand("http://test", "http://gd:token@127.0.0.1:9999")
    assert "--use-system-proxy=false" in args
    assert "--custom-proxy=http://gd:token@127.0.0.1:9999" in args
    assert not any(a.startswith("--max-speed=") for a in args)
    assert "-H" not in args


@pytest.mark.parametrize("name", [
    "(1) X 上的 Alexey Fateev：“https t.co FkpOOsDFNI shipped GLM-5.4”.mp4",
    "clip....mp4",
    ".hidden.mp4",
    "trailing space .mp4",
])
def test_build_command_uses_safe_save_name(tmp_path: Path, name: str):
    step = buildStep(name=name, outputFolder=tmp_path)
    saveName = saveNameOf(step)
    assert saveName.isascii() and len(saveName) <= 16 and saveName == saveName.strip(". ")
    assert Path(name).stem not in saveName


def test_build_command_selects_or_drops_tracks_without_auto_select():
    defaultArgs = buildStep().buildCommand("http://test")
    assert "--select-video=best" in defaultArgs
    assert "--select-audio=all" in defaultArgs
    assert "--drop-subtitle=for=all" in defaultArgs
    assert not any(a.startswith("--auto-select") for a in defaultArgs)

    explicit = buildStep()
    explicit.selectVideo = 'res="^1920x1080$"'
    explicit.selectAudio = 'lang="^en$"'
    explicitArgs = explicit.buildCommand("http://test")
    assert '--select-video=res="^1920x1080$"' in explicitArgs
    assert '--select-audio=lang="^en$"' in explicitArgs
    assert not any(a.startswith("--auto-select") for a in explicitArgs)

    audioOnly = buildStep()
    audioOnly.selectVideo = "none"
    audioOnly.selectAudio = "best"
    audioOnlyArgs = audioOnly.buildCommand("http://test")
    assert "--drop-video=for=all" in audioOnlyArgs
    assert not any(a.startswith("--select-video=") for a in audioOnlyArgs)
    assert "--select-audio=best" in audioOnlyArgs

    videoOnly = buildStep()
    videoOnly.selectVideo = "best"
    videoOnly.selectAudio = "none"
    videoOnlyArgs = videoOnly.buildCommand("http://test")
    assert "--select-video=best" in videoOnlyArgs
    assert "--drop-audio=for=all" in videoOnlyArgs
    assert not any(a.startswith("--select-audio=") for a in videoOnlyArgs)


def test_build_command_applies_custom_range_only_to_trimmed_vod_main_step(tmp_path: Path):
    task = M3U8Task(
        name="movie.mp4", url="http://test", fileSize=1, outputFolder=tmp_path,
        duration=4000, subtitleLanguages=["en"],
    )
    mainStep = M3U8TaskStep(stepIndex=1)
    subStep = M3U8SubtitleStep(stepIndex=2, language="en", name="English", selector='lang="^en$"')
    task.addStep(mainStep)
    task.addStep(subStep)

    assert not any(a.startswith("--custom-range=") for a in mainStep.buildCommand("http://test"))

    task.setTimeRange(90, 3665)
    assert "--custom-range=00:01:30-01:01:05" in mainStep.buildCommand("http://test")
    subArgs = subStep.buildCommand("http://test")
    assert not any(a.startswith("--custom-range") for a in subArgs)
    assert "--sub-only" not in subArgs
    assert '--select-subtitle=lang="^en$":for=best' in subArgs

    openTask = M3U8Task(name="open.mp4", url="http://test", fileSize=1, outputFolder=tmp_path, duration=0)
    openStep = M3U8TaskStep(stepIndex=1)
    openTask.addStep(openStep)
    openTask.setTimeRange(30, 0)
    assert "--custom-range=00:00:30-" in openStep.buildCommand("http://test")


def test_build_command_applies_valid_keys_and_engine_path(tmp_path: Path, monkeypatch):
    step = buildStep(outputFolder=tmp_path)
    keyFile = tmp_path / "keys.txt"
    decryptBin = tmp_path / "bin" / "mp4decrypt"
    step.decryptionKeys = ["aabbccdd:", ":11223344", "  ", "aabbccdd:11223344", "deadbeef"]
    step.decryptionKeyFile = f"  {keyFile}  "
    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "MP4Decrypt")
    monkeypatch.setattr(m3u8Config.decryptionBinaryPath, "value", f"  {decryptBin}  ")

    args = step.buildCommand("http://test")
    assert "--key=aabbccdd:11223344" in args and "--key=deadbeef" in args
    assert not any(a in ("--key=aabbccdd:", "--key=:11223344") for a in args)
    assert f"--key-text-file={keyFile.as_posix()}" in args
    assert f"--decryption-binary-path={decryptBin.as_posix()}" in args
    env = step.buildProcessEnv()
    assert env is not None and env["PATH"].split(os.pathsep)[0] == str(decryptBin.parent)

    step.decryptionKeyFile = "   "
    monkeypatch.setattr(m3u8Config.decryptionBinaryPath, "value", "   ")
    blankArgs = step.buildCommand("http://test")
    assert not any(a.startswith("--key-text-file=") for a in blankArgs)
    assert not any(a.startswith("--decryption-binary-path=") for a in blankArgs)
    assert step.buildProcessEnv() is None

    monkeypatch.setattr(m3u8Config.decryptionBinaryPath, "value", str(decryptBin))
    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "FFmpeg")
    assert step.buildProcessEnv() is None


def test_parse_subtitle_progress_does_not_overwrite_task_file_size(tmp_path: Path):
    task = M3U8Task(
        name="movie.mp4", url="http://test", fileSize=toBytes("500.00", "MB"),
        outputFolder=tmp_path, subtitleLanguages=["en"],
    )
    task.addStep(M3U8TaskStep(stepIndex=1))
    subStep = M3U8SubtitleStep(stepIndex=2, language="en", name="English")
    task.addStep(subStep)

    subStep.parseOutputLine("Sub en ━━━━━━ 1/1 100.00% 12.00KB/12.00KB 12.00KBps 00:00:00")

    assert subStep.progress == pytest.approx(100.0)
    assert subStep.receivedBytes == toBytes("12.00", "KB")
    assert task.fileSize == toBytes("500.00", "MB")


def test_move_output_prefers_target_suffix(tmp_path: Path):
    step = buildStep(name="clip....mp4", outputFolder=tmp_path)
    target = Path(step.outputPath)
    target.write_bytes(b"")
    part = step.task.partPath
    part.mkdir()
    saveName = saveNameOf(step)
    tsFile, mp4File = part / f"{saveName}.ts", part / f"{saveName}.mp4"
    tsFile.write_bytes(b"raw-ts")
    mp4File.write_bytes(b"muxed-mp4-data")
    os.utime(mp4File, (100, 100))
    os.utime(tsFile, (200, 200))

    assert step.moveOutput() is True
    assert target.read_bytes() == b"muxed-mp4-data"
    assert step.task.fileSize == len(b"muxed-mp4-data")
    assert not mp4File.exists()


def test_move_output_falls_back_to_newest_file(tmp_path: Path):
    step = buildStep(name="fallback.mp4", outputFolder=tmp_path)
    target = Path(step.outputPath)
    target.write_bytes(b"")
    part = step.task.partPath
    part.mkdir()
    saveName = saveNameOf(step)
    (part / f"{saveName}.log").write_text("log")
    older, newer = part / f"{saveName}.m4a", part / f"{saveName}.ts"
    older.write_bytes(b"old")
    newer.write_bytes(b"new-ts")
    os.utime(older, (100, 100))
    os.utime(newer, (200, 200))

    assert step.moveOutput() is True
    assert target.read_bytes() == b"new-ts"


def test_move_output_keeps_existing_file(tmp_path: Path):
    step = buildStep(name="already.mp4", outputFolder=tmp_path)
    target = Path(step.outputPath)
    target.write_bytes(b"already-final")

    assert step.moveOutput() is True
    assert target.read_bytes() == b"already-final"
    assert step.task.fileSize == len(b"already-final")


def test_move_output_fails_when_part_missing(tmp_path: Path):
    step = buildStep(name="clip.mp4", outputFolder=tmp_path)
    Path(step.outputPath).write_bytes(b"")
    assert step.moveOutput() is False

    step.task.partPath.mkdir()
    (step.task.partPath / "other.mp4").write_bytes(b"wrong-prefix")
    assert step.moveOutput() is False


def test_move_subtitle_replaces_placeholder(tmp_path: Path):
    task = M3U8Task(name="clip.mp4", url="http://test", fileSize=1, outputFolder=tmp_path, subtitleLanguages=["zh"])
    step = M3U8SubtitleStep(stepIndex=2, language="zh", name="zh")
    task.addStep(step)
    target = Path(step.outputPath)
    target.write_bytes(b"")
    saveDir = task.partPath / "subtitle2"
    saveDir.mkdir(parents=True)
    (saveDir / f"{saveNameOf(step)}.zh.srt").write_text("1\n00:00:00,000 --> 00:00:01,000\nhi\n", encoding="utf-8")

    assert step.moveOutput() is True
    assert "hi" in target.read_text(encoding="utf-8")


def test_move_missing_subtitle_deletes_placeholder(tmp_path: Path):
    task = M3U8Task(name="empty.mp4", url="http://test", fileSize=1, outputFolder=tmp_path, subtitleLanguages=["en"])
    step = M3U8SubtitleStep(stepIndex=2, language="en", name="en")
    task.addStep(step)
    target = Path(step.outputPath)
    target.write_bytes(b"")

    assert step.moveOutput() is True
    assert not target.exists()


def test_move_trimmed_srt_subtitle_clamps_shifts_and_renumbers_cues(tmp_path: Path):
    task = M3U8Task(
        name="clip.mp4", url="http://test", fileSize=1, outputFolder=tmp_path,
        duration=120, subtitleLanguages=["zh"],
    )
    task.addStep(M3U8TaskStep(stepIndex=1))
    step = M3U8SubtitleStep(stepIndex=2, language="zh", name="zh", subtitleFormat="SRT")
    task.addStep(step)
    task.setTimeRange(10, 25)
    target = Path(step.outputPath)
    target.write_bytes(b"")

    saveDir = task.partPath / "subtitle2"
    saveDir.mkdir(parents=True)
    srtContent = (
        "1\n00:00:02,000 --> 00:00:08,000\nBefore range\n\n"
        "2\n00:00:08,500 --> 00:00:12,500\nCrosses start\n\n"
        "3\n00:00:15,000 --> 00:00:20,000\nInside range\nLine two\n\n"
        "4\n00:00:23,000 --> 00:00:28,000\nCrosses end\n\n"
        "5\n00:00:26,000 --> 00:00:30,000\nAfter range\n"
    )
    (saveDir / f"{saveNameOf(step)}.zh.srt").write_text(srtContent, encoding="utf-8-sig")

    assert step.moveOutput() is True
    assert target.read_text(encoding="utf-8") == (
        "1\n00:00:00,000 --> 00:00:02,500\nCrosses start\n\n"
        "2\n00:00:05,000 --> 00:00:10,000\nInside range\nLine two\n\n"
        "3\n00:00:13,000 --> 00:00:15,000\nCrosses end\n"
    )


def test_move_trimmed_vtt_subtitle_preserves_header_and_cue_settings(tmp_path: Path):
    task = M3U8Task(
        name="clip.mp4", url="http://test", fileSize=1, outputFolder=tmp_path,
        duration=120, subtitleLanguages=["en"],
    )
    task.addStep(M3U8TaskStep(stepIndex=1))
    step = M3U8SubtitleStep(stepIndex=2, language="en", name="English", subtitleFormat="VTT")
    task.addStep(step)
    task.setTimeRange(10, 25)
    target = Path(step.outputPath)
    target.write_bytes(b"")

    saveDir = task.partPath / "subtitle2"
    saveDir.mkdir(parents=True)
    vttContent = (
        "WEBVTT\n   \nNOTE keep header note\n"
        "00:00:12.000 --> 00:00:15.000\ncommented cue inside NOTE\n\t\n"
        "00:00:01.000 --> 00:00:05.000\nDropped early\n\n"
        "cue-a\n00:00:09.000 --> 00:00:14.250 align:start position:10%\nBoundary cue\n\n"
        "00:00:20.000 --> 00:00:27.000 line:80%\nEnd boundary\n\n"
        "00:00:30.000 --> 00:00:35.000\nDropped late\n"
    )
    (saveDir / f"{saveNameOf(step)}.en.vtt").write_text(vttContent, encoding="utf-8")

    assert step.moveOutput() is True
    assert target.read_text(encoding="utf-8") == (
        "WEBVTT\n\nNOTE keep header note\n"
        "00:00:12.000 --> 00:00:15.000\ncommented cue inside NOTE\n\n"
        "cue-a\n00:00:00.000 --> 00:00:04.250 align:start position:10%\nBoundary cue\n\n"
        "00:00:10.000 --> 00:00:15.000 line:80%\nEnd boundary\n"
    )


def test_build_command_enables_append_url_params_for_step_and_persists(monkeypatch):
    from app.models.serialization import fromDict, toDict

    monkeypatch.setattr(m3u8Config.shouldAppendUrlParams, "value", False)
    step = buildStep()
    assert "--append-url-params=false" in step.buildCommand("http://test")

    step.shouldAppendUrlParams = True
    assert "--append-url-params=true" in step.buildCommand("http://test")

    restored = fromDict(toDict(step.task), M3U8Task)
    assert restored.mainStep is not None
    assert restored.mainStep.shouldAppendUrlParams is True
    assert "--append-url-params=true" in restored.mainStep.buildCommand("http://test")
