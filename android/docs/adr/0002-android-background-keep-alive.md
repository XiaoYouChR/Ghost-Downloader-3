# Android 后台保活采用单进程 `specialUse` 前台服务与标准系统引导

Android 上 Browser Service 与 Aria2 RPC Service 通过共用 Engine 的 Port Listener 在本机回环端口监听。
在 AOSP 14/15 中，合规运行的 `FOREGROUND_SERVICE_SPECIAL_USE` 前台服务可免于被 `CachedAppOptimizer` 冻结，
也不受 Android 15 对 `dataSync` 的每日 6 小时上限约束；但国产 ROM（HyperOS、ColorOS、OriginOS 等）的自研墓碑
与 AOSP 电池优化白名单脱钩，纯代码无法在不经用户配置的情况下保证后台进程永不被冻结。

本应用按 Syncthing-Fork 与 Termux 的标准实践处理后台保活：`KeepAliveService` 在进程内维护运行态并保持
`startKeepAlive` 幂等，在 `App` 监听 `keepAlive` 推送与进程回到前台（`ProcessLifecycleOwner.onStart`）时自动补拉；
仅在 `downloading` 或 `seeding` 期间持有 `PARTIAL_WAKE_LOCK`，待命监听时不常持锁（`WIFI_MODE_FULL_LOW_LATENCY` 在后台与熄屏下被系统忽略，不持有 `WifiLock`）。
在本地服务设置页直接复用标准通知权限、电池优化、`ACTION_APPLICATION_DETAILS_SETTINGS` 与 `dontkillmyapp.com` 引导。

## Considered Options

- **拆多进程（轻量 Kotlin 进程监听端口，收到任务再拉起 Python 进程）**：Browser Service 涉及配对、鉴权与任务快照同步，
  拆进程会导致协议双份维护，违背 `View adapts Engine` 原则。
- **硬编码国产 ROM 私有 Activity 跳转表**：跨系统版本极易失效或触发 `SecurityException`，维护成本高。
- **引入 `VpnService` / `AccessibilityService` / 无声音频等强保活或灰色手段**：抢占系统唯一 VPN 槽位、侧载受限或已被高版本 Android 拦截。
- **给 `WebSocketStream` 增加服务端周期性 Ping/Pong**：无法解决自身进程被冻结的问题，本机回环断开时会直接触发内核 RST/EOF，先按 YAGNI 不改。

## Consequences

- AOSP 设备在授予通知权限后可稳定后台接收浏览器任务；国产 ROM 用户需按本地服务页指引在系统设置中放开自启动、省电无限制或锁定最近任务。
- 服务存活状态完全封装在 `KeepAliveService` 内部，不向外暴露额外全局状态；Python 侧 Engine 零改动。
