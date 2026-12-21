from __future__ import annotations

from pathlib import Path

import pytest
from aiohttp import web

from app.models.pack import PackServices
from app.models.task import ResourceTaskOptions, TaskOptions
from ffmpeg_pack.pack import FFmpegPack
from http_pack.pack import HttpPack
from http_pack.task import HttpTask
from m3u8_pack.config import m3u8Config
from m3u8_pack.manifest import DrmInfo
from m3u8_pack.pack import M3U8Pack
from m3u8_pack.task import M3U8Task, subtitleChoices
from tests.helpers import buildRangeHandler

VIMEO_SAMPLE = Path(__file__).parents[1] / "samples" / "vimeo_playlist.json"
X_MASTER_SAMPLE = Path(__file__).parents[1] / "samples" / "x_master.m3u8"
PLAYLIST = b"#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg0.ts\n#EXT-X-ENDLIST\n"


@pytest.fixture
def features(engine):
    services = PackServices(coroutineRunner=engine.coroutineRunner, speedMeter=engine.speedMeter)
    for pack in (HttpPack(services), FFmpegPack(services), M3U8Pack(services)):
        engine.featureService.register(pack)
    return engine.featureService


def buildTypedHandler(content: bytes, contentType: str):
    rangeHandler = buildRangeHandler(content)

    async def handler(request: web.Request) -> web.Response:
        response = await rangeHandler(request)
        response.content_type = contentType
        return response
    return handler


async def test_parse_playlist_without_suffix_adds_stream(features, startServer):
    url = await startServer(buildTypedHandler(PLAYLIST, "application/vnd.apple.mpegurl"))

    task = await features.parse(TaskOptions(url=f"{url}?id=1"))

    assert isinstance(task, M3U8Task)
    assert not task.isLive


async def test_parse_broken_playlist_without_suffix_adds_plain_file(features, startServer):
    url = await startServer(buildTypedHandler(b"<html>expired</html>", "application/vnd.apple.mpegurl"))

    task = await features.parse(TaskOptions(url=url))

    assert isinstance(task, HttpTask)


def buildDisguisedHandler(content: bytes):
    typedHandler = buildTypedHandler(content, "application/x-mpegurl")

    async def handler(request: web.Request) -> web.Response:
        response = await typedHandler(request)
        response.headers["Content-Disposition"] = "attachment; filename=my.9stream.us"
        return response
    return handler


async def test_parse_playlist_with_disguised_filename_adds_stream(features, startServer):
    url = await startServer(buildDisguisedHandler(PLAYLIST))

    task = await features.parse(TaskOptions(url=url))

    assert isinstance(task, M3U8Task)


async def test_parse_resource_playlist_takes_resource_name(features, startServer):
    url = await startServer(buildDisguisedHandler(PLAYLIST))

    task = await features.parse(ResourceTaskOptions(url=url, name="Nocturne.m3u8"))

    assert task.name == f"Nocturne.{m3u8Config.outputFormat.value}"


async def test_parse_vimeo_playlist_adds_stream(features, startServer):
    requests: list[str] = []
    inner = buildTypedHandler(VIMEO_SAMPLE.read_bytes(), "application/json")

    async def handler(request: web.Request) -> web.Response:
        requests.append(request.path)
        return await inner(request)

    url = await startServer(handler)
    playlistUrl = url.removesuffix("/file") + "/exp=1~acl=x/clip/psid=1/v2/playlist/av/primary/prot/x/playlist.json"

    task = await features.parse(TaskOptions(url=playlistUrl))

    assert isinstance(task, M3U8Task)
    assert not task.isLive
    assert task.duration == 26
    assert len(requests) == 1
    assert [stream.selector for stream in task.streams] == [
        'res="^3840x2160$"',
        'res="^2560x1440$"',
        'res="^1920x1080$"',
        'res="^1280x720$"',
        'res="^960x540$"',
        'res="^640x360$"',
        'res="^426x240$"',
    ]
    assert [stream.label.split(" · ", 1)[0] for stream in task.streams] == [
        "3840×2160",
        "2560×1440",
        "1920×1080",
        "1280×720",
        "960×540",
        "640×360",
        "426×240",
    ]


async def startXMaster(startServer) -> str:
    master = buildTypedHandler(X_MASTER_SAMPLE.read_bytes(), "application/vnd.apple.mpegurl")
    variant = buildTypedHandler(PLAYLIST, "application/vnd.apple.mpegurl")

    async def handle(request: web.Request) -> web.Response:
        return await (master if request.path == "/master.m3u8" else variant)(request)

    return (await startServer(handle)).removesuffix("/file") + "/master.m3u8"


def namesIn(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir())


async def test_parse_master_offers_subtitles_unselected(features, startServer):
    task = await features.parse(TaskOptions(url=await startXMaster(startServer)))

    assert subtitleChoices(task) == [("zh", "zh (auto-generated)")]
    assert task.subtitleLanguages == []


