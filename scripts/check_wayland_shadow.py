"""Run on GNOME Wayland: python -m scripts.check_wayland_shadow."""

import os
import re
import subprocess
import sys
from math import ceil

from PySide6.QtWidgets import QLabel


class PaintProbe(QLabel):
    paints = 0

    def paintEvent(self, event):
        self.paints += 1
        super().paintEvent(event)


def showWindows() -> None:
    from PySide6.QtCore import QTimer, Qt
    from PySide6.QtWidgets import QApplication
    from qframelesswindow import FramelessDialog, FramelessWindow

    from app.view.qfw_patch import patchLinuxFrameless

    def failMemfd(*args, **kwargs):
        raise OSError("test: no memfd available")

    if "--no-memfd" in sys.argv:
        os.memfd_create = failMemfd

    app = QApplication([])
    app.setQuitOnLastWindowClosed(False)
    patchLinuxFrameless()
    windows = (FramelessWindow(), FramelessDialog())
    for index, window in enumerate(windows):
        window.setWindowTitle(f"Ghost Downloader Shadow Check {index + 1}")
        window.resize(320 + index * 40, 220 + index * 30)
        window.show()

    if "--legacy" in sys.argv or "--no-memfd" in sys.argv:
        def checkLegacy() -> None:
            assert all(window.isVisible() and window.graphicsEffect() is None
                       and not window.testAttribute(Qt.WidgetAttribute.WA_TranslucentBackground) for window in windows)
            if "--legacy" in sys.argv:
                assert "app.platform.wayland_shadow" not in sys.modules
            print(f"{app.platformName()}: no custom decoration", flush=True)
            app.quit()

        QTimer.singleShot(300, checkLegacy)
        QTimer.singleShot(1500, lambda: app.exit(1))
        sys.exit(app.exec())

    progress = PaintProbe("0%", windows[0])
    sibling = PaintProbe("file", windows[0])
    for label, top in ((progress, 60), (sibling, 110)):
        label.setGeometry(20, top, 80, 30)
        label.show()

    def updateProgress() -> None:
        progress.paints = sibling.paints = 0
        progress.setText("50%")

    def resize() -> None:
        assert progress.paints and not sibling.paints, "progress must repaint only its own area"
        print("SHADOW_RESIZE", file=sys.stderr, flush=True)
        windows[0].resize(440, 300)

    def hide() -> None:
        print("SHADOW_HIDE", file=sys.stderr, flush=True)
        windows[1].hide()

    def show() -> None:
        print("SHADOW_SHOW", file=sys.stderr, flush=True)
        windows[1].show()

    def maximize() -> None:
        print("SHADOW_MAXIMIZE", file=sys.stderr, flush=True)
        windows[0].showMaximized()

    def restore() -> None:
        print("SHADOW_RESTORE", file=sys.stderr, flush=True)
        windows[0].showNormal()

    def recreate() -> None:
        print("SHADOW_RECREATE", file=sys.stderr, flush=True)
        windows[0].destroy()
        windows[0].show()

    def checkCorners(window, rounded: bool) -> None:
        image = window.backingStore().paintDevice()
        size = image.size()
        corners = ((0, 0), (size.width() - 1, 0), (0, size.height() - 1), (size.width() - 1, size.height() - 1))
        expected = 0 if rounded else 255
        assert all(image.pixelColor(x, y).alpha() == expected for x, y in corners), (window.windowTitle(), expected)
        assert image.pixelColor(size.width() // 2, size.height() // 2).alpha() == 255, "window body must stay opaque"
        if rounded:
            radius = ceil(12 * window.devicePixelRatioF())
            assert any(0 < image.pixelColor(x, y).alpha() < 255
                       for x in range(radius) for y in range(radius)), "corner must be antialiased"
        assert window.windowHandle().mask().isEmpty() != rounded, "rounded corners should be click-through"

    def runStage(action, checks) -> None:
        try:
            for index, rounded in checks:
                checkCorners(windows[index], rounded)
            action()
        except AssertionError as error:
            print(f"Corner check failed: {error}", file=sys.stderr, flush=True)
            app.exit(1)
            return

    stages = (
        (updateProgress, ((0, True), (1, True))), (resize, ()), (hide, ((0, True),)), (show, ()),
        (maximize, ((1, True),)), (restore, ((0, False),)), (recreate, ((0, True),)),
        (app.quit, ((0, True),)),
    )
    for delay, (action, checks) in enumerate(stages, 1):
        QTimer.singleShot(300 * delay, lambda action=action, checks=checks: runStage(action, checks))
    sys.exit(app.exec())


def checkProtocol() -> None:
    result = subprocess.run(
        [sys.executable, "-m", "scripts.check_wayland_shadow", "--windows"],
        env={**os.environ, "QT_QPA_PLATFORM": "wayland", "WAYLAND_DEBUG": "client"},
        capture_output=True, text=True, timeout=15,
    )
    if result.returncode:
        sys.stderr.write(result.stderr)
        result.check_returncode()
    initial, resize, hide, show, maximize, restore, recreate = re.split(
        r"SHADOW_(?:RESIZE|HIDE|SHOW|MAXIMIZE|RESTORE|RECREATE)\n", result.stderr,
    )
    surfaces = re.findall(r"get_subsurface\(new id wl_subsurface#(\d+), wl_surface#(\d+), wl_surface#(\d+)\)", initial)
    parents = {parent for _, _, parent in surfaces}
    assert len(parents) == 2, "both frameless windows must get a shadow"
    assert initial.count(".place_below(") == 16, "shadows must stay below the content"
    for child in re.findall(r"get_subsurface\(new id wl_subsurface#\d+, wl_surface#(\d+),", initial):
        match = re.search(rf"wl_surface#{child}\.set_input_region\(wl_region#(\d+)\)", initial)
        assert match, f"shadow {child} must set its input region"
        creation = initial.rfind(f".create_region(new id wl_region#{match[1]})", 0, match.start())
        assert creation != -1, f"shadow {child} must use a real input region"
        assert f"wl_region#{match[1]}.add(" not in initial[creation:match.start()], (
            f"shadow {child} must be click-through"
        )
    for parent in parents:
        assert initial.rfind(f"wl_surface#{parent}.commit()") > initial.rfind(f".place_below(wl_surface#{parent})"), (
            f"window {parent} must commit its shadow surfaces"
        )
    scale = float(os.environ.get("QT_SCALE_FACTOR", "1"))
    for trace, width, height in ((initial, 320, 220), (resize, 440, 300)):
        width, height = round(width * scale), round(height * scale)
        assert f"set_window_geometry(0, 0, {width}, {height})" in trace, "geometry must exclude shadows"
        assert re.search(rf"\.set_position\({width}, -?\d+\)", trace), "shadow must line up with the right edge"
        assert re.search(rf"\.set_position\(-?\d+, {height}\)", trace), "shadow must line up with the bottom edge"
    dialogTiles = {sub for sub, _, _ in surfaces if f"wl_subsurface#{sub}.destroy()" in hide}
    assert len(dialogTiles) == show.count(".get_subsurface(") == 8, "the dialog must release and recreate all eight tiles"
    mainTiles = [(child, parent) for sub, child, parent in surfaces if sub not in dialogTiles]
    for child, parent in mainTiles:
        for trace, buffer in ((maximize, "nil"), (restore, r"wl_buffer#\d+")):
            attach = re.search(rf"wl_surface#{child}\.attach\({buffer}, 0, 0\)", trace)
            assert attach, f"shadow {child} must track maximize/restore"
            commit = trace.find(f"wl_surface#{child}.commit()", attach.end())
            assert attach.end() <= commit < trace.rfind(f"wl_surface#{parent}.commit()"), (
                f"shadow {child} must commit before its parent {parent}"
            )
    assert all(f"wl_subsurface#{sub}.destroy()" in recreate for sub, _, _ in surfaces if sub not in dialogTiles)
    assert recreate.count(".get_subsurface(") == 8, "the rebuilt native window must have eight shadow tiles"
    print("GNOME Wayland: rounded pixels, shadow lifecycle, geometry and native recreation OK")


if __name__ == "__main__":
    showWindows() if "--windows" in sys.argv else checkProtocol()
