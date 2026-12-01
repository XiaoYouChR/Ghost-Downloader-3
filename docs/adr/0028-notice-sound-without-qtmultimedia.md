# 提示音不用 QtMultimedia

桌面端本地播放提示音（用于 Popup，以及关闭视觉通知时仅播下载完成提示音）不用 `QSoundEffect`：Windows 用标准库的 `winsound.PlaySound`，macOS 用 `AudioToolbox` 的 `AudioServicesPlaySystemSound`，Linux 依次尝试 `pw-play`、`paplay`、`canberra-gtk-play` 并给音频流打上事件 role。这样打包体积不增加，提示音也跟随各平台"系统声音 / 提示音"那一路的音量和静音。

## Considered Options

- **`QSoundEffect`**：跨平台，只有一条代码路径。在 PySide6 6.10 上实测，只播放 WAV 不需要 FFmpeg 后端，但仍要多打包 `libQt6Multimedia` 和绑定，约 2.5 MB；而且 Nuitka 默认插件列表一旦把 `multimedia` 族加进去，FFmpeg（约 19 MB）就会被带进来。
- **`afplay` / `AppKit.NSSound`（macOS）**：均走主媒体音量，不跟随系统"提示音音量"与"播放用户界面声音效果"开关；`afplay` 每次播放还需起子进程。
- **libcanberra / GSound**：Linux 上的正统做法，但 PySide 没有绑定，上游也已停止维护。
- **`aplay`**：直通 ALSA，绕过声音服务器，用户的系统声音设置对它无效。

## Consequences

- Linux 上能否出声取决于用户 PATH 里有没有这几个播放器；都没有时只记 debug 日志，不报错。
- `winsound` 与 `AudioServicesCreateSystemSoundID` 均需文件路径，wav 要先从 qrc 释放到临时目录；macOS 缓存 `SystemSoundID` 并在关闭时释放。
