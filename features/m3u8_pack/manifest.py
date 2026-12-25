from __future__ import annotations

from dataclasses import dataclass, replace
import re
from urllib.parse import urljoin


@dataclass(frozen=True)
class MediaTrack:
    selector: str
    label: str
    bandwidth: int = 0


@dataclass(frozen=True)
class SubtitleTrack:
    language: str = ""
    name: str = ""
    selector: str = ""


@dataclass(frozen=True)
class DrmInfo:
    systems: tuple[str, ...] = ()
    kids: tuple[str, ...] = ()


@dataclass(frozen=True)
class Manifest:
    isLive: bool
    duration: int
    videos: tuple[MediaTrack, ...]
    audios: tuple[MediaTrack, ...]
    subtitles: tuple[SubtitleTrack, ...]
    drm: DrmInfo
    variantUri: str = ""


@dataclass(frozen=True)
class VideoCandidate:
    width: int
    height: int
    bandwidth: int
    frameRate: float | None = None
    codecs: str = ""
    selectorCodecs: str = ""
    rawRange: str = ""
    displayRange: str = ""
    repId: str = ""
    periodId: str = ""
    periodIndex: int = 0
    hasSelectorRes: bool = True


@dataclass(frozen=True)
class AudioCandidate:
    groupId: str = ""
    repId: str = ""
    language: str = ""
    selectorLanguage: str = ""
    name: str = ""
    codecs: str = ""
    channels: str = ""
    bandwidth: int = 0
    role: str = ""
    periodId: str = ""
    periodIndex: int = 0
    isDefault: bool = False
    isAutoSelect: bool = False


HLS_ATTR_RE = re.compile(r'(?P<key>[A-Z0-9-]+)=(?P<val>"[^"\r\n]*"|[^",\r\n]+)')
RESOLUTION_RE = re.compile(r"^(?P<w>\d+)[xX](?P<h>\d+)$")
XML_PROLOG_RE = re.compile(r"(?:\s|<\?.*?\?>|<!--.*?-->|<!DOCTYPE\b[^>]*>)*", re.DOTALL)
XML_ROOT_RE = re.compile(r"<(?:[A-Za-z_][\w.-]*:)?(?P<tag>mpd|smoothstreamingmedia)(?=[\s>/])", re.IGNORECASE)
ISO_DURATION_RE = re.compile(
    r"^P(?:(?P<years>\d+(?:\.\d+)?)Y)?(?:(?P<months>\d+(?:\.\d+)?)M)?"
    r"(?:(?P<weeks>\d+(?:\.\d+)?)W)?(?:(?P<days>\d+(?:\.\d+)?)D)?"
    r"(?:T(?:(?P<hours>\d+(?:\.\d+)?)H)?(?:(?P<minutes>\d+(?:\.\d+)?)M)?(?:(?P<seconds>\d+(?:\.\d+)?)S)?)?$",
    re.IGNORECASE,
)
DASH_LANG_RE = re.compile(r"^[\w_\-\d]+$")
AV1_10BIT_RE = re.compile(r"\bav01\.\d+\.\d+[mh]?\.10\b", re.IGNORECASE)
BW_SELECTOR_RE = re.compile(r"(?:^|:)bwMin=\d+:bwMax=\d+(?=:|$)")

ISO_UNIT_SECONDS = {
    "years": 365 * 86400,
    "months": 30 * 86400,
    "weeks": 7 * 86400,
    "days": 86400,
    "hours": 3600,
    "minutes": 60,
    "seconds": 1,
}
DRM_UUIDS = {
    "edef8ba979d64acea3c827dcd51d21ed": "Widevine",
    "9a04f07998404286ab92e65be0885f95": "PlayReady",
    "94ce86fb07ff4f43adb893d2fa968ca2": "FairPlay",
    "e2719d58a985b3c9781ab030af78d30e": "ClearKey",
}
ZERO_KID = "0" * 32
AUDIO_CODEC_PREFIXES = ("mp4a", "ec-3", "ec+3", "eac3", "ac-3", "ac3", "opus", "flac", "vorbis", "alac", "dts")
VIDEO_CODECS = (
    (("dvh1", "dvhe", "dav1"), "Dolby Vision"),
    (("avc1", "avc3", "h264"), "H.264"),
    (("hvc1", "hev1", "hevc", "h265"), "HEVC"),
    (("av01", "av1"), "AV1"),
    (("vp09", "vp9"), "VP9"),
    (("vp08", "vp8"), "VP8"),
    (("wvc1", "vc-1"), "VC-1"),
    (("mp4v",), "MPEG-4"),
)
AUDIO_CODECS = (
    (("mp4a.40.34",), "MP3"),
    (("mp4a", "aacl", "aach", "aacp", "aac"), "AAC"),
    (("ec-3", "ec+3", "eac3", "dec3"), "E-AC-3"),
    (("ac-3", "ac3", "dac3"), "AC-3"),
    (("opus",), "Opus"),
    (("flac",), "FLAC"),
    (("alac",), "ALAC"),
    (("vorbis",), "Vorbis"),
    (("dts",), "DTS"),
)
CHANNEL_LABELS = {"1": "1.0", "2": "2.0", "6": "5.1", "8": "7.1"}
RANGE_LABELS = {"PQ": "HDR", "HDR": "HDR", "HDR10": "HDR", "HLG": "HLG"}
SMOOTH_AUDIO_TAGS = {"255": "AAC", "8192": "AC-3"}
DASH_ROLE_PRIORITY = ("main", "alternate", "dub", "commentary", "description")
DASH_SUBTITLE_ROLE_PRIORITY = ("subtitle", "forced-subtitle", "caption", *DASH_ROLE_PRIORITY)
HLS_AUDIO_FIELDS = (("id", "groupId"), ("lang", "language"), ("name", "name"), ("channel", "channels"))
SMOOTH_AUDIO_FIELDS = (("id", "groupId"), ("lang", "selectorLanguage"), ("channel", "channels"))


