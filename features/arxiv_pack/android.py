from __future__ import annotations

from typing import TYPE_CHECKING

from http_pack.android import editFields as editHttpFields

if TYPE_CHECKING:
    from .task import ArxivTask

UI_CLASS = "com.xychr.ghostdownloader.features.arxiv_pack.ArxivUi"


def editFields(task: ArxivTask) -> dict:
    fields = editHttpFields(task)
    del fields["url"]
    packFields = {"isBibtexEnabled": task.isBibtexEnabled}
    if task.hasSource:
        packFields["isSourceEnabled"] = task.isSourceEnabled
    fields["packFields"] = packFields
    return fields
