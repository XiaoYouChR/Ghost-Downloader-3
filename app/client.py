from __future__ import annotations

import re
import sys
from datetime import timedelta
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING

import certifi
from loguru import logger
from wreq import CertStore, Client, Emulation, Http2Options, Proxy
from wreq.dns import DnsOptions
from wreq.emulation import Platform, Profile
from wreq.http2 import PseudoId, PseudoOrder, SettingId, SettingsOrder, StreamDependency, StreamId
from wreq.redirect import Policy

from app.config.cfg import cfg, proxy

if TYPE_CHECKING:
    from collections.abc import Callable
    from wreq import ClientConfig

FETCH_READ_TIMEOUT = 30

FAMILY_BY_PREFIX = {
    "Chrome": "chrome", "Edge": "edge", "Firefox": "firefox", "Opera": "opera",
    "Safari": "safari", "OkHttp": "okhttp",
    "FirefoxAndroid": "firefox-android", "SafariIos": "safari-ios",
    "SafariIPad": "safari-ipad", "SafariIpad": "safari-ipad",
}
PLATFORM_BY_FAMILY = {
    "okhttp": Platform.Android, "firefox-android": Platform.Android,
    "safari-ios": Platform.IOS, "safari-ipad": Platform.IOS,
}


def buildRegistry() -> dict[str, list[tuple[str, tuple[int, ...], Profile]]]:
    families: dict[str, list[tuple[str, tuple[int, ...], Profile]]] = {}
    for name in dir(Emulation):
        m = re.match(r"^([A-Za-z]+?)(\d[\d_]*)$", name)
        if not m or not isinstance(getattr(Emulation, name), Profile):
            continue
        family = FAMILY_BY_PREFIX.get(m.group(1))
        if family is not None:
            version = tuple(int(x) for x in m.group(2).split("_"))
            families.setdefault(family, []).append((name, version, getattr(Emulation, name)))
    for entries in families.values():
        entries.sort(key=lambda e: e[1], reverse=True)
    return families


PROFILES_BY_FAMILY = buildRegistry()
FALLBACK_PROFILE = PROFILES_BY_FAMILY["firefox"][0][2]

# ADR 0041
FIREFOX_H2_OPTIONS = {
    family: Http2Options(
        header_table_size=tableSize,
        enable_push=False,
        initial_window_size=6 * 1024 * 1024,
        max_frame_size=16384,
        initial_connection_window_size=12517377 + 65535,
        initial_stream_id=3,
        headers_pseudo_order=PseudoOrder(
            PseudoId.METHOD, PseudoId.PATH, PseudoId.AUTHORITY, PseudoId.SCHEME,
        ),
        headers_stream_dependency=StreamDependency(StreamId.ZERO, 41, False),
        settings_order=SettingsOrder(
            SettingId.HEADER_TABLE_SIZE,
            SettingId.ENABLE_PUSH,
            SettingId.INITIAL_WINDOW_SIZE,
            SettingId.MAX_FRAME_SIZE,
        ),
    )
    for family, tableSize in (("firefox", 65536), ("firefox-android", 4096))
}


def toEmulation(profile: str, sourceUa: str = "") -> tuple[Emulation, Http2Options | None] | None:
    profile = profile or cfg.clientProfile.value
    host = {"win32": Platform.Windows, "darwin": Platform.MacOS}.get(sys.platform, Platform.Linux)

    if profile == "raw":
        return None

    if profile == "auto":
        return matchEmulation(sourceUa, host) or (
            Emulation(profile=FALLBACK_PROFILE, platform=host),
            FIREFOX_H2_OPTIONS["firefox"],
        )

    if profile in PROFILES_BY_FAMILY:
        return (
            Emulation(
                profile=PROFILES_BY_FAMILY[profile][0][2],
                platform=PLATFORM_BY_FAMILY.get(profile, host),
            ),
            FIREFOX_H2_OPTIONS.get(profile),
        )

    for entries in PROFILES_BY_FAMILY.values():
        for name, _ver, pinned in entries:
            if name == profile:
                m = re.match(r"^([A-Za-z]+?)\d", profile)
                fam = FAMILY_BY_PREFIX.get(m.group(1)) if m else None
                return (
                    Emulation(profile=pinned, platform=PLATFORM_BY_FAMILY.get(fam, host)),
                    FIREFOX_H2_OPTIONS.get(fam),
                )

    logger.warning("未知的模拟身份 {}, 退回默认", profile)
    return Emulation(profile=FALLBACK_PROFILE, platform=host), FIREFOX_H2_OPTIONS["firefox"]


def matchIdentityPreset(host: str) -> dict | None:
    for preset in cfg.identityPresets.value:
        if not preset.get("isEnabled", True):
            continue
        for pattern in preset.get("hosts", []):
            if pattern.startswith("*."):
                suffix = pattern[2:]
                if host == suffix or host.endswith("." + suffix):
                    return preset
            elif host == pattern:
                return preset
    return None


