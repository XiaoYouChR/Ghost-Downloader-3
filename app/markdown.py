from __future__ import annotations

import html
import re
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from html.parser import HTMLParser
from types import MappingProxyType
from urllib.parse import urljoin, urlsplit, urlunsplit

import mistune

ALERT_COLORS: dict[str, tuple[str, str]] = {
    "note": ("#0969da", "#2f81f7"),
    "tip": ("#1a7f37", "#3fb950"),
    "important": ("#8250df", "#a371f7"),
    "warning": ("#9a6700", "#d29922"),
    "caution": ("#cf222e", "#f85149"),
}

ALERT_PREFIX_RE = re.compile(
    r"^\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]"
    r"(?:[ \t]*</p>|[ \t]*(?:<br\s*/?>|\r?\n|\s+))",
    re.IGNORECASE,
)
MEDIA_SCHEME_RE = re.compile(r"prefers-color-scheme\s*:\s*(dark|light)", re.IGNORECASE)
SLUG_STRIP_RE = re.compile(r"[^\w\s-]")
CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]+")
VIDEO_EXT_RE = re.compile(r"\.(?:mp4|webm|mov)$", re.IGNORECASE)
GITHUB_ASSET_RE = re.compile(r"^https?://github\.com/user-attachments/assets/[0-9a-fA-F-]+/?$")
DATA_IMAGE_RE = re.compile(r"^data:image/(?:png|jpeg|jpg|gif|webp|svg\+xml);base64,", re.IGNORECASE)
PIXEL_LENGTH_RE = re.compile(r"^(\d+(?:\.\d+)?)\s*(?:px)?$", re.IGNORECASE)

VOID_TAGS = frozenset({
    "area", "base", "br", "col", "embed", "hr", "img",
    "input", "link", "meta", "param", "source", "track", "wbr",
})
DROP_SUBTREE_TAGS = frozenset({
    "script", "style", "iframe", "object", "embed", "applet",
    "form", "meta", "link", "base", "noscript", "template", "svg",
})
PASSTHROUGH_TAGS = frozenset({
    "p", "div", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
    "ul", "ol", "li", "dl", "dt", "dd",
    "strong", "b", "em", "i", "u", "s", "del", "ins", "sub", "sup", "code",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
})
ALLOWED_ATTRS: dict[str, frozenset[str]] = {
    "a": frozenset({"href", "name", "title"}),
    "img": frozenset({"src", "alt", "title", "width", "height", "align"}),
    "table": frozenset({"width", "align", "border", "cellpadding", "cellspacing", "class"}),
    "th": frozenset({"width", "height", "align", "valign", "colspan", "rowspan"}),
    "td": frozenset({"width", "height", "align", "valign", "colspan", "rowspan"}),
    "div": frozenset({"align"}),
    "p": frozenset({"align"}),
    **{f"h{i}": frozenset({"align"}) for i in range(1, 7)},
    "ol": frozenset({"start", "type"}),
    "li": frozenset({"value"}),
}
SAFE_LINK_SCHEMES = frozenset({"", "http", "https", "mailto"})
SAFE_IMAGE_SCHEMES = frozenset({"", "http", "https"})
CODE_FONT_FAMILY = "Consolas, 'Cascadia Mono', 'SF Mono', Menlo, monospace"
EMPTY_ATTRS: Mapping[str, str] = MappingProxyType({})


@dataclass(frozen=True)
class ThemeColors:
    text: str
    muted: str
    link: str
    surface: str
    codeInline: str
    border: str
    headingBorder: str
    tableHeader: str


LIGHT_COLORS = ThemeColors(
    text="#1f2328", muted="#59636e", link="#0969da", surface="#f6f8fa",
    codeInline="#eff1f3", border="#d0d7de", headingBorder="#d1d9e0", tableHeader="#f6f8fa",
)
DARK_COLORS = ThemeColors(
    text="#e6edf3", muted="#9198a1", link="#4493f8", surface="#161b22",
    codeInline="#2b3138", border="#3d444d", headingBorder="#3d444d", tableHeader="#151b23",
)


@dataclass(frozen=True)
class MarkdownDoc:
    html: str
    images: tuple[str, ...] = ()
    alerts: tuple[str, ...] = ()


@dataclass
class HtmlNode:
    tag: str
    attrs: Mapping[str, str] = EMPTY_ATTRS
    children: list[HtmlNode | str] = field(default_factory=list)


