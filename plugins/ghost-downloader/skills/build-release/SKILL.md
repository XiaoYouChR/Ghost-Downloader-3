---
name: build-release
description: Build and package Ghost Downloader desktop releases, FeaturePack zips, and CI artifacts. Use when producing local Nuitka builds, pack archives, or triggering the release workflow.
---

# Build and package releases

Canonical docs: [Build and Release](https://gd.xychr.com/docs/dev/build/), `scripts/deploy.py`, `scripts/build_pack.py`, `.github/workflows/build.yml`.

## Local desktop build

```sh
uv sync
uv run scripts/deploy.py
```

Artifacts under `dist/`:

- Windows / Linux: `Ghost-Downloader-3.dist/`
- macOS: `.app` bundle

Local builds produce a runnable program only. Installers, DMG, AppImage, deb/archives are produced by CI.

### Common failures

| Issue | Fix |
| --- | --- |
| `ModuleNotFoundError` after compile | Add the module to `EXTRA_INCLUDE_MODULES` in `scripts/deploy.py` |
| FeaturePack missing from artifacts | Ensure `features/<pack>/manifest.toml` exists |
| Unexpected Qt PDF / virtual keyboard bloat | Respect platform DLL excludes already listed in `deploy.py` |

## FeaturePack zip

```sh
uv run python scripts/build_pack.py http_pack
# or several:
uv run python scripts/build_pack.py http_pack ftp_pack
# packs whose version bumped vs versions.json:
uv run python scripts/build_pack.py --bumped
```

Writes `dist/packs/<packId>.zip` and can refresh `versions.json` checksums. Excludes `jack_yao` and non-runtime suffixes (`.svg`, `.qrc`, `.pyc`).

## CI release

Workflow: `.github/workflows/build.yml` (manual `workflow_dispatch`).

Inputs include `build_target` (`windows` / `macos` / `linux` / `android` / `all`), `create_release`, Windows installer packaging, signing, and optional binary patch generation.

| Platform | Typical artifacts |
| --- | --- |
| Windows | `.exe` installer + portable `.zip` (x64 + arm64) |
| macOS | `.dmg` (arm64 + x64) |
| Linux | `.tar.xz` + `.AppImage` (x64 + arm64) |
| Android | `.apk` (arm64; no BT/eD2k) |

Version comes from `app/config/constants.py` (`VERSION`). Linux end-user install script: `scripts/install.sh` (reads `versions.json`).

## Extension

```sh
cd browser_extension/app && npm install && npm run build
```

If the desktop↔extension message format changed, build and test both sides together.

## Translations

Crowdin only (`crowdin.yml`). Do not commit hand-edited translation files in a release PR.
