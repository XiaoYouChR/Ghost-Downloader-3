from __future__ import annotations

from pathlib import Path

import pytest

from m3u8_pack.manifest import DrmInfo, MediaTrack, SubtitleTrack, parseManifest, updateManifest

X_MASTER_SAMPLE = Path(__file__).parents[1] / "samples" / "x_master.m3u8"


@pytest.mark.parametrize(
    "body",
    [
        "",
        "   \r\n  ",
        "<html><body>expired</body></html>",
        '{"video": []}',
        "<!-- <MPD --><html>not a manifest</html>",
        "<MPD><Period></MPD>",
        "<SmoothStreamingMedia><Broken></SmoothStreamingMedia>",
    ],
)
def test_parse_invalid_body_raises_value_error(body: str):
    with pytest.raises(ValueError, match="不是流媒体清单"):
        parseManifest(body)


def test_parse_hls_vod_with_endlist_sums_duration():
    body = (
        "\ufeff#EXTM3U\r\n"
        "#EXT-X-TARGETDURATION:10\r\n"
        "#EXTINF:9.4,\r\n"
        "seg0.ts\r\n"
        "#EXTINF:10.2,title\r\n"
        "seg1.ts\r\n"
        "#EXT-X-ENDLIST\r\n"
    )
    manifest = parseManifest(body)

    assert not manifest.isLive
    assert manifest.duration == 20
    assert manifest.variantUri == ""
    assert manifest.drm == DrmInfo()


def test_parse_hls_playlist_type_vod_without_endlist_is_vod():
    body = (
        "#EXTM3U\n"
        "#EXT-X-PLAYLIST-TYPE:VOD\n"
        "#EXT-X-TARGETDURATION:6\n"
        "#EXTINF:6.0,\n"
        "seg0.ts\n"
        "#EXTINF:6.0,\n"
        "seg1.ts\n"
    )
    manifest = parseManifest(body)

    assert not manifest.isLive
    assert manifest.duration == 12


def test_parse_hls_live_playlist_clears_duration():
    body = (
        "#EXTM3U\n"
        "#EXT-X-PLAYLIST-TYPE:EVENT\n"
        "#EXT-X-TARGETDURATION:4\n"
        "#EXTINF:4.0,\n"
        "seg0.ts\n"
        "#EXTINF:4.0,\n"
        "seg1.ts\n"
    )
    manifest = parseManifest(body)

    assert manifest.isLive
    assert manifest.duration == 0


def test_parse_hls_x_master_sample_extracts_tracks_and_variant_uri():
    body = X_MASTER_SAMPLE.read_text(encoding="utf-8")
    manifest = parseManifest(body, uri="https://video.twimg.com/ext_tw_video/master.m3u8")

    assert not manifest.isLive
    assert manifest.duration == 0
    assert manifest.variantUri == (
        "https://video.twimg.com/amplify_video/2118627547957325824/pl/avc1/320x568/2yaeXHWM6ZK6w9fX.m3u8"
    )
    assert [v.selector for v in manifest.videos] == [
        'res="^720x1280$"',
        'res="^480x852$"',
        'res="^320x568$"',
    ]
    assert [v.bandwidth for v in manifest.videos] == [1987031, 929046, 474273]
    assert manifest.videos[0].label == "720×1280 · H.264 · 2.0 Mbps"
    assert len(manifest.audios) == 3
    assert len({a.selector for a in manifest.audios}) == 3
    assert len({a.label for a in manifest.audios}) == 3
    assert manifest.subtitles == (
        SubtitleTrack(language="zh", name="zh (auto-generated)", selector='lang="^zh$"'),
    )


def test_parse_hls_master_keeps_relative_variant_uri_when_uri_empty():
    body = (
        "#EXTM3U\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720\n"
        "720p/index.m3u8\n"
    )
    manifest = parseManifest(body)

    assert manifest.variantUri == "720p/index.m3u8"


def test_parse_hls_tolerates_vendor_attributes_empty_quotes_and_missing_bandwidth():
    body = (
        "#EXTM3U\n"
        '#EXT-X-CONTENT-STEERING:SERVER-URI="reserved",BILI-CTR-MODE=1\n'
        '#EXT-X-STREAM-INF:RESOLUTION=1920x1080,NAME="",BILI-QN=10000\n'
        "1080.m3u8\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=500000\n"
        "audio_only.m3u8\n"
        "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=0x720\n"
        "broken_res.m3u8\n"
    )
    manifest = parseManifest(body, uri="https://cdn.example/live/master.m3u8")

    assert manifest.variantUri == "https://cdn.example/live/1080.m3u8"
    assert manifest.videos == (
        MediaTrack(selector='res="^1920x1080$"', label="1920×1080", bandwidth=0),
    )