def isHlsText(text: str) -> bool:
    return text[:7].upper() == "#EXTM3U" and (len(text) == 7 or text[7] in "\r\n \t")


def parseManifest(body: str, uri: str = "") -> Manifest:
    text = body.lstrip("\ufeff \t\r\n")
    if isHlsText(text):
        return parseHls(text, uri)
    if text.startswith("<"):
        prolog = XML_PROLOG_RE.match(text)
        rootMatch = XML_ROOT_RE.match(text, prolog.end() if prolog else 0)
        if rootMatch:
            if rootMatch.group("tag").lower() == "mpd":
                return parseDash(text)
            return parseSmooth(text)
    raise ValueError("不是流媒体清单")


def toUniqueTracks(tracks: list[MediaTrack], *, shouldDropEmpty: bool = False) -> tuple[MediaTrack, ...]:
    seen: set[str] = set()
    result: list[MediaTrack] = []
    for track in tracks:
        if not track.selector:
            if not shouldDropEmpty:
                result.append(track)
            continue
        if track.selector in seen:
            continue
        seen.add(track.selector)
        result.append(track)
    return tuple(result)


def toLiveTracks(tracks: tuple[MediaTrack, ...]) -> tuple[MediaTrack, ...]:
    cleaned = [
        replace(track, selector=BW_SELECTOR_RE.sub("", track.selector).strip(":"))
        for track in tracks
    ]
    return toUniqueTracks(cleaned, shouldDropEmpty=True)


def updateManifest(manifest: Manifest, mediaBody: str) -> Manifest:
    text = mediaBody.lstrip("\ufeff \t\r\n")
    if not isHlsText(text):
        raise ValueError("不是流媒体清单")
    media = parseHls(text, "")
    drm = DrmInfo(
        systems=tuple(dict.fromkeys((*manifest.drm.systems, *media.drm.systems))),
        kids=tuple(dict.fromkeys((*manifest.drm.kids, *media.drm.kids))),
    )
    return replace(
        manifest,
        isLive=media.isLive,
        duration=0 if media.isLive else media.duration,
        videos=toLiveTracks(manifest.videos) if media.isLive else manifest.videos,
        audios=toLiveTracks(manifest.audios) if media.isLive else manifest.audios,
        drm=drm,
    )


def addUnique(items: list[str], value: str) -> None:
    if value and value not in items:
        items.append(value)


def eqSelector(key: str, value: str) -> str:
    # N_m3u8DL-RE ComplexParamParser splits on unescaped ':'.
    escaped = re.escape(value).replace(":", r"\:")
    return f'{key}="^{escaped}$"'


def bwSelector(bandwidth: int) -> str:
    lo = bandwidth // 1000
    hi = (bandwidth + 999) // 1000
    return f"bwMin={lo}:bwMax={hi}"


