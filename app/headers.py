from __future__ import annotations

from shlex import split as splitShellTokens
from typing import Final

CURL_HEADER_FLAGS: Final[frozenset[str]] = frozenset({"-H", "--header"})
COMMAND_SEPARATORS: Final[frozenset[str]] = frozenset({";", "&", "&&", "|", "||"})
CURL_VALUE_FLAGS: Final[dict[str, str]] = {
    "-b": "cookie", "--cookie": "cookie",
    "-A": "user-agent", "--user-agent": "user-agent",
    "-e": "referer", "--referer": "referer",
}


def toLogicalLines(text: str) -> list[str]:
    merged = text.replace("\r\n", "\n").replace("\\\n", " ").replace("^\n", " ")
    return [line.strip() for line in merged.splitlines() if line.strip()]


def parseHeaderLine(line: str) -> tuple[str, str] | None:
    name, separator, value = line.partition(":")
    name = name.strip()
    # 名称为空是 HTTP/2 伪头，含空白是请求行，原样发出去会破坏请求
    if not separator or not name or any(char.isspace() for char in name):
        return None
    return name, value.strip()


def parseCurl(line: str) -> list[tuple[str, str]]:
    try:
        tokens = splitShellTokens(line.replace("$'", "'"))
    except ValueError:
        return []

    rows: list[tuple[str, str]] = []
    index = 1
    while index < len(tokens) - 1:
        token = tokens[index]
        # Windows 的 "复制全部为 cURL" 把多条命令用 & 连在同一行，到此为止
        if token in COMMAND_SEPARATORS:
            break
        if token in CURL_HEADER_FLAGS:
            row = parseHeaderLine(tokens[index + 1])
            if row:
                rows.append(row)
        elif token in CURL_VALUE_FLAGS:
            rows.append((CURL_VALUE_FLAGS[token], tokens[index + 1].strip()))
        else:
            index += 1
            continue
        index += 2
    return rows


def parseHeaders(text: str) -> list[tuple[str, str]]:
    # 逐行分派而非整段二选一，否则 cURL 后面手加的裸行会被静默吞掉
    rows: list[tuple[str, str]] = []
    hasCurl = False
    for line in toLogicalLines(text):
        if line[:5].lower() == "curl ":
            # 一份标头属于一个请求，"复制全部为 cURL" 含多个请求，只认第一条
            if hasCurl:
                continue
            hasCurl = True
            rows.extend(parseCurl(line))
            continue
        row = parseHeaderLine(line)
        if row:
            rows.append(row)
    return rows