def test_parse_hls_disambiguates_same_resolution_by_codec_range_and_bitrate():
    body = (
        "#EXTM3U\n"
        '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=15000000,BANDWIDTH=18000000,RESOLUTION=3840x2160,'
        'FRAME-RATE=59.940,CODECS="dvh1.05.06,ec-3",VIDEO-RANGE=PQ,AUDIO="aud"\n'
        "4k_dv.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=3840x2160,FRAME-RATE=60.000,'
        'CODECS="hvc1.2.4.L150,mp4a.40.2",VIDEO-RANGE=PQ,AUDIO="aud"\n'
        "4k_hdr.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=10000000,RESOLUTION=3840x2160,FRAME-RATE=60.000,'
        'CODECS="hvc1.2.4.L150,mp4a.40.2",VIDEO-RANGE=HLG,AUDIO="aud"\n'
        "4k_hlg.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=8500000,RESOLUTION=1920x1080,CODECS="avc1.64002a"\n'
        "1080_hi.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.64002a"\n'
        "1080_lo.m3u8\n"
    )
    manifest = parseManifest(body)

    assert [v.selector for v in manifest.videos] == [
        r'res="^3840x2160$":codecs="^dvh1\.05\.06$"',
        r'res="^3840x2160$":codecs="^hvc1\.2\.4\.L150$":range="^PQ$"',
        r'res="^3840x2160$":codecs="^hvc1\.2\.4\.L150$":range="^HLG$"',
        'res="^1920x1080$":bwMin=8500:bwMax=8500',
        'res="^1920x1080$":bwMin=4500:bwMax=4500',
    ]
    assert manifest.videos[0].label == "3840×2160 · 59.94fps · HDR · Dolby Vision · 15.0 Mbps"
    assert manifest.videos[1].label == "3840×2160 · 60fps · HDR · HEVC · 12.0 Mbps"
    assert manifest.videos[2].label == "3840×2160 · 60fps · HLG · HEVC · 10.0 Mbps"
    assert manifest.videos[3].label == "1920×1080 · H.264 · 8.5 Mbps"


def test_parse_hls_infers_hdr_from_av1_vp9_and_dv_codecs():
    body = (
        "#EXTM3U\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=3840x2160,CODECS="av01.0.08M.10"\n'
        "av1.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=7000000,RESOLUTION=2560x1440,CODECS="vp09.02.10.10"\n'
        "vp9.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="dvhe.05.06"\n'
        "dv.m3u8\n"
    )
    manifest = parseManifest(body)

    assert manifest.videos[0].label == "3840×2160 · HDR · AV1 · 9.0 Mbps"
    assert manifest.videos[1].label == "2560×1440 · HDR · VP9 · 7.0 Mbps"
    assert manifest.videos[2].label == "1920×1080 · Dolby Vision · 6.0 Mbps"


def test_parse_hls_audio_sorting_selectors_and_subtitle_filtering():
    body = (
        "#EXTM3U\n"
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="en",NAME="English: Stereo",CHANNELS="2",'
        'DEFAULT=NO,AUTOSELECT=YES,URI="en_2.m3u8"\n'
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="en",NAME="English: Atmos",CHANNELS="6/JOC",'
        'DEFAULT=YES,AUTOSELECT=YES,URI="en_atmos.m3u8"\n'
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="ja",NAME="Japanese",CHANNELS="6",'
        'DEFAULT=NO,AUTOSELECT=NO,URI="ja_51.m3u8"\n'
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",LANGUAGE="fr",NAME="French (missing URI)"\n'
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",LANGUAGE="de",NAME="German",URI=""\n'
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",LANGUAGE="en",NAME="English",URI="en1.m3u8"\n'
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",LANGUAGE="en",NAME="English Dup",URI="en2.m3u8"\n'
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="Director: CC",URI="cc.m3u8"\n'
        "#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\n"
        "720.m3u8\n"
    )
    manifest = parseManifest(body)

    assert [a.label for a in manifest.audios] == [
        "English: Atmos · Atmos",
        "English: Stereo · 2.0",
        "Japanese · 5.1",
    ]
    assert manifest.audios[0].selector == r'lang="^en$":name="^English\:\ Atmos$"'
    assert manifest.audios[1].selector == r'lang="^en$":name="^English\:\ Stereo$"'
    assert manifest.audios[2].selector == 'lang="^ja$"'

    assert manifest.subtitles == (
        SubtitleTrack(language="en", name="English", selector='lang="^en$"'),
        SubtitleTrack(language="", name="Director: CC", selector=r'name="^Director\:\ CC$"'),
    )


