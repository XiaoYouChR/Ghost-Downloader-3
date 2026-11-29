# Ghost Downloader agent plugin

Skills for coding agents that work on or with [Ghost Downloader](https://gd.xychr.com): install and run from source, add download tasks, configure engines and proxies, build releases, and develop FeaturePacks. Guidance is grounded in [https://gd.xychr.com/docs/](https://gd.xychr.com/docs/) and this repository.

Primary entry: [`.agents/plugins/marketplace.json`](../../.agents/plugins/marketplace.json). Claude Code and Codex manifests are included for those agents.

## Skills

| Skill | Use when |
| --- | --- |
| `install-from-source` | Clone, `uv sync`, run the app or `ghd` from source |
| `add-download-task` | Probe, add, pause, start, wait, or remove tasks |
| `configure-engine` | Proxy, TLS fingerprint, protocol packs, identity presets |
| `build-release` | Local Nuitka build, FeaturePack zips, CI release workflow |
| `develop-features` | Write or change a FeaturePack under `features/` |

## Install

See the Agent skills marketplace section in the repository [README](../../README.md).
