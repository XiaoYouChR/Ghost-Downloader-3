from __future__ import annotations

import sys
from collections.abc import Callable
from functools import cached_property
from typing import TYPE_CHECKING

from PySide6.QtCore import QCoreApplication, QEvent, QRect, QRectF, QUrl, QTimer, Qt
from PySide6.QtGui import QColor, QIcon, QDesktopServices, QKeySequence, QPainter, QShortcut
from PySide6.QtWidgets import QApplication, QHBoxLayout, QVBoxLayout, QWidget
from qfluentwidgets import (
    MSFluentWindow, FluentIcon, NavigationItemPosition, MessageBox, Theme, DotInfoBadge, InfoBadge,
    InfoBar, InfoBarIcon, InfoBarPosition,
    SearchLineEdit, IconWidget, SubtitleLabel, isDarkTheme, CheckBox, PrimaryPushButton,
    PushButton, ToolTipFilter, TransparentToolButton, qconfig,
)
from qfluentwidgets.common import qrouter
from qfluentwidgets.common.style_sheet import updateStyleSheet
from qfluentwidgets.components.dialog_box.mask_dialog_base import MaskDialogBase

from app.config.cfg import CloseMode, cfg
from app.config.constants import DONATE_URL, FEEDBACK_URL
from app.config.paths import APP_DATA_DIR
from app.platform.desktop import raiseWindow, revealInFolder
from app.services.task_draft import TaskDraft
from app.i18n import toLocalizedError
from app.models.task import TaskError, TaskOptions, TaskStatus
from app.services.update_service import UpdateState
from app.view.components.labels import IconBodyLabel
from app.view.pages.task_page import TaskPage

if sys.platform == "darwin":
    import Cocoa
    from qframelesswindow.utils.mac_utils import getNSWindow

if TYPE_CHECKING:
    from app.models.task import Task
    from app.services.aria2_rpc import Aria2RpcService
    from app.services.browser_service import BrowserService, PairRequest
    from app.services.category_service import CategoryService
    from app.services.coroutine_runner import CoroutineRunner
    from app.services.plan import Plan
    from app.services.speed_meter import SpeedMeter
    from app.services.feature_service import FeatureService
    from app.services.market_service import MarketService
    from app.services.task_service import TaskService
    from app.services.update_service import UpdateService
    from app.view.dialogs.task_draft import TaskDraftDialog


class DropOverlay(QWidget):

    def __init__(self, parent=None):
        super().__init__(parent)
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self):
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)

        self._icon = IconWidget(FluentIcon.FOLDER_ADD, self)
        self._icon.setFixedSize(48, 48)
        self._icon.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)

        self._label = SubtitleLabel(self.tr("松开以添加任务"), self)
        self._label.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)

        self.hide()

    def _initLayout(self):
        layout = QVBoxLayout(self)
        layout.setAlignment(Qt.AlignmentFlag.AlignCenter)
        layout.addWidget(self._icon, 0, Qt.AlignmentFlag.AlignCenter)
        layout.addSpacing(8)
        layout.addWidget(self._label, 0, Qt.AlignmentFlag.AlignCenter)

    def _bind(self):
        pass

    def paintEvent(self, event):
        painter = QPainter(self)
        bgColor = QColor(0, 0, 0, 128) if isDarkTheme() else QColor(255, 255, 255, 180)
        painter.fillRect(self.rect(), bgColor)


class NavDotBadge(DotInfoBadge):

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setFixedSize(8, 8)

    def _initLayout(self) -> None:
        pass

    def _bind(self) -> None:
        pass

    def paintEvent(self, event) -> None:
        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            painter.setPen(Qt.PenStyle.NoPen)
            painter.setBrush(self._backgroundColor())
            painter.drawEllipse(QRectF(1, 1, 6, 6))


