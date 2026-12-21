import json
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

from scripts.translate_i18n import main, updateEnglish


def initGitRepo(folder: Path, files: dict[str, str]) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q"], cwd=folder, check=True)
    for relativeFile, content in files.items():
        target = folder / relativeFile
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=folder, check=True)
    subprocess.run(
        ["git", "-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-q", "-m", "init"],
        cwd=folder,
        check=True,
    )


def test_update_desktop_prefers_crowdin_then_git_then_model(tmp_path: Path):
    gitTs = """\
<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE TS>
<TS version="2.1" language="en_US" sourcelanguage="zh_CN">
  <context>
    <name>MainWindow</name>
    <message>
      <source>退出程序</source>
      <translation>Git Exit</translation>
    </message>
    <message>
      <source>{0} 将在下次启动时生效</source>
      <translation>{0} will take effect on next launch</translation>
    </message>
    <message>
      <source>模糊草稿</source>
      <translation type="unfinished">Stale Fuzzy Draft</translation>
    </message>
  </context>
</TS>
"""
    crowdinTs = """\
<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE TS>
<TS version="2.1" language="en_US" sourcelanguage="zh_CN">
  <context>
    <name>MainWindow</name>
    <message>
      <source>退出程序</source>
      <translation>Exit App</translation>
    </message>
    <message>
      <source>{0} 将在下次启动时生效</source>
      <translation type="unfinished"/>
    </message>
    <message>
      <source>模糊草稿</source>
      <translation type="unfinished"/>
    </message>
    <message>
      <source>认证信息: </source>
      <translation type="unfinished"/>
    </message>
    <message>
      <source>第一行
第二行</source>
      <translation type="unfinished"/>
    </message>
  </context>
</TS>
"""
    initGitRepo(tmp_path, {"app/assets/i18n/gd3.en_US.ts": gitTs})
    tsFile = tmp_path / "app/assets/i18n/gd3.en_US.ts"
    tsFile.write_text(crowdinTs, encoding="utf-8")

    prompts: list[str] = []

    def fakeTranslate(system: str, user: str) -> str:
        prompts.append(user)
        return (
            "退出程序 -> Wrong Echo\n"
            "1 = Fuzzy Draft\n"
            "2 = Proxy Credentials: \n"
            "3 = Line 1\\nLine 2\n"
            "99 = Should Be Ignored\n"
        )

    updateEnglish(tmp_path, fakeTranslate)

    raw = tsFile.read_text(encoding="utf-8")
    assert "<!DOCTYPE TS>" in raw
    messages = {
        m.findtext("source"): (m.find("translation").text, m.find("translation").get("type"))
        for m in ET.fromstring(raw).findall(".//message")
    }
    assert messages == {
        "退出程序": ("Exit App", None),
        "{0} 将在下次启动时生效": ("{0} will take effect on next launch", None),
        "模糊草稿": ("Fuzzy Draft", None),
        "认证信息: ": ("Proxy Credentials: ", None),
        "第一行\n第二行": ("Line 1\nLine 2", None),
    }
    assert "{0} will take effect on next launch" in prompts[0]
    assert "3 = 第一行\\n第二行" in prompts[0]


def test_update_desktop_restores_git_without_api_key(tmp_path: Path):
    gitTs = """\
<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE TS>
<TS version="2.1" language="en_US" sourcelanguage="zh_CN">
  <context>
    <name>MainWindow</name>
    <message>
      <source>功能包更新</source>
      <translation>Feature Pack Update</translation>
    </message>
  </context>
</TS>
"""
    crowdinTs = """\
<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE TS>
<TS version="2.1" language="en_US" sourcelanguage="zh_CN">
  <context>
    <name>MainWindow</name>
    <message>
      <source>功能包更新</source>
      <translation type="unfinished"/>
    </message>
    <message>
      <source>未翻译条目</source>
      <translation type="unfinished"/>
    </message>
  </context>
</TS>
"""
    initGitRepo(tmp_path, {"app/assets/i18n/gd3.en_US.ts": gitTs})
    tsFile = tmp_path / "app/assets/i18n/gd3.en_US.ts"
    tsFile.write_text(crowdinTs, encoding="utf-8")

    updateEnglish(tmp_path, translate=None)

    messages = {
        m.findtext("source"): (m.find("translation").text, m.find("translation").get("type"))
        for m in ET.parse(tsFile).getroot().findall(".//message")
    }
    assert messages == {
        "功能包更新": ("Feature Pack Update", None),
        "未翻译条目": (None, "unfinished"),
    }