@dataclass
class RenderState:
    baseRawUrl: str
    baseBlobUrl: str
    isDark: bool
    expandedDetails: frozenset[str]
    alertTitles: Mapping[str, str]
    videoLabel: str
    detailsLabel: str
    colors: ThemeColors
    images: dict[str, None] = field(default_factory=dict)
    alerts: dict[str, None] = field(default_factory=dict)
    slugCounts: dict[str, int] = field(default_factory=dict)
    detailsIndex: int = 0
    hasContent: bool = False
    blockAlign: str = ""
    anchorDepth: int = 0


class QtHtmlRenderer(mistune.HTMLRenderer):
    def block_quote(self, text: str) -> str:
        match = ALERT_PREFIX_RE.match(text)
        if not match:
            return f"<blockquote>\n{text}</blockquote>\n"

        kind = match.group(1).lower()
        rest = text[match.end():]
        if not match.group(0).rstrip().endswith("</p>"):
            rest = "<p>" + rest
        return f'<blockquote data-alert="{kind}">\n{rest}</blockquote>\n'


def buildTaskListItem(_renderer: mistune.BaseRenderer, text: str, checked: bool = False) -> str:
    # QTextDocument drops <input type="checkbox">, so emit visible unicode glyphs.
    marker = "☑ " if checked else "☐ "
    body = text.replace("<p>", "<p>" + marker, 1) if text.startswith("<p>") else marker + text
    return f"<li>{body}</li>\n"


MARKDOWN_PARSER = mistune.create_markdown(
    renderer=QtHtmlRenderer(escape=False),
    plugins=["strikethrough", "table", "task_lists", "url"],
)
MARKDOWN_PARSER.renderer.register("table", lambda _r, text: f'<table class="md-table">\n{text}</table>\n')
MARKDOWN_PARSER.renderer.register("task_list_item", buildTaskListItem)


class HtmlTreeBuilder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = HtmlNode("root")
        self._stack: list[HtmlNode] = [self.root]
        self._dropDepth = 0

    def _buildAttrs(self, attrs: list[tuple[str, str | None]]) -> Mapping[str, str]:
        if not attrs:
            return EMPTY_ATTRS
        return {
            name.lower(): ("" if value is None else value)
            for name, value in attrs
            if name and not name.lower().startswith("on")
        }

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]], *, isVoid: bool = False) -> None:
        tag = tag.lower()
        isVoid = isVoid or tag in VOID_TAGS
        if self._dropDepth > 0:
            if not isVoid:
                self._dropDepth += 1
            return
        if tag in DROP_SUBTREE_TAGS:
            if not isVoid:
                self._dropDepth = 1
            return

        node = HtmlNode(tag, self._buildAttrs(attrs))
        self._stack[-1].children.append(node)
        if not isVoid:
            self._stack.append(node)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs, isVoid=True)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if self._dropDepth > 0:
            if tag not in VOID_TAGS:
                self._dropDepth -= 1
            return
        for idx in range(len(self._stack) - 1, 0, -1):
            if self._stack[idx].tag == tag:
                del self._stack[idx:]
                return

    def handle_data(self, data: str) -> None:
        if self._dropDepth == 0 and data:
            self._stack[-1].children.append(data)


def rewriteUrl(rawUrl: str, baseUrl: str, *, allowDataImage: bool = False) -> str:
    cleaned = CONTROL_CHARS_RE.sub("", rawUrl).strip()
    if not cleaned:
        return ""
    if cleaned.startswith("#"):
        return cleaned
    allowed = SAFE_IMAGE_SCHEMES if allowDataImage else SAFE_LINK_SCHEMES
    parts = urlsplit(cleaned)
    if parts.scheme.lower() not in allowed and not (allowDataImage and DATA_IMAGE_RE.match(cleaned)):
        return ""
    if parts.scheme or parts.netloc:
        return "https:" + cleaned if cleaned.startswith("//") else cleaned
    if not baseUrl:
        return cleaned
    # Repo-rooted paths like "/docs/a.png" in GitHub READMEs resolve against the repo root.
    joined = urljoin(baseUrl, cleaned.lstrip("/"))
    return joined if urlsplit(joined).scheme.lower() in allowed else ""


def toPlainText(node: HtmlNode | str) -> str:
    return node if isinstance(node, str) else "".join(toPlainText(c) for c in node.children)


