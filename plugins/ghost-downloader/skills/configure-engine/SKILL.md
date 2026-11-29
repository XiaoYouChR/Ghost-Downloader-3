---
name: configure-engine
description: Configure Ghost Downloader engines, protocols, global and per-domain proxy, and TLS fingerprint (identity presets). Use when downloads are blocked, proxied, or need a browser-like fingerprint.
---

# Configure engines, protocols, and proxy

Canonical docs: [Proxy](https://gd.xychr.com/docs/network/proxy/), [TLS Fingerprint](https://gd.xychr.com/docs/network/tls-fingerprint/), [Network](https://gd.xychr.com/docs/network/), [Architecture](https://gd.xychr.com/docs/dev/overview/).

## Mental model

- **Engine** (`app/services/`, `app/models/`): platform-agnostic services; UI does not own download logic.
- **FeaturePack** (`features/*`): vertical slice (parser, cards, schemes, optional Binary Runtime). Loaded by FeatureService from each pack's `manifest.toml`.
- Protocols (HTTP, BitTorrent, FTP, M3U8, eD2k, GitHub, HuggingFace, yt-dlp sites, …) are packs, not hard-coded in the Engine core.

Code touchpoints: `app/config/cfg.py` (`proxyServer`, identity presets), `app/view/components/setting_cards.py` (`ProxySettingCard`), pack configs under `features/*/config.py`.

## Global proxy

Settings → General Download Settings → Proxy:

| Mode | Meaning |
| --- | --- |
| Off | No proxy; ignore environment proxies for app downloads |
| Auto | Detect system proxy |
| Custom | URL with scheme `socks4` / `socks5` / `socks5h` / `http` / `https`, optional user/password |

Examples:

```text
http://host:port
http://user:password@host:port
socks5://host:port
```

Proxy applies to **download** traffic only. Browser extension ↔ desktop does not use it.

### Protocol support (summary)

| Download type | HTTP | HTTPS | SOCKS4 | SOCKS5 |
| --- | --- | --- | --- | --- |
| HTTP/HTTPS | yes | yes | yes | yes |
| FTP/FTPS | no | no | yes | yes |
| BitTorrent | yes | no | yes | yes |

Packs may restrict schemes further via `proxySchemes`. The settings UI warns when the chosen proxy is incompatible with loaded packs.

## Per-domain proxy and fingerprint

Settings → Identity Presets → Add:

1. Host match (wildcards like `*.example.com`)
2. Optional proxy URL (overrides global for matches)
3. Optional TLS / browser fingerprint

Presets are evaluated in list order; drag to change priority. Matched downloads use the preset instead of the global proxy/fingerprint.

## TLS fingerprint (Emulate Identity)

Settings → General Download Settings → Emulate Identity:

| Option | Effect |
| --- | --- |
| Automatic | Default; extension tasks follow the source browser; manual adds use recent Chrome |
| No emulation | Custom headers only; required if you need a full custom User-Agent |
| Specific browser | Lock Chrome / Edge / Firefox / Safari (version selectable) |

When fingerprint emulation is on, a manually set User-Agent does not apply. For 403s: edit the task fingerprint, or add a domain preset. Slow speeds: try another fingerprint and fewer subworkers.

## Task-level overrides

Edit task options can override proxy and client fingerprint for that task alone. Mid-download URL/header/proxy changes are supported; progress is kept when content still matches.