async def test_add_with_subtitle_holds_side_file(engine, features, startServer, downloadFolder):
    task = await features.parse(TaskOptions(url=await startXMaster(startServer)))
    task.setOptions({"subtitleLanguages": ["zh"]})

    engine.taskService.add(task, autoStart=False)

    assert namesIn(downloadFolder) == ["master.mp4", "master.zh.srt"]


async def test_parse_hls_master_fetches_variant_for_duration_and_drm(features, startServer):
    masterBody = (
        b"#EXTM3U\n"
        b'#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="avc1.640028"\n'
        b"variants/1080.m3u8\n"
    )
    variantBody = (
        b"#EXTM3U\n"
        b"#EXT-X-TARGETDURATION:15\n"
        b'#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,'
        b'KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed",'
        b'KEYID=0x11223344-5566-7788-9900-AABBCCDDEEFF,URI="data:text/plain;base64,AAA="\n'
        b"#EXTINF:10.0,\nseg0.m4s\n"
        b"#EXTINF:15.0,\nseg1.m4s\n"
        b"#EXT-X-ENDLIST\n"
    )
    master = buildTypedHandler(masterBody, "application/vnd.apple.mpegurl")
    variant = buildTypedHandler(variantBody, "application/vnd.apple.mpegurl")
    requestedPaths: list[str] = []

    async def handle(request: web.Request) -> web.Response:
        requestedPaths.append(request.path)
        if request.path == "/master.m3u8":
            return await master(request)
        if request.path == "/variants/1080.m3u8":
            return await variant(request)
        return web.Response(status=404)

    url = (await startServer(handle)).removesuffix("/file") + "/master.m3u8"
    task = await features.parse(TaskOptions(url=url))

    assert isinstance(task, M3U8Task)
    assert not task.isLive
    assert task.duration == 25
    assert task.drm == DrmInfo(
        systems=("Widevine",),
        kids=("11223344556677889900aabbccddeeff",),
    )
    assert "/variants/1080.m3u8" in requestedPaths


async def test_parse_hls_master_live_variant_reports_live_ts_and_no_drm(features, startServer):
    master = buildTypedHandler(
        b'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4d401f"\nlive.m3u8\n',
        "application/vnd.apple.mpegurl",
    )
    variant = buildTypedHandler(
        b'#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example/key.bin"\n#EXTINF:6.0,\nseg0.ts\n',
        "application/vnd.apple.mpegurl",
    )

    async def handle(request: web.Request) -> web.Response:
        return await (master if request.path == "/master.m3u8" else variant)(request)

    url = (await startServer(handle)).removesuffix("/file") + "/master.m3u8"
    task = await features.parse(TaskOptions(url=url))

    assert isinstance(task, M3U8Task)
    assert task.isLive and task.duration == 0 and task.name == "master.ts" and task.drm == DrmInfo()


DASH_VOD_SAMPLE = b"""<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"
     xmlns:cenc="urn:mpeg:cenc:2013"
     type="static"
     mediaPresentationDuration="PT2M5S">
  <Period id="p0">
    <AdaptationSet contentType="video" mimeType="video/mp4" codecs="avc1.640028">
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"
                         cenc:default_KID="AABBCCDD-EEFF-0011-2233-445566778899"/>
      <Representation id="v1080" width="1920" height="1080" bandwidth="6000000"/>
      <Representation id="v720" width="1280" height="720" bandwidth="3000000"/>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="en" codecs="mp4a.40.2">
      <Label>English</Label>
      <AudioChannelConfiguration value="2"/>
      <Representation id="a_en" bandwidth="192000"/>
    </AdaptationSet>
    <AdaptationSet mimeType="application/mp4" codecs="stpp.ttml.im1t" lang="zh-CN">
      <Label>\xe7\xae\x80\xe4\xbd\x93\xe4\xb8\xad\xe6\x96\x87</Label>
      <Representation id="s_zh" bandwidth="2000"/>
    </AdaptationSet>
  </Period>
</MPD>
"""


async def test_parse_dash_mpd_url_extracts_tracks_subtitles_and_drm(features, startServer):
    handler = buildTypedHandler(DASH_VOD_SAMPLE, "application/dash+xml")
    url = (await startServer(handler)).removesuffix("/file") + "/movie.mpd"

    task = await features.parse(TaskOptions(url=url))

    assert isinstance(task, M3U8Task)
    assert not task.isLive
    assert task.duration == 125
    assert task.name == f"movie.{m3u8Config.outputFormat.value}"
    assert [stream.selector for stream in task.streams] == ['id="^v1080$"', 'id="^v720$"']
    assert [track.selector for track in task.audioTracks] == ['id="^a_en$"']
    assert subtitleChoices(task) == [("zh-CN", "简体中文")]
    assert task.drm == DrmInfo(
        systems=("Widevine",),
        kids=("aabbccddeeff00112233445566778899",),
    )