def buildAttrs(tag: str, attrs: Mapping[str, str]) -> str:
    if not attrs or not (allowed := ALLOWED_ATTRS.get(tag)):
        return ""
    return "".join(
        f' {key}="{html.escape(value, quote=True)}"'
        for key, value in attrs.items()
        if key in allowed and (key not in ("width", "height") or value.strip())
    )


def buildVideoCard(url: str, label: str, colors: ThemeColors) -> str:
    escapedUrl = html.escape(url, quote=True)
    return (
        '<table width="100%" cellspacing="0" cellpadding="10" '
        'style="border-collapse: collapse; margin-top: 8px; margin-bottom: 8px;">'
        f'<tr><td style="background-color: {colors.surface}; border: 1px solid {colors.border};">'
        f'<a href="{escapedUrl}" style="color: {colors.link}; text-decoration: none;">'
        f'<b>▶&nbsp;{html.escape(label)}</b></a>'
        f'<br/><span style="color: {colors.muted}; font-size: 12px;">{escapedUrl}</span>'
        "</td></tr></table>\n"
    )


def iterTableCells(node: HtmlNode):
    for child in node.children:
        if not isinstance(child, HtmlNode):
            continue
        if child.tag in ("td", "th"):
            yield child
        elif child.tag in ("thead", "tbody", "tfoot", "tr"):
            yield from iterTableCells(child)


def hasImage(node: HtmlNode) -> bool:
    for child in node.children:
        if not isinstance(child, HtmlNode):
            continue
        if child.tag in ("img", "picture"):
            return True
        if child.tag not in ("table", "pre", "code") and hasImage(child):
            return True
    return False


def serializeChildren(children: list[HtmlNode | str], state: RenderState) -> str:
    return "".join(serializeNode(c, state) for c in children)


def serializeImage(attrs: Mapping[str, str], state: RenderState) -> str:
    cleaned = CONTROL_CHARS_RE.sub("", attrs.get("src", "")).strip()
    parts = urlsplit(cleaned)
    fragment = parts.fragment.lower()
    if fragment in ("gh-dark-mode-only", "gh-light-mode-only"):
        if (fragment == "gh-dark-mode-only") != state.isDark:
            return ""
        cleaned = urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, ""))

    imageUrl = rewriteUrl(cleaned, state.baseRawUrl, allowDataImage=True)
    if not imageUrl:
        return ""
    state.hasContent = True
    isRemote = imageUrl.startswith(("http://", "https://"))
    if isRemote:
        state.images[imageUrl] = None

    safeAttrs = dict(attrs)
    safeAttrs["src"] = imageUrl
    # QTextDocument parses "320px" or "100%" on <img> as invalid (-2); only bare numbers work.
    for dim in ("width", "height"):
        if dim in safeAttrs:
            match = PIXEL_LENGTH_RE.match(safeAttrs[dim].strip())
            if match and (number := round(float(match.group(1)))) > 0:
                safeAttrs[dim] = str(number)
            else:
                safeAttrs.pop(dim, None)
    imgTag = f"<img{buildAttrs('img', safeAttrs)} />"
    if isRemote and state.anchorDepth == 0:
        return f'<a href="{html.escape(imageUrl, quote=True)}">{imgTag}</a>'
    return imgTag


def serializePicture(node: HtmlNode, state: RenderState) -> str:
    wantedScheme = "dark" if state.isDark else "light"
    matchedSrc = ""
    fallbackImg: HtmlNode | None = None

    for child in node.children:
        if not isinstance(child, HtmlNode):
            continue
        if child.tag == "source" and not matchedSrc:
            match = MEDIA_SCHEME_RE.search(child.attrs.get("media", ""))
            if match and match.group(1).lower() == wantedScheme:
                for candidate in child.attrs.get("srcset", "").split(","):
                    if tokens := candidate.strip().split():
                        matchedSrc = tokens[0]
                        break
        elif child.tag == "img" and fallbackImg is None:
            fallbackImg = child

    if fallbackImg is None:
        return serializeImage({"src": matchedSrc}, state) if matchedSrc else ""
    attrs = dict(fallbackImg.attrs)
    if matchedSrc:
        attrs["src"] = matchedSrc
    return serializeImage(attrs, state)


