from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from app.config.cfg import cfg
from app.format import toBytes
from m3u8_pack.config import m3u8Config
from m3u8_pack.task import M3U8SubtitleStep, M3U8Task, M3U8TaskStep


def buildStep(name: str = "test.mp4", outputFolder: Path = Path("."), *, isLive: bool = False) -> M3U8TaskStep:
    task = M3U8Task(
        name=name,
        url="http://test",
        fileSize=1,
        outputFolder=outputFolder,
        isLive=isLive,
    )
    step = M3U8TaskStep(stepIndex=1)
    task.addStep(step)
    return step


def saveNameOf(step: M3U8TaskStep) -> str:
    return next(a.removeprefix("--save-name=") for a in step.buildCommand("http://test") if a.startswith("--save-name="))


def test_parse_vod_progress_with_sizes():
    step = buildStep()
    step.parseOutputLine(
        "Vid 1280x720 | 2000 Kbps ━━━━━━ 6/6857 0.09% 3.12MB/3.48GB1.55MBps01:27:07"
    )
    assert step.progress == pytest.approx(0.09)
    assert step.speed == toBytes("1.55", "MBps")
    assert step.receivedBytes == toBytes("3.12", "MB")
    assert step.task.fileSize == toBytes("3.48", "GB")


def test_parse_vod_progress_with_speed_only():
    step = buildStep()
    step.parseOutputLine(
        "Vid 1280x720 | 2000 Kbps ━━━━━━ 0/6857 0.00% -191.58KBps --:--:--"
    )
    assert step.progress == pytest.approx(0.0)
    assert step.speed == toBytes("191.58", "KBps")


def test_parse_vod_progress_with_retries():
    step = buildStep()
    step.parseOutputLine(
        "Vid 1280x720 | 2000 Kbps ━━━━━━ 0/6857 0.00% -0.00Bps(9) --:--:--"
    )
    assert step.progress == pytest.approx(0.0)
    assert step.speed == 0


def test_parse_vod_progress_at_zero_speed():
    step = buildStep()
    step.parseOutputLine(
        "Vid 1920x1080 | 6221 Kbps ━━━━━━ 0/64 0.00% -0.00Bps --:--:--"
    )
    assert step.progress == pytest.approx(0.0)
    assert step.speed == 0


def test_parse_old_vod_progress():
    step = buildStep()
    step.parseOutputLine(
        "12/64 18.75% 12.34MB/56.78MB 1.23MBps 00:01:30"
    )
    assert step.progress == pytest.approx(18.75)
    assert step.speed == toBytes("1.23", "MBps")
    assert step.receivedBytes == toBytes("12.34", "MB")
    assert step.task.fileSize == toBytes("56.78", "MB")


def test_parse_glued_lines_uses_last():
    step = buildStep()
    blob = (
        "Vid 1280x720 | 1650 Kbps | 30 ━━━━━━ 3/155 1.94% -0.00Bps00:00:37"
        "Vid 1280x720 | 1650 Kbps | 30 ━━━━━━ 35/155 22.58% 30.99MB/137.26MB28.45MBps00:00:06"
        "Vid 1280x720 | 1650 Kbps | 30 ━━━━━━ 100/155 64.52% 71.82MB/148.43MB40.83MBps00:00:02"
    )
    step.parseOutputLine(blob)
    assert step.progress == pytest.approx(64.52)
    assert step.speed == toBytes("40.83", "MBps")
    assert step.receivedBytes == toBytes("71.82", "MB")
    assert step.task.fileSize == toBytes("148.43", "MB")


def test_parse_live_progress():
    step = buildStep()
    step.parseOutputLine(
        "Vid ━━━━━━ 01m30s/02m00s 125/250 Recording 50% 1.55MBps"
    )
    assert step.liveElapsed == "01m30s"
    assert step.liveStatus == "Recording"
    assert step.progress == pytest.approx(50)
    assert step.speed == toBytes("1.55", "MBps")


def test_parse_live_progress_over_an_hour():
    step = buildStep()
    step.parseOutputLine(
        "Vid ━━━━━━ 01h05m30s/01h30m00s 3000/4500 Recording 66% 2.10MBps"
    )
    assert step.liveElapsed == "01h05m30s"
    assert step.progress == pytest.approx(66)


