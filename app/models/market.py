from __future__ import annotations

import keyword
from dataclasses import dataclass
from enum import Enum
from pathlib import PurePosixPath
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

if TYPE_CHECKING:
    from app.models.task import TaskError

OFFICIAL_REGISTRY_ID = "official"


def isValidIdentifier(value: object) -> bool:
    return isinstance(value, str) and value.isidentifier() and not keyword.iskeyword(value)


def toRepoUrls(repo: str, branch: str = "main", readmePath: str = "README.md") -> tuple[str, str, str]:
    cleaned = repo.strip().rstrip("/")
    if not cleaned:
        return "", "", ""
    branch = branch or "main"
    readmeDir = PurePosixPath((readmePath or "README.md").replace("\\", "/")).parent.as_posix()
    subDir = "" if readmeDir in ("", ".") else f"/{readmeDir.strip('/')}"

    parsed = urlsplit(cleaned)
    if parsed.scheme in {"http", "https"}:
        parts = [p for p in parsed.path.split("/") if p] if parsed.netloc.lower() == "github.com" else []
        if len(parts) < 2:
            return cleaned, f"{cleaned}{subDir}", f"{cleaned}{subDir}"
        slug = f"{parts[0]}/{parts[1]}"
    else:
        slug = cleaned.lstrip("/")

    return (
        f"https://github.com/{slug}",
        f"https://raw.githubusercontent.com/{slug}/{branch}{subDir}",
        f"https://github.com/{slug}/blob/{branch}{subDir}",
    )


@dataclass(frozen=True)
class Registry:
    id: str
    name: str
    url: str
    isOfficial: bool = False
    isEnabled: bool = True


@dataclass(frozen=True)
class MarketPack:
    id: str
    name: str
    author: str
    summary: str
    version: str
    gdMinVersion: str
    dependencies: tuple[str, ...]
    tags: tuple[str, ...]
    repo: str
    branch: str
    readmePath: str
    iconUrl: str
    downloadUrl: str
    sha256: str
    size: int
    changelog: str
    registryId: str
    stars: int = 0
    isFeatured: bool = False

    @classmethod
    def fromDict(cls, data: Any, registryId: str) -> MarketPack | None:
        if not isinstance(data, dict):
            return None
        packId = data.get("id")
        version = data.get("version")
        downloadUrl = data.get("downloadUrl")
        if (
            not isValidIdentifier(packId)
            or not isinstance(version, str)
            or not version.strip()
            or not isinstance(downloadUrl, str)
            or urlsplit(downloadUrl).scheme not in {"http", "https"}
        ):
            return None

        rawDeps = data.get("dependencies")
        deps = tuple(d for d in rawDeps if isValidIdentifier(d)) if isinstance(rawDeps, list) else ()
        rawTags = data.get("tags")
        tags = tuple(t.strip() for t in rawTags if isinstance(t, str) and t.strip()) if isinstance(rawTags, list) else ()
        rawSize = data.get("size")
        size = rawSize if isinstance(rawSize, int) and not isinstance(rawSize, bool) and rawSize >= 0 else 0
        rawStars = data.get("stars")
        stars = rawStars if isinstance(rawStars, int) and not isinstance(rawStars, bool) and rawStars > 0 else 0

        return cls(
            id=packId,
            name=v if isinstance(v := data.get("name"), str) and v.strip() else packId,
            author=v if isinstance(v := data.get("author"), str) else "",
            summary=v if isinstance(v := data.get("summary"), str) else "",
            version=version.strip(),
            gdMinVersion=v if isinstance(v := data.get("gdMinVersion"), str) else "",
            dependencies=deps,
            tags=tags,
            repo=v if isinstance(v := data.get("repo"), str) else "",
            branch=v if isinstance(v := data.get("branch"), str) and v.strip() else "main",
            readmePath=v if isinstance(v := data.get("readmePath"), str) and v.strip() else "README.md",
            iconUrl=v if isinstance(v := data.get("iconUrl"), str) else "",
            downloadUrl=downloadUrl.strip(),
            sha256=v if isinstance(v := data.get("sha256"), str) else "",
            size=size,
            changelog=v if isinstance(v := data.get("changelog"), str) else "",
            registryId=registryId,
            stars=stars,
            isFeatured=registryId == OFFICIAL_REGISTRY_ID and data.get("isFeatured") is True,
        )


class PackAction(Enum):
    IDLE = "idle"
    DOWNLOADING = "downloading"
    STAGED_INSTALL = "staged_install"
    STAGED_DELETE = "staged_delete"
    FAILED = "failed"


@dataclass(frozen=True)
class PackTransfer:
    packId: str
    action: PackAction
    progress: float = 0.0
    error: TaskError | None = None
