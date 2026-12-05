from m3u8_pack.task import decodeText, parseDiagnostic, parseError


# -- parseDiagnostic ----------------------------------------------------------


def test_parse_detail_from_last_warning():
    output = (
        "22:17:47.595 INFO : N_m3u8DL-RE (Beta version) 20260628\n"
        "22:17:48.730 WARN : Response status code does not indicate success: 403 (Forbidden). (1/10)\n"
        "22:17:50.235 INFO : Loading URL: http://example.com\n"
        "22:17:51.306 WARN : Response status code does not indicate success: 403 (Forbidden). (2/10)\n"
    )
    assert parseDiagnostic(output) == (
        "Response status code does not indicate success: 403 (Forbidden). (2/10)"
    )


def test_parse_prefers_error_over_warning():
    output = (
        "22:17:48.730 WARN : some warning\n"
        "22:18:00.000 ERROR: ffmpeg not found\n"
    )
    assert parseDiagnostic(output) == "ffmpeg not found"


def test_parse_skips_stack_trace():
    output = (
        "22:18:14.893 WARN : 403 (Forbidden). (10/10)\n"
        "Unhandled exception: System.Exception: Failed\n"
        " ---> System.Net.Http.HttpRequestException: 403\n"
        "   at System.Net.Http.EnsureSuccessStatusCode()\n"
    )
    assert parseDiagnostic(output) == "403 (Forbidden). (10/10)"


def test_parse_warning_glued_to_exception():
    output = (
        "22:18:14.893 WARN : 403 (Forbidden). (10/10)"
        "Unhandled exception: System.Exception: Failed\n"
        " ---> System.Net.Http.HttpRequestException: 403\n"
    )
    result = parseDiagnostic(output)
    assert "403 (Forbidden). (10/10)" in result

# -- parseError ---------------------------------------------------------------


def test_parse_403():
    output = (
        "22:18:14.893 WARN : Response status code does not indicate success: "
        "403 (Forbidden). (10/10)\n"
    )
    error = parseError(output, 1)
    assert "403" in str(error)
    assert "服务器拒绝了请求" in error.message


def test_parse_404():
    output = (
        "22:18:14.893 WARN : Response status code does not indicate success: "
        "404 (Not Found). (3/10)\n"
    )
    error = parseError(output, 1)
    assert "资源不存在" in error.message


def test_parse_other_http_error():
    output = (
        "22:18:14.893 WARN : Response status code does not indicate success: "
        "500 (Internal Server Error). (1/10)\n"
    )
    error = parseError(output, 1)
    assert "服务器返回了错误" in error.message


def test_parse_dns_failure():
    output = "22:18:00.000 WARN : No such host is known. (1/10)\n"
    error = parseError(output, 1)
    assert "无法解析域名" in error.message


def test_parse_connection_refused():
    output = "22:18:00.000 WARN : Connection refused (1/10)\n"
    error = parseError(output, 1)
    assert "连接被拒绝" in error.message


def test_parse_timeout():
    output = (
        "22:18:00.000 WARN : The request was canceled due to the configured "
        "HttpClient.Timeout (1/10)\n"
    )
    error = parseError(output, 1)
    assert "连接超时" in error.message


def test_parse_ssl_failure():
    output = (
        "22:18:00.000 WARN : The SSL connection could not be established (1/10)\n"
    )
    error = parseError(output, 1)
    assert "SSL 连接失败" in error.message


def test_parse_unknown_error_keeps_detail():
    output = "22:18:00.000 ERROR: some unknown error\n"
    error = parseError(output, 1)
    assert "进程异常退出" in error.message
    assert error.params["detail"] == "some unknown error"
    assert error.params["code"] == 1


def test_parse_prefers_403():
    output = (
        "22:18:14.893 WARN : Response status code does not indicate success: "
        "403 (Forbidden). (10/10)\n"
    )
    error = parseError(output, 1)
    assert "服务器拒绝了请求" in error.message
    assert "服务器返回了错误" not in error.message


