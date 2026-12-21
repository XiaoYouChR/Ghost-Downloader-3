from __future__ import annotations

from typing import TYPE_CHECKING

from app.i18n import N
from http_pack.android import editFields as editHttpFields

if TYPE_CHECKING:
    from .task import ArxivTask

UI_CLASS = "com.xychr.ghostdownloader.features.arxiv_pack.ArxivUi"


def draftFields(task: ArxivTask) -> dict:
    controls: list[dict] = []
    if task.hasSource:
        controls.append({
            "id": "source",
            "title": N("ArxivDraftCard", "TeX 源码"),
            "value": "1" if task.isSourceEnabled else "",
            "isToggle": True,
            "isOptional": True,
        })
    controls.append({
        "id": "bibtex",
        "title": "BibTeX",
        "value": "1" if task.isBibtexEnabled else "",
        "isToggle": True,
        "isOptional": True,
    })
    return {"packFields": {"controls": controls}}


def setControl(task: ArxivTask, controlId: str, value: str) -> None:
    if controlId == "source":
        task.setOptions({"isSourceEnabled": bool(value)})
    elif controlId == "bibtex":
        task.setOptions({"isBibtexEnabled": bool(value)})
    else:
        raise ValueError(f"Unknown control: {controlId}")


def editFields(task: ArxivTask) -> dict:
    fields = editHttpFields(task)
    fields.pop("url", None)
    packFields = {"isBibtexEnabled": task.isBibtexEnabled}
    if task.hasSource:
        packFields["isSourceEnabled"] = task.isSourceEnabled
    fields["packFields"] = packFields
    return fields