def test_parse_live_progress_while_waiting():
    step = buildStep()
    step.parseOutputLine(
        "Vid ━━━━━━ 00m00s/00m00s 0/0 Waiting 0% -"
    )
    assert step.liveStatus == "Waiting"
    assert step.progress == pytest.approx(0)
    assert step.speed == 0


def test_parse_live_record_progress():
    step = buildStep()
    step.parseOutputLine(
        "Vid ━━━━━━ 01m30s/02m00s 130.00MB 125/250 Recording 1.55MBps"
    )
    assert step.liveElapsed == "01m30s"
    assert step.liveStatus == "Recording"
    assert step.speed == toBytes("1.55", "MBps")
    assert step.progress == 0


def test_parse_live_record_progress_over_an_hour():
    step = buildStep()
    step.parseOutputLine(
        "Vid ━━━━━━ 02h10m00s/02h15m30s 5.12GB 9000/9500 Recording 30.00MBps"
    )
    assert step.liveElapsed == "02h10m00s"
    assert step.speed == toBytes("30.00", "MBps")


def test_parse_live_record_progress_without_speed():
    step = buildStep()
    step.parseOutputLine(
        "Vid ━━━━━━ 00m10s/00m30s 0.50MB 5/15 Recording -"
    )
    assert step.liveStatus == "Recording"
    assert step.speed == 0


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
    assert saveName.isascii()
    assert len(saveName) <= 16
    assert saveName == saveName.strip(". ")
    assert Path(name).stem not in saveName


def test_build_subtitle_command_uses_safe_save_name(tmp_path: Path):
    task = M3U8Task(
        name="(3) X 上的 BBC News 中文：“在北京郊外”.mp4",
        url="http://test",
        fileSize=1,
        outputFolder=tmp_path,
        subtitleLanguages=["zh"],
    )
    step = M3U8SubtitleStep(stepIndex=2, language="zh", name="zh")
    task.addStep(step)

    args = step.buildCommand("http://test")
    saveName = saveNameOf(step)
    assert saveName.isascii()
    assert len(saveName) <= 16
    assert "--sub-only" not in args
    assert '--select-subtitle=lang="^zh$":for=best' in args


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
        name="movie.mp4",
        url="http://test",
        fileSize=1,
        outputFolder=tmp_path,
        duration=4000,
        subtitleLanguages=["en"],
    )
    mainStep = M3U8TaskStep(stepIndex=1)
    subStep = M3U8SubtitleStep(stepIndex=2, language="en", name="English", selector='lang="^en$"')
    task.addStep(mainStep)
    task.addStep(subStep)

    assert not any(a.startswith("--custom-range=") for a in mainStep.buildCommand("http://test"))

    task.setTimeRange(90, 3665)
    mainArgs = mainStep.buildCommand("http://test")
    subArgs = subStep.buildCommand("http://test")

    assert "--custom-range=00:01:30-01:01:05" in mainArgs
    assert not any(a.startswith("--custom-range") for a in subArgs)
    assert "--sub-only" not in subArgs
    assert '--select-subtitle=lang="^en$":for=best' in subArgs

    # Open-ended trim with unknown duration emits "HH:MM:SS-" without trailing "00:00:00".
    openTask = M3U8Task(name="open.mp4", url="http://test", fileSize=1, outputFolder=tmp_path, duration=0)
    openStep = M3U8TaskStep(stepIndex=1)
    openTask.addStep(openStep)
    openTask.setTimeRange(30, 0)
    assert "--custom-range=00:00:30-" in openStep.buildCommand("http://test")