def test_parse_hls_excludes_aes128_and_update_merges_drm_and_duration():
    masterBody = (
        "#EXTM3U\n"
        '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="https://cdn.example/key.bin"\n'
        '#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,KEYFORMAT="com.apple.streamingkeydelivery",'
        'URI="skd://asset-1"\n'
        "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\n"
        "1080.m3u8\n"
    )
    mediaBody = (
        "#EXTM3U\n"
        "#EXT-X-TARGETDURATION:10\n"
        '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example/aes.key"\n'
        '#EXT-X-KEY:METHOD=NONE\n'
        '#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,'
        'KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed",'
        'KEYID=0x01234567-89AB-CDEF-0123-456789ABCDEF,URI="data:text/plain;base64,AAA="\n'
        '#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,KEYFORMAT="com.apple.streamingkeydelivery",'
        'KEYID=0x00000000000000000000000000000000,URI="skd://asset-1"\n'
        "#EXTINF:10.0,\n"
        "seg0.m4s\n"
        "#EXTINF:15.4,\n"
        "seg1.m4s\n"
        "#EXT-X-ENDLIST\n"
    )
    master = parseManifest(masterBody, uri="https://cdn.example/master.m3u8")
    assert master.drm == DrmInfo(systems=("FairPlay",), kids=())

    updated = updateManifest(master, mediaBody)
    assert not updated.isLive
    assert updated.duration == 25
    assert updated.videos == master.videos
    assert updated.drm == DrmInfo(
        systems=("FairPlay", "Widevine"),
        kids=("0123456789abcdef0123456789abcdef",),
    )


def test_parse_hls_aes128_only_media_reports_no_drm():
    body = (
        "#EXTM3U\n"
        '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n'
        "#EXTINF:10.0,\n"
        "seg0.ts\n"
        "#EXT-X-ENDLIST\n"
    )
    manifest = parseManifest(body)

    assert manifest.drm == DrmInfo()


def test_update_manifest_marks_live_and_zeroes_duration():
    master = parseManifest(
        "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\n720.m3u8\n"
    )
    liveMedia = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n"

    updated = updateManifest(master, liveMedia)

    assert updated.isLive
    assert updated.duration == 0


