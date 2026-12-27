---
status: accepted
---

# 桌面端功能包 README 采用纯 Qt Widgets + `mistune` 渲染而非 WebView

桌面端功能包市场需要在应用内渲染第三方仓库的 `README.md`（常见原始 HTML 居中排版、双列截图 `<table>`、远程 SVG 徽章、相对路径图片与 GitHub Alerts）。我们不引入 `QtWebView`、`QWebEngineView` 或原生 WebView 桥接，而是基于现有 `app/view/components/markdown_viewer.py`（`qfluentwidgets.TextBrowser`），新增纯 Python 转换模块 `app/markdown.py`（`mistune` v3 -> Qt HTML4/CSS 规整），配合已有 `wreq` 异步拉取图片、`QSvgRenderer` 渲染 SVG、点击图片/GIF 弹窗用 `QMovie` 播放、`<video>` 转为外链卡片，并在详情页顶部提供 "在浏览器中打开" 按钮兜底复杂页面。

## Considered Options

- **`PySide6.QtWebView`（Qt 6.10）**：Qt 6.10 中仅有 QML 组件（无 `QWebView` 控件），Linux 仍强制依赖完整 `QtWebEngine`，且原生子窗口 `HWND` / `NSView` 会穿透 Fluent 遮罩与弹窗、破坏 Mica/Acrylic、引入 `QtQml`/`QtQuick`（违背 [ADR 0038](./0038-fork-qfluentwidgets-for-memory-and-startup.md)）。
- **`QWebEngineView`（`PySide6-Addons`）**：PySide6 6.10.3 官方 `win_arm64` wheel 不包含 `QtWebEngine`（阻塞已发布的 Windows ARM64 目标），增加 220 到 300 MB 体积与 150 到 300 MB 内存，且官方 wheel 未编译 H.264 编解码器仍无法播放 GitHub MP4 视频。
- **原生 WebView 桥接或 `SanKaGenKeShi/XiMD`**：`pywebview` 仅支持顶层窗口；`fromWinId` + WebKitGTK 在 Linux Wayland 与 AppImage 下不可靠；`XiMD` 为 C++20/ObjC++ + Tiptap 编辑器，不支持 Linux 与 Windows ARM64，且 ProseMirror Schema 会降级 GitHub README 的原始 HTML 排版。
- **仅靠 `QTextDocument.setMarkdown()`**：PySide6 6.10 内置 MD4C 导入器会静默丢弃所有原始 HTML 标签，无法还原真实社区 README 的图文布局。

## Consequences

- 零新增 Qt 或原生 DLL，覆盖全部 6 个桌面发布目标（含 `win_arm64` 与 `linux_arm64`），打包体积增量低于 0.5 MB，并完全遵守 [ADR 0028](./0028-notice-sound-without-qtmultimedia.md) 与 [ADR 0038](./0038-fork-qfluentwidgets-for-memory-and-startup.md)。
- 文本、链接、暗黑/亮色主题与 Fluent Mica/Acrylic 表面原生融合，无 Z-order 穿透或焦点抢占问题；不引入 `Pygments` 等重型高亮库，复杂 JS、Mermaid 或视频内容交由系统浏览器打开。
- `app/markdown.py` 保持纯函数无 GUI 依赖，可直接用 `pytest` 覆盖 HTML 规整、相对路径重写与暗黑 `<picture>` 选择等边界行为。