def serializeDetails(node: HtmlNode, state: RenderState) -> str:
    state.hasContent = True
    colors = state.colors
    detailId = f"details-{state.detailsIndex}"
    state.detailsIndex += 1

    summaryNode: HtmlNode | None = None
    bodyChildren: list[HtmlNode | str] = []
    for child in node.children:
        if summaryNode is None and isinstance(child, HtmlNode) and child.tag == "summary":
            summaryNode = child
        else:
            bodyChildren.append(child)

    fallbackSummary = html.escape(state.detailsLabel)
    if summaryNode is not None:
        state.anchorDepth += 1
        try:
            summaryHtml = serializeChildren(summaryNode.children, state).strip() or fallbackSummary
        finally:
            state.anchorDepth -= 1
    else:
        summaryHtml = fallbackSummary

    isExpanded = detailId in state.expandedDetails
    arrow = "▼" if isExpanded else "▶"
    headerRow = (
        f'<tr><td style="background-color: {colors.surface}; '
        f'border: 1px solid {colors.border}; padding: 6px 10px;">'
        f'<a href="details://toggle/{detailId}" '
        f'style="color: {colors.text}; text-decoration: none;">'
        f"<b>{arrow}&nbsp;{summaryHtml}</b></a></td></tr>"
    )
    bodyRow = ""
    if isExpanded:
        bodyHtml = serializeChildren(bodyChildren, state).strip()
        bodyRow = (
            f'<tr><td style="border: 1px solid {colors.border}; '
            f'border-top: none; padding: 8px 12px;">{bodyHtml}</td></tr>'
        )
    return (
        '<table width="100%" cellspacing="0" cellpadding="0" '
        'style="border-collapse: collapse; margin-top: 8px; margin-bottom: 8px;">'
        f"{headerRow}{bodyRow}</table>\n"
    )


def serializeVideo(node: HtmlNode, state: RenderState) -> str:
    rawSrc = node.attrs.get("src", "") or next(
        (c.attrs["src"] for c in node.children if isinstance(c, HtmlNode) and c.tag == "source" and c.attrs.get("src")),
        "",
    )
    videoUrl = rewriteUrl(rawSrc, state.baseRawUrl)
    if not videoUrl:
        return ""
    state.hasContent = True
    label = toPlainText(node).strip() or node.attrs.get("title", "").strip() or state.videoLabel
    return buildVideoCard(videoUrl, label, state.colors)


def serializeBlockquote(node: HtmlNode, state: RenderState) -> str:
    state.hasContent = True
    colors = state.colors
    alertKind = node.attrs.get("data-alert", "").lower()
    innerHtml = serializeChildren(node.children, state)

    if alertKind in ALERT_COLORS:
        state.alerts[alertKind] = None
        color = ALERT_COLORS[alertKind][1 if state.isDark else 0]
        title = state.alertTitles.get(alertKind, alertKind.capitalize())
        return (
            '<table width="100%" cellspacing="0" cellpadding="0" '
            'style="border-collapse: collapse; margin-top: 8px; margin-bottom: 12px;">'
            f'<tr><td style="border-left: 4px solid {color}; padding: 6px 12px 2px 14px;">'
            f'<p style="margin-top: 0; margin-bottom: 6px; color: {color};">'
            f'<img src="alert:{alertKind}" width="16" height="16" />&nbsp;<b>{html.escape(title)}</b></p>'
            f"{innerHtml}</td></tr></table>\n"
        )

    return (
        '<table width="100%" cellspacing="0" cellpadding="0" '
        'style="border-collapse: collapse; margin-top: 8px; margin-bottom: 12px;">'
        f'<tr><td style="border-left: 3px solid {colors.headingBorder}; padding: 2px 0 2px 14px; '
        f'color: {colors.muted};">{innerHtml}</td></tr></table>\n'
    )


def serializeCodeBlock(node: HtmlNode, state: RenderState) -> str:
    state.hasContent = True
    colors = state.colors
    codeText = html.escape(toPlainText(node).rstrip("\r\n"))
    return (
        '<table width="100%" cellspacing="0" cellpadding="0" '
        'style="border-collapse: collapse; margin-top: 8px; margin-bottom: 14px;">'
        f'<tr><td style="background-color: {colors.surface}; '
        f'border: 1px solid {colors.border}; padding: 12px 16px;">'
        f'<pre style="margin: 0; font-family: {CODE_FONT_FAMILY}; '
        f'font-size: 13px; line-height: 150%; white-space: pre-wrap;">{codeText}</pre>'
        "</td></tr></table>\n"
    )


