from __future__ import annotations

import re
import sys
from urllib.request import getproxies_environment

from loguru import logger

# Windows 的 https=host:port 是 HTTP CONNECT 代理，未指定版本的系统 SOCKS 默认由代理端解析 DNS
PROXY_KEYS = (("http", "http"), ("https", "http"), ("all", "http"), ("socks", "socks5h"))


def parseWindowsProxyServer(raw: str) -> dict[str, str]:
    raw = raw.strip(" ;")
    if not raw:
        return {}
    if "=" not in raw:
        return {"http": raw}
    proxies: dict[str, str] = {}
    for entry in re.split(r"[;\s]+", raw):
        if "=" not in entry:
            continue
        key, address = entry.split("=", 1)
        if key and address:
            proxies[key.lower()] = address
    return proxies


def loadSystemProxies() -> tuple[str, ...]:
    raw = getproxies_environment()
    # getproxies_environment 会把 NO_PROXY 放入 raw["no"]，不能直接判断 bool(raw)
    if not any(raw.get(key, "").strip() for key, _ in PROXY_KEYS):
        raw = {}
        if sys.platform == "darwin":
            try:
                from _scproxy import _get_proxies

                raw = _get_proxies()
                # CPython _scproxy.c 把 SOCKS 代理也硬编码写成 http://host:port
                if socks := raw.get("socks"):
                    raw["socks"] = socks.removeprefix("http://")
            except Exception as e:
                logger.debug("读取 macOS 系统代理失败: {}", e)
        elif sys.platform == "win32":
            try:
                import winreg

                with winreg.OpenKey(
                    winreg.HKEY_CURRENT_USER,
                    r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
                ) as key:
                    if winreg.QueryValueEx(key, "ProxyEnable")[0]:
                        raw = parseWindowsProxyServer(str(winreg.QueryValueEx(key, "ProxyServer")[0]))
            except (OSError, ValueError, TypeError, ImportError) as e:
                logger.debug("读取 Windows 系统代理失败: {}", e)

    seen: dict[str, None] = {}
    for key, defaultScheme in PROXY_KEYS:
        value = raw.get(key, "").strip()
        if not value:
            continue
        if "://" not in value:
            url = f"{defaultScheme}://{value}"
        else:
            scheme, rest = value.split("://", 1)
            scheme = scheme.lower()
            url = f"socks5h://{rest}" if scheme == "socks" else f"{scheme}://{rest}"
        seen[url] = None
    return tuple(seen)