async def test_parse_dash_mime_lowercase_mpd_and_rejects_local_path_body(features, startServer, tmp_path: Path):
    lowercaseMpd = (
        b'<mpd type="static" mediaPresentationDuration="PT60S">'
        b'<Period><AdaptationSet contentType="video" mimeType="video/mp4">'
        b'<Representation id="v720" width="1280" height="720" bandwidth="2000000" codecs="avc1.4d401f"/>'
        b"</AdaptationSet></Period></mpd>"
    )
    url = await startServer(buildTypedHandler(lowercaseMpd, "application/dash+xml"))

    task = await features.parse(TaskOptions(url=url))

    assert isinstance(task, M3U8Task)
    assert not task.isLive
    assert task.duration == 60
    assert [stream.selector for stream in task.streams] == ['id="^v720$"']

    # Body containing a local file path must never be opened as a manifest (no SSRF / local file read).
    secretManifest = tmp_path / "secret.mpd"
    secretManifest.write_bytes(DASH_VOD_SAMPLE)
    pathUrl = await startServer(buildTypedHandler(str(secretManifest).encode("utf-8"), "application/dash+xml"))

    fallbackTask = await features.parse(TaskOptions(url=pathUrl))

    assert isinstance(fallbackTask, HttpTask)


SMOOTH_VOD_SAMPLE = b"""<?xml version="1.0" encoding="utf-8"?>
<SmoothStreamingMedia MajorVersion="2" MinorVersion="2" Duration="3600000000" TimeScale="10000000">
  <Protection>
    <ProtectionHeader SystemID="{9A04F079-9840-4286-AB92-E65BE0885F95}">AAA=</ProtectionHeader>
  </Protection>
  <StreamIndex Type="video" Name="video" Url="https://cdn.example/QualityLevels({bitrate})/Fragments(video={start time})">
    <QualityLevel Bitrate="5000000" FourCC="H264" MaxWidth="1920" MaxHeight="1080"/>
  </StreamIndex>
  <StreamIndex Type="audio" Language="en" Name="English">
    <QualityLevel Bitrate="192000" FourCC="AACL" Channels="2"/>
  </StreamIndex>
  <StreamIndex Type="text" Language="en" Name="English" Subtype="CAPT"/>
</SmoothStreamingMedia>
"""


async def test_parse_smooth_streaming_url_and_mime_strip_ism_suffix(features, startServer):
    handler = buildTypedHandler(SMOOTH_VOD_SAMPLE, "application/vnd.ms-sstr+xml")
    ismUrl = (await startServer(handler)).removesuffix("/file") + "/feature.ism/Manifest"

    task = await features.parse(TaskOptions(url=ismUrl))

    assert isinstance(task, M3U8Task)
    assert not task.isLive
    assert task.duration == 360
    assert task.name == f"feature.{m3u8Config.outputFormat.value}"
    assert [stream.selector for stream in task.streams] == ['res="^1920x1080$"']
    assert [track.selector for track in task.audioTracks] == ['id="^English$"']
    assert subtitleChoices(task) == [("en", "English")]
    assert task.drm == DrmInfo(systems=("PlayReady",), kids=())

    mimeUrl = await startServer(handler)
    mimeTask = await features.parse(TaskOptions(url=mimeUrl))

    assert isinstance(mimeTask, M3U8Task)
    assert mimeTask.duration == 360


async def test_parse_local_ismc_strips_manifest_suffix(features, tmp_path: Path):
    ismcFile = tmp_path / "episode.ismc"
    ismcFile.write_bytes(SMOOTH_VOD_SAMPLE)

    task = await features.parse(TaskOptions(url=ismcFile.as_uri()))

    assert isinstance(task, M3U8Task)
    assert not task.isLive
    assert task.duration == 360
    assert task.name == f"episode.{m3u8Config.outputFormat.value}"
    assert [stream.selector for stream in task.streams] == ['res="^1920x1080$"']