def serializeHeading(node: HtmlNode, state: RenderState) -> str:
    tag = node.tag
    isFirst = not state.hasContent
    state.hasContent = True

    base = SLUG_STRIP_RE.sub("", toPlainText(node).strip().lower()).replace(" ", "-") or "section"
    count = state.slugCounts.get(base, 0)
    state.slugCounts[base] = count + 1
    slug = base if count == 0 else f"{base}-{count}"

    inner = serializeChildren(node.children, state)
    anchor = f'<a name="{html.escape(slug, quote=True)}"></a>'
    align = node.attrs.get("align", "").strip() or state.blockAlign

    if tag in ("h1", "h2"):
        topMargin = "0" if isFirst else "24px"
        bottomMargin = "14px" if tag == "h1" else "12px"
        padBottom = "6px" if tag == "h1" else "5px"
        alignAttr = f' align="{html.escape(align, quote=True)}"' if align else ""
        return (
            '<table width="100%" cellspacing="0" cellpadding="0" '
            f'style="border-collapse: collapse; margin-top: {topMargin}; margin-bottom: {bottomMargin};">'
            f'<tr><td{alignAttr} style="border-bottom: 1px solid {state.colors.headingBorder}; '
            f'padding-bottom: {padBottom};">'
            f'<{tag}{alignAttr} style="margin: 0;">{anchor}{inner}</{tag}>'
            "</td></tr></table>\n"
        )

    attrs = dict(node.attrs)
    if align and "align" not in attrs:
        attrs["align"] = align
    style = ' style="margin-top: 0;"' if isFirst else ""
    return f"<{tag}{buildAttrs(tag, attrs)}{style}>{anchor}{inner}</{tag}>"


def extractVideoUrl(node: HtmlNode) -> str:
    significant = [c for c in node.children if not (isinstance(c, str) and not c.strip())]
    if len(significant) != 1 or not isinstance(only := significant[0], HtmlNode) or only.tag != "a":
        return ""
    href = CONTROL_CHARS_RE.sub("", only.attrs.get("href", "")).strip()
    if not href or toPlainText(only).strip() != href:
        return ""
    if GITHUB_ASSET_RE.match(href):
        return href
    parts = urlsplit(href)
    return href if parts.scheme.lower() in ("http", "https") and VIDEO_EXT_RE.search(parts.path) else ""


def serializeNode(node: HtmlNode | str, state: RenderState) -> str:
    if isinstance(node, str):
        if node.strip():
            state.hasContent = True
        return html.escape(node)

    tag = node.tag
    if tag == "root":
        return serializeChildren(node.children, state)
    if tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
        return serializeHeading(node, state)
    if tag in ("div", "center"):
        align = "center" if tag == "center" else node.attrs.get("align", "").strip()
        prevAlign = state.blockAlign
        if align:
            state.blockAlign = align
        try:
            inner = serializeChildren(node.children, state)
        finally:
            state.blockAlign = prevAlign
        if tag == "center":
            return f'<div align="center">{inner}</div>'
        return f"<div{buildAttrs('div', node.attrs)}>{inner}</div>"

    if tag == "picture":
        return serializePicture(node, state)
    if tag == "img":
        return serializeImage(node.attrs, state)
    if tag == "details":
        return serializeDetails(node, state)
    if tag == "video":
        return serializeVideo(node, state)
    if tag == "blockquote":
        return serializeBlockquote(node, state)
    if tag == "pre":
        return serializeCodeBlock(node, state)
    if tag == "kbd":
        state.hasContent = True
        return f"<code>{serializeChildren(node.children, state)}</code>"
    if tag == "p":
        state.hasContent = True
        if videoUrl := extractVideoUrl(node):
            return buildVideoCard(videoUrl, state.videoLabel, state.colors)
        inner = serializeChildren(node.children, state)
        # QTextDocument proportional line-height multiplies inline image height, creating huge blank gaps.
        style = ' style="line-height: 100%;"' if hasImage(node) else ""
        return f"<p{buildAttrs('p', node.attrs)}{style}>{inner}</p>"

    if tag == "a":
        attrs: dict[str, str] = {}
        if href := rewriteUrl(node.attrs.get("href", ""), state.baseBlobUrl):
            attrs["href"] = href
        if anchorName := node.attrs.get("name") or node.attrs.get("id") or "":
            attrs["name"] = anchorName
        if "title" in node.attrs:
            attrs["title"] = node.attrs["title"]
        if not attrs:
            return serializeChildren(node.children, state)
        state.anchorDepth += 1
        try:
            inner = serializeChildren(node.children, state)
        finally:
            state.anchorDepth -= 1
        return f"<a{buildAttrs('a', attrs)}>{inner}</a>"

    if tag == "table":
        state.hasContent = True
        attrs = dict(node.attrs)
        hasHeader = False
        hasPercentWidth = False
        for cell in iterTableCells(node):
            if cell.tag == "th":
                hasHeader = True
            if cell.attrs.get("width", "").strip().endswith("%"):
                hasPercentWidth = True
            if hasHeader and hasPercentWidth:
                break
        if hasHeader and "class" not in attrs:
            attrs["class"] = "md-table"
        if hasPercentWidth and "width" not in attrs:
            attrs["width"] = "100%"
        if "class" not in attrs and "cellpadding" not in attrs:
            attrs["cellpadding"] = "6"
        return f"<table{buildAttrs('table', attrs)}>{serializeChildren(node.children, state)}</table>"

    if tag in VOID_TAGS:
        if tag == "hr":
            state.hasContent = True
        return f"<{tag} />" if tag in ("br", "hr") else ""

    if tag in ("ul", "ol", "dl"):
        state.hasContent = True
    inner = serializeChildren(node.children, state)
    return f"<{tag}{buildAttrs(tag, node.attrs)}>{inner}</{tag}>" if tag in PASSTHROUGH_TAGS else inner


