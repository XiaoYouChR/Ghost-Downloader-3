from __future__ import annotations

import pytest

from m3u8_pack.task import decodeText, parseDiagnostic, parseError


@pytest.mark.parametrize("output, expected", [
    (
        "22:17:47.595 INFO : N_m3u8DL-RE (Beta version) 20260628\n"
        "22:17:48.730 WARN : Response status code does not indicate success: 403 (Forbidden). (1/10)\n"
        "22:17:51.306 WARN : Response status code does not indicate success: 403 (Forbidden). (2/10)\n",
        "Response status code does not indicate success: 403 (Forbidden). (2/10)",
    ),
    (
        "22:17:48.730 WARN : some warning\n22:18:00.000 ERROR: ffmpeg not found\n",
        "ffmpeg not found",
    ),
    (
        "22:18:14.893 WARN : 403 (Forbidden). (10/10)\n"
        "Unhandled exception: System.Exception: Failed\n"
        " ---> System.Net.Http.HttpRequestException: 403\n",
        "403 (Forbidden). (10/10)",
    ),
    (
        "22:18:14.893 WARN : 403 (Forbidden). (10/10)"
        "Unhandled exception: System.Exception: Failed\n",
        "403 (Forbidden). (10/10)",
    ),
    (
        "21:47:26.100 WARN : Muxing to output.MUX.mp4"
        "21:47:26.121 WARN : Rename to output.mp4"
        "21:47:26.125 INFO : Done",
        "Rename to output.mp4",
    ),
    (
        "14:07:52.536 WARN : 检测到Master列表，开始解析全部流信息\n"
        "14:07:52.537 INFO : Vid 1920x1080 | 905 Kbps | avc1.4d4028,mp4a.40.2"
        "Unhandled exception: System.Exception: 没有找到需要下载的流\n",
        "没有找到需要下载的流",
    ),
])
def test_parse_diagnostic_extracts_root_line(output, expected):
    assert parseDiagnostic(output) == expected


@pytest.mark.parametrize("output, code, expectedMsg, expectedDetail", [
    (
        "22:18:14.893 WARN : Response status code does not indicate success: 403 (Forbidden). (10/10)\n",
        1, "服务器拒绝了请求", "403 (Forbidden). (10/10)",
    ),
    (
        "22:18:14.893 WARN : Response status code does not indicate success: 404 (Not Found). (3/10)\n",
        1, "资源不存在", None,
    ),
    (
        "22:18:14.893 WARN : Response status code does not indicate success: 500 (Internal Server Error). (1/10)\n",
        1, "服务器返回了错误", None,
    ),
    (
        "22:18:00.000 WARN : Response status code does not indicate success: 502 (No such host is known). (10/10)\n",
        1, "无法解析域名", None,
    ),
    (
        "22:18:00.000 WARN : Response status code does not indicate success: 502 (Connection refused). (10/10)\n",
        1, "连接被拒绝", None,
    ),
    (
        "22:18:00.000 WARN : Response status code does not indicate success: 502 (Proxy connection failed). (10/10)\n",
        1, "代理连接失败", None,
    ),
    (
        "22:18:00.000 WARN : The request was canceled due to the configured HttpClient.Timeout (1/10)\n",
        1, "连接超时", None,
    ),
    (
        "22:18:00.000 WARN : Response status code does not indicate success: 502 (Upstream timeout). (10/10)\n",
        1, "连接超时", None,
    ),
    (
        "22:18:00.000 WARN : Response status code does not indicate success: 502 (The SSL connection could not be established). (10/10)\n",
        1, "SSL 连接失败", None,
    ),
    (
        "17:07:01.419 INFO : N_m3u8DL-RE\n"
        "Unhandled exception: System.NotSupportedException: garbled text\n"
        "   at N_m3u8DL_RE.Parser.StreamExtractor.LoadSourceFromText(String)\n",
        1, "不是有效的播放列表", "garbled text",
    ),
    (
        "Unhandled exception: System.IO.FileNotFoundException: ffmpeg not found\n",
        1, "缺少依赖程序", None,
    ),
    (
        "22:18:00.000 ERROR: some unknown error\n",
        1, "进程异常退出", "some unknown error",
    ),
    # N_m3u8DL-RE 0.6.0-beta 混流失败仍以 0 退出，留下的纯视频轨不能当成品
    (
        "20:18:50.053 WARN : Error opening output files: Encoder not found"
        "20:18:50.056 ERROR: Mux failed"
        "20:18:50.056 ERROR: Failed",
        0, "合并音视频失败", "Error opening output files: Encoder not found",
    ),
    (
        "20:18:49.000 WARN : Segment count mismatch\n20:18:50.056 ERROR: Failed\n",
        0, "下载失败", "Segment count mismatch",
    ),
    (
        "20:18:50.056 ERROR : Failed\n",
        0, "下载失败", "N_m3u8DL-RE",
    ),
])
def test_parse_classifies_process_output(output, code, expectedMsg, expectedDetail):
    error = parseError(output, code)
    assert error is not None
    assert expectedMsg in error.message
    if expectedDetail is not None:
        assert expectedDetail in error.params["detail"]


def test_parse_flags_missing_drm_key_only():
    assert parseError("19:18:15.731 WARN : Rename to v.mp419:18:15.736 INFO : Done", 0) is None

    for header, marker in (
        ("Selected streams:", "*CENC"),
        ("已選擇的流:", "*CENC"),
        ("Selected streams:", "*SAMPLE_AES"),
        ("Selected streams:", "*SAMPLE_AES_CTR"),
    ):
        output = (
            f"12:00:00.100 INFO : {header}\n"
            f"12:00:00.101 INFO : Vid {marker} 1920x1080 | 6000 Kbps | avc1.640028\n"
            "12:00:05.000 INFO : Done\n"
        )
        error = parseError(output, 0, hasDecryptionKey=False)
        assert error is not None and "流受加密保护" in error.message
        assert parseError(output, 0, hasDecryptionKey=True) is None

    unselected = (
        "12:00:00.050 INFO : Vid *CENC 1920x1080 | 6000 Kbps | avc1.640028\n"
        "12:00:00.100 INFO : Selected streams:\n"
        "12:00:00.101 INFO : Aud 192 Kbps | en | mp4a.40.2\n"
        "12:00:05.000 INFO : Done\n"
    )
    assert parseError(unselected, 0, hasDecryptionKey=False) is None


def test_decode_text_preserves_utf8_and_gbk():
    utf8Text = "22:00:00.000 INFO : 二进制合并中... ━━━ X 上的测试"
    assert decodeText(utf8Text.encode("utf-8"), fallbackEncoding="gbk") == utf8Text
    gbkText = "21:47:26.120 WARN : Rename to (1) 中文测试.mp4"
    assert decodeText(gbkText.encode("gbk"), fallbackEncoding="gbk") == gbkText
    assert "hello" in decodeText(b"\xff\xfehello", fallbackEncoding="utf-8")