def test_parse_dash_inheritance_lowercase_namespaced_and_no_frame_or_range_in_selector():
    body = """<?xml version="1.0" encoding="UTF-8"?>
    <!-- prefixed and non-integer AdaptationSet id -->
    <mpd:MPD xmlns:mpd="urn:mpeg:dash:schema:mpd:2011"
             xmlns:cenc="urn:mpeg:cenc:2013"
             type="static"
             mediaPresentationDuration="PT1H2M3.5S">
      <mpd:Period id="main">
        <mpd:AdaptationSet id="video-main" contentType="video" mimeType="video/mp4" codecs="hvc1.2.4.L150" frameRate="30">
          <mpd:SupplementalProperty schemeIdUri="urn:mpeg:mpegB:cicp:TransferCharacteristics" value="16"/>
          <mpd:ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"
                                 cenc:default_KID="00000000-0000-0000-0000-000000000000"/>
          <mpd:ContentProtection schemeIdUri="urn:uuid:EDEF8BA9-79D6-4ACE-A3C8-27DCD51D21ED"
                                 cenc:default_KID="AABBCCDD-EEFF-0011-2233-445566778899"/>
          <mpd:ContentProtection schemeIdUri="urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95"/>
          <mpd:Representation id="vid:1080" width="1920" height="1080" bandwidth="8500000"/>
          <mpd:Representation id="vid_4k" width="3840" height="2160" bandwidth="16000000" frameRate="60000/1001"/>
        </mpd:AdaptationSet>
        <mpd:AdaptationSet id="aud-en" contentType="audio" mimeType="audio/mp4" lang="en" codecs="ec-3">
          <mpd:Label>English</mpd:Label>
          <mpd:Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>
          <mpd:AudioChannelConfiguration value="6"/>
          <mpd:Representation id="a_en" bandwidth="384000"/>
        </mpd:AdaptationSet>
        <mpd:AdaptationSet id="aud-comm" contentType="audio" mimeType="audio/mp4" lang="en" codecs="opus">
          <mpd:Label>Commentary</mpd:Label>
          <mpd:Role schemeIdUri="urn:mpeg:dash:role:2011" value="commentary"/>
          <mpd:AudioChannelConfiguration value="2"/>
          <mpd:Representation id="a_comm" bandwidth="128000"/>
        </mpd:AdaptationSet>
        <mpd:AdaptationSet id="sub-fmp4" mimeType="application/mp4" codecs="stpp.ttml.im1t" lang="zh-CN">
          <mpd:Label>简体中文</mpd:Label>
          <mpd:Representation id="s_zh" bandwidth="2000"/>
        </mpd:AdaptationSet>
        <mpd:AdaptationSet id="sub-role" mimeType="application/octet-stream" lang="ja">
          <mpd:Role schemeIdUri="urn:mpeg:dash:role:2011" value="forced-subtitle"/>
          <mpd:Representation id="s_ja" bandwidth="1000"/>
        </mpd:AdaptationSet>
        <mpd:AdaptationSet id="sub-wvtt" mimeType="application/mp4" codecs="wvtt">
          <mpd:Label>English: CC</mpd:Label>
          <mpd:Representation id="" bandwidth="1000"/>
        </mpd:AdaptationSet>
      </mpd:Period>
    </mpd:MPD>
    """
    manifest = parseManifest(body)

    assert not manifest.isLive
    assert manifest.duration == 3724
    assert [v.selector for v in manifest.videos] == [
        'id="^vid_4k$"',
        r'id="^vid\:1080$"',
    ]
    assert all("frame=" not in v.selector and "range=" not in v.selector for v in manifest.videos)
    assert manifest.videos[0].label == "3840×2160 · 59.94fps · HDR · HEVC · 16.0 Mbps"
    assert manifest.videos[1].label == "1920×1080 · 30fps · HDR · HEVC · 8.5 Mbps"

    assert [a.selector for a in manifest.audios] == ['id="^a_en$"', 'id="^a_comm$"']
    assert manifest.audios[0].label == "English · E-AC-3 · 5.1 · 384 kbps"
    assert manifest.audios[1].label == "Commentary (en) · Opus · 2.0 · 128 kbps"

    assert manifest.subtitles == (
        SubtitleTrack(language="zh-CN", name="简体中文", selector='id="^s_zh$"'),
        SubtitleTrack(language="ja", name="ja", selector='id="^s_ja$"'),
        SubtitleTrack(language="", name="English: CC", selector=""),
    )
    assert manifest.drm == DrmInfo(
        systems=("Widevine", "PlayReady"),
        kids=("aabbccddeeff00112233445566778899",),
    )


def test_parse_dash_lowercase_live_and_generic_cenc():
    body = """<mpd type="dynamic">
      <Period>
        <AdaptationSet mimeType="video/mp4">
          <ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>
          <Representation width="1280" height="720" bandwidth="2500000" codecs="avc1.64001f"/>
        </AdaptationSet>
      </Period>
    </mpd>"""
    manifest = parseManifest(body)

    assert manifest.isLive
    assert manifest.duration == 0
    assert manifest.videos == (
        MediaTrack(selector='res="^1280x720$"', label="1280×720 · H.264 · 2.5 Mbps", bandwidth=2500000),
    )
    assert manifest.drm == DrmInfo(systems=("DRM",), kids=())


def test_parse_dash_multi_period_merges_same_ids_without_period_suffix():
    body = """<MPD type="static">
      <Period id="p1" duration="PT30S">
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation id="v1080" width="1920" height="1080" bandwidth="5000000" codecs="avc1.640028"/>
        </AdaptationSet>
      </Period>
      <Period id="p2" duration="PT45S">
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation id="v1080" width="1920" height="1080" bandwidth="5000000" codecs="avc1.640028"/>
        </AdaptationSet>
      </Period>
    </MPD>"""
    manifest = parseManifest(body)

    assert manifest.duration == 75
    assert len(manifest.videos) == 1
    assert manifest.videos[0].selector == 'id="^v1080$"'
    assert "Period" not in manifest.videos[0].label