async def test_parse_local_manifest_preserves_hash_percent_and_rejects_xml_ns_only_relative_mpd(
    features, tmp_path: Path
):
    m3u8File = tmp_path / "episode #1 100%25.m3u8"
    m3u8File.write_text(
        "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nHTTPS://cdn.example/seg0.ts\n#EXT-X-ENDLIST\n",
        encoding="utf-8",
    )

    task = await features.parse(TaskOptions(url=m3u8File.as_uri()))
    assert isinstance(task, M3U8Task)
    assert task.name == f"episode #1 100%25.{m3u8Config.outputFormat.value}"
    assert task.duration == 10

    relativeMpd = tmp_path / "relative.mpd"
    relativeMpd.write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"\n'
        '     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"\n'
        '     xsi:schemaLocation="urn:mpeg:dash:schema:mpd:2011 http://standards.iso.org/DASH-MPD.xsd"\n'
        '     type="static" mediaPresentationDuration="PT60S">\n'
        '  <Period><AdaptationSet contentType="video" mimeType="video/mp4">\n'
        '    <SegmentTemplate media="seg-$Number$.m4s" initialization="init.mp4"/>\n'
        '    <Representation id="v1" width="1280" height="720" bandwidth="2000000"/>\n'
        "  </AdaptationSet></Period>\n"
        "</MPD>\n",
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match="相对段路径"):
        await features.parse(TaskOptions(url=relativeMpd.as_uri()))


async def test_parse_vod_applies_default_subtitle_languages_and_key_file(
    features, startServer, tmp_path: Path, monkeypatch
):
    keyFile = tmp_path / "keys.txt"
    keyFile.write_text("11223344556677889900aabbccddeeff:00112233445566778899aabbccddeeff\n", encoding="utf-8")
    monkeypatch.setattr(m3u8Config.subtitleLanguages, "value", "zh, en")
    monkeypatch.setattr(m3u8Config.decryptionKeyFile, "value", str(keyFile))
    monkeypatch.setattr(m3u8Config.defaultAudioSelection, "value", "best")

    task = await features.parse(TaskOptions(url=await startXMaster(startServer)))

    assert isinstance(task, M3U8Task)
    assert task.subtitleLanguages == ["zh"]
    assert task.steps[0].decryptionKeyFile == str(keyFile)
    assert task.steps[0].selectAudio == "best"
    assert task.hasDecryptionKey is True


async def test_parse_text_plain_resource_playlist_retries_same_origin_variant_with_query(
    features, startServer, monkeypatch
):
    monkeypatch.setattr(m3u8Config.shouldAppendUrlParams, "value", False)
    masterBody = (
        b"#EXTM3U\n"
        b'#EXT-X-STREAM-INF:BANDWIDTH=2779814,RESOLUTION=1280x582,CODECS="mp4a.40.2,avc1.64001f"\n'
        b"/plp/abc/high\n"
    )
    variantBody = (
        b"#EXTM3U\n"
        b"#EXT-X-TARGETDURATION:15\n"
        b"#EXTINF:10.0,\n/staticp/seg0.jpg\n"
        b"#EXTINF:15.0,\n/staticp/seg1.jpg\n"
        b"#EXT-X-ENDLIST\n"
    )
    requests: list[tuple[str, str]] = []

    async def handle(request: web.Request) -> web.Response:
        requests.append((request.path, request.query_string))
        if request.path == "/plp/abc":
            return web.Response(body=masterBody, content_type="text/plain")
        if request.path == "/plp/abc/high":
            if request.query.get("token") != "jwt+123":
                return web.Response(status=401, text="Unauthorized")
            return web.Response(body=variantBody, content_type="text/plain")
        return web.Response(status=404)

    base = (await startServer(handle)).removesuffix("/file")
    masterUrl = f"{base}/plp/abc?token=jwt%2B123"
    task = await features.parse(ResourceTaskOptions(url=masterUrl, name="Nocturne.m3u8"))

    assert isinstance(task, M3U8Task)
    assert task.name == f"Nocturne.{m3u8Config.outputFormat.value}"
    assert not task.isLive
    assert task.duration == 25
    assert task.mainStep is not None
    assert task.mainStep.shouldAppendUrlParams is True
    assert "--append-url-params=true" in task.mainStep.buildCommand(masterUrl)
    assert requests == [
        ("/plp/abc", "token=jwt%2B123"),
        ("/plp/abc/high", ""),
        ("/plp/abc/high", "token=jwt%2B123"),
    ]


async def test_parse_master_does_not_leak_query_to_cross_origin_variant(features, startServer):
    variantQueries: list[str] = []

    async def handleVariant(request: web.Request) -> web.Response:
        variantQueries.append(request.query_string)
        return web.Response(status=401, text="Unauthorized")

    variantBase = (await startServer(handleVariant)).removesuffix("/file")
    masterBody = (
        b"#EXTM3U\n"
        b'#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4d401f"\n'
        + f"{variantBase}/variant.m3u8\n".encode("ascii")
    )

    async def handleMaster(request: web.Request) -> web.Response:
        return web.Response(body=masterBody, content_type="application/vnd.apple.mpegurl")

    masterBase = (await startServer(handleMaster)).removesuffix("/file")
    task = await features.parse(TaskOptions(url=f"{masterBase}/master.m3u8?token=secret"))

    assert isinstance(task, M3U8Task)
    assert task.mainStep is not None
    assert task.mainStep.shouldAppendUrlParams is False
    assert variantQueries == [""]
