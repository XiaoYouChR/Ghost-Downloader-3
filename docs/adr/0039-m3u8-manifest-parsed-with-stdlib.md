---
status: accepted
---

# `m3u8_pack` 使用标准库单遍只读解析流媒体清单

`m3u8_pack` 仅在解析阶段需要提取轻量只读元数据（直播状态、点播时长、视频/音频/字幕轨道与 DRM 提示）以驱动草稿交互与构造命令行，实际下载、解密、录播与混流全部委托给 `N_m3u8DL-RE`。我们移除 `m3u8` 与 `mpegdash` 两个第三方 PyPI 依赖，在 `features/m3u8_pack/manifest.py` 中使用标准库（`re`、`urllib.parse.urljoin` 与函数内懒导入的 `xml.etree.ElementTree`）单遍只读解析 HLS、MPEG-DASH 与 Smooth Streaming 清单，并在模块内部直接对齐 `N_m3u8DL-RE` 的选流、冒号转义与多 `<Period>` 语义。

## Considered Options

- **继续使用 `m3u8` 与 `mpegdash` 第三方库**：二者均为重型读写往返对象模型，顶层导入拖慢冷启动约 115 ms，且存在多处容错与安全隐患（`m3u8` 遇厂商自定义属性抛 `TypeError`、缺 `BANDWIDTH` 抛 `KeyError`；`mpegdash` 基于纯 Python `minidom`，缺少属性继承与 `<Label>` 解析，`AdaptationSet@id` 强转 `int` 易崩溃，且 `'<MPD' in s` 匹配失败时会穿透到 `urlopen()` / `open()`）。此外，第三方依赖随宿主打包，无法通过 `m3u8_pack` 独立发布及时修复解析问题。
- **调用 `N_m3u8DL-RE --skip-download --write-meta-json` 探测**：强依赖二进制运行时在草稿阶段即已安装；实测在 HLS 场景仍会请求子清单与远程 AES-128 Key URI，网络受阻时触发多次超时重试；每次探测都会写盘生成大体积带 BOM 的临时 `meta.json`（1 小时 DASH 清单约 736 KB）；且外部进程绕过应用自身的 `Client`（TLS 指纹模拟与会话一致性）。

## Consequences

- `pyproject.toml`、`uv.lock`、Android Chaquopy 与 Nuitka 打包产物彻底移除 `m3u8` 与 `mpegdash`；`xml.etree.ElementTree` 仅在解析 XML 清单时懒导入（依赖 Python 3.13 内置 Expat >= 2.6 的实体放大防护且默认无 XXE），冷启动期解析相关导入开销降至 0 ms。
- 解析逻辑与 `N_m3u8DL-RE` 选流规则内聚在 `m3u8_pack` 内部，后续随功能包独立更新即可修正协议边界或跟进 `N_m3u8DL-RE` 选择器变化。
- 探测边界止于清单正文（HLS 主清单最多复用同一连接拉取首路变体子清单），不做分片级 `HEAD` 体积估算、初始化段拆盒取 KID 或远程 `ffprobe`；非有效清单正文抛出 `ValueError`，保持 [ADR 0025](./0025-probe-then-dispatch-by-content.md) 的内容分派回落契约。