def test_parse_dash_multi_period_separates_distinct_ids_with_period_selector():
    body = """<MPD type="static" mediaPresentationDuration="PT120S">
      <Period id="ad:1">
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation id="v_ad" width="1280" height="720" bandwidth="1500000" codecs="avc1.4d401f"/>
        </AdaptationSet>
      </Period>
      <Period id="main">
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation id="v_main" width="1920" height="1080" bandwidth="6000000" codecs="avc1.640028"/>
        </AdaptationSet>
      </Period>
    </MPD>"""
    manifest = parseManifest(body)

    assert [v.selector for v in manifest.videos] == [
        'id="^v_main$":period="^main$"',
        r'id="^v_ad$":period="^ad\:1$"',
    ]
    assert manifest.videos[0].label == "1920×1080 · H.264 · 6.0 Mbps · Period main"
    assert manifest.videos[1].label == "1280×720 · H.264 · 1.5 Mbps · Period ad:1"


def test_parse_smooth_streaming_vod_tracks_and_protection():
    body = """<?xml version="1.0" encoding="utf-8"?>
    <SmoothStreamingMedia MajorVersion="2" MinorVersion="2" Duration="3600000000" TimeScale="10000000">
      <Protection>
        <ProtectionHeader SystemID="{9A04F079-9840-4286-AB92-E65BE0885F95}">AAA=</ProtectionHeader>
      </Protection>
      <StreamIndex Type="video" Name="video">
        <QualityLevel Bitrate="5000000" FourCC="H264" MaxWidth="1920" MaxHeight="1080"/>
        <QualityLevel Bitrate="3000000" FourCC="H264" MaxWidth="1920" MaxHeight="1080"/>
        <QualityLevel Bitrate="1500000" FourCC="HEVC" Width="1280" Height="720"/>
      </StreamIndex>
      <StreamIndex Type="audio" Language="en" Name="English">
        <QualityLevel Bitrate="192000" FourCC="AACL" Channels="2"/>
        <QualityLevel Bitrate="384000" FourCC="EC-3" Channels="6"/>
      </StreamIndex>
      <StreamIndex Type="text" Language="zh" Name="Chinese" Subtype="CAPT"/>
    </SmoothStreamingMedia>
    """
    manifest = parseManifest(body)

    assert not manifest.isLive
    assert manifest.duration == 360
    assert manifest.drm == DrmInfo(systems=("PlayReady",), kids=())
    assert [v.selector for v in manifest.videos] == [
        'res="^1920x1080$":bwMin=5000:bwMax=5000',
        'res="^1920x1080$":bwMin=3000:bwMax=3000',
        "bwMin=1500:bwMax=1500",
    ]
    assert manifest.videos[0].label == "1920×1080 · H.264 · 5.0 Mbps"
    assert manifest.videos[2].label == "1280×720 · HEVC · 1.5 Mbps"
    assert [a.label for a in manifest.audios] == [
        "en · E-AC-3 · 5.1 · 384 kbps",
        "en · AAC · 2.0 · 192 kbps",
    ]
    assert [a.selector for a in manifest.audios] == [
        'channel="^6$"',
        'channel="^2$"',
    ]
    assert manifest.subtitles == (
        SubtitleTrack(language="zh", name="Chinese", selector='id="^Chinese$"'),
    )


def test_parse_smooth_streaming_live_zeroes_duration():
    body = """<SmoothStreamingMedia MajorVersion="2" MinorVersion="2" Duration="999999999" IsLive="TRUE">
      <StreamIndex Type="video">
        <QualityLevel Bitrate="2500000" FourCC="H264" MaxWidth="1280" MaxHeight="720"/>
      </StreamIndex>
    </SmoothStreamingMedia>"""
    manifest = parseManifest(body)

    assert manifest.isLive
    assert manifest.duration == 0
    assert len(manifest.videos) == 1


def test_parse_hls_non_thousand_bandwidth_uses_inclusive_bw_range():
    body = (
        "#EXTM3U\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=1987031,RESOLUTION=1280x720,CODECS="avc1.64001f"\n'
        "hi.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=929046,RESOLUTION=1280x720,CODECS="avc1.64001f"\n'
        "lo.m3u8\n"
    )
    manifest = parseManifest(body)

    assert [v.selector for v in manifest.videos] == [
        'res="^1280x720$":bwMin=1987:bwMax=1988',
        'res="^1280x720$":bwMin=929:bwMax=930',
    ]


