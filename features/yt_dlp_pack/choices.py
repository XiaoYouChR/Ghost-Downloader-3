from __future__ import annotations

from typing import TYPE_CHECKING

from .task import AUTO_VIDEO_CODEC_ORDER, DIRECT_PROTOCOLS, buildFormatPair, parseLanguages, toCodecKey

if TYPE_CHECKING:
    from .task import YouTubeTask

CODEC_LABELS = {
    "av1": "AV1",
    "vp9": "VP9",
    "h265": "H.265",
    "h264": "H.264",
    "opus": "Opus",
    "aac": "AAC",
}


def toCodecName(codec: str) -> str:
    return CODEC_LABELS.get(toCodecKey(codec), "")


def toCodecLabel(fmt: dict) -> str:
    vcodec = fmt.get("vcodec") or "none"
    if vcodec != "none":
        codec = toCodecName(vcodec)
        br = float(fmt.get("vbr") or fmt.get("tbr") or 0)
    else:
        codec = toCodecName(fmt.get("acodec") or "")
        br = float(fmt.get("abr") or fmt.get("tbr") or 0)
    parts = []
    if codec:
        parts.append(codec)
    if br >= 1000:
        parts.append(f"{br / 1000:.1f}Mbps")
    elif br > 0:
        parts.append(f"{max(1, int(round(br)))}Kbps")
    return ", ".join(parts)


def buildVideoTiers(mediaInfo: dict, task: YouTubeTask) -> list[tuple[str, str]]:
    formats = [
        f for f in (mediaInfo.get("formats") or [])
        if f.get("protocol") in DIRECT_PROTOCOLS and f.get("url")
    ]
    candidates = [
        f for f in formats
        if (f.get("vcodec") or "none") != "none" and (f.get("acodec") or "none") == "none"
    ]
    if not candidates:
        candidates = [f for f in formats if (f.get("vcodec") or "none") != "none"]

    def hdrRank(f: dict) -> int:
        dr = (f.get("dynamic_range") or "SDR").upper()
        if dr == "DV" or dr.startswith(("DV ", "DOLBY")):
            return 0
        if dr == "SDR":
            return 1
        return 2

    best: dict[tuple[int, int, str], dict] = {}
    for f in candidates:
        height = int(f.get("height") or 0)
        formatId = str(f.get("format_id") or "")
        if height <= 0 or not formatId:
            continue
        key = (height, hdrRank(f), toCodecKey(f.get("vcodec") or ""))
        score = (float(f.get("fps") or 0), float(f.get("vbr") or f.get("tbr") or 0))
        prev = best.get(key)
        if prev is None or score > (float(prev.get("fps") or 0), float(prev.get("vbr") or prev.get("tbr") or 0)):
            best[key] = f

    matchedVideo, _ = buildFormatPair(mediaInfo, task)
    if matchedVideo and matchedVideo.get("format_id") and (matchedVideo.get("height") or 0) > 0:
        best[(int(matchedVideo["height"]), hdrRank(matchedVideo), toCodecKey(matchedVideo.get("vcodec") or ""))] = matchedVideo

    def tierOrder(f: dict) -> tuple:
        height = int(f.get("height") or 0)
        fps = float(f.get("fps") or 0)
        hdr = hdrRank(f)
        codecKey = toCodecKey(f.get("vcodec") or "")
        codec = 10 if codecKey and codecKey == task.videoCodec else AUTO_VIDEO_CODEC_ORDER.get(codecKey, 0)
        bitrate = float(f.get("vbr") or f.get("tbr") or 0)
        if task.videoCodec and task.videoCodec != "auto":
            return (height, codec, fps, hdr, bitrate)
        return (height, fps, hdr, codec, bitrate)

    result: list[tuple[str, str]] = []
    for f in sorted(best.values(), key=tierOrder, reverse=True):
        height = int(f["height"])
        fps = float(f.get("fps") or 0)
        fpsLabel = str(int(round(fps))) if fps > 30 else ""
        dr = (f.get("dynamic_range") or "SDR").upper()
        if dr == "DV" or dr.startswith(("DV ", "DOLBY")):
            hdrLabel = " DV"
        elif dr == "SDR":
            hdrLabel = ""
        else:
            hdrLabel = " HDR"
        info = toCodecLabel(f)
        label = f"{height}p{fpsLabel}{hdrLabel} ({info})" if info else f"{height}p{fpsLabel}{hdrLabel}"
        result.append((str(f["format_id"]), label))
    return result