def test_parse_keeps_detail():
    output = (
        "22:18:14.893 WARN : Response status code does not indicate success: "
        "403 (Forbidden). (10/10)\n"
        "Unhandled exception: System.Exception: Failed\n"
        " ---> System.Net.Http.HttpRequestException: 403\n"
        "   at System.Net.Http.EnsureSuccessStatusCode()\n"
    )
    error = parseError(output, 1)
    assert "403 (Forbidden). (10/10)" in error.params["detail"]


def test_parse_unsupported_stream():
    """Windows 日志回归：NotSupportedException 无 WARN/ERROR 行。"""
    output = (
        "17:07:01.414 INFO : \xd8\xb6, ANSI\xc9\xab\n"
        "17:07:01.419 INFO : N_m3u8DL-RE (Beta version) 20260628\n"
        "17:07:01.419 INFO : URL: https://example.com/index.m3u8\n"
        "Unhandled exception: System.NotSupportedException: garbled text\n"
        "   at N_m3u8DL_RE.Parser.StreamExtractor.LoadSourceFromText(String) + 0x282\n"
        "   at System.CommandLine.Invocation.InvocationPipeline.<InvokeAsync>d__0.MoveNext()\n"
    )
    error = parseError(output, 1)
    assert "不是有效的播放列表" in error.message
    assert error.params["detail"] == "garbled text"


def test_parse_file_not_found():
    output = (
        "17:07:01.414 INFO : N_m3u8DL-RE (Beta version) 20260628\n"
        "Unhandled exception: System.IO.FileNotFoundException: "
        "ffmpeg not found, please download at: https://ffmpeg.org\n"
        "   at N_m3u8DL_RE.Program.<DoWorkAsync>d__3.MoveNext()\n"
    )
    error = parseError(output, 1)
    assert "缺少依赖程序" in error.message


def test_parse_unhandled_exception():
    """无 WARN/ERROR 行时从 Unhandled exception 提取 detail。"""
    output = (
        "17:07:01.414 INFO : N_m3u8DL-RE started\n"
        "Unhandled exception: System.Exception: something went wrong\n"
        "   at SomeNamespace.SomeMethod()\n"
    )
    error = parseError(output, 1)
    assert error.params["detail"] == "something went wrong"


def test_parse_mux_failure_despite_zero_exit():
    """N_m3u8DL-RE 0.6.0-beta 混流失败仍以 0 退出，留下的纯视频轨不能当成品。"""
    output = (
        "20:18:50.025 WARN : v.zh.srt"
        "20:18:50.025 WARN : Muxing to v.MUX.mp4"
        "20:18:50.053 WARN : [sost#0:4 @ 00000202c7921e80] Unknown encoder 'mov_text'"
        "20:18:50.053 WARN : Error opening output files: Encoder not found"
        "20:18:50.056 ERROR: Mux failed"
        "20:18:50.056 ERROR: Failed"
    )
    error = parseError(output, 0)
    assert "合并音视频失败" in error.message
    assert error.params["detail"] == "Error opening output files: Encoder not found"


def test_parse_success_returns_none():
    output = (
        "19:18:15.692 WARN : Muxing to v.MUX.mp4"
        "19:18:15.730 WARN : Cleaning files..."
        "19:18:15.731 WARN : Rename to v.mp4"
        "19:18:15.736 INFO : Done"
    )
    assert parseError(output, 0) is None


def test_parse_generic_failure_despite_zero_exit():
    output = (
        "20:18:49.000 WARN : Segment count mismatch\n"
        "20:18:50.056 ERROR: Failed\n"
    )
    error = parseError(output, 0)
    assert error is not None
    assert "下载失败" in error.message
    assert error.params["detail"] == "Segment count mismatch"

    bareOutput = "20:18:50.056 ERROR : Failed\n"
    bareError = parseError(bareOutput, 0)
    assert bareError is not None
    assert "下载失败" in bareError.message
    assert bareError.params["detail"] == "N_m3u8DL-RE"