def test_parse_hls_audio_first_codecs_uses_first_token_for_selector_and_video_for_label():
    body = (
        "#EXTM3U\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=3840x2160,CODECS="ec-3,dvh1.05.06",AUDIO="aud"\n'
        "4k_dv.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=3840x2160,CODECS="mp4a.40.2,hvc1.2.4.L150",AUDIO="aud"\n'
        "4k_hevc.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="mp4a.40.2,avc1.640028",AUDIO="aud"\n'
        "1080_h264.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="mp4a.40.2,hvc1.1.6.L120",AUDIO="aud"\n'
        "1080_hevc.m3u8\n"
    )
    manifest = parseManifest(body)

    assert [v.selector for v in manifest.videos] == [
        r'res="^3840x2160$":codecs="^ec\-3$"',
        r'res="^3840x2160$":codecs="^mp4a\.40\.2$"',
        'res="^1920x1080$":bwMin=6000:bwMax=6000',
        'res="^1920x1080$":bwMin=4000:bwMax=4000',
    ]
    assert [v.label for v in manifest.videos] == [
        "3840×2160 · Dolby Vision · 12.0 Mbps",
        "3840×2160 · HEVC · 9.0 Mbps",
        "1920×1080 · H.264 · 6.0 Mbps",
        "1920×1080 · HEVC · 4.0 Mbps",
    ]


def test_parse_smooth_audio_selectors_align_with_mss_extractor():
    namedBody = """<SmoothStreamingMedia Duration="100000000" TimeScale="10000000">
      <StreamIndex Type="audio" Language="en" Name="audio_en">
        <QualityLevel Bitrate="192000" FourCC="AACL" Channels="2"/>
      </StreamIndex>
      <StreamIndex Type="audio" Language="fr" Name="audio_fr">
        <QualityLevel Bitrate="192000" FourCC="AACL" Channels="2"/>
      </StreamIndex>
    </SmoothStreamingMedia>"""
    named = parseManifest(namedBody)
    assert [a.selector for a in named.audios] == ['id="^audio_en$"', 'id="^audio_fr$"']

    iso3Body = """<SmoothStreamingMedia Duration="100000000" TimeScale="10000000">
      <StreamIndex Type="audio" Language="eng">
        <QualityLevel Bitrate="192000" FourCC="AACL" Channels="2"/>
      </StreamIndex>
      <StreamIndex Type="audio" Language="jpn">
        <QualityLevel Bitrate="192000" FourCC="AACL" Channels="2"/>
      </StreamIndex>
    </SmoothStreamingMedia>"""
    iso3 = parseManifest(iso3Body)
    assert [a.selector for a in iso3.audios] == ['lang="^eng$"', 'lang="^jpn$"']

    bcp47Body = """<SmoothStreamingMedia Duration="100000000" TimeScale="10000000">
      <StreamIndex Type="audio" Language="en-US">
        <QualityLevel Bitrate="256500" FourCC="AACL" Channels="2"/>
      </StreamIndex>
      <StreamIndex Type="audio" Language="zh">
        <QualityLevel Bitrate="128500" FourCC="AACL" Channels="2"/>
      </StreamIndex>
    </SmoothStreamingMedia>"""
    bcp47 = parseManifest(bcp47Body)
    assert all("lang=" not in a.selector and "name=" not in a.selector for a in bcp47.audios)
    assert [a.selector for a in bcp47.audios] == ["bwMin=256:bwMax=257", "bwMin=128:bwMax=129"]


def test_parse_smooth_text_selectors_prefer_id_and_three_letter_lang():
    body = """<SmoothStreamingMedia Duration="100000000" TimeScale="10000000">
      <StreamIndex Type="text" Language="en" Name="sub_en" Subtype="CAPT"/>
      <StreamIndex Type="text" Language="jpn" Subtype="CAPT"/>
      <StreamIndex Type="text" Language="fr" Subtype="CAPT"/>
    </SmoothStreamingMedia>"""
    manifest = parseManifest(body)

    assert manifest.subtitles == (
        SubtitleTrack(language="en", name="sub_en", selector='id="^sub_en$"'),
        SubtitleTrack(language="jpn", name="jpn", selector='lang="^jpn$"'),
        SubtitleTrack(language="fr", name="fr", selector=""),
    )


def test_parse_smooth_video_without_max_dimensions_omits_res_selector():
    body = """<SmoothStreamingMedia Duration="100000000" TimeScale="10000000">
      <StreamIndex Type="video" Name="vid_main">
        <QualityLevel Bitrate="4000500" FourCC="H264" Width="1920" Height="1080"/>
        <QualityLevel Bitrate="2000000" FourCC="H264" Width="1280" Height="720"/>
      </StreamIndex>
      <StreamIndex Type="video" Name="vid_alt">
        <QualityLevel Bitrate="2000000" FourCC="HEVC" Width="1280" Height="720"/>
      </StreamIndex>
    </SmoothStreamingMedia>"""
    manifest = parseManifest(body)

    assert all("res=" not in v.selector for v in manifest.videos)
    assert [v.selector for v in manifest.videos] == [
        'id="^vid_main$":bwMin=4000:bwMax=4001',
        'id="^vid_main$":bwMin=2000:bwMax=2000',
        'id="^vid_alt$"',
    ]


