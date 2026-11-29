---
name: develop-features
description: Develop Ghost Downloader FeaturePacks and Engine features using repo conventions (GLOSSARY, CLAUDE.md, tests). Use when adding or changing a pack under features/, parsers, or shared Engine services.
---

# Develop features and FeaturePacks

Canonical docs: [Your First FeaturePack](https://gd.xychr.com/docs/dev/tutorial/), [Architecture](https://gd.xychr.com/docs/dev/overview/), [GLOSSARY.md](../../../../GLOSSARY.md), [CLAUDE.md](../../../../CLAUDE.md), [tests/CLAUDE.md](../../../../tests/CLAUDE.md).

## Architecture rules

- Signal-driven actors: a Service owns private state and talks only via signals; Services do not hold View references.
- Dependency direction: UI → Services → Models ← Features. Do not reverse it.
- Names and verbs follow [GLOSSARY.md](../../../../GLOSSARY.md) and the verb table in [CLAUDE.md](../../../../CLAUDE.md) (`add` / `probe` / `parse` / `match` / …).
- Flat and explicit: no speculative abstractions; pass the narrowest dependency; use dataclasses instead of ad-hoc dict payloads.

## New FeaturePack (minimal)

```sh
cp -r features/http_pack features/my_pack
```

Keep a `pack.py` and `manifest.toml`. Example shape:

```python
from app.models.pack import FeaturePack, TaskParser

class MyParser(TaskParser):
    priority = 40  # lower runs first; HTTP fallback is 100

    def match(self, options):
        ...

    async def parse(self, options):
        ...

class MyPack(FeaturePack):
    packId = "my_pack"
    parsers = [MyParser]
```

```toml
[pack]
entry = "pack.py"
class = "MyPack"
dependencies = ["http_pack"]
version = "0.1.0"
gdMinVersion = "4.6.2"
```

`FeatureService.load()` scans `features/`, reads each `manifest.toml`, and loads packs in dependency order. No manual registration.

## What a pack may provide

Task Parser, cards, URI schemes, file associations, Binary Runtime, setting groups, Pack pages. Binary Runtime install/uninstall is **not** a Task ([ADR 0017](../../../../docs/adr/0017-runtime-install-is-not-a-task.md)).

## Tests

```sh
uv run pytest
# pack-focused:
uv run pytest tests/<pack>/
```

- Engine and FeaturePack logic are tested; View (`app/view/`, pack UI) is not the place for business logic.
- Prefer real code plus local `startServer` fixtures over broad mocks; Fake* helpers live in `tests/conftest.py`.
- Follow [tests/CLAUDE.md](../../../../tests/CLAUDE.md) naming.

## Change impact checklist

| Change | Also check |
| --- | --- |
| Parser match/priority | No conflict with existing priorities |
| Task / Step class names | Persistence maps by class name; renames break old tasks |
| Extension message format | Desktop and extension updated together |
| PackConfig subclasses | Config keys include class name; avoid duplicate subclass names |
| FeaturePack enable/disable | Sync wait on the event loop; do not call from the async thread |

## Contributions

- One primary intent per PR; disclose AI tool use in the PR template ([CONTRIBUTING.md](../../../../CONTRIBUTING.md)).
- CLA required for Engine/FeaturePack changes (not for pure `app/view/` desktop UI).
- Crowdin owns translations; do not PR locale file dumps.
