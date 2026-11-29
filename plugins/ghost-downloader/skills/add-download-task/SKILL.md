---
name: add-download-task
description: Add and control Ghost Downloader download tasks with ghd (probe, add, pause, start, wait, remove). Use when downloading URLs, magnets, torrents, or local .torrent/.m3u8 files from the CLI or an agent.
---

# Add download tasks

Canonical docs: [README Command Line](../../../../README.md), [Edit Task](https://gd.xychr.com/docs/features/editing-tasks/), glossary terms Task / Task Options / Task Draft in [GLOSSARY.md](../../../../GLOSSARY.md).

## Entry points

Every URL (UI paste, extension, `ghd`, aria2 RPC) goes through the same pipeline: parse → enqueue → schedule → execute. FeatureService walks Task Parsers by priority; the first match builds the Task.

From source without PATH `ghd`:

```sh
uv run Ghost-Downloader-3.py ghd <command> ...
```

Otherwise use installed `ghd` (Settings → Command Line Tool). The Primary Instance owns tasks; a second process forwards argv to it.

## Commands

| Command | Effect |
| --- | --- |
| `ghd probe <url>` | Preview name, size, files; does not add a task |
| `ghd add <url>...` | Add and start; prints task IDs |
| `ghd tasks` | List tasks (`-s/--status` optional) |
| `ghd task <taskId>` | One task and its files |
| `ghd pause <taskId>...` | Pause |
| `ghd start <taskId>...` | Resume paused or failed |
| `ghd remove <taskId>...` | Remove; unfinished files deleted (`--delete-files` also deletes completed) |
| `ghd wait <taskId>...` | Block until downloads stop; exit 0 only if all completed |

### Useful `add` flags

- `-o/--folder` — output folder (default: app setting)
- `--name` — file name; single URL only
- `--select INDEXES` — comma-separated file indexes from `probe` (e.g. `0,3`); single URL only
- `-H/--header 'NAME: VALUE'` — extra headers (repeatable)
- `--conflict keep|overwrite` — name conflict (default `keep`)

## Examples

```sh
ghd probe "https://example.com/a.torrent"
ghd add "https://example.com/a.torrent" --select 0,3 -o ./downloads
ghd wait tsk_0123
```

URLs may be HTTP(S), magnet/ed2k, or a local file such as `.torrent` / `.m3u8`. Relative paths resolve against the caller's cwd.

## UI edits after add

Right-click a non-completed task → Edit: URL, filename, folder, subworkers, proxy, client fingerprint, headers. Changing URL re-parses; progress is kept when content still matches. See [Edit Task](https://gd.xychr.com/docs/features/editing-tasks/).

## Naming

Use glossary verbs: `add` / `pause` / `start` / `remove` for tasks; `probe` for preview without creating a task. Do not invent synonyms like "download" for the Task concept.