def test_parse_dash_multi_period_keeps_reused_rep_ids_with_different_streams():
    body = """<MPD type="static" mediaPresentationDuration="PT120S">
      <Period id="ad">
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation id="1" width="1280" height="720" bandwidth="1500000" codecs="avc1.4d401f"/>
        </AdaptationSet>
        <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="en">
          <AudioChannelConfiguration value="2"/>
          <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2"/>
        </AdaptationSet>
      </Period>
      <Period id="main">
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation id="1" width="1920" height="1080" bandwidth="6000000" codecs="avc1.640028"/>
        </AdaptationSet>
        <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="ja">
          <AudioChannelConfiguration value="6"/>
          <Representation id="a1" bandwidth="384000" codecs="ec-3"/>
        </AdaptationSet>
      </Period>
    </MPD>"""
    manifest = parseManifest(body)

    assert [v.selector for v in manifest.videos] == [
        'id="^1$":period="^main$"',
        'id="^1$":period="^ad$"',
    ]
    assert [a.selector for a in manifest.audios] == [
        'id="^a1$":period="^main$"',
        'id="^a1$":period="^ad$"',
    ]


def test_parse_dash_multi_period_without_period_id_keeps_selectors_unique():
    body = """<MPD type="static" mediaPresentationDuration="PT120S">
      <Period>
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation id="1" width="1280" height="720" bandwidth="1500500" codecs="avc1.4d401f"/>
          <Representation id="2" width="1920" height="1080" bandwidth="4000000" codecs="avc1.640028"/>
        </AdaptationSet>
        <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="en">
          <AudioChannelConfiguration value="2"/>
          <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2"/>
        </AdaptationSet>
      </Period>
      <Period>
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation id="1" width="1920" height="1080" bandwidth="6000000" codecs="avc1.640028"/>
          <Representation id="2" width="1920" height="1080" bandwidth="5000000" codecs="hvc1.1.6.L120"/>
        </AdaptationSet>
        <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="en">
          <AudioChannelConfiguration value="6"/>
          <Representation id="a1" bandwidth="384000" codecs="ec-3"/>
        </AdaptationSet>
      </Period>
    </MPD>"""
    manifest = parseManifest(body)

    assert [v.selector for v in manifest.videos] == [
        'id="^1$":res="^1920x1080$"',
        'id="^2$":bwMin=5000:bwMax=5000',
        'id="^2$":bwMin=4000:bwMax=4000',
        'id="^1$":res="^1280x720$"',
    ]
    assert [a.selector for a in manifest.audios] == [
        'id="^a1$":channel="^6$"',
        'id="^a1$":channel="^2$"',
    ]


def test_parse_dash_ignores_non_av_tracks_and_respects_explicit_mime_over_rep_id():
    body = """<MPD type="static" mediaPresentationDuration="PT60S">
      <Period>
        <AdaptationSet contentType="image" mimeType="image/jpeg">
          <Representation id="video_thumbs" width="320" height="180" bandwidth="50000"/>
        </AdaptationSet>
        <AdaptationSet mimeType="image/png">
          <Representation id="video_poster" width="640" height="360" bandwidth="80000"/>
        </AdaptationSet>
        <AdaptationSet mimeType="audio/mp4">
          <Representation id="video_audio_track" bandwidth="128000" codecs="mp4a.40.2"/>
        </AdaptationSet>
        <AdaptationSet mimeType="application/mp4">
          <Representation id="video_720" width="1280" height="720" bandwidth="2000000" codecs="avc1.64001f"/>
        </AdaptationSet>
        <AdaptationSet mimeType="application/octet-stream">
          <Representation id="audio_fallback" bandwidth="96000" codecs="mp4a.40.2"/>
        </AdaptationSet>
      </Period>
    </MPD>"""
    manifest = parseManifest(body)

    assert [v.selector for v in manifest.videos] == ['id="^video_720$"']
    assert [a.selector for a in manifest.audios] == ['id="^video_audio_track$"', 'id="^audio_fallback$"']


