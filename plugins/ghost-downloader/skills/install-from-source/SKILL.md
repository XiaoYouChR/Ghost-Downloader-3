---
name: install-from-source
description: Install and run Ghost Downloader from source with uv (desktop app, ghd CLI, browser extension). Use when cloning the repo, setting up a dev environment, or starting the app without a release build.
---

# Install Ghost Downloader from source

Canonical docs: [Environment Setup](https://gd.xychr.com/docs/dev/setup/), [CONTRIBUTING.md](../../../../CONTRIBUTING.md), [README.md](../../../../README.md). Prefer those over guessing.

## Prerequisites

- Python **3.13** (see `.python-version` and `requires-python` in `pyproject.toml`)
- [uv](https://docs.astral.sh/uv/)
- A graphical session for the desktop UI (PySide6)
- Node.js ≥ 18 only when changing the browser extension

## Desktop

```sh
git clone https://github.com/XiaoYouChR/Ghost-Downloader-3.git
cd Ghost-Downloader-3
uv sync
uv run python Ghost-Downloader-3.py
```

- Add `--silence` for silent startup (no splash screen).
- CLI from source (no PATH install required):

```sh
uv run Ghost-Downloader-3.py ghd --help
```

Installed `ghd` on PATH comes from **Settings → Command Line Tool** in a running app; from source, prefer the `uv run` form above.

## Browser extension

```sh
cd browser_extension/app
npm install
npm run build
```

Load unpacked:

- Chromium: `chrome://extensions` → Developer mode → Load unpacked → `browser_extension/chromium/`
- Firefox: load `browser_extension/firefox/`

## Troubleshooting

| Symptom | Check |
| --- | --- |
| UI won't start | PySide6 installed (`uv sync`), display/graphics available, app logs |
| FeaturePack missing | `features/<pack>/` complete with `manifest.toml`; startup logs |
| Extension can't reach desktop | Desktop extension switch on; port free (Browser Service) |

Do not change Crowdin translation files in PRs; see [CONTRIBUTING.md](../../../../CONTRIBUTING.md) and the Translation section of the README.
