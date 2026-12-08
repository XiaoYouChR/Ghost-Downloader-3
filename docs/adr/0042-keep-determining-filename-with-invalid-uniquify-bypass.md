---
status: accepted
---

# 保留 `onDeterminingFilename` 并对扩展发起下载用无效路径加 `uniquify` 放行

Chromium 的 `chrome.downloads.onDeterminingFilename` 存在缺陷（crbug 40706258 / 569240938）：放行下载时调用无参 `suggest()` 会经由 `downloads_custom_bindings.js` 发送 `("", "")`，`downloads_internal_api.cc` 将空冲突策略解析为 `kNone`，而 `downloads_api.cc` 的 `DeterminerCallback` 仅在 `filename.empty() && conflict_action == kUniquify` 时才跳过覆盖。结果任何扩展调用 `chrome.downloads.download({ filename })` 设定的 `creator_suggested_filename_` 与 `conflictAction` 都会被清空，退化为默认名或 `blob:` UUID（影响 Powerful Pixiv Downloader 以及本扩展自身 Deep Search 的 `blob:` 下载）。

因此保留顶层静态注册的 `onDeterminingFilename`，但对所有携带 `downloadItem.byExtensionId` 的下载在监听器入口一律放行，并同步调用 `suggest({ filename: "..", conflictAction: "uniquify" })`：`DetermineFilename` 对无效相对路径 `".."` 校验失败后将 `filename` 置空再传入 `DeterminerCallback("", kUniquify)`，跳过覆盖分支，0 延迟保住发起扩展的文件名与冲突策略且不抢占 `determiner_`；普通网页下载（无 `byExtensionId`）放行仍调用无参 `suggest()`。Firefox 的 `onCreated` 分支同步跳过 `byExtensionId`。

## Considered Options

- **全面退回 `chrome.downloads.onCreated`**：彻底不触发 Chromium 缺陷，但会回退 #972（浏览器开启"下载前询问保存位置"时，`onCreated` 无法挂起 `DownloadTargetDeterminer`，取消前会弹出原生保存框），且触发时 `downloadItem.filename` 为空。
- **放行时临时 `removeListener` 再 `addListener`**：虽然没有 `lastError`，但 `OnListenerRemoved` 会遍历所有进行中的下载调用 `DeterminerRemoved`，并发下载时会直接放走正在判定中的普通下载，且违背 MV3 顶层静态注册规范。
- **继续接管其他扩展发起的 HTTP(S) 下载**：`onDeterminingFilename` 拿不到对方扩展设定的 `creator_suggested_filename_`，且 `cancel()` 会向对方广播 `USER_CANCELED` 打断其队列与重试状态机；普通页面 `<a href>` / `window.open` 触发的下载不含 `byExtensionId`，不受放行影响。

## Consequences

- 普通用户与商店版扩展零可感知副作用，不触发 `WarningService` 扩展冲突提示；仅在开发模式加载未解压扩展（或手动开启"收集错误"）时，每次放行扩展发起下载会在 Service Worker 控制台记录一条 `Unchecked runtime.lastError: Invalid filename`。
- 依赖 Chromium `DetermineFilename` 先调用 `DeterminerCallback` 再返回 `kInvalidFilename` 的既有顺序（该顺序在 Chromium 源码中有注释约束以防死锁）；若未来上游修复 `kNone` 判定，当前写法仍保持兼容，届时可改回无参 `suggest()`。
