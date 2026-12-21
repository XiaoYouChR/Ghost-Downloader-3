import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from urllib.request import Request, urlopen

REPO = Path(__file__).resolve().parent.parent
LOCALE = "en_US"
BROWSER_LOCALE = "en"
ANDROID_FOLDER = "values-en"
ANDROID_GENERATED_FILES = {"strings_engine.xml", "strings_fallback.xml"}

SYSTEM_PROMPT = """\
Localize Ghost Downloader 3 UI strings from Simplified Chinese into concise, idiomatic US English.

Style & Consistency:
- Match the terminology, tone, and casing of "Existing" in the same group (Title Case for desktop/extension labels and headings; Sentence case for descriptions, errors, and Android strings).
- Convert Chinese full-width punctuation to natural ASCII English punctuation; omit trailing periods on short labels and subtitles when "Existing" does.
- Keep product, protocol, and proper names verbatim (e.g., Ghost Downloader, BitTorrent, eD2k, M3U8, Aria2, FFmpeg, yt-dlp, arXiv, GitHub, HuggingFace).

Preservation:
- Preserve all placeholders ({0}, {detail}, $1, $NAME$, %1$s, %d%%), HTML tags, leading/trailing spaces, and \\n verbatim.
- A trailing "  # ..." suffix on a source line is translator context; translate only the source text before it.

Output:
- Plain text only: emit exactly one "id = translation" line for every entry in "To Translate", in the same order, covering every id."""


@dataclass(frozen=True)
class Message:
    id: str
    group: str
    source: str
    note: str = ""


def loadGitFile(repoFolder: Path, relativeFile: str) -> bytes | None:
    result = subprocess.run(
        ["git", "show", f"HEAD:{relativeFile}"],
        cwd=repoFolder,
        capture_output=True,
    )
    return result.stdout if result.returncode == 0 else None


def fetchTranslation(
    system: str,
    user: str,
    *,
    baseUrl: str,
    model: str,
    apiKey: str,
) -> str:
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "reasoning_effort": "low",
    }
    request = Request(
        f"{baseUrl.rstrip('/')}/chat/completions",
        data=json.dumps(payload).encode(),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {apiKey}",
        },
    )
    with urlopen(request, timeout=600) as response:
        return json.load(response)["choices"][0]["message"]["content"]


def buildPrompt(reference: list[tuple[Message, str]], missing: list[Message]) -> str:
    lines: list[str] = []

    if reference:
        lines.append("## Existing")
        currentGroup = None
        for message, text in reference:
            if message.group and message.group != currentGroup:
                lines.append(f"=== {message.group} ===")
                currentGroup = message.group
            lines.append(f"{message.source.replace('\n', '\\n')} -> {text.replace('\n', '\\n')}")
        lines.append("")

    lines.append("## To Translate")
    currentGroup = None
    for message in missing:
        if message.group and message.group != currentGroup:
            lines.append(f"=== {message.group} ===")
            currentGroup = message.group
        hint = f"  # {message.note.replace('\n', ' ')}" if message.note else ""
        lines.append(f"{message.id} = {message.source.replace('\n', '\\n')}{hint}")

    return "\n".join(lines)


def parseResponse(text: str) -> dict[str, str]:
    translations: dict[str, str] = {}
    for line in text.splitlines():
        messageId, sep, translated = line.partition(" = ")
        if sep and translated.strip():
            translations[messageId.strip()] = translated.replace("\\n", "\n")
    return translations


def fetchMissingTranslations(
    label: str,
    reference: list[tuple[Message, str]],
    missing: list[Message],
    translate: Callable[[str, str], str] | None,
) -> dict[str, str]:
    if not missing:
        return {}
    if translate is None:
        print(f"[{label}] {len(missing)} untranslated (no API key)")
        return {}

    user = buildPrompt(reference, missing)
    print(f"[{label}] {len(missing)} untranslated, {len(reference)} reference; calling API ({len(user)} chars)...")
    parsed = parseResponse(translate(SYSTEM_PROMPT, user))
    missingIds = {message.id for message in missing}
    filled = {messageId: text for messageId, text in parsed.items() if messageId in missingIds}
    print(f"[{label}] {len(filled)}/{len(missing)} filled")
    return filled


def toAndroidText(text: str) -> str:
    text = re.sub(r"(?<!\\)'", r"\'", text)
    text = re.sub(r'(?<!\\)"', r'\"', text)
    return text.replace("\n", r"\n")