def test_update_browser_preserves_existing_and_copies_placeholders(tmp_path: Path):
    sourceJson = {
        "kept": {
            "message": "保留",
            "placeholders": {"1": {"content": "$1", "example": "5"}},
        },
        "fromGit": {
            "message": "桌面版 $1",
            "description": "版本号提示",
            "placeholders": {"1": {"content": "$1", "example": "4.0"}},
        },
        "fromModel": {
            "message": "已处理 $1 张图片",
            "description": "图片数量",
            "placeholders": {"1": {"content": "$1", "example": "3"}},
        },
    }
    gitEn = {
        "kept": {"message": "Git Should Not Override"},
        "fromGit": {"message": "Desktop $1"},
    }
    crowdinEn = {
        "kept": {
            "message": "Crowdin Kept",
            "placeholders": {"1": {"content": "$1", "example": "5"}},
        }
    }

    initGitRepo(tmp_path, {"README.md": "main repo"})
    extensionRepo = tmp_path / "extension"
    initGitRepo(
        extensionRepo,
        {
            "public/_locales/zh_CN/messages.json": json.dumps(sourceJson, ensure_ascii=False),
            "public/_locales/en/messages.json": json.dumps(gitEn, ensure_ascii=False),
        },
    )
    crowdinFile = extensionRepo / "public/_locales/en/messages.json"
    crowdinFile.write_text(json.dumps(crowdinEn, ensure_ascii=False), encoding="utf-8")

    def fakeTranslate(system: str, user: str) -> str:
        return (
            "kept = Model Echo Should Not Override\n"
            "fromGit = Model Echo Should Not Override Git\n"
            "fromModel = $1 images processed\n"
        )

    updateEnglish(tmp_path, fakeTranslate)

    assert json.loads(crowdinFile.read_text(encoding="utf-8")) == {
        "kept": crowdinEn["kept"],
        "fromGit": {
            "message": "Desktop $1",
            "description": "版本号提示",
            "placeholders": {"1": {"content": "$1", "example": "4.0"}},
        },
        "fromModel": {
            "message": "$1 images processed",
            "description": "图片数量",
            "placeholders": {"1": {"content": "$1", "example": "3"}},
        },
    }


def test_update_android_keeps_plurals_restores_subrepo_git_and_escapes_safely(tmp_path: Path):
    sourceXml = """\
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name" translatable="false">Ghost Downloader</string>
    <string name="settings_section_appearance">语言与外观</string>
    <string name="settings_use_last_folder">记住上次使用的下载路径</string>
    <string name="pair_detail" formatted="false">来源：%1$s\\n客户端：%2$s</string>
    <plurals name="notice_done_summary">
        <item quantity="other">已下载 %1$d 个文件</item>
    </plurals>
    <plurals name="notice_draft_taken_desc">
        <item quantity="other">正在做种 %1$d 个任务</item>
    </plurals>
</resources>
"""
    gitEnXml = """\
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="settings_section_appearance">Git Appearance</string>
    <string name="settings_use_last_folder">Remember last download folder</string>
    <plurals name="notice_draft_taken_desc">
        <item quantity="one">Seeding %1$d task</item>
        <item quantity="other">Seeding %1$d tasks</item>
    </plurals>
    <plurals name="obsolete_plural">
        <item quantity="other">Should not revive</item>
    </plurals>
</resources>
"""
    crowdinEnXml = """\
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="settings_section_appearance">Language &amp; appearance</string>
    <plurals name="notice_done_summary">
        <item quantity="one">Downloaded %1$d file</item>
        <item quantity="other">Downloaded %1$d files</item>
    </plurals>
</resources>
"""
    initGitRepo(tmp_path, {"README.md": "main repo"})
    androidRepo = tmp_path / "android"
    initGitRepo(
        androidRepo,
        {
            "app/src/main/res/values/strings.xml": sourceXml,
            "app/src/main/res/values-en/strings.xml": gitEnXml,
        },
    )
    crowdinFile = androidRepo / "app/src/main/res/values-en/strings.xml"
    crowdinFile.write_text(crowdinEnXml, encoding="utf-8")

    def fakeTranslate(system: str, user: str) -> str:
        return (
            "settings_section_appearance = Echo Should Not Override\n"
            'pair_detail = Don\'t skip "A & B"\\nClient: %2$s\n'
        )

    updateEnglish(tmp_path, fakeTranslate)

    root = ET.parse(crowdinFile).getroot()
    strings = {elem.get("name"): elem for elem in root.findall("string")}
    plurals = {elem.get("name"): elem for elem in root.findall("plurals")}

    assert set(strings) == {"settings_section_appearance", "settings_use_last_folder", "pair_detail"}
    assert strings["settings_section_appearance"].text == "Language & appearance"
    assert strings["settings_use_last_folder"].text == "Remember last download folder"
    assert strings["pair_detail"].get("formatted") == "false"
    assert strings["pair_detail"].text == r'Don\'t skip \"A & B\"\nClient: %2$s'

    assert set(plurals) == {"notice_done_summary", "notice_draft_taken_desc"}
    assert {item.get("quantity"): item.text for item in plurals["notice_draft_taken_desc"].findall("item")} == {
        "one": "Seeding %1$d task",
        "other": "Seeding %1$d tasks",
    }


def test_main_rejects_api_key_without_base_url_or_model(monkeypatch):
    monkeypatch.setenv("TRANSLATE_API_KEY", "secret")
    monkeypatch.delenv("TRANSLATE_BASE_URL", raising=False)
    monkeypatch.delenv("TRANSLATE_MODEL", raising=False)

    assert main() == 1