def test_parse_selected_cenc_without_key_returns_encryption_error():
    output = (
        "12:00:00.100 INFO : Selected streams:\n"
        "12:00:00.101 INFO : Vid *CENC 1920x1080 | 6000 Kbps | avc1.640028\n"
        "12:00:05.000 INFO : Done\n"
    )
    error = parseError(output, 0, hasDecryptionKey=False)
    assert error is not None
    assert "流受加密保护" in error.message


def test_parse_selected_cenc_with_key_returns_none():
    output = (
        "12:00:00.100 INFO : Selected streams:\n"
        "12:00:00.101 INFO : Vid *CENC 1920x1080 | 6000 Kbps | avc1.640028\n"
        "12:00:05.000 INFO : Done\n"
    )
    assert parseError(output, 0, hasDecryptionKey=True) is None


def test_parse_unselected_cenc_before_selected_streams_returns_none():
    output = (
        "12:00:00.050 INFO : Vid *CENC 1920x1080 | 6000 Kbps | avc1.640028\n"
        "12:00:00.051 INFO : Aud 192 Kbps | en | mp4a.40.2\n"
        "12:00:00.100 INFO : Selected streams:\n"
        "12:00:00.101 INFO : Aud 192 Kbps | en | mp4a.40.2\n"
        "12:00:05.000 INFO : Done\n"
    )
    assert parseError(output, 0, hasDecryptionKey=False) is None


def test_parse_selected_traditional_chinese_and_sample_aes_without_key_returns_encryption_error():
    zhTwOutput = (
        "12:00:00.100 INFO : 已選擇的流:\n"
        "12:00:00.101 INFO : Vid *CENC 1920x1080 | 6000 Kbps | avc1.640028\n"
        "12:00:05.000 INFO : Done\n"
    )
    zhTwError = parseError(zhTwOutput, 0, hasDecryptionKey=False)
    assert zhTwError is not None
    assert "流受加密保护" in zhTwError.message

    for marker in ("*SAMPLE_AES", "*SAMPLE_AES_CTR"):
        output = (
            "12:00:00.100 INFO : Selected streams:\n"
            f"12:00:00.101 INFO : Vid {marker} 1920x1080 | 6000 Kbps | avc1.640028\n"
            "12:00:05.000 INFO : Done\n"
        )
        error = parseError(output, 0, hasDecryptionKey=False)
        assert error is not None
        assert "流受加密保护" in error.message
        assert parseError(output, 0, hasDecryptionKey=True) is None


def test_parse_glued_logs_takes_last_warning():
    output = (
        "21:47:26.100 WARN : Muxing to output.MUX.mp4"
        "21:47:26.120 WARN : Cleaning files..."
        "21:47:26.121 WARN : Rename to output.mp4"
        "21:47:26.125 INFO : Done"
    )
    assert parseDiagnostic(output) == "Rename to output.mp4"


def test_decode_utf8_preserves_text():
    text = "22:00:00.000 INFO : 二进制合并中... ━━━ X 上的测试"
    assert decodeText(text.encode("utf-8"), fallbackEncoding="gbk") == text


def test_decode_gbk_recovers_console_text():
    text = "21:47:26.120 WARN : Rename to (1) X 上的 Alexey Fateev：“https t.co FkpOOsDFNI”.mp4"
    assert decodeText(text.encode("gbk"), fallbackEncoding="gbk") == text


def test_decode_invalid_bytes_keeps_readable_text():
    decoded = decodeText(b"\xff\xfehello", fallbackEncoding="utf-8")
    assert "hello" in decoded


def test_parse_502_proxy_network_reasons():
    for reason, expected in (
        ("No such host is known", "无法解析域名"),
        ("Connection refused", "连接被拒绝"),
        ("Proxy connection failed", "代理连接失败"),
        ("Upstream timeout", "连接超时"),
        ("The SSL connection could not be established", "SSL 连接失败"),
    ):
        output = (
            f"22:18:00.000 WARN : Response status code does not indicate success: "
            f"502 ({reason}). (10/10)\n"
        )
        error = parseError(output, 1)
        assert expected in error.message
