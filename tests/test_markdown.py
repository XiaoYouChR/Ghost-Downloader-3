from __future__ import annotations

from app.markdown import toQtHtml

BASE_RAW = "https://raw.githubusercontent.com/SaKuraSamui/Ghost-Downloader-for-NAS/main"
BASE_BLOB = "https://github.com/SaKuraSamui/Ghost-Downloader-for-NAS/blob/main"


def test_render_github_readme_tables_and_relative_urls():
    readme = """
<div align="center">
  <img src="fpk/ICON_256.PNG" width="96" height="96" alt="Logo" />
  <h1>飞牛 NAS 互联</h1>
  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPLv3-green" /></a>
    <a href="./docs/guide.md#setup">Guide</a>
    <a href="#install">Section</a>
    <a href="mailto:dev@example.com">Mail</a>
  </p>
</div>

![Local](./docs/images/shot.png)
![Rooted](/docs/images/root.png)
~~deprecated~~

- [x] Done item
- [ ] Open item

| Name | Value |
| --- | --- |
| A | `1` |

<table>
  <tr><th>Key</th><th>Value</th></tr>
  <tr><td>Host</td><td>127.0.0.1</td></tr>
</table>

<table>
  <tr>
    <td width="50%" align="center"><img src="docs/images/desktop.png" alt="Desktop" /><br /><sub><b>桌面端推送</b></sub></td>
    <td width="50%" align="center"><img src="docs/images/nas.png" alt="NAS" /><br /><sub><b>飞牛端管理</b></sub></td>
  </tr>
</table>
"""
    doc = toQtHtml(readme, baseRawUrl=BASE_RAW, baseBlobUrl=BASE_BLOB)

    assert '<div align="center">' in doc.html
    assert "<sub><b>桌面端推送</b></sub>" in doc.html
    assert f'href="{BASE_BLOB}/LICENSE"' in doc.html
    assert f'href="{BASE_BLOB}/docs/guide.md#setup"' in doc.html
    assert 'href="#install"' in doc.html
    assert 'href="mailto:dev@example.com"' in doc.html
    assert "<del>deprecated</del>" in doc.html
    assert "<input" not in doc.html and "☑ Done item" in doc.html and "☐ Open item" in doc.html
    assert doc.html.count('class="md-table"') == 2
    assert '<table width="100%" cellpadding="6">' in doc.html
    assert doc.images == (
        f"{BASE_RAW}/fpk/ICON_256.PNG",
        "https://img.shields.io/badge/license-GPLv3-green",
        f"{BASE_RAW}/docs/images/shot.png",
        f"{BASE_RAW}/docs/images/root.png",
        f"{BASE_RAW}/docs/images/desktop.png",
        f"{BASE_RAW}/docs/images/nas.png",
    )


def test_select_theme_images_from_picture_and_fragments():
    md = """
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/ui-dark.webp 2x" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/ui-light.webp" />
  <img src="docs/images/ui-fallback.webp" width="320" alt="Preview" />
</picture>

![Dark](docs/logo-dark.png#gh-dark-mode-only)
![Light](docs/logo-light.png#gh-light-mode-only)
"""
    darkDoc = toQtHtml(md, baseRawUrl=BASE_RAW, isDark=True)
    lightDoc = toQtHtml(md, baseRawUrl=BASE_RAW, isDark=False)

    assert "<picture" not in darkDoc.html and "<source" not in darkDoc.html
    assert 'width="320"' in darkDoc.html
    assert darkDoc.images == (f"{BASE_RAW}/docs/images/ui-dark.webp", f"{BASE_RAW}/docs/logo-dark.png")
    assert lightDoc.images == (f"{BASE_RAW}/docs/images/ui-light.webp", f"{BASE_RAW}/docs/logo-light.png")


def test_wrap_standalone_images_and_normalize_dimensions():
    md = """
![Standalone](https://example.com/shot.png)
[![Badge](https://img.shields.io/badge/test-pass-green)](https://example.com/repo)
<a href="https://example.com/releases"><img src="https://example.com/badge.svg" /></a>
![InlineData](data:image/png;base64,iVBORw0KGgo=)
<img src="https://example.com/sized.png" width="320px" height="50%" />
"""
    doc = toQtHtml(md)

    assert (
        '<p style="line-height: 100%;">'
        '<a href="https://example.com/shot.png">'
        '<img src="https://example.com/shot.png" alt="Standalone" /></a>'
        in doc.html
    )
    assert '<a href="https://example.com/repo"><img src="https://img.shields.io/badge/test-pass-green" alt="Badge" /></a>' in doc.html
    assert '<a href="https://example.com/releases"><img src="https://example.com/badge.svg" /></a>' in doc.html
    assert 'href="https://img.shields.io/badge/test-pass-green"' not in doc.html
    assert 'href="https://example.com/badge.svg"' not in doc.html
    assert '<a href="data:image/png' not in doc.html
    assert 'src="https://example.com/sized.png" width="320"' in doc.html
    assert "height=" not in doc.html