def test_build_command_skips_incomplete_decryption_keys_and_strips_paths(tmp_path: Path, monkeypatch):
    step = buildStep(outputFolder=tmp_path)
    keyFile = tmp_path / "keys.txt"
    decryptBin = tmp_path / "bin" / "mp4decrypt"
    step.decryptionKeys = ["aabbccdd:", ":11223344", "  ", "aabbccdd:11223344", "deadbeef"]
    step.decryptionKeyFile = f"  {keyFile}  "
    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "MP4Decrypt")
    monkeypatch.setattr(m3u8Config.decryptionBinaryPath, "value", f"  {decryptBin}  ")

    args = step.buildCommand("http://test")
    assert "--key=aabbccdd:11223344" in args
    assert "--key=deadbeef" in args
    assert not any(a in ("--key=aabbccdd:", "--key=:11223344") for a in args)
    assert f"--key-text-file={keyFile.as_posix()}" in args
    assert f"--decryption-binary-path={decryptBin.as_posix()}" in args

    step.decryptionKeyFile = "   "
    monkeypatch.setattr(m3u8Config.decryptionBinaryPath, "value", "   ")
    blankArgs = step.buildCommand("http://test")
    assert not any(a.startswith("--key-text-file=") for a in blankArgs)
    assert not any(a.startswith("--decryption-binary-path=") for a in blankArgs)
    assert step.buildProcessEnv() is None


@pytest.mark.parametrize(
    ("name", "expectedFormat"),
    [
        ("clip.mp4", "mp4"),
        ("audio.m4a", "mp4"),
        ("clip.mkv", "mkv"),
        ("audio.mka", "mkv"),
        ("clip.ts", "ts"),
        ("clip.webm", "mp4"),
    ],
)
def test_build_command_maps_mux_format_without_bin_path(name: str, expectedFormat: str):
    args = buildStep(name=name).buildCommand("http://test")

    assert f"--mux-after-done=format={expectedFormat}:muxer=ffmpeg" in args
    assert not any(":bin_path=" in a for a in args)


def test_build_command_reads_global_config_changes_immediately(tmp_path: Path, monkeypatch):
    step = buildStep(outputFolder=tmp_path)

    initialArgs = step.buildCommand("http://test")
    assert "--thread-count=8" in initialArgs
    assert "--decryption-engine=FFMPEG" in initialArgs
    assert "--mp4-real-time-decryption=false" in initialArgs
    assert "--allow-hls-multi-ext-map=true" not in initialArgs

    decryptBin = tmp_path / "tools" / "mp4decrypt"
    monkeypatch.setattr(m3u8Config.shouldAllowHlsMultiExtMap, "value", True)
    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "MP4Decrypt")
    monkeypatch.setattr(m3u8Config.decryptionBinaryPath, "value", str(decryptBin))
    monkeypatch.setattr(m3u8Config.shouldUseMp4RealTimeDecryption, "value", True)
    monkeypatch.setattr(m3u8Config.threadCount, "value", 16)

    updatedArgs = step.buildCommand("http://test")
    assert "--thread-count=16" in updatedArgs
    assert "--decryption-engine=MP4DECRYPT" in updatedArgs
    assert f"--decryption-binary-path={decryptBin.as_posix()}" in updatedArgs
    assert "--mp4-real-time-decryption=true" in updatedArgs
    assert "--allow-hls-multi-ext-map=true" in updatedArgs


def test_build_process_env_prepends_decryption_binary_dir_for_external_engine(tmp_path: Path, monkeypatch):
    step = buildStep(outputFolder=tmp_path)
    binary = tmp_path / "decrypt_bin" / "mp4decrypt.exe"
    monkeypatch.setattr(m3u8Config.decryptionBinaryPath, "value", str(binary))

    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "FFmpeg")
    assert step.buildProcessEnv() is None

    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "MP4Decrypt")
    env = step.buildProcessEnv()
    assert env is not None
    assert env["PATH"].split(os.pathsep)[0] == str(binary.parent)


def test_build_process_env_sets_live_pipe_tmp_dir_on_non_windows(tmp_path: Path, monkeypatch):
    liveStep = buildStep(name="live.ts", outputFolder=tmp_path, isLive=True)
    binary = tmp_path / "decrypt_bin" / "mp4decrypt"

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "FFmpeg")
    env = liveStep.buildProcessEnv()
    assert env is not None
    assert env["RE_LIVE_PIPE_TMP_DIR"] == (liveStep.task.partPath / "tmp").as_posix()

    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "MP4Decrypt")
    monkeypatch.setattr(m3u8Config.decryptionBinaryPath, "value", f" {binary} ")
    merged = liveStep.buildProcessEnv()
    assert merged is not None
    assert merged["RE_LIVE_PIPE_TMP_DIR"] == (liveStep.task.partPath / "tmp").as_posix()
    assert merged["PATH"].split(os.pathsep)[0] == str(binary.parent)

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(m3u8Config.decryptionEngine, "value", "FFmpeg")
    assert liveStep.buildProcessEnv() is None


