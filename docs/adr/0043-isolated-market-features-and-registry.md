---
status: accepted
---

# 第三方功能包物理隔离于独立目录并由独立 MarketService 与静态 Registry 驱动

第三方功能包市场仅存在于桌面端，不接入 Android，且其发现、安装、卸载与更新路径与官方 `UpdateService`、`versions.json` 和 `Seed Features` 完全隔离。第三方功能包存放在独立的 `Market Features Dir`（`Data Folder / market_features/`），由桌面端独有的 `MarketService` 消费中心仓库与自定义 `Registry` 提供的标准化静态 `index.json`，包体仍托管在开发者各自的 Release 并校验 SHA256；启动时 `loadPacks()` 按顺序扫描官方 `Features Dir` 与 `Market Features Dir`（官方包 ID 保留优先权，阻止同名覆盖），安装、更新、卸载与禁用均暂存并在下次重启生效。

## Considered Options

- **与官方包共用 `Features Dir` 并复用 `UpdateService`**：源码运行时 `FEATURES_DIR` 直接指向仓库 `features/`，安装第三方包会污染工作树；把第三方逻辑塞进 `UpdateService` 会破坏官方自动更新的信任边界，并迫使 Android 端额外做条件隔离。
- **客户端直连各开发者仓库的 GitHub Releases API**：易触发匿名 60 次/小时速率限制，无法统一适配各仓库迥异的目录结构与资产命名，也难以对中心目录提供 CNB / GitCode 镜像竞速。
- **运行时热加载/热卸载 Python 功能包**：真实社区功能包会注册全局事件过滤器、`PackConfig`、页面与 `sys.modules` 状态，Python 无法保证热卸载无残留，统一走重启暂存更可靠。

## Consequences

- 官方包升级路径与 Android 端代码零改动；启动时仅复用了同一个无状态的 `installPendingPacks()` 辅助函数分别处理官方目录与 `Market Features Dir`。
- 功能包禁用（`disabledPacks`）作为通用机制同时覆盖官方包与第三方包，配合 `FeatureService` 依赖图联动确认与 `TaskStore` 未知包原始记录保留（防 `flush()` 覆盖损坏历史任务）；卸载仅作用于第三方包。
- 中心仓库通过开发者提交一次 `packs/<id>.toml` PR 登记，由 CI 抓取最新 Release ZIP 内的 `manifest.toml`（单一事实源）聚合生成 `index.json`；任何自定义 `Registry` 实现同一份静态 JSON 契约即可接入。