def parseTsTranslations(raw: bytes | None) -> dict[tuple[str, str], str]:
    if not raw:
        return {}
    entries: dict[tuple[str, str], str] = {}
    for context in ET.fromstring(raw).findall("context"):
        contextName = context.findtext("name", "")
        for message in context.findall("message"):
            node = message.find("translation")
            if node is None or node.get("type") or not (node.text or "").strip():
                continue
            entries[(contextName, message.findtext("source", ""))] = node.text
    return entries


def updateDesktop(repoFolder: Path, translate: Callable[[str, str], str] | None) -> None:
    relativeFile = f"app/assets/i18n/gd3.{LOCALE}.ts"
    tsFile = repoFolder / relativeFile
    if not tsFile.exists():
        return

    root = ET.parse(tsFile).getroot()
    gitTranslations = parseTsTranslations(loadGitFile(repoFolder, relativeFile))

    reference: list[tuple[Message, str]] = []
    missing: list[Message] = []
    missingNodes: dict[str, ET.Element] = {}
    gitFilled = 0

    for context in root.findall("context"):
        contextName = context.findtext("name", "")
        for item in context.findall("message"):
            source = item.findtext("source", "")
            node = item.find("translation")
            if not node.get("type") and (node.text or "").strip():
                reference.append((Message("", contextName, source), node.text))
                continue

            gitText = gitTranslations.get((contextName, source))
            if gitText:
                node.text = gitText
                node.attrib.pop("type", None)
                gitFilled += 1
                reference.append((Message("", contextName, source), gitText))
            else:
                messageId = str(len(missing) + 1)
                missing.append(Message(messageId, contextName, source))
                missingNodes[messageId] = node

    if gitFilled:
        print(f"[{LOCALE}] {gitFilled} restored from git")

    fetched = fetchMissingTranslations(LOCALE, reference, missing, translate)
    for messageId, text in fetched.items():
        node = missingNodes[messageId]
        node.text = text
        node.attrib.pop("type", None)

    if gitFilled or fetched:
        ET.indent(root, space="    ")
        tsFile.write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<!DOCTYPE TS>\n"
            f"{ET.tostring(root, encoding='unicode')}\n",
            encoding="utf-8",
        )