def toQtHtml(
    text: str,
    *,
    baseRawUrl: str = "",
    baseBlobUrl: str = "",
    isDark: bool = False,
    linkColor: str = "",
    expandedDetails: frozenset[str] = frozenset(),
    alertTitles: Mapping[str, str] | None = None,
    videoLabel: str = "Play video in browser",
    detailsLabel: str = "Details",
) -> MarkdownDoc:
    if not text:
        return MarkdownDoc(html="")

    builder = HtmlTreeBuilder()
    builder.feed(str(MARKDOWN_PARSER(text)))
    builder.close()

    baseColors = DARK_COLORS if isDark else LIGHT_COLORS
    colors = replace(baseColors, link=linkColor) if linkColor else baseColors
    state = RenderState(
        baseRawUrl=f"{s}/" if (s := baseRawUrl.strip()) and not s.endswith("/") else s,
        baseBlobUrl=f"{s}/" if (s := baseBlobUrl.strip()) and not s.endswith("/") else s,
        isDark=isDark,
        expandedDetails=expandedDetails,
        alertTitles=alertTitles or EMPTY_ATTRS,
        videoLabel=videoLabel,
        detailsLabel=detailsLabel,
        colors=colors,
    )
    bodyHtml = serializeNode(builder.root, state)
    stylesheet = (
        "<style>"
        f"body {{ font-size: 14px; color: {colors.text}; }}"
        f"a {{ color: {colors.link}; text-decoration: none; }}"
        "h1 { font-size: 24px; font-weight: 600; }"
        "h2 { font-size: 19px; font-weight: 600; }"
        "h3 { font-size: 16px; font-weight: 600; margin-top: 20px; margin-bottom: 8px; }"
        "h4, h5 { font-size: 14px; font-weight: 600; margin-top: 16px; margin-bottom: 8px; }"
        f"h6 {{ font-size: 14px; font-weight: 600; margin-top: 16px; margin-bottom: 8px; color: {colors.muted}; }}"
        "p { margin-top: 0; margin-bottom: 12px; line-height: 160%; }"
        "ul, ol { margin-top: 0; margin-bottom: 12px; }"
        "li { margin-top: 2px; margin-bottom: 2px; line-height: 160%; }"
        f"code {{ font-family: {CODE_FONT_FAMILY}; font-size: 13px; background-color: {colors.codeInline}; }}"
        f"hr {{ height: 1px; background-color: {colors.headingBorder}; border: none; margin: 20px 0; }}"
        "table.md-table { border-collapse: collapse; margin-top: 8px; margin-bottom: 14px; }"
        f"table.md-table th, table.md-table td {{ border: 1px solid {colors.border}; padding: 6px 12px; }}"
        f"table.md-table th {{ background-color: {colors.tableHeader}; font-weight: 600; }}"
        f"sub, sup {{ color: {colors.muted}; }}"
        "</style>"
    )
    return MarkdownDoc(
        html=f"<html><head>{stylesheet}</head><body>{bodyHtml}</body></html>",
        images=tuple(state.images),
        alerts=tuple(state.alerts),
    )