def buildAudioTiers(mediaInfo: dict, task: YouTubeTask) -> list[tuple[str, str]]:
    formats = [
        f for f in (mediaInfo.get("formats") or [])
        if f.get("protocol") in DIRECT_PROTOCOLS and f.get("url")
    ]
    audioFormats = [
        f for f in formats
        if (f.get("acodec") or "none") != "none" and (f.get("vcodec") or "none") == "none"
    ]
    if not audioFormats:
        audioFormats = [f for f in formats if (f.get("acodec") or "none") != "none"]

    primaryLang = next(iter(parseLanguages(task.audioLanguages)), "")
    if primaryLang:
        langFormats = [f for f in audioFormats if f.get("language") == primaryLang]
        if langFormats:
            audioFormats = langFormats
        else:
            origFormats = [f for f in audioFormats if (f.get("language_preference") or 0) >= 10]
            audioFormats = origFormats or audioFormats
    else:
        origFormats = [f for f in audioFormats if (f.get("language_preference") or 0) >= 10]
        audioFormats = origFormats or audioFormats

    best: dict[tuple[int, str], dict] = {}
    for f in audioFormats:
        abr = float(f.get("abr") or f.get("tbr") or 0)
        formatId = str(f.get("format_id") or "")
        if abr <= 0 or not formatId:
            continue
        key = (round(abr / 16) * 16, toCodecKey(f.get("acodec") or ""))
        prev = best.get(key)
        if prev is None or abr > float(prev.get("abr") or prev.get("tbr") or 0):
            best[key] = f

    _, matchedAudio = buildFormatPair(mediaInfo, task)
    if matchedAudio and matchedAudio.get("format_id"):
        matchedAbr = float(matchedAudio.get("abr") or matchedAudio.get("tbr") or 0)
        if matchedAbr > 0:
            best[(round(matchedAbr / 16) * 16, toCodecKey(matchedAudio.get("acodec") or ""))] = matchedAudio

    codecOrder = {"aac": 2, "opus": 1} if task.videoCodec == "h264" else {"opus": 2, "aac": 1}
    ordered = sorted(
        best.values(),
        key=lambda f: (
            round(float(f.get("abr") or f.get("tbr") or 0) / 32) * 32,
            codecOrder.get(toCodecKey(f.get("acodec") or ""), 0),
            float(f.get("abr") or f.get("tbr") or 0),
        ),
        reverse=True,
    )
    result: list[tuple[str, str]] = []
    for f in ordered:
        abr = max(1, int(round(float(f.get("abr") or f.get("tbr") or 0))))
        codec = toCodecName(f.get("acodec") or "")
        label = f"{abr}Kbps ({codec})" if codec else f"{abr}Kbps"
        result.append((str(f["format_id"]), label))
    return result


def buildSubtitleChoices(mediaInfo: dict, automaticLabel: str) -> tuple[list[tuple[str, str]], set[str]]:
    choices: list[tuple[str, str]] = []
    autoLangs: set[str] = set()
    seen: set[str] = set()

    for lang in (mediaInfo.get("subtitles") or {}):
        if lang not in seen:
            seen.add(lang)
            choices.append((lang, lang))

    for lang in (mediaInfo.get("automatic_captions") or {}):
        if lang not in seen:
            seen.add(lang)
            autoLangs.add(lang)
            choices.append((lang, f"{lang} ({automaticLabel})"))

    return choices, autoLangs


def buildAudioLanguageChoices(mediaInfo: dict) -> list[tuple[str, str]]:
    formats = mediaInfo.get("formats") or []
    seen: dict[str, tuple[str, int]] = {}

    for f in formats:
        if (f.get("acodec") or "none") == "none" or (f.get("vcodec") or "none") != "none":
            continue
        if f.get("protocol") not in DIRECT_PROTOCOLS or not f.get("url"):
            continue
        lang = f.get("language")
        if not lang or lang in seen:
            continue
        note = f.get("format_note") or ""
        comma = note.find(",")
        displayName = note[:comma].strip() if comma >= 0 else note.strip()
        pref = f.get("language_preference") or 0
        if not displayName:
            displayName = f"{lang} (Original)" if pref >= 10 else lang
        seen[lang] = (displayName, pref)

    if len(seen) <= 1:
        return []

    items = sorted(seen.items(), key=lambda kv: (-kv[1][1], kv[1][0]))
    return [(lang, displayName) for lang, (displayName, _) in items]