def localName(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def parseInt(raw: str | None, default: int = 0) -> int:
    if not raw:
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


def parseFloat(raw: str | None) -> float | None:
    if not raw:
        return None
    try:
        val = float(raw.strip())
    except ValueError:
        return None
    return val if val > 0 else None


def parseFrameRate(raw: str | None) -> float | None:
    if not raw:
        return None
    text = raw.strip()
    if "/" in text:
        numText, denText = text.split("/", 1)
        num, den = parseFloat(numText), parseFloat(denText)
        return num / den if num and den else None
    return parseFloat(text)


def parseIsoDuration(raw: str | None) -> float:
    match = ISO_DURATION_RE.match(raw.strip()) if raw else None
    if not match or not any(match.groups()):
        return 0.0
    return sum(float(val) * ISO_UNIT_SECONDS[unit] for unit, val in match.groupdict().items() if val)


def drmSystemFromUri(value: str) -> str:
    normalized = value.strip().lower()
    if "urn:uuid:" in normalized:
        normalized = normalized.split("urn:uuid:", 1)[1]
    return DRM_UUIDS.get(normalized.strip("{}").replace("-", ""), "")


def normalizeKid(raw: str) -> str:
    cleaned = raw.strip().lower().removeprefix("0x").replace("-", "")
    if len(cleaned) == 32 and cleaned != ZERO_KID and all(ch in "0123456789abcdef" for ch in cleaned):
        return cleaned
    return ""


def pickVideoCodecToken(codecs: str) -> str:
    parts = [part.strip() for part in codecs.split(",") if part.strip()]
    for part in parts:
        if not part.lower().startswith(AUDIO_CODEC_PREFIXES):
            return part
    return parts[0] if parts else ""


def inferVideoRange(codecs: str) -> str:
    lowered = codecs.lower()
    if "dvh1" in lowered or "dvhe" in lowered:
        return "DV"
    if AV1_10BIT_RE.search(lowered) or "vp9.2" in lowered or "vp09.02" in lowered:
        return "HDR10"
    return ""


def formatFps(fps: float | None) -> str:
    if fps is None or fps <= 0:
        return ""
    if abs(fps - round(fps)) < 0.01:
        return f"{round(fps)}fps"
    return f"{round(fps, 3):.3f}".rstrip("0").rstrip(".") + "fps"


def formatVideoCodec(codecs: str) -> str:
    token = pickVideoCodecToken(codecs)
    if not token:
        return ""
    lowered = token.lower()
    return next((label for prefixes, label in VIDEO_CODECS if lowered.startswith(prefixes)), token.split(".", 1)[0])


def formatAudioCodec(codecs: str) -> str:
    parts = [part.strip() for part in codecs.split(",") if part.strip()]
    if not parts:
        return ""
    token = next((p for p in parts if p.lower().startswith(AUDIO_CODEC_PREFIXES)), parts[0])
    lowered = token.lower()
    if lowered == "mp3":
        return "MP3"
    return next((label for prefixes, label in AUDIO_CODECS if lowered.startswith(prefixes)), token.split(".", 1)[0])


def formatChannels(channels: str) -> str:
    text = channels.strip()
    if not text:
        return ""
    upper = text.upper()
    if "/JOC" in upper:
        return "Atmos"
    head = upper.split("/", 1)[0]
    if head in CHANNEL_LABELS:
        return CHANNEL_LABELS[head]
    if head.isdigit() and int(head) > 0:
        return f"{head}ch"
    return text


def channelSortKey(channels: str) -> tuple[int, int]:
    text = channels.strip().upper()
    head = text.split("/", 1)[0]
    return (1 if "/JOC" in text else 0, int(head) if head.isdigit() else 0)


def formatBitrate(bandwidth: int) -> str:
    if bandwidth <= 0:
        return ""
    if bandwidth >= 1_000_000:
        return f"{bandwidth / 1_000_000:.1f} Mbps"
    if bandwidth >= 1_000:
        return f"{round(bandwidth / 1_000)} kbps"
    return f"{bandwidth} bps"


def formatVideoLabel(candidate: VideoCandidate, isMultiPeriod: bool = False) -> str:
    codecText = formatVideoCodec(candidate.codecs)
    rangeUpper = candidate.displayRange.upper()
    if rangeUpper == "DV":
        rangeText = "" if codecText == "Dolby Vision" else "DV"
    else:
        rangeText = RANGE_LABELS.get(rangeUpper, "")
    parts = (
        f"{candidate.width}×{candidate.height}",
        formatFps(candidate.frameRate),
        rangeText,
        codecText,
        formatBitrate(candidate.bandwidth),
        f"Period {candidate.periodId}" if isMultiPeriod and candidate.periodId else "",
    )
    return " · ".join(part for part in parts if part)


def formatAudioLabel(candidate: AudioCandidate, isMultiPeriod: bool = False) -> str:
    if candidate.name and candidate.language:
        nameLower, langLower = candidate.name.lower(), candidate.language.lower()
        hasLang = nameLower.startswith(langLower) or bool(re.search(rf"\b{re.escape(langLower)}\b", nameLower))
        title = candidate.name if hasLang else f"{candidate.name} ({candidate.language})"
    else:
        title = candidate.name or candidate.language or candidate.groupId or candidate.repId

    role = ""
    if candidate.role and candidate.role.lower() != "main" and candidate.role.lower() not in title.lower():
        role = candidate.role

    parts = (
        title,
        role,
        formatAudioCodec(candidate.codecs),
        formatChannels(candidate.channels),
        formatBitrate(candidate.bandwidth),
        f"Period {candidate.periodId}" if isMultiPeriod and candidate.periodId else "",
    )
    return " · ".join(part for part in parts if part) or "Audio"


def parseHlsAttrs(raw: str) -> dict[str, str]:
    return {match.group("key"): match.group("val").strip('"') for match in HLS_ATTR_RE.finditer(raw)}


def collectHlsDrm(attrs: dict[str, str], systems: list[str], kids: list[str]) -> None:
    method = attrs.get("METHOD", "").strip().upper()
    # Standard AES-128 is auto-decrypted by N_m3u8DL-RE and is not DRM.
    if method in ("", "NONE", "AES-128"):
        return
    keyFormat = attrs.get("KEYFORMAT", "").strip()
    keyFormatLower = keyFormat.lower()
    keyUriLower = attrs.get("URI", "").strip().lower()
    system = drmSystemFromUri(keyFormat)
    if not system:
        if keyUriLower.startswith("skd://") or "com.apple.streamingkeydelivery" in keyFormatLower:
            system = "FairPlay"
        elif "com.microsoft.playready" in keyFormatLower:
            system = "PlayReady"
        elif method.startswith("SAMPLE-AES"):
            system = method
    addUnique(systems, system)
    addUnique(kids, normalizeKid(attrs.get("KEYID", "")))


def buildResVideoTracks(
    candidates: list[VideoCandidate],
    disambiguateFields: tuple[tuple[str, str], ...] = (),
    *,
    isLive: bool = False,
) -> tuple[MediaTrack, ...]:
    ordered = sorted(
        candidates,
        key=lambda v: (v.height, v.width, v.bandwidth, v.frameRate or 0.0),
        reverse=True,
    )
    byRes: dict[tuple[int, int], list[VideoCandidate]] = {}
    for candidate in ordered:
        if candidate.hasSelectorRes:
            byRes.setdefault((candidate.width, candidate.height), []).append(candidate)

    tracks: list[MediaTrack] = []
    for candidate in ordered:
        if candidate.hasSelectorRes:
            remaining = byRes[(candidate.width, candidate.height)]
            parts = [f'res="^{candidate.width}x{candidate.height}$"']
        else:
            remaining = ordered
            parts = []
        if len(remaining) > 1:
            for key, attr in disambiguateFields:
                val = getattr(candidate, attr)
                if len(remaining) > 1 and val and len({getattr(c, attr) for c in remaining}) > 1:
                    parts.append(eqSelector(key, val))
                    remaining = [c for c in remaining if getattr(c, attr) == val]
            if (
                not isLive
                and len(remaining) > 1
                and candidate.bandwidth > 0
                and len({c.bandwidth for c in remaining}) > 1
            ):
                parts.append(bwSelector(candidate.bandwidth))
        if not parts:
            if not isLive and candidate.bandwidth > 0:
                parts.append(bwSelector(candidate.bandwidth))
            elif candidate.repId:
                parts.append(eqSelector("id", candidate.repId))
        tracks.append(
            MediaTrack(
                selector=":".join(parts),
                label=formatVideoLabel(candidate),
                bandwidth=candidate.bandwidth,
            )
        )
    return toUniqueTracks(tracks, shouldDropEmpty=isLive)


def pickAudioSelector(
    candidate: AudioCandidate,
    ordered: list[AudioCandidate],
    fields: tuple[tuple[str, str], ...],
    *,
    allowBandwidth: bool = False,
) -> str:
    parts: list[str] = []
    remaining = ordered
    for key, attr in fields:
        val = getattr(candidate, attr)
        if not val:
            continue
        matching = [c for c in remaining if getattr(c, attr) == val]
        if len(matching) < len(remaining):
            parts.append(eqSelector(key, val))
            remaining = matching
            if len(remaining) == 1:
                break
    if (
        len(remaining) > 1
        and allowBandwidth
        and candidate.bandwidth > 0
        and len({c.bandwidth for c in remaining}) > 1
    ):
        parts.append(bwSelector(candidate.bandwidth))
    if not parts:
        for key, attr in fields:
            val = getattr(candidate, attr)
            if val:
                parts.append(eqSelector(key, val))
                break
        else:
            if allowBandwidth and candidate.bandwidth > 0:
                parts.append(bwSelector(candidate.bandwidth))
    return ":".join(parts)


def buildHlsAudioTracks(candidates: list[AudioCandidate]) -> tuple[MediaTrack, ...]:
    ordered = sorted(
        candidates,
        key=lambda a: (a.isDefault, a.isAutoSelect, *channelSortKey(a.channels)),
        reverse=True,
    )
    labels = [formatAudioLabel(a) for a in ordered]
    labelCounts: dict[str, int] = {}
    for label in labels:
        labelCounts[label] = labelCounts.get(label, 0) + 1

    tracks: list[MediaTrack] = []
    for candidate, label in zip(ordered, labels):
        if labelCounts[label] > 1 and candidate.groupId and candidate.groupId not in label:
            label = f"{label} · {candidate.groupId}"
        tracks.append(
            MediaTrack(
                selector=pickAudioSelector(candidate, ordered, HLS_AUDIO_FIELDS),
                label=label,
                bandwidth=candidate.bandwidth,
            )
        )
    return toUniqueTracks(tracks)


def parseHls(body: str, uri: str) -> Manifest:
    hasEndlist = False
    playlistType = ""
    durationSum = 0.0
    firstVariantUri = ""
    pendingStreamInf: dict[str, str] | None = None
    shouldSkipNextUri = False

    videos: list[VideoCandidate] = []
    audios: list[AudioCandidate] = []
    subtitles: list[SubtitleTrack] = []
    seenSubKeys: set[str] = set()
    drmSystems: list[str] = []
    drmKids: list[str] = []

    for rawLine in body.splitlines():
        line = rawLine.strip()
        if not line:
            continue
        if line.startswith("#"):
            if line == "#EXT-X-ENDLIST" or line.startswith("#EXT-X-ENDLIST:"):
                hasEndlist = True
            elif line.startswith("#EXT-X-PLAYLIST-TYPE:"):
                playlistType = line.split(":", 1)[1].strip().upper()
            elif line.startswith("#EXTINF:"):
                sec = parseFloat(line[8:].split(",", 1)[0])
                if sec is not None:
                    durationSum += sec
            elif line.startswith(("#EXT-X-SESSION-KEY:", "#EXT-X-KEY:")):
                collectHlsDrm(parseHlsAttrs(line.split(":", 1)[1]), drmSystems, drmKids)
            elif line.startswith("#EXT-X-MEDIA:"):
                attrs = parseHlsAttrs(line.split(":", 1)[1])
                if not attrs.get("URI", "").strip():
                    continue
                mediaType = attrs.get("TYPE", "").strip().upper()
                if mediaType == "AUDIO":
                    audios.append(
                        AudioCandidate(
                            groupId=attrs.get("GROUP-ID", "").strip(),
                            language=attrs.get("LANGUAGE", "").strip(),
                            name=attrs.get("NAME", "").strip(),
                            channels=attrs.get("CHANNELS", "").strip(),
                            isDefault=attrs.get("DEFAULT", "").strip().upper() == "YES",
                            isAutoSelect=attrs.get("AUTOSELECT", "").strip().upper() == "YES",
                        )
                    )
                elif mediaType == "SUBTITLES":
                    language = attrs.get("LANGUAGE", "").strip()
                    name = attrs.get("NAME", "").strip()
                    key = language or name
                    if not key or key in seenSubKeys:
                        continue
                    seenSubKeys.add(key)
                    selector = eqSelector("lang", language) if language else eqSelector("name", name)
                    subtitles.append(SubtitleTrack(language=language, name=name, selector=selector))
            elif line.startswith("#EXT-X-STREAM-INF:"):
                attrs = parseHlsAttrs(line.split(":", 1)[1])
                if any(k.startswith("REQ-") for k in attrs):
                    pendingStreamInf = None
                    shouldSkipNextUri = True
                else:
                    pendingStreamInf = attrs
                    shouldSkipNextUri = False
            continue

        if shouldSkipNextUri:
            shouldSkipNextUri = False
            continue
        if pendingStreamInf is None:
            continue

        if not firstVariantUri:
            firstVariantUri = line
        attrs = pendingStreamInf
        pendingStreamInf = None
        resMatch = RESOLUTION_RE.match(attrs.get("RESOLUTION", "").strip())
        if not resMatch:
            continue
        width, height = int(resMatch.group("w")), int(resMatch.group("h"))
        if width <= 0 or height <= 0:
            continue
        bandwidth = parseInt(attrs.get("AVERAGE-BANDWIDTH")) or parseInt(attrs.get("BANDWIDTH"))
        rawCodecs = attrs.get("CODECS", "").strip()
        hasAudioGroup = bool(attrs.get("AUDIO", "").strip())
        selectorCodecs = rawCodecs.split(",", 1)[0].strip() if hasAudioGroup and "," in rawCodecs else rawCodecs
        rawRange = attrs.get("VIDEO-RANGE", "").strip()
        videos.append(
            VideoCandidate(
                width=width,
                height=height,
                bandwidth=bandwidth,
                frameRate=parseFloat(attrs.get("FRAME-RATE")),
                codecs=rawCodecs,
                selectorCodecs=selectorCodecs,
                rawRange=rawRange,
                displayRange=rawRange.upper() if rawRange else inferVideoRange(rawCodecs),
            )
        )

    if firstVariantUri:
        isLive = False
        duration = 0
        variantUri = urljoin(uri, firstVariantUri) if uri else firstVariantUri
    else:
        isLive = not (hasEndlist or playlistType == "VOD")
        duration = 0 if isLive else round(durationSum)
        variantUri = ""

    return Manifest(
        isLive=isLive,
        duration=duration,
        videos=buildResVideoTracks(videos, (("codecs", "selectorCodecs"), ("range", "rawRange"))),
        audios=buildHlsAudioTracks(audios),
        subtitles=tuple(subtitles),
        drm=DrmInfo(systems=tuple(drmSystems), kids=tuple(drmKids)),
        variantUri=variantUri,
    )


def parseXmlRoot(body: str, expectedTag: str):
    import xml.etree.ElementTree as ET

    try:
        root = ET.fromstring(body)
    except ET.ParseError as e:
        raise ValueError("不是流媒体清单") from e
    if localName(root.tag) != expectedTag:
        raise ValueError("不是流媒体清单")
    return root


def readElementMeta(elem) -> tuple[str, set[str], str, str]:
    label = ""
    roles: set[str] = set()
    channels = ""
    transferRange = ""
    for child in elem:
        name = localName(child.tag)
        if name == "label" and not label:
            label = (child.text or "").strip()
        elif name == "role":
            val = child.attrib.get("value", "").strip().lower()
            if val:
                roles.add(val)
        elif name == "audiochannelconfiguration" and not channels:
            channels = child.attrib.get("value", "").strip()
        elif name in ("supplementalproperty", "essentialproperty") and not transferRange:
            if "transfercharacteristics" in child.attrib.get("schemeIdUri", "").lower():
                val = child.attrib.get("value", "").strip()
                if val == "16":
                    transferRange = "PQ"
                elif val == "18":
                    transferRange = "HLG"
    return label, roles, channels, transferRange


def withPeriod(selector: str, periodId: str, isMultiPeriod: bool) -> str:
    if isMultiPeriod and periodId and selector:
        return f"{selector}:{eqSelector('period', periodId)}"
    return selector


def buildDashVideoSelector(
    candidate: VideoCandidate,
    allVideos: list[VideoCandidate],
    isMultiPeriod: bool,
    *,
    isLive: bool = False,
) -> str:
    if candidate.repId:
        parts = [eqSelector("id", candidate.repId)]
        remaining = [v for v in allVideos if v.repId == candidate.repId]
    else:
        parts = [f'res="^{candidate.width}x{candidate.height}$"']
        remaining = [v for v in allVideos if (v.width, v.height) == (candidate.width, candidate.height)]
    if isMultiPeriod and candidate.periodId:
        parts.append(eqSelector("period", candidate.periodId))
        remaining = [v for v in remaining if v.periodId == candidate.periodId]
    if len(remaining) > 1:
        if candidate.repId and len({(v.width, v.height) for v in remaining}) > 1:
            parts.append(f'res="^{candidate.width}x{candidate.height}$"')
            remaining = [v for v in remaining if (v.width, v.height) == (candidate.width, candidate.height)]
        if (
            not isLive
            and len(remaining) > 1
            and candidate.bandwidth > 0
            and len({v.bandwidth for v in remaining}) > 1
        ):
            parts.append(bwSelector(candidate.bandwidth))
    return ":".join(parts)


def buildDashAudioSelector(
    candidate: AudioCandidate,
    allAudios: list[AudioCandidate],
    isMultiPeriod: bool,
    *,
    isLive: bool = False,
) -> str:
    if candidate.repId:
        parts = [eqSelector("id", candidate.repId)]
        remaining = [a for a in allAudios if a.repId == candidate.repId]
    elif candidate.language:
        parts = [eqSelector("lang", candidate.language)]
        remaining = [a for a in allAudios if a.language == candidate.language]
    elif not isLive and candidate.bandwidth > 0:
        bw = bwSelector(candidate.bandwidth)
        parts = [bw]
        remaining = [a for a in allAudios if a.bandwidth > 0 and bwSelector(a.bandwidth) == bw]
    elif candidate.role:
        parts = [eqSelector("role", candidate.role)]
        remaining = [a for a in allAudios if a.role == candidate.role]
    else:
        return ""

    if isMultiPeriod and candidate.periodId:
        parts.append(eqSelector("period", candidate.periodId))
        remaining = [a for a in remaining if a.periodId == candidate.periodId]
    if len(remaining) > 1:
        if candidate.repId and candidate.language and len({a.language for a in remaining}) > 1:
            parts.append(eqSelector("lang", candidate.language))
            remaining = [a for a in remaining if a.language == candidate.language]
        if len(remaining) > 1 and candidate.channels and len({a.channels for a in remaining}) > 1:
            parts.append(eqSelector("channel", candidate.channels))
            remaining = [a for a in remaining if a.channels == candidate.channels]
        if (
            len(remaining) > 1
            and candidate.role
            and not parts[0].startswith("role=")
            and len({a.role for a in remaining}) > 1
        ):
            parts.append(eqSelector("role", candidate.role))
            remaining = [a for a in remaining if a.role == candidate.role]
        if (
            not isLive
            and len(remaining) > 1
            and candidate.bandwidth > 0
            and not parts[0].startswith("bwMin=")
            and len({a.bandwidth for a in remaining}) > 1
        ):
            parts.append(bwSelector(candidate.bandwidth))
    return ":".join(parts)


def parseDash(body: str) -> Manifest:
    root = parseXmlRoot(body, "mpd")
    isLive = root.attrib.get("type", "").strip().lower() == "dynamic"
    periods = [child for child in root if localName(child.tag) == "period"]
    if isLive:
        duration = 0
    else:
        totalSeconds = parseIsoDuration(root.attrib.get("mediaPresentationDuration"))
        if totalSeconds <= 0:
            totalSeconds = sum(parseIsoDuration(period.attrib.get("duration")) for period in periods)
        duration = round(totalSeconds) if totalSeconds > 0 else 0

    drmSystems: list[str] = []
    drmKids: list[str] = []
    hasGenericCenc = False
    for elem in root.iter():
        if localName(elem.tag) != "contentprotection":
            continue
        scheme = elem.attrib.get("schemeIdUri", "").strip()
        system = drmSystemFromUri(scheme)
        if system:
            addUnique(drmSystems, system)
        elif "mp4protection" in scheme.lower() or elem.attrib.get("value", "").strip().lower() in (
            "cenc", "cbcs", "cbc1", "cens",
        ):
            hasGenericCenc = True
        for attrKey, attrVal in elem.attrib.items():
            if localName(attrKey) == "default_kid":
                addUnique(drmKids, normalizeKid(attrVal))
    if not drmSystems and hasGenericCenc:
        drmSystems.append("DRM")

    videos: list[VideoCandidate] = []
    audios: list[AudioCandidate] = []
    rawSubtitles: list[tuple[str, str, str, str, str, int]] = []
    seenVideoKeys: set[tuple[str, int, int, str]] = set()
    seenAudioKeys: set[tuple[str, str, str, str]] = set()
    seenSubIds: set[str] = set()
    seenSubKeys: set[str] = set()

    for periodIndex, period in enumerate(periods):
        periodId = period.attrib.get("id", "").strip()
        for adapt in period:
            if localName(adapt.tag) != "adaptationset":
                continue
            adaptLabel, adaptRoles, adaptChannels, adaptRange = readElementMeta(adapt)
            adaptContentType = adapt.attrib.get("contentType", "").strip().lower() or next(
                (
                    child.attrib.get("contentType", "").strip().lower()
                    for child in adapt
                    if localName(child.tag) == "contentcomponent" and child.attrib.get("contentType", "").strip()
                ),
                "",
            )

            for rep in adapt:
                if localName(rep.tag) != "representation":
                    continue
                attrs = {**adapt.attrib, **rep.attrib}
                repId = rep.attrib.get("id", "").strip()
                repLabel, repRoles, repChannels, repRange = readElementMeta(rep)

                contentType = attrs.get("contentType", "").strip().lower() or adaptContentType
                mimeType = attrs.get("mimeType", "").strip().lower()
                codecs = attrs.get("codecs", "").strip()
                roles = repRoles or adaptRoles
                label = repLabel or adaptLabel
                channels = repChannels or adaptChannels
                rawLang = attrs.get("lang", "").strip()
                language = rawLang if (not rawLang or DASH_LANG_RE.match(rawLang)) else "und"
                bandwidth = parseInt(attrs.get("bandwidth"))

                isSubtitle = (
                    contentType == "text"
                    or mimeType.startswith(("text/", "application/ttml"))
                    or (mimeType == "application/mp4" and codecs.lower().startswith(("stpp", "wvtt")))
                    or bool(roles & {"subtitle", "forced-subtitle", "caption"})
                )
                if isSubtitle:
                    name = label or language
                    key = language or name
                    if not key or key in seenSubKeys or (repId and repId in seenSubIds):
                        continue
                    if repId:
                        seenSubIds.add(repId)
                    seenSubKeys.add(key)
                    subRole = next((r for r in DASH_SUBTITLE_ROLE_PRIORITY if r in roles), "")
                    if not subRole and roles:
                        subRole = sorted(roles)[0]
                    rawSubtitles.append((language, name, repId, subRole, periodId, periodIndex))
                    continue

                isVideo = contentType == "video" or (not contentType and mimeType.startswith("video"))
                isAudio = contentType == "audio" or (not contentType and mimeType.startswith("audio"))
                if (
                    not isVideo
                    and not isAudio
                    and not contentType
                    and mimeType in ("", "application/mp4", "application/octet-stream")
                ):
                    repIdLower = repId.lower()
                    isVideo = "video" in repIdLower
                    isAudio = not isVideo and "audio" in repIdLower

                if isVideo:
                    width, height = parseInt(attrs.get("width")), parseInt(attrs.get("height"))
                    videoKey = (repId, width, height, codecs) if repId else None
                    if width <= 0 or height <= 0 or (videoKey is not None and videoKey in seenVideoKeys):
                        continue
                    if videoKey is not None:
                        seenVideoKeys.add(videoKey)
                    suppCodecs = next(
                        (
                            v.strip()
                            for k, v in (*rep.attrib.items(), *adapt.attrib.items())
                            if localName(k) == "supplementalcodecs"
                        ),
                        "",
                    )
                    videos.append(
                        VideoCandidate(
                            width=width,
                            height=height,
                            bandwidth=bandwidth,
                            frameRate=parseFrameRate(attrs.get("frameRate")),
                            codecs=codecs,
                            selectorCodecs=codecs,
                            displayRange=repRange or adaptRange or inferVideoRange(f"{codecs},{suppCodecs}"),
                            repId=repId,
                            periodId=periodId,
                            periodIndex=periodIndex,
                        )
                    )
                    continue

                if isAudio:
                    audioKey = (repId, language, codecs, channels) if repId else None
                    if audioKey is not None and audioKey in seenAudioKeys:
                        continue
                    if audioKey is not None:
                        seenAudioKeys.add(audioKey)
                    role = next((r for r in DASH_ROLE_PRIORITY if r in roles), "")
                    if not role and roles:
                        role = sorted(roles)[0]
                    audios.append(
                        AudioCandidate(
                            repId=repId,
                            language=language,
                            name=label,
                            codecs=codecs,
                            channels=channels,
                            bandwidth=bandwidth,
                            role=role,
                            periodId=periodId,
                            periodIndex=periodIndex,
                        )
                    )

    isMultiVideoPeriod = len({v.periodIndex for v in videos}) > 1
    isMultiAudioPeriod = len({a.periodIndex for a in audios}) > 1
    isMultiSubPeriod = len({pidx for _, _, _, _, _, pidx in rawSubtitles}) > 1

    orderedVideos = sorted(
        videos,
        key=lambda v: (v.height, v.width, v.bandwidth, v.frameRate or 0.0),
        reverse=True,
    )
    videoTracks = toUniqueTracks(
        [
            MediaTrack(
                # Never put frame= or range= in DASH selectors (N_m3u8DL-RE leaves integer FrameRate and VideoRange null).
                selector=buildDashVideoSelector(v, orderedVideos, isMultiVideoPeriod, isLive=isLive),
                label=formatVideoLabel(v, isMultiPeriod=isMultiVideoPeriod),
                bandwidth=v.bandwidth,
            )
            for v in orderedVideos
        ],
        shouldDropEmpty=isLive,
    )

    orderedAudios = sorted(
        audios,
        key=lambda a: (
            a.role == "main",
            a.role not in ("commentary", "description"),
            *channelSortKey(a.channels),
            a.bandwidth,
        ),
        reverse=True,
    )
    audioTracks = toUniqueTracks(
        [
            MediaTrack(
                selector=buildDashAudioSelector(a, orderedAudios, isMultiAudioPeriod, isLive=isLive),
                label=formatAudioLabel(a, isMultiPeriod=isMultiAudioPeriod),
                bandwidth=a.bandwidth,
            )
            for a in orderedAudios
        ],
        shouldDropEmpty=isLive,
    )

    subtitleTracks: list[SubtitleTrack] = []
    for language, name, repId, role, periodId, _ in rawSubtitles:
        if repId:
            base = eqSelector("id", repId)
        elif language:
            base = eqSelector("lang", language)
        elif role:
            base = eqSelector("role", role)
        else:
            base = ""
        subtitleTracks.append(
            SubtitleTrack(
                language=language,
                name=name,
                selector=withPeriod(base, periodId, isMultiSubPeriod),
            )
        )

    return Manifest(
        isLive=isLive,
        duration=duration,
        videos=videoTracks,
        audios=audioTracks,
        subtitles=tuple(subtitleTracks),
        drm=DrmInfo(systems=tuple(drmSystems), kids=tuple(drmKids)),
    )


def parseSmooth(body: str) -> Manifest:
    root = parseXmlRoot(body, "smoothstreamingmedia")
    isLive = root.attrib.get("IsLive", "").strip().lower() == "true"
    if isLive:
        duration = 0
    else:
        rawDuration = parseInt(root.attrib.get("Duration"))
        timeScale = parseInt(root.attrib.get("TimeScale"), 10_000_000)
        if timeScale <= 0:
            timeScale = 10_000_000
        duration = round(rawDuration / timeScale) if rawDuration > 0 else 0

    drmSystems: list[str] = []
    hasProtection = False
    for elem in root.iter():
        tag = localName(elem.tag)
        if tag in ("protection", "protectionheader"):
            hasProtection = True
        if tag == "protectionheader":
            for attrKey, attrVal in elem.attrib.items():
                if localName(attrKey) == "systemid":
                    addUnique(drmSystems, drmSystemFromUri(attrVal))
    if not drmSystems and hasProtection:
        drmSystems.append("DRM")

    videos: list[VideoCandidate] = []
    audios: list[AudioCandidate] = []
    subtitles: list[SubtitleTrack] = []
    seenSubKeys: set[str] = set()

    for stream in root:
        if localName(stream.tag) != "streamindex":
            continue
        streamType = stream.attrib.get("Type", "").strip().lower()
        language = stream.attrib.get("Language", "").strip()
        name = stream.attrib.get("Name", "").strip()
        subtype = stream.attrib.get("Subtype", "").strip()

        if streamType == "video":
            for ql in stream:
                if localName(ql.tag) != "qualitylevel":
                    continue
                maxWidth = parseInt(ql.attrib.get("MaxWidth"))
                maxHeight = parseInt(ql.attrib.get("MaxHeight"))
                width = maxWidth or parseInt(ql.attrib.get("Width"))
                height = maxHeight or parseInt(ql.attrib.get("Height"))
                if width <= 0 or height <= 0:
                    continue
                fourCC = ql.attrib.get("FourCC", "").strip()
                videos.append(
                    VideoCandidate(
                        width=width,
                        height=height,
                        bandwidth=parseInt(ql.attrib.get("Bitrate")),
                        codecs=fourCC,
                        selectorCodecs=fourCC,
                        displayRange=inferVideoRange(fourCC),
                        repId=name,
                        hasSelectorRes=maxWidth > 0 and maxHeight > 0,
                    )
                )
        elif streamType == "audio":
            for ql in stream:
                if localName(ql.tag) != "qualitylevel":
                    continue
                fourCC = ql.attrib.get("FourCC", "").strip() or SMOOTH_AUDIO_TAGS.get(
                    ql.attrib.get("AudioTag", "").strip(), ""
                )
                audios.append(
                    AudioCandidate(
                        groupId=name,
                        language=language,
                        selectorLanguage=language if len(language) == 3 else "",
                        codecs=fourCC,
                        channels=ql.attrib.get("Channels", "").strip(),
                        bandwidth=parseInt(ql.attrib.get("Bitrate")),
                    )
                )
        elif streamType == "text":
            subName = name or language or subtype
            key = language or subName
            if not key or key in seenSubKeys:
                continue
            seenSubKeys.add(key)
            if name:
                selector = eqSelector("id", name)
            elif len(language) == 3:
                selector = eqSelector("lang", language)
            else:
                selector = ""
            subtitles.append(SubtitleTrack(language=language, name=subName, selector=selector))

    orderedAudios = sorted(audios, key=lambda a: (*channelSortKey(a.channels), a.bandwidth), reverse=True)
    audioTracks = toUniqueTracks(
        [
            MediaTrack(
                selector=pickAudioSelector(a, orderedAudios, SMOOTH_AUDIO_FIELDS, allowBandwidth=not isLive),
                label=formatAudioLabel(a),
                bandwidth=a.bandwidth,
            )
            for a in orderedAudios
        ],
        shouldDropEmpty=isLive,
    )

    return Manifest(
        isLive=isLive,
        duration=duration,
        videos=buildResVideoTracks(videos, (("id", "repId"),), isLive=isLive),
        audios=audioTracks,
        subtitles=tuple(subtitles),
        drm=DrmInfo(systems=tuple(drmSystems)),
    )