def test_parse_subtitle_progress_does_not_overwrite_task_file_size(tmp_path: Path):
    task = M3U8Task(
        name="movie.mp4",
        url="http://test",
        fileSize=toBytes("500.00", "MB"),
        outputFolder=tmp_path,
        subtitleLanguages=["en"],
    )
    mainStep = M3U8TaskStep(stepIndex=1)
    subStep = M3U8SubtitleStep(stepIndex=2, language="en", name="English")
    task.addStep(mainStep)
    task.addStep(subStep)

    subStep.parseOutputLine("Sub en ━━━━━━ 1/1 100.00% 12.00KB/12.00KB 12.00KBps 00:00:00")

    assert subStep.progress == pytest.approx(100.0)
    assert subStep.receivedBytes == toBytes("12.00", "KB")
    assert task.fileSize == toBytes("500.00", "MB")


def test_move_output_retries_transient_permission_error(tmp_path: Path, monkeypatch):
    step = buildStep(name="live.ts", outputFolder=tmp_path, isLive=True)
    target = Path(step.outputPath)
    target.write_bytes(b"")
    part = step.task.partPath
    part.mkdir()
    saveName = saveNameOf(step)
    (part / f"{saveName}.ts").write_bytes(b"live-stream")

    realReplace = os.replace
    attempts = 0

    def flakyReplace(src, dst):
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            raise PermissionError("locked by child ffmpeg")
        realReplace(src, dst)

    monkeypatch.setattr(os, "replace", flakyReplace)
    monkeypatch.setattr("m3u8_pack.task.time.sleep", lambda _: None)

    assert step.moveOutput() is True
    assert attempts == 3
    assert target.read_bytes() == b"live-stream"
    assert step.task.fileSize == len(b"live-stream")


def test_move_output_prefers_target_suffix_and_updates_file_size(tmp_path: Path):
    step = buildStep(name="clip....mp4", outputFolder=tmp_path)
    target = Path(step.outputPath)
    target.write_bytes(b"")

    part = step.task.partPath
    part.mkdir()
    saveName = saveNameOf(step)
    tsFile = part / f"{saveName}.ts"
    mp4File = part / f"{saveName}.mp4"
    tsFile.write_bytes(b"raw-ts")
    mp4File.write_bytes(b"muxed-mp4-data")
    os.utime(mp4File, (100, 100))
    os.utime(tsFile, (200, 200))

    assert step.moveOutput() is True
    assert target.read_bytes() == b"muxed-mp4-data"
    assert step.task.fileSize == len(b"muxed-mp4-data")
    assert not mp4File.exists()


def test_move_output_falls_back_to_newest_file(tmp_path: Path):
    step = buildStep(name="clip.mp4", outputFolder=tmp_path)
    target = Path(step.outputPath)
    target.write_bytes(b"")

    part = step.task.partPath
    part.mkdir()
    saveName = saveNameOf(step)
    (part / f"{saveName}.log").write_text("log")
    (part / "stale.mp4").write_bytes(b"stale")
    older = part / f"{saveName}.m4a"
    newer = part / f"{saveName}.ts"
    older.write_bytes(b"old")
    newer.write_bytes(b"new-ts")
    os.utime(older, (100, 100))
    os.utime(newer, (200, 200))

    assert step.moveOutput() is True
    assert target.read_bytes() == b"new-ts"


def test_move_output_keeps_existing_file(tmp_path: Path):
    step = buildStep(name="clip.mp4", outputFolder=tmp_path)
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
    task = M3U8Task(
        name="clip.mp4",
        url="http://test",
        fileSize=1,
        outputFolder=tmp_path,
        subtitleLanguages=["zh"],
    )
    step = M3U8SubtitleStep(stepIndex=2, language="zh", name="zh")
    task.addStep(step)

    target = Path(step.outputPath)
    target.write_bytes(b"")

    saveDir = task.partPath / "subtitle2"
    saveDir.mkdir(parents=True)
    saveName = saveNameOf(step)
    (saveDir / f"{saveName}.zh.srt").write_text("1\n00:00:00,000 --> 00:00:01,000\nhi\n", encoding="utf-8")

    assert step.moveOutput() is True
    assert "hi" in target.read_text(encoding="utf-8")