def test_render_alerts_with_nested_code_blocks():
    md = """
> [!NOTE]
> First note line.
>
> ```python
> print("<ok>")
> ```

> [!WARNING]
>
> Watch out for breaking changes.

> [!CAUTION] Single-line caution.
"""
    doc = toQtHtml(md, alertTitles={"note": "备注", "warning": "警告", "caution": "注意"})

    assert doc.alerts == ("note", "warning", "caution")
    assert 'src="alert:note"' in doc.html
    assert "<b>备注</b>" in doc.html and "<b>警告</b>" in doc.html and "<b>注意</b>" in doc.html
    assert "print(&quot;&lt;ok&gt;&quot;)" in doc.html
    assert not any(tag in doc.html for tag in ("[!NOTE]", "[!WARNING]", "[!CAUTION]"))


def test_toggle_details_by_expanded_ids():
    md = """
<details>
<summary>高级配置</summary>

Hidden **body** with ![pic](docs/detail.png)

</details>
"""
    collapsed = toQtHtml(md, baseRawUrl=BASE_RAW)
    expanded = toQtHtml(md, baseRawUrl=BASE_RAW, expandedDetails=frozenset({"details-0"}))

    assert 'href="details://toggle/details-0"' in collapsed.html
    assert "▶&nbsp;高级配置" in collapsed.html
    assert "Hidden" not in collapsed.html and collapsed.images == ()

    assert "▼&nbsp;高级配置" in expanded.html
    assert "<strong>body</strong>" in expanded.html
    assert expanded.images == (f"{BASE_RAW}/docs/detail.png",)


def test_render_video_cards_and_keep_attachment_images():
    md = """
<video src="docs/demo.mp4" controls>Demo Walkthrough</video>

https://github.com/user-attachments/assets/d97dc8c9-f320-4645-8dcd-0d9dc4cf2eab

![Demo GIF](https://github.com/user-attachments/assets/6763c9e0-cd5d-450e-80f5-1e22adcff36e)
"""
    doc = toQtHtml(md, baseRawUrl=BASE_RAW, videoLabel="在浏览器中播放视频")

    assert "<video" not in doc.html
    assert f'href="{BASE_RAW}/docs/demo.mp4"' in doc.html
    assert "▶&nbsp;Demo Walkthrough" in doc.html
    assert 'href="https://github.com/user-attachments/assets/d97dc8c9-f320-4645-8dcd-0d9dc4cf2eab"' in doc.html
    assert "▶&nbsp;在浏览器中播放视频" in doc.html
    assert doc.images == ("https://github.com/user-attachments/assets/6763c9e0-cd5d-450e-80f5-1e22adcff36e",)


def test_inject_heading_anchors_with_deduplication_and_alignment():
    md = """
# Quick Start
## 安装步骤
## Quick Start

<div align="center">
  <h1>Centered Title</h1>
</div>
"""
    doc = toQtHtml(md)

    assert '<a name="quick-start"></a>' in doc.html
    assert '<a name="安装步骤"></a>' in doc.html
    assert '<a name="quick-start-1"></a>' in doc.html
    assert "margin-top: 0;" in doc.html and "margin-top: 24px;" in doc.html
    assert '<h1 align="center"' in doc.html


def test_strip_unsafe_tags_events_and_javascript_urls():
    md = """
<script>alert("xss")</script>
<style>body { display: none; }</style>
<iframe src="https://evil.example/frame"></iframe>
<img src="https://example.com/a.png" onerror="alert(1)" onclick="steal()" />
<img src="javascript:alert(1)" />
<a href="java\tscript:alert(1)" onmouseover="evil()">Bad Link</a>

```html
<script>safeExample()</script>
```
"""
    doc = toQtHtml(md)

    for forbidden in ("<script>", 'alert("xss")', "display: none", "<iframe", "onerror", "onclick", "onmouseover", "<a>Bad Link</a>"):
        assert forbidden not in doc.html
    assert "javascript:" not in doc.html.lower()
    assert "Bad Link" in doc.html
    assert doc.images == ("https://example.com/a.png",)
    assert "&lt;script&gt;safeExample()&lt;/script&gt;" in doc.html
