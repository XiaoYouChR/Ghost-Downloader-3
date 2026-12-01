import importlib
from types import SimpleNamespace

from app.platform import file_association
from app.startup import registerConfiguredUrlScheme


def test_register_configured_url_scheme(monkeypatch):
    configModule = importlib.import_module("app.config.cfg")
    registerCalls = []
    monkeypatch.setattr(
        configModule,
        "cfg",
        SimpleNamespace(isUrlSchemeRegistered=SimpleNamespace(value=True)),
    )
    monkeypatch.setattr(
        file_association, "registerUrlScheme", lambda: registerCalls.append(None)
    )

    registerConfiguredUrlScheme()

    assert registerCalls == [None]


def test_register_url_scheme_writes_desktop_handler(monkeypatch, tmp_path):
    desktopFile = tmp_path / "applications" / file_association.HANDLER_DESKTOP_NAME
    monkeypatch.setattr(file_association, "DESKTOP_FILE", desktopFile)
    monkeypatch.setattr(file_association.sys, "platform", "linux")
    monkeypatch.setattr(
        file_association.subprocess, "run", lambda *args, **kwargs: None
    )

    file_association.registerUrlScheme("ghostdownloader")

    desktopText = desktopFile.read_text(encoding="utf-8")
    assert "MimeType=x-scheme-handler/ghostdownloader;" in desktopText
    assert 'Exec="' in desktopText and " %U" in desktopText
