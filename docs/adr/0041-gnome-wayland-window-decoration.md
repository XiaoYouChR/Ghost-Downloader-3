# GNOME Wayland 窗口使用客户端圆角和阴影

本文取代 [ADR 0030](0030-linux-window-shadow-via-kwin-protocol.md) 中关于 GNOME 原生 Wayland 保持直角且不画阴影的决策。KWin 原生阴影仍然优先，X11 策略不变。仅在 Qt 使用原生 Wayland、桌面声明为 GNOME，且 KWin 阴影不可用时尝试客户端装饰。

不在主窗口内预留透明边距，而把阴影放在主表面下方的子表面上。子表面本身并不保证阴影排除在窗口几何之外：协议日志确认，窗口显示和调整大小时，Qt 都通过 `xdg_surface.set_window_geometry` 提交不含阴影的正文尺寸，无需调用 `setCustomMargins`。

圆角只由盖在窗口四角的透明控件裁切。它不接收鼠标事件，弧线对齐实际像素边界；窗口输入区域单独按圆角收缩。不使用顶层 `QGraphicsEffect`，否则更新一处下载进度也要重绘无关控件。阴影仍由不接收输入的 Wayland 子表面绘制，不改变窗口几何或布局。最大化、全屏或平铺时关闭装饰，隐藏或更换原生表面时释放阴影。缺少接口或协议时保留原有行为。

在 GNOME Wayland 会话中运行 `python -m scripts.check_wayland_shadow`，验证圆角像素、进度局部重绘、阴影生命周期和窗口几何。用 `QT_SCALE_FACTOR=1.25` 和 `2` 分别验证分数缩放和高分屏；贴边和分屏还需桌面验收。