class MainWindow(MSFluentWindow):

    def __init__(
        self,
        taskService: TaskService,
        featureService: FeatureService,
        browserService: BrowserService,
        aria2RpcService: Aria2RpcService,
        categoryService: CategoryService,
        speedMeter: SpeedMeter,
        coroutineRunner: CoroutineRunner,
        plan: Plan,
        updateService: UpdateService | None = None,
        marketService: MarketService | None = None,
        parent: QWidget | None = None,
    ) -> None:
        self._isGeometryRestored = False
        self._isBackgroundEffectDirty = False
        self._macVisualEffectView = None
        self.searchEdit = None
        self._dropOverlay = None
        super().__init__(parent)
        self._taskService = taskService
        self._featureService = featureService
        self._browserService = browserService
        self._aria2RpcService = aria2RpcService
        self._categoryService = categoryService
        self._coroutineRunner = coroutineRunner
        self._speedMeter = speedMeter
        self._updateService = updateService
        self._marketService = marketService
        self._plan = plan
        self.setMicaEffectEnabled(False)
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)

        self._pages: dict[str, QWidget] = {}
        self._searchTexts: dict[str, str] = {}
        self._progressToast = None
        self._marketBadge: InfoBadge | None = None
        self._marketBadgeState: tuple[int, bool] | None = None
        self._draft = TaskDraft(self._coroutineRunner, self._featureService, self._taskService.add)
        self.searchEdit = SearchLineEdit(self.titleBar)

        self._initWidget()
        self._initLayout()
        self._bind()

    def _initWidget(self) -> None:
        self.setWindowIcon(QIcon(":/image/logo.png"))
        self.setWindowTitle("Ghost Downloader")
        self.setMinimumSize(960, 540)
        if sys.platform == "darwin" and cfg.backgroundEffect.value != "None":
            self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.titleBar.hBoxLayout.insertSpacing(2, 6)
        if sys.platform == "darwin":
            self.titleBar.hBoxLayout.insertSpacing(0, 60)

        self.searchEdit.setClearButtonEnabled(True)
        self.searchEdit.hide()
        self.searchEdit.raise_()

        self.setAcceptDrops(True)
        self._dropOverlay = DropOverlay(self)

    def _initLayout(self) -> None:
        self.navigationInterface.addItem(
            routeKey="TaskPage", icon=FluentIcon.DOWNLOAD, text=self.tr("下载任务"),
            onClick=self.showTasks, position=NavigationItemPosition.TOP,
        )
        self.navigationInterface.addItem(
            routeKey="addTaskButton", icon=FluentIcon.ADD, text=self.tr("新建任务"),
            selectable=False, onClick=lambda: self.addUrls([]), position=NavigationItemPosition.TOP,
        )
        self._updateMarketNav(cfg.showMarketInNav.value)
        self.navigationInterface.addItem(
            routeKey="SettingPage", icon=FluentIcon.SETTING, text=self.tr("设置"),
            onClick=self.showSettings, position=NavigationItemPosition.BOTTOM,
        )
        self.showTasks()

    def setupPacks(self) -> None:
        for PageClass in self._featureService.pages():
            routeKey = PageClass.__name__
            self.navigationInterface.addItem(
                routeKey=routeKey, icon=PageClass.icon,
                text=QCoreApplication.translate("PackPage", PageClass.title),
                onClick=lambda _=False, cls=PageClass, key=routeKey: self._showPage(
                    key, lambda: self._featureService.createPage(cls, parent=self),
                ),
                position=NavigationItemPosition.TOP,
            )

    def showTasks(self) -> None:
        self._showPage("TaskPage", lambda: TaskPage(
            self._taskService, self._featureService,
            self._categoryService, self._speedMeter, self._plan, parent=self,
        ))

    def showPacks(self, tab: str | None = None) -> None:
        if self._marketService is None:
            return
        from app.view.pages.pack_page import PackPage
        self._showPage("PackPage", lambda: PackPage(
            self._featureService, self._marketService, self._taskService,
            self._coroutineRunner, updateService=self._updateService, parent=self,
        ))
        if tab is not None:
            self._pages["PackPage"].showTab(tab)

    def showSettings(self) -> None:
        from app.view.pages.setting_page import createSettingPage
        self._showPage("SettingPage", lambda: createSettingPage(
            self._featureService, self._browserService, self._aria2RpcService,
            self._coroutineRunner, self._categoryService, self._taskService,
            self._updateService, onOpenPacks=self.showPacks if self._marketService is not None else None,
            parent=self,
        ))

    def _updateMarketNav(self, isVisible: bool) -> None:
        if self._marketService is None:
            return
        if isVisible:
            if "PackPage" not in self.navigationInterface.items:
                self.navigationInterface.insertItem(
                    2, routeKey="PackPage", icon=FluentIcon.APPLICATION,
                    text=self.tr("功能市场"), onClick=lambda: self.showPacks(),
                    position=NavigationItemPosition.TOP,
                )
            if self._pages.get("PackPage") is self.stackedWidget.currentWidget():
                self.navigationInterface.setCurrentItem("PackPage")
            self._refreshMarketBadge()
            return
        self._clearMarketBadge()
        if "PackPage" in self.navigationInterface.items:
            if self.navigationInterface._currentRouteKey == "PackPage":
                self.navigationInterface.setCurrentItem("TaskPage")
            self.navigationInterface.removeWidget("PackPage")

    def _clearMarketBadge(self) -> None:
        self._marketBadgeState = None
        if self._marketBadge is not None:
            self._marketBadge.hide()
            self._marketBadge.deleteLater()
            self._marketBadge = None

    def _refreshMarketBadge(self, *_args) -> None:
        if self._marketService is None or "PackPage" not in self.navigationInterface.items:
            self._clearMarketBadge()
            return
        navItem = self.navigationInterface.widget("PackPage")
        updateCount = len(self._marketService.availableUpdates())
        hasPending = (
            False if updateCount > 0
            else self._marketService.hasPendingRestart(self._featureService, self._updateService)
        )
        state = (updateCount, hasPending)
        hasBadge = updateCount > 0 or hasPending
        if (
            state == self._marketBadgeState
            and (not hasBadge or (self._marketBadge is not None and self._marketBadge.parentWidget() is navItem))
        ):
            return
        self._clearMarketBadge()
        self._marketBadgeState = state
        if updateCount > 0:
            badge = InfoBadge.attension(str(updateCount), parent=navItem)
            badge.adjustSize()
            badge.move(max(0, navItem.width() - badge.width() - 5), 5)
        elif hasPending:
            badge = NavDotBadge(parent=navItem)
            badge.move(38, 8)
        else:
            return
        badge.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        badge.show()
        self._marketBadge = badge

    def _onCurrentInterfaceChanged(self, index: int) -> None:
        widget = self.stackedWidget.widget(index)
        routeKey = widget.objectName()
        if routeKey in self.navigationInterface.items:
            self.navigationInterface.setCurrentItem(routeKey)
        qrouter.push(self.stackedWidget, routeKey)
        self._updateStackedBackground()

    def _normalBackgroundColor(self):
        if sys.platform == "darwin" and cfg.backgroundEffect.value != "None":
            if isDarkTheme():
                return QColor(0, 0, 0, 48)
            return QColor(255, 255, 255, 48)
        if self.styleSheet() == "":
            return self._darkBackgroundColor if isDarkTheme() else self._lightBackgroundColor
        return QColor(0, 0, 0, 0)

    def _showPage(self, routeKey: str, createPage: Callable[[], QWidget]) -> None:
        page = self._pages.get(routeKey)
        if page is not None and page is self.stackedWidget.currentWidget():
            return
        if page is None:
            page = createPage()
            page.setObjectName(routeKey)
            # addSubInterface 会设这个属性，懒创建绕过了它；不设时每次切页都会重刷整个内容区的样式
            page.setProperty("isStackedTransparent", False)
            self.stackedWidget.addWidget(page)
            self._pages[routeKey] = page
            if self.stackedWidget.count() == 1:
                self.stackedWidget.currentChanged.connect(self._onCurrentInterfaceChanged)
                qrouter.setDefaultRouteKey(self.stackedWidget, routeKey)
        self.switchTo(page)
        if routeKey in self.navigationInterface.items:
            self.navigationInterface.setCurrentItem(routeKey)
        self._updateSearchTarget(page)

    def _onSearchTextChanged(self, text: str) -> None:
        page = self.stackedWidget.currentWidget()
        if hasattr(page, 'setSearchText'):
            self._searchTexts[page.objectName()] = text
            page.setSearchText(text)

    def _updateSearchTarget(self, page: QWidget) -> None:
        if hasattr(page, 'searchPlaceholder'):
            self.searchEdit.setPlaceholderText(page.searchPlaceholder)
            self.searchEdit.setText(self._searchTexts.get(page.objectName(), ""))
            self.searchEdit.show()
        else:
            self.searchEdit.hide()

    def _refreshSearchEditGeometry(self) -> None:
        tb = self.titleBar
        w = min(360, tb.width() - 300)
        w = max(200, w)
        self.searchEdit.setFixedWidth(w)
        x = (tb.width() - w) // 2
        y = (tb.height() - self.searchEdit.height()) // 2
        self.searchEdit.move(x, y)

    def _onSearchShortcut(self) -> None:
        if self.searchEdit.isVisible():
            self.searchEdit.setFocus()
            self.searchEdit.selectAll()

    def _bind(self) -> None:
        self._draft.addFailed.connect(self.addTasks, owner=self)
        self._draft.parseFailed.connect(self._onDraftParseFailed, owner=self)
        cfg.themeChanged.connect(self._setTheme)
        QApplication.instance().styleHints().colorSchemeChanged.connect(self._onSystemColorSchemeChanged)
        self.searchEdit.textChanged.connect(self._onSearchTextChanged)

        QShortcut(QKeySequence.StandardKey.Find, self).activated.connect(self._onSearchShortcut)

        if self._updateService is not None:
            self._updateService.changed.connect(self._onUpdateChanged, owner=self)
        if self._marketService is not None:
            self._marketService.catalogChanged.connect(self._refreshMarketBadge, owner=self)
            self._marketService.pendingChanged.connect(self._refreshMarketBadge, owner=self)
            cfg.showMarketInNav.valueChanged.connect(self._updateMarketNav)
            cfg.disabledPacks.valueChanged.connect(self._refreshMarketBadge)

        if sys.platform == "win32":
            cfg.backgroundEffect.valueChanged.connect(self._setBackgroundEffectWin)
            self._speedMeter.speedChanged.connect(self._onSpeedChanged, owner=self)
        elif sys.platform == "darwin":
            cfg.backgroundEffect.valueChanged.connect(self._setBackgroundEffectMac)
            QShortcut(QKeySequence.StandardKey.Close, self).activated.connect(self.close)


    def addUrls(self, urls: list[str]) -> None:
        dialog = self._draftDialog
        if urls:
            dialog.addUrls(urls)
        if not dialog.isVisible():
            dialog.showMask()

    def addTasks(self, tasks: list[Task], error: TaskError | None = None) -> None:
        self._draftDialog.addParsedTasks(tasks, error)
        self._openDraftDialog()

    def _onDraftParseFailed(self, url: str, error: TaskError) -> None:
        self._openDraftDialog()

    def _openDraftDialog(self) -> None:
        dialog = self._draftDialog
        if dialog.isActive:
            return
        if sys.platform == "darwin":
            self.show()
            raiseWindow(self)
            dialog.showMask()
        else:
            dialog.showStandalone()

    def _add(self, task: Task) -> None:
        try:
            self._taskService.add(task)
        except TaskError as e:
            self.addTasks([task], e)

    @cached_property
    def _draftDialog(self) -> TaskDraftDialog:
        from app.view.dialogs.task_draft import TaskDraftDialog
        return TaskDraftDialog(
            self._draft, self._featureService, self._categoryService,
            parent=self,
        )

    def onPairRequested(self, request: PairRequest) -> None:
        content = self.tr(
            "浏览器扩展正在请求连接到 Ghost Downloader。\n\n"
            "来源: {0}\n扩展版本: {1}\n\n"
            "仅在你刚刚点击扩展里的\"自动配对\"时允许。"
        ).format(request.peerAddress, request.extensionVersion or self.tr("未知"))

        dialog = MessageBox(self.tr("浏览器扩展配对请求"), content, self)
        dialog.yesButton.setText(self.tr("允许配对"))
        dialog.cancelButton.setText(self.tr("拒绝"))
        dialog.contentLabel.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)

        if dialog.exec():
            self._browserService.approvePair(request.requestId)
        else:
            self._browserService.rejectPair(request.requestId)
        dialog.deleteLater()

    def onBrowserListenFailed(self, error: TaskError) -> None:
        self._onListenFailed(self.tr("浏览器扩展服务无法启动"), error)

    def onAria2ListenFailed(self, error: TaskError) -> None:
        self._onListenFailed(self.tr("Aria2 RPC 兼容服务无法启动"), error)

    def _onListenFailed(self, title: str, error: TaskError) -> None:
        infoBar = InfoBar(
            icon=InfoBarIcon.ERROR,
            title=title,
            content=toLocalizedError(error),
            orient=Qt.Orientation.Horizontal,
            isClosable=True,
            duration=-1,
            position=InfoBarPosition.BOTTOM_RIGHT,
            parent=self,
        )
        settingButton = PushButton(FluentIcon.SETTING, self.tr("前往设置"))
        settingButton.clicked.connect(lambda: (infoBar.close(), self.showSettings()))
        infoBar.addWidget(settingButton)
        infoBar.show()

    def onUpdateAvailable(self, info) -> None:
        if self._progressToast is not None:
            self._progressToast.deleteLater()
            self._progressToast = None

        infoBar = InfoBar(
            icon=FluentIcon.CLOUD,
            title=self.tr("检测到新版本"),
            content=self.tr("最新版本: {0}").format(info.latestVersion),
            orient=Qt.Orientation.Horizontal,
            isClosable=True,
            duration=-1,
            position=InfoBarPosition.BOTTOM_RIGHT,
            parent=self,
        )
        downloadButton = PrimaryPushButton(FluentIcon.DOWNLOAD, self.tr("立即下载"))
        if self._updateService.canSelfUpdate():
            downloadButton.clicked.connect(lambda: (infoBar.close(), self._updateService.download("app")))
        else:
            downloadButton.clicked.connect(lambda: (infoBar.close(), self._downloadBestAsset()))
        infoBar.addWidget(downloadButton)
        detailButton = PushButton(FluentIcon.CHAT, self.tr("查看详情"))
        detailButton.clicked.connect(self._showReleaseDetails)
        infoBar.addWidget(detailButton)
        sponsorButton = PushButton(FluentIcon.HEART, self.tr("请作者喝咖啡"))
        sponsorButton.clicked.connect(lambda: QDesktopServices.openUrl(QUrl(DONATE_URL)))
        infoBar.addWidget(sponsorButton)
        infoBar.show()

    def showPackUpdateReady(self, label: str) -> None:
        InfoBar.success(
            self.tr("功能包更新"),
            self.tr("{0} 将在下次启动时生效").format(label),
            duration=5000,
            position=InfoBarPosition.BOTTOM_RIGHT,
            parent=self,
        )

    def _downloadBestAsset(self) -> None:
        from app.update import fetchBestAssetUrl

        def onUrl(url):
            if url is None:
                self._showReleaseDetails()
                return
            self._coroutineRunner.submit(
                self._featureService.parse(TaskOptions(url=url)),
                done=self._add,
                owner=self,
            )

        self._coroutineRunner.submit(fetchBestAssetUrl(), done=onUrl, owner=self)

    def _onUpdateChanged(self, info) -> None:
        if info.targetId != "app":
            if info.state == UpdateState.READY:
                self._refreshMarketBadge()
            return
        if info.state not in (UpdateState.DOWNLOADING, UpdateState.READY, UpdateState.FAILED):
            return
        if self._progressToast is None:
            from app.view.components.progress_toast import ProgressToast
            self._progressToast = ProgressToast(
                onRetry=lambda: self._updateService.download("app"),
                parent=self,
            )
        self._progressToast.setInfo(info)

    def _showReleaseDetails(self) -> None:
        from app.update import fetchAssetUrl, fetchRelease
        from app.view.dialogs.release_info import ReleaseInfoDialog

        def onFetched(release):
            dialog = ReleaseInfoDialog(release, self, coroutineRunner=self._coroutineRunner)

            def onAccepted():
                asset = dialog.selectedAsset()
                if asset is None:
                    return

                def onUrl(url):
                    self._coroutineRunner.submit(
                        self._featureService.parse(TaskOptions(url=url)),
                        done=self._add,
                        owner=self,
                    )

                self._coroutineRunner.submit(
                    fetchAssetUrl(release.version, asset.name),
                    done=onUrl, owner=self,
                )

            dialog.accepted.connect(onAccepted)
            dialog.setWindowModality(Qt.WindowModality.ApplicationModal)
            dialog.show()

        self._coroutineRunner.submit(fetchRelease(), done=onFetched, owner=self)

    def onExceptionCaught(self, message: str) -> None:
        dialog = MessageBox(
            self.tr("程序发生异常"),
            self.tr("点击\"确定\"后将复制错误信息并打开反馈页面。\n\n{0}").format(message),
            self,
        )
        dialog.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        dialog.setWindowModality(Qt.WindowModality.ApplicationModal)

        logButton = TransparentToolButton(FluentIcon.DOCUMENT, dialog)
        logButton.setToolTip(self.tr("查看日志"))
        logButton.installEventFilter(ToolTipFilter(logButton))
        logButton.clicked.connect(self._openLogFolder)

        dialog.contentLabel.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)

        titleLayout = dialog.textLayout
        titleLayout.removeWidget(dialog.titleLabel)
        titleRow = QHBoxLayout()
        titleRow.addWidget(dialog.titleLabel, 1)
        titleRow.addWidget(logButton)
        titleLayout.insertLayout(0, titleRow)

        def onAccepted() -> None:
            QApplication.clipboard().setText(message)
            QDesktopServices.openUrl(QUrl(FEEDBACK_URL))

        dialog.accepted.connect(onAccepted)
        dialog.show()

    def _openLogFolder(self) -> None:
        revealInFolder(f"{APP_DATA_DIR}/GhostDownloader.log")

    def _onSpeedChanged(self, _speed: int) -> None:
        from app.platform.taskbar import setWindowsProgress
        status = TaskStatus.RUNNING if self._taskService.runningCount() > 0 else None
        setWindowsProgress(int(self.winId()), status, self._taskService.overallProgress())

    def dragEnterEvent(self, event) -> None:
        if QApplication.instance().isFileDragActive:
            event.ignore()
            return
        mime = event.mimeData()
        acceptable = mime.hasUrls() or (
            mime.hasText() and any(
                self._featureService.match(line.strip())
                for line in mime.text().splitlines() if line.strip()))
        if not acceptable:
            event.ignore()
            return
        if any(d.isVisible() for d in self.findChildren(MaskDialogBase)):
            event.ignore()
            return
        event.acceptProposedAction()
        self._dropOverlay.setGeometry(self.rect())
        self._dropOverlay.show()
        self._dropOverlay.raise_()

    def dragMoveEvent(self, event) -> None:
        event.acceptProposedAction()

    def dragLeaveEvent(self, event) -> None:
        self._dropOverlay.hide()

    def dropEvent(self, event) -> None:
        self._dropOverlay.hide()
        mime = event.mimeData()
        if mime.hasUrls():
            urls = [u.toString() for u in mime.urls()]
        else:
            urls = [line.strip() for line in mime.text().splitlines()
                    if line.strip() and self._featureService.match(line.strip())]
        if urls:
            self.addUrls(urls)

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        if self._dropOverlay is not None and self._dropOverlay.isVisible():
            self._dropOverlay.setGeometry(self.rect())
        if self.searchEdit is not None and self.searchEdit.isVisible():
            self._refreshSearchEditGeometry()

    def closeEvent(self, event) -> None:
        for dialog in self.findChildren(MaskDialogBase):
            if dialog.isVisible():
                dialog.reject()
                event.ignore()
                return
        if sys.platform == "darwin" and self.isFullScreen():
            self.showNormal()
            QTimer.singleShot(1000, self.close)
            event.ignore()
            return

        mode = cfg.closeMode.value
        if mode == CloseMode.ASK and sys.platform != "darwin":
            dialog = MessageBox(
                self.tr("是否完全退出程序？"),
                self.tr("后台运行时可通过系统托盘图标重新打开。"),
                self,
            )
            dialog.yesButton.setText(self.tr("退出程序"))
            dialog.cancelButton.setText(self.tr("继续在后台运行"))
            checkbox = CheckBox(self.tr("记住我的选择"), dialog)
            dialog.textLayout.addWidget(checkbox)
            mode = CloseMode.QUIT if dialog.exec() else CloseMode.BACKGROUND
            if checkbox.isChecked():
                cfg.set(cfg.closeMode, mode)
            dialog.deleteLater()

        if not self.isMaximized():
            geo = self.geometry()
            cfg.set(cfg.geometry, (geo.x(), geo.y(), geo.width(), geo.height()))
        qrouter.unregister(self.stackedWidget)
        if sys.platform == "darwin" and self._macVisualEffectView is not None:
            self._macVisualEffectView.removeFromSuperview()
            self._macVisualEffectView = None
        event.accept()
        if mode == CloseMode.QUIT:
            QApplication.quit()

    def setVisible(self, visible: bool) -> None:
        # 主窗口隐藏时 setGeometry 不传给原生窗口，事件循环一跑就被改回，所以在首次显示前设置
        if visible and not self._isGeometryRestored:
            self._isGeometryRestored = True
            rect = QRect(*cfg.geometry.value)
            if rect.isValid() and QApplication.screenAt(rect.center()) is not None:
                self.setGeometry(rect)
            else:
                self.resize(960, 540)
                self.move(QApplication.primaryScreen().availableGeometry().center() - self.rect().center())
        if visible and not self.isVisible() and sys.platform == "win32":
            self._refreshBackgroundEffect()
        super().setVisible(visible)

    def showEvent(self, event) -> None:
        super().showEvent(event)
        if self.searchEdit.isVisible():
            self._refreshSearchEditGeometry()
        if sys.platform == "darwin":
            self.updateFrameless()
            self._refreshBackgroundEffect()

    def changeEvent(self, event) -> None:
        super().changeEvent(event)
        if self._isBackgroundEffectDirty and event.type() == QEvent.Type.ThemeChange:
            self._isBackgroundEffectDirty = False
            self._refreshBackgroundEffect()

    def _setTheme(self, value, deferBackgroundRefresh: bool = False) -> None:
        prevTheme = qconfig.theme
        qconfig.theme = value
        if qconfig.theme != prevTheme:
            qconfig.themeChanged.emit(qconfig.theme)
        updateStyleSheet()
        qconfig.themeChangedFinished.emit()
        IconBodyLabel.clearCache()
        if (
            deferBackgroundRefresh
            and sys.platform == "win32"
            and cfg.backgroundEffect.value in {"Mica", "MicaBlur", "MicaAlt"}
        ):
            self._isBackgroundEffectDirty = True
            return
        self._isBackgroundEffectDirty = False
        self._refreshBackgroundEffect()

    def _onSystemColorSchemeChanged(self, colorScheme) -> None:
        if cfg.themeMode.value != Theme.AUTO:
            return
        if colorScheme == Qt.ColorScheme.Dark:
            self._setTheme(Theme.DARK, deferBackgroundRefresh=True)
        elif colorScheme == Qt.ColorScheme.Light:
            self._setTheme(Theme.LIGHT, deferBackgroundRefresh=True)
        else:
            self._setTheme(Theme.AUTO, deferBackgroundRefresh=True)

    def _refreshBackgroundEffect(self) -> None:
        if sys.platform == "win32":
            self._setBackgroundEffectWin(cfg.backgroundEffect.value)
        elif sys.platform == "darwin":
            self._setBackgroundEffectMac(cfg.backgroundEffect.value)

    def _setBackgroundEffectWin(self, value: str) -> None:
        isDark = isDarkTheme() if cfg.themeMode.value == Theme.AUTO else cfg.themeMode.value == Theme.DARK

        if value == "Acrylic":
            self.setStyleSheet(".MainWindow { background-color: transparent }")
            self.windowEffect.setAcrylicEffect(self.winId(), "00000030" if isDark else "FFFFFF30")
        elif value in {"Mica", "MicaBlur"}:
            self.setStyleSheet(".MainWindow { background-color: transparent }")
            self.windowEffect.setMicaEffect(self.winId(), isDark)
        elif value == "MicaAlt":
            self.setStyleSheet(".MainWindow { background-color: transparent }")
            self.windowEffect.setMicaEffect(self.winId(), isDark, isAlt=True)
        elif value == "Aero":
            self.setStyleSheet(".MainWindow { background-color: transparent }")
            self.windowEffect.setAeroEffect(self.winId())
            if isLessThanWin10():
                self.titleBar.closeBtn.hide()
                self.titleBar.minBtn.hide()
                self.titleBar.maxBtn.hide()
        elif value == "None":
            if isWin10():
                self.windowEffect.accentPolicy.AccentState = ACCENT_STATE.ACCENT_ENABLE_GRADIENT.value
                self.windowEffect.winCompAttrData.Attribute = WINDOWCOMPOSITIONATTRIB.WCA_ACCENT_POLICY.value
                self.windowEffect.SetWindowCompositionAttribute(int(self.winId()), pointer(self.windowEffect.winCompAttrData))
            else:
                self.windowEffect.winCompAttrData.Attribute = WINDOWCOMPOSITIONATTRIB.WCA_ACCENT_POLICY.value
                self.windowEffect.removeBackgroundEffect(self.winId())
            self.setStyleSheet("")
            if isLessThanWin10():
                self.titleBar.closeBtn.show()
                self.titleBar.minBtn.show()
                self.titleBar.maxBtn.show()

        self.backgroundColorAni.stop()
        self.setBackgroundColor(self._normalBackgroundColor())

    def paintEvent(self, e):
        if self._macVisualEffectView is not None:
            painter = QPainter(self)
            painter.setCompositionMode(QPainter.CompositionMode.CompositionMode_Source)
            painter.fillRect(self.rect(), self.backgroundColor)
            return
        super().paintEvent(e)

    def _setBackgroundEffectMac(self, value: str) -> None:
        if value == "None":
            self._removeMacAcrylicEffect()
            return

        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        if not self.isVisible():
            self.backgroundColorAni.stop()
            self.setBackgroundColor(self._normalBackgroundColor())
            return

        if self._macVisualEffectView is not None:
            self._setMacAcrylicAppearance()
            self.backgroundColorAni.stop()
            self.setBackgroundColor(self._normalBackgroundColor())
            return


        nsWindow = getNSWindow(self.winId())
        contentView = nsWindow.contentView()
        superview = contentView.superview() if contentView is not None else None
        if contentView is None or superview is None:
            return

        visualEffectView = Cocoa.NSVisualEffectView.new()
        visualEffectView.setAutoresizingMask_(Cocoa.NSViewWidthSizable | Cocoa.NSViewHeightSizable)
        visualEffectView.setFrame_(contentView.frame())
        visualEffectView.setState_(Cocoa.NSVisualEffectStateActive)
        visualEffectView.setMaterial_(Cocoa.NSVisualEffectMaterialUnderWindowBackground)
        visualEffectView.setBlendingMode_(Cocoa.NSVisualEffectBlendingModeBehindWindow)
        superview.addSubview_positioned_relativeTo_(
            visualEffectView, Cocoa.NSWindowBelow, contentView)

        nsWindow.setOpaque_(False)
        nsWindow.setBackgroundColor_(Cocoa.NSColor.clearColor())
        self._macVisualEffectView = visualEffectView
        self._setMacAcrylicAppearance()
        self.backgroundColorAni.stop()
        self.setBackgroundColor(self._normalBackgroundColor())
        self._updateSystemTitleBar()

    def _removeMacAcrylicEffect(self) -> None:
        if self._macVisualEffectView is not None:
            self._macVisualEffectView.removeFromSuperview()
            self._macVisualEffectView = None
            nsWindow = getNSWindow(self.winId())
            nsWindow.setOpaque_(True)
            nsWindow.setBackgroundColor_(Cocoa.NSColor.windowBackgroundColor())

        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, False)
        self.backgroundColorAni.stop()
        self.setBackgroundColor(self._normalBackgroundColor())
        if self.isVisible():
            self._updateSystemTitleBar()

    def _setMacAcrylicAppearance(self) -> None:
        name = Cocoa.NSAppearanceNameDarkAqua if isDarkTheme() else Cocoa.NSAppearanceNameAqua
        self._macVisualEffectView.setAppearance_(Cocoa.NSAppearance.appearanceNamed_(name))