def test_move_missing_subtitle_deletes_placeholder(tmp_path: Path):
    task = M3U8Task(
        name="clip.mp4",
        url="http://test",
        fileSize=1,
        outputFolder=tmp_path,
        subtitleLanguages=["en"],
    )
    step = M3U8SubtitleStep(stepIndex=2, language="en", name="en")
    task.addStep(step)

    target = Path(step.outputPath)
    target.write_bytes(b"")

    assert step.moveOutput() is True
    assert not target.exists()


def test_move_trimmed_srt_subtitle_clamps_shifts_and_renumbers_cues(tmp_path: Path):
    task = M3U8Task(
        name="clip.mp4",
        url="http://test",
        fileSize=1,
        outputFolder=tmp_path,
        duration=120,
        subtitleLanguages=["zh"],
    )
    task.addStep(M3U8TaskStep(stepIndex=1))
    step = M3U8SubtitleStep(stepIndex=2, language="zh", name="zh", subtitleFormat="SRT")
    task.addStep(step)
    task.setTimeRange(10, 25)

    target = Path(step.outputPath)
    target.write_bytes(b"")

    saveDir = task.partPath / "subtitle2"
    saveDir.mkdir(parents=True)
    saveName = saveNameOf(step)
    srtContent = (
        "1\n00:00:02,000 --> 00:00:08,000\nBefore range\n\n"
        "2\n00:00:08,500 --> 00:00:12,500\nCrosses start\n\n"
        "3\n00:00:15,000 --> 00:00:20,000\nInside range\nLine two\n\n"
        "4\n00:00:23,000 --> 00:00:28,000\nCrosses end\n\n"
        "5\n00:00:26,000 --> 00:00:30,000\nAfter range\n"
    )
    (saveDir / f"{saveName}.zh.srt").write_text(srtContent, encoding="utf-8-sig")

    assert step.moveOutput() is True
    assert target.read_text(encoding="utf-8") == (
        "1\n00:00:00,000 --> 00:00:02,500\nCrosses start\n\n"
        "2\n00:00:05,000 --> 00:00:10,000\nInside range\nLine two\n\n"
        "3\n00:00:13,000 --> 00:00:15,000\nCrosses end\n"
    )


def test_move_trimmed_vtt_subtitle_preserves_header_and_cue_settings(tmp_path: Path):
    task = M3U8Task(
        name="clip.mp4",
        url="http://test",
        fileSize=1,
        outputFolder=tmp_path,
        duration=120,
        subtitleLanguages=["en"],
    )
    task.addStep(M3U8TaskStep(stepIndex=1))
    step = M3U8SubtitleStep(stepIndex=2, language="en", name="English", subtitleFormat="VTT")
    task.addStep(step)
    task.setTimeRange(10, 25)

    target = Path(step.outputPath)
    target.write_bytes(b"")

    saveDir = task.partPath / "subtitle2"
    saveDir.mkdir(parents=True)
    saveName = saveNameOf(step)
    vttContent = (
        "WEBVTT\n"
        "   \n"
        "NOTE keep header note\n"
        "00:00:12.000 --> 00:00:15.000\n"
        "commented cue inside NOTE\n"
        "\t\n"
        "00:00:01.000 --> 00:00:05.000\nDropped early\n\n"
        "cue-a\n"
        "00:00:09.000 --> 00:00:14.250 align:start position:10%\nBoundary cue\n\n"
        "00:00:20.000 --> 00:00:27.000 line:80%\nEnd boundary\n\n"
        "00:00:30.000 --> 00:00:35.000\nDropped late\n"
    )
    (saveDir / f"{saveName}.en.vtt").write_text(vttContent, encoding="utf-8")

    assert step.moveOutput() is True
    assert target.read_text(encoding="utf-8") == (
        "WEBVTT\n\n"
        "NOTE keep header note\n"
        "00:00:12.000 --> 00:00:15.000\n"
        "commented cue inside NOTE\n\n"
        "cue-a\n"
        "00:00:00.000 --> 00:00:04.250 align:start position:10%\nBoundary cue\n\n"
        "00:00:10.000 --> 00:00:15.000 line:80%\nEnd boundary\n"
    )
