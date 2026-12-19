from app.headers import parseHeaders


def test_parse_ignores_pseudo_headers_and_request_line():
    text = (
        "GET /file.zip HTTP/1.1\n"
        ":authority: example.com\n"
        "Referer: https://example.com:8443/path\n"
    )
    assert parseHeaders(text) == [("Referer", "https://example.com:8443/path")]


def test_parse_curl_extracts_first_request_and_trailing_lines():
    text = (
        "curl 'https://example.com/a' \\\r\n"
        "  -H $'Authorization: Bearer abc' -b 'sid=1' -A 'MyAgent/1.0' -e 'https://ref.test' "
        "& curl 'https://example.com/b' -H 'X-Ignored: 1'\r\n"
        "curl 'https://example.com/c' ^\r\n"
        "  -H 'X-Ignored-2: 2'\r\n"
        "X-Extra: kept"
    )
    assert parseHeaders(text) == [
        ("Authorization", "Bearer abc"),
        ("cookie", "sid=1"),
        ("user-agent", "MyAgent/1.0"),
        ("referer", "https://ref.test"),
        ("X-Extra", "kept"),
    ]