if sys.platform == "win32":
    from qframelesswindow.windows.c_structures import WINDOWCOMPOSITIONATTRIB
    from app.platform.windows import isLessThanWin10, isWin10

    if isWin10():
        from ctypes import pointer
        from ctypes.wintypes import MSG
        from qframelesswindow import AcrylicWindow, FramelessWindow, WindowEffect
        from qframelesswindow.windows.c_structures import ACCENT_STATE

        def resetAcrylicEffect(self, hWnd):
            hWnd = int(hWnd)
            self.accentPolicy.AccentState = ACCENT_STATE.ACCENT_ENABLE_TRANSPARENTGRADIENT.value
            self.winCompAttrData.Attribute = WINDOWCOMPOSITIONATTRIB.WCA_ACCENT_POLICY.value
            self.SetWindowCompositionAttribute(hWnd, pointer(self.winCompAttrData))

        def win10NativeEvent(self, eventType, message):
            if eventType == "windows_generic_MSG":
                msg = MSG.from_address(message.__int__())

                if cfg.backgroundEffect.value != "Acrylic":
                    return FramelessWindow.nativeEvent(self, eventType, message)

                WM_ENTERSIZEMOVE = 561
                WM_EXITSIZEMOVE = 562
                if msg.message == WM_ENTERSIZEMOVE:
                    self.windowEffect.resetAcrylicEffect(self.winId())
                elif msg.message == WM_EXITSIZEMOVE:
                    isDark = isDarkTheme() if cfg.themeMode.value == Theme.AUTO else cfg.themeMode.value == Theme.DARK
                    self.windowEffect.setAcrylicEffect(
                        self.winId(), "00000030" if isDark else "FFFFFF30",
                    )

            return FramelessWindow.nativeEvent(self, eventType, message)


        WindowEffect.resetAcrylicEffect = resetAcrylicEffect
        MainWindow.updateFrameless = AcrylicWindow.updateFrameless
        MainWindow.nativeEvent = win10NativeEvent