@cache
def certStore() -> CertStore:
    # wreq 内置的根证书跟着 wreq 发版才更新，eMudhra 私钥泄露（2026-10）时还信任被吊销的中间证书
    return CertStore.from_pem_stack(Path(certifi.where()).read_bytes())


def buildClient(
    *,
    emulation: tuple[Emulation, Http2Options | None] | None = ...,
    headers: dict | None = None,
    userAgent: str | None = None,
    sourceUserAgent: str = "",
    timeout: int | None = None,
    readTimeout: int | None = None,
    shouldVerifySsl: bool | None = None,
) -> Client:
    if emulation is ...:
        emulation = toEmulation("")
    if shouldVerifySsl is None:
        shouldVerifySsl = cfg.shouldVerifySsl.value
    config: ClientConfig = {
        "tls_verify": certStore() if shouldVerifySsl else False,
        "redirect": Policy.limited(10),
    }
    if cfg.shouldUseSystemDns.value:
        config["dns_options"] = DnsOptions(system_dns=True)

    url = proxy()
    if url:
        config["proxies"] = [Proxy.all(url)]
    else:
        # wreq 未配置代理时会自动读取环境变量中的代理，"不使用"须显式关闭
        config["no_proxy"] = True

    if emulation is not None:
        emulation, http2Options = emulation
        config["emulation"] = emulation
        if http2Options is not None:
            config["http2_options"] = http2Options

    if headers:
        if not userAgent and (emulation is None or sourceUserAgent):
            config["headers"] = dict(headers)
        else:
            filtered = {
                k: v for k, v in headers.items()
                if k.lower() != "user-agent" and not k.lower().startswith("sec-ch-ua")
            }
            if userAgent:
                filtered["user-agent"] = userAgent
            config["headers"] = filtered
    elif userAgent:
        config["headers"] = {"user-agent": userAgent}

    if timeout is not None:
        config["timeout"] = timedelta(seconds=timeout)
    if readTimeout is not None:
        config["read_timeout"] = timedelta(seconds=readTimeout)
    return Client(**config)


def profileFamilies() -> list[str]:
    return [f for f in (
        "chrome", "edge", "firefox", "firefox-android", "opera",
        "safari", "safari-ios", "safari-ipad", "okhttp",
    ) if f in PROFILES_BY_FAMILY]


def profileVersions(family: str) -> list[str]:
    return [name for name, _ver, _profile in PROFILES_BY_FAMILY.get(family, [])]


async def fetchFile(
    url: str,
    outputPath: Path,
    onProgress: Callable[[float], None] | None = None,
) -> None:
    client = buildClient(readTimeout=FETCH_READ_TIMEOUT, shouldVerifySsl=True)
    try:
        outputPath.parent.mkdir(parents=True, exist_ok=True)
        response = await client.get(url)
        try:
            response.raise_for_status()
            total = int(response.headers.get("content-length", b"0"))
            received = 0
            with open(outputPath, "wb") as f:
                async for chunk in response.stream():
                    if not chunk:
                        continue
                    f.write(chunk)
                    received += len(chunk)
                    if onProgress and total:
                        onProgress(received / total * 100)
        finally:
            response.close()
    finally:
        client.close()


def matchEmulation(userAgent: str, host: Platform) -> tuple[Emulation, Http2Options | None] | None:
    if not userAgent:
        return None

    for family, pattern in (
        ("edge", r"Edg(?:e|A|iOS)?/(\d+)"),
        ("opera", r"OPR/(\d+)"),
        ("okhttp", r"(?i)okhttp/(\d+)"),
        ("firefox", r"Firefox/(\d+)"),
        ("chrome", r"Chrome/(\d+)"),
        ("safari", r"Version/(\d+).+Safari/"),
    ):
        match = re.search(pattern, userAgent)
        if not match:
            continue

        if family in PLATFORM_BY_FAMILY:
            platform = PLATFORM_BY_FAMILY[family]
        elif "Android" in userAgent:
            platform = Platform.Android
        elif any(t in userAgent for t in ("iPhone", "iPad", "iPod")):
            platform = Platform.IOS
        elif "Windows" in userAgent:
            platform = Platform.Windows
        elif "Mac OS X" in userAgent or "Macintosh" in userAgent:
            platform = Platform.MacOS
        elif "Linux" in userAgent:
            platform = Platform.Linux
        else:
            platform = host

        resolved = family
        if family == "safari" and platform == Platform.IOS:
            if "iPad" in userAgent and "safari-ipad" in PROFILES_BY_FAMILY:
                resolved = "safari-ipad"
            elif "safari-ios" in PROFILES_BY_FAMILY:
                resolved = "safari-ios"
        elif family == "firefox" and platform == Platform.Android and "firefox-android" in PROFILES_BY_FAMILY:
            resolved = "firefox-android"

        entries = PROFILES_BY_FAMILY.get(resolved)
        if not entries:
            return None
        major = int(match.group(1))
        profile = next((p for _n, v, p in entries if v[0] <= major), entries[-1][2])
        return Emulation(profile=profile, platform=platform), FIREFOX_H2_OPTIONS.get(resolved)

    return None