def updateBrowser(repoFolder: Path, translate: Callable[[str, str], str] | None) -> None:
    extensionRepo = repoFolder / "extension"
    localesRelative = "public/_locales"
    sourceFile = extensionRepo / localesRelative / "zh_CN" / "messages.json"
    if not sourceFile.exists():
        return

    relativeFile = f"{localesRelative}/{BROWSER_LOCALE}/messages.json"
    crowdinFile = extensionRepo / relativeFile
    source = json.loads(sourceFile.read_text(encoding="utf-8"))
    crowdin = json.loads(crowdinFile.read_text(encoding="utf-8")) if crowdinFile.exists() else {}
    gitRaw = loadGitFile(extensionRepo, relativeFile)
    git = json.loads(gitRaw) if gitRaw else {}

    reference: list[tuple[Message, str]] = []
    missing: list[Message] = []
    gitFilled = 0

    for key, sourceEntry in source.items():
        message = Message(key, "", sourceEntry["message"], sourceEntry.get("description", ""))
        crowdinText = crowdin.get(key, {}).get("message", "")
        if crowdinText.strip():
            reference.append((message, crowdinText))
            continue

        gitText = git.get(key, {}).get("message", "")
        if gitText.strip():
            crowdin[key] = {**sourceEntry, "message": gitText}
            gitFilled += 1
            reference.append((message, gitText))
        else:
            missing.append(message)

    label = f"browser:{LOCALE}"
    if gitFilled:
        print(f"[{label}] {gitFilled} restored from git")

    fetched = fetchMissingTranslations(label, reference, missing, translate)
    for key, text in fetched.items():
        crowdin[key] = {**source[key], "message": text}

    if gitFilled or fetched:
        crowdinFile.parent.mkdir(parents=True, exist_ok=True)
        crowdinFile.write_text(
            json.dumps(crowdin, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )


def parseAndroidElements(root: ET.Element | None) -> dict[tuple[str, str], ET.Element]:
    if root is None:
        return {}
    return {
        (elem.tag, name): elem
        for elem in root
        if (name := elem.get("name")) and (
            (elem.tag == "string" and (elem.text or "").strip())
            or (elem.tag == "plurals" and elem.findall("item"))
        )
    }


def replaceAndroidElement(root: ET.Element, element: ET.Element) -> None:
    name = element.get("name")
    for existing in list(root):
        if existing.tag == element.tag and existing.get("name") == name:
            root.remove(existing)
    root.append(element)


def updateAndroid(repoFolder: Path, translate: Callable[[str, str], str] | None) -> None:
    androidRepo = repoFolder / "android"
    resFolder = androidRepo / "app" / "src" / "main" / "res"
    sourceFolder = resFolder / "values"
    if not sourceFolder.exists():
        return

    crowdinFolder = resFolder / ANDROID_FOLDER
    sourceFiles = [
        path.name for path in sorted(sourceFolder.glob("strings*.xml"))
        if path.name not in ANDROID_GENERATED_FILES
    ]

    roots: dict[str, ET.Element] = {}
    changedFiles: set[str] = set()
    reference: list[tuple[Message, str]] = []
    missing: list[Message] = []
    missingTargets: dict[str, tuple[str, ET.Element]] = {}
    gitFilled = 0

    for fileName in sourceFiles:
        crowdinFile = crowdinFolder / fileName
        crowdinRoot = ET.parse(crowdinFile).getroot() if crowdinFile.exists() else ET.Element("resources")
        roots[fileName] = crowdinRoot

        crowdinElements = parseAndroidElements(crowdinRoot)
        gitRaw = loadGitFile(androidRepo, f"app/src/main/res/{ANDROID_FOLDER}/{fileName}")
        gitElements = parseAndroidElements(ET.fromstring(gitRaw) if gitRaw else None)

        for elem in ET.parse(sourceFolder / fileName).getroot():
            if elem.get("translatable") == "false" or not (name := elem.get("name")):
                continue

            key = (elem.tag, name)
            if elem.tag == "plurals":
                if key not in crowdinElements and key in gitElements:
                    replaceAndroidElement(crowdinRoot, gitElements[key])
                    changedFiles.add(fileName)
                    gitFilled += 1
                continue

            if elem.tag != "string" or not (elem.text or "").strip():
                continue

            message = Message(name, fileName, elem.text)
            if key in crowdinElements:
                reference.append((message, crowdinElements[key].text))
            elif key in gitElements:
                replaceAndroidElement(crowdinRoot, gitElements[key])
                changedFiles.add(fileName)
                gitFilled += 1
                reference.append((message, gitElements[key].text))
            else:
                missing.append(message)
                missingTargets[name] = (fileName, elem)

    label = f"android:{LOCALE}"
    if gitFilled:
        print(f"[{label}] {gitFilled} restored from git")

    fetched = fetchMissingTranslations(label, reference, missing, translate)
    for name, text in fetched.items():
        fileName, sourceElem = missingTargets[name]
        newElem = ET.Element("string", dict(sourceElem.attrib))
        newElem.text = toAndroidText(text)
        replaceAndroidElement(roots[fileName], newElem)
        changedFiles.add(fileName)

    if changedFiles:
        crowdinFolder.mkdir(parents=True, exist_ok=True)
        for fileName in changedFiles:
            root = roots[fileName]
            ET.indent(root, space="    ")
            (crowdinFolder / fileName).write_text(
                f'<?xml version="1.0" encoding="utf-8"?>\n{ET.tostring(root, encoding="unicode")}\n',
                encoding="utf-8",
            )


def updateEnglish(
    repoFolder: Path,
    translate: Callable[[str, str], str] | None = None,
) -> None:
    updateDesktop(repoFolder, translate)
    updateBrowser(repoFolder, translate)
    updateAndroid(repoFolder, translate)


def main() -> int:
    apiKey = os.environ.get("TRANSLATE_API_KEY", "").strip()
    translate = None
    if apiKey:
        baseUrl = os.environ.get("TRANSLATE_BASE_URL", "").strip()
        model = os.environ.get("TRANSLATE_MODEL", "").strip()
        if not (baseUrl and model):
            print("Set TRANSLATE_BASE_URL and TRANSLATE_MODEL when TRANSLATE_API_KEY is set", file=sys.stderr)
            return 1
        translate = partial(fetchTranslation, baseUrl=baseUrl, model=model, apiKey=apiKey)

    updateEnglish(REPO, translate)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