def test_parse_dash_reads_namespaced_supplemental_codecs_for_dv_label():
    body = """<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"
                   xmlns:scte214="urn:scte:dash:scte214-extensions"
                   type="static" mediaPresentationDuration="PT60S">
      <Period>
        <AdaptationSet contentType="video" mimeType="video/mp4" codecs="hvc1.2.4.L150"
                       scte214:supplementalCodecs="dvh1.08.06">
          <Representation id="v_dv" width="3840" height="2160" bandwidth="15000000"/>
        </AdaptationSet>
      </Period>
    </MPD>"""
    manifest = parseManifest(body)

    assert manifest.videos == (
        MediaTrack(selector='id="^v_dv$"', label="3840×2160 · DV · HEVC · 15.0 Mbps", bandwidth=15000000),
    )


def test_parse_dash_label_only_audio_and_subtitle_avoid_name_selector():
    body = """<MPD type="static" mediaPresentationDuration="PT60S">
      <Period>
        <AdaptationSet contentType="audio" mimeType="audio/mp4" codecs="mp4a.40.2">
          <Label>Studio Master</Label>
          <Representation bandwidth="192500"/>
        </AdaptationSet>
        <AdaptationSet contentType="audio" mimeType="audio/mp4" codecs="opus">
          <Label>Commentary</Label>
          <Role value="commentary"/>
          <Representation bandwidth="0"/>
        </AdaptationSet>
        <AdaptationSet contentType="text" mimeType="text/vtt">
          <Label>Closed Captions</Label>
          <Role value="caption"/>
          <Representation bandwidth="1000"/>
        </AdaptationSet>
        <AdaptationSet contentType="text" mimeType="text/vtt">
          <Label>Plain Label</Label>
          <Representation bandwidth="1000"/>
        </AdaptationSet>
      </Period>
    </MPD>"""
    manifest = parseManifest(body)

    assert all("name=" not in a.selector for a in manifest.audios)
    assert [a.selector for a in manifest.audios] == [
        "bwMin=192:bwMax=193",
        'role="^commentary$"',
    ]
    assert manifest.subtitles == (
        SubtitleTrack(language="", name="Closed Captions", selector='role="^caption$"'),
        SubtitleTrack(language="", name="Plain Label", selector=""),
    )


def test_parse_hls_drops_duplicate_streams_without_bitrate_selector():
    body = (
        "#EXTM3U\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=999543,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2"\n'
        "cdn1_1080.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=999543,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2"\n'
        "cdn2_1080.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=465830,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"\n'
        "cdn1_720.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=465830,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"\n'
        "cdn2_720.m3u8\n"
    )
    manifest = parseManifest(body)

    assert [v.selector for v in manifest.videos] == [
        'res="^1920x1080$"',
        'res="^1280x720$"',
    ]


def test_update_manifest_live_drops_bitrate_selectors_and_duplicates():
    masterBody = (
        "#EXTM3U\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=999543,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2"\n'
        "cdn1_1080_hi.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=999543,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2"\n'
        "cdn2_1080_hi.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=835273,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2"\n'
        "cdn1_1080_lo.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=835273,RESOLUTION=1920x1080,CODECS="avc1.4d4028,mp4a.40.2"\n'
        "cdn2_1080_lo.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=465830,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"\n'
        "cdn1_720.m3u8\n"
        '#EXT-X-STREAM-INF:BANDWIDTH=465830,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"\n'
        "cdn2_720.m3u8\n"
    )
    liveMedia = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nseg0.m4s\n"

    master = parseManifest(masterBody, uri="https://api.live.bilibili.com/master/url")
    updated = updateManifest(master, liveMedia)

    assert updated.isLive
    assert [v.selector for v in updated.videos] == [
        'res="^1920x1080$"',
        'res="^1280x720$"',
    ]
    assert [v.bandwidth for v in updated.videos] == [999543, 465830]


def test_parse_dash_live_omits_bitrate_selectors():
    body = """<MPD type="dynamic">
      <Period>
        <AdaptationSet contentType="video" mimeType="video/mp4">
          <Representation width="1920" height="1080" bandwidth="6000000" codecs="avc1.640028"/>
          <Representation width="1920" height="1080" bandwidth="4000000" codecs="avc1.640028"/>
          <Representation width="1280" height="720" bandwidth="2000000" codecs="avc1.4d401f"/>
        </AdaptationSet>
      </Period>
    </MPD>"""
    manifest = parseManifest(body)

    assert manifest.isLive
    assert [v.selector for v in manifest.videos] == [
        'res="^1920x1080$"',
        'res="^1280x720$"',
    ]
