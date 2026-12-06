---
status: accepted
---

# 覆盖 `wreq` Firefox 模拟的 HTTP/2 初始流窗口

`wreq` 内置的 Firefox 模拟在 HTTP/2 `SETTINGS` 帧中将 `INITIAL_WINDOW_SIZE` 设为 `131072`（`FirefoxAndroid` 为 `32768`），但默认关闭 `adaptive_window`。真实 Firefox 会在收包时通过 `WINDOW_UPDATE` 动态放大流窗口，而 `wreq` 底层 `h2` 不会放大，导致单条 HTTP/2 流的吞吐被永久锁死在 `窗口 / RTT`（`400 ms` RTT 下约 `300 KB/s`，Android 约 `72 KB/s`）。由于 gitcode 对带 Range 的 Chrome/Edge 返回 `418`、公共镜像站拒绝旧版浏览器 UA，默认回落身份仍需保持为最新 Firefox；我们在 `app/client.py` 中为 `firefox` 与 `firefox-android` 两个家族显式传入 `Http2Options`，保留 Firefox 133+ 其余全部 HTTP/2 帧参数（`HEADER_TABLE_SIZE` 桌面 `65536` / Android `4096`、`ENABLE_PUSH=0`、`MAX_FRAME_SIZE=16384`、连接窗口 `12517377 + 65535`、`initial_stream_id=3`、`PseudoOrder`、`StreamDependency`、`SettingsOrder`），仅将 `initial_window_size` 放大为 `6 MiB`。

## Considered Options

- **开启 `Http2Options(adaptive_window=True)`**：`h2` 在启用自适应窗口时会强制把初始 `SETTINGS[4]` 降为 `65535` 并丢弃首帧连接级 `WINDOW_UPDATE=12517377`，Akamai H2 指纹偏差更大，且前几个 RTT 存在窗口爬坡延迟。
- **将默认回落换为 Safari**：`Safari` 虽为 `2 MiB` 流窗口且能通过 gitcode `206`，但在 Windows/Linux 上会发出 macOS Safari UA，且无法修复用户主动选用 Firefox 或从 Firefox 浏览器扩展捕获任务时的限速问题。
- **对 Firefox 设 `Emulation(..., http2=False)`**：退回 `wreq` 默认 HTTP/2（`2 MiB` 窗口），但会整体丢失 Firefox 的 HTTP/2 伪头顺序与 SETTINGS 指纹。

## Consequences

- `firefox` 与 `firefox-android` 全部版本及默认回落路径的 HTTP/2 吞吐不再受 `128 KiB` / `32 KiB` 静态窗口限制，实测高 RTT 链接速度提升约 8~11 倍；非 Firefox 身份完全不受影响。
- Akamai H2 指纹相对原生 `Firefox133+` 仅 `SETTINGS[4]` 一项不同，极少数将 Firefox JA4 与 `SETTINGS[4]=131072` 强绑定的严格 WAF 可能会识别差异；极旧版 `Firefox109/117/128` 的旧式 `PRIORITY` 帧与 `MAX_CONCURRENT_STREAMS=0` 统一对齐到 `Firefox133+`。
- 待上游 `wreq` 支持保留初始 `SETTINGS` 帧的自适应窗口后，可移除 `FIREFOX_H2_OPTIONS` 覆盖，恢复由 `wreq` 直接管理。
