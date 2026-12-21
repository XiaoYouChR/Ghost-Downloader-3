package com.xychr.ghostdownloader.ui.pages

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.model.CategoryState
import com.xychr.ghostdownloader.model.Task
import com.xychr.ghostdownloader.model.TaskDetail
import com.xychr.ghostdownloader.model.TaskError
import com.xychr.ghostdownloader.model.TaskFile
import com.xychr.ghostdownloader.model.TaskStatus
import com.xychr.ghostdownloader.model.canRename
import com.xychr.ghostdownloader.model.hasSingleFile
import com.xychr.ghostdownloader.model.withProgress
import com.xychr.ghostdownloader.packs.PackDetailTab
import com.xychr.ghostdownloader.packs.PackRegistry
import com.xychr.ghostdownloader.ui.components.RenameDialog
import com.xychr.ghostdownloader.ui.components.category.CategoryPicker
import com.xychr.ghostdownloader.ui.components.category.categoryIconRes
import com.xychr.ghostdownloader.ui.components.notice.LocalSnackbar
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.InfoSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SettingsSectionTitle
import com.xychr.ghostdownloader.ui.components.settings.segmentedItemShape
import com.xychr.ghostdownloader.ui.components.task.ChecksumSheet
import com.xychr.ghostdownloader.ui.components.task.DeleteTasksDialog
import com.xychr.ghostdownloader.ui.components.task.TaskAction
import com.xychr.ghostdownloader.ui.components.task.TaskActionSpec
import com.xychr.ghostdownloader.ui.components.task.TaskIconButton
import com.xychr.ghostdownloader.ui.components.task.TaskMenu
import com.xychr.ghostdownloader.ui.components.task.TaskProgress
import com.xychr.ghostdownloader.ui.components.task.TaskStatusLine
import com.xychr.ghostdownloader.ui.components.task.buildTaskActions
import com.xychr.ghostdownloader.ui.components.task.toFileSelectLabel
import com.xychr.ghostdownloader.ui.navigation.Route
import com.xychr.ghostdownloader.ui.navigation.TaskEditRoute
import com.xychr.ghostdownloader.ui.navigation.TaskFilesRoute
import com.xychr.ghostdownloader.ui.navigation.sharedContainer
import com.xychr.ghostdownloader.ui.pages.settings.SettingsViewModel
import com.xychr.ghostdownloader.ui.platform.openFolder
import com.xychr.ghostdownloader.ui.platform.openTaskFile
import com.xychr.ghostdownloader.ui.platform.shareTaskFile
import com.xychr.ghostdownloader.ui.platform.shareText
import com.xychr.ghostdownloader.ui.util.formatSize
import com.xychr.ghostdownloader.ui.util.formatSpeed
import com.xychr.ghostdownloader.ui.util.formatTaskSize
import com.xychr.ghostdownloader.ui.util.formatTimestamp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.shareIn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

class TaskDetailViewModel(private val taskId: String) : ViewModel() {

    private val _queried = MutableStateFlow(TaskDetail())
    private val taskFlow = bridge.observe<List<Task>>("tasks")
        .map { list -> list.find { it.id == taskId } }
        .shareIn(viewModelScope, SharingStarted.WhileSubscribed(5000), replay = 1)

    val detail: StateFlow<TaskDetail> = combine(
        _queried,
        taskFlow,
        bridge.observe<Map<String, Task>>("taskProgress"),
    ) { queried, task, active ->
        if (task != null) queried.copy(task = task.withProgress(active)) else queried
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), TaskDetail())

    val isRemoved: StateFlow<Boolean> = taskFlow
        .map { it == null }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    init {
        viewModelScope.launch { refresh() }
    }

    fun pause() = push("pause")
    fun finish() = push("finishTask")
    fun startSeeding() = push("startSeeding")
    fun stopSeeding() = push("stopSeeding")
    fun startChecksum(algorithm: String) = push("startChecksum", algorithm)
    fun cancelChecksum() = push("cancelChecksum")
    fun resume() = push("resume")

    fun redownload() {
        viewModelScope.launch {
            bridge.invoke("redownload", taskId)
            refreshFiles()
        }
    }

    suspend fun matchChecksum(expected: String): String? = bridge.query("matchChecksum", taskId, expected)

    fun delete(shouldDeleteFiles: Boolean) {
        viewModelScope.launch { bridge.invoke("delete", bridge.encode(listOf(taskId)), shouldDeleteFiles) }
    }

    suspend fun setName(name: String) {
        bridge.invoke("setTaskName", taskId, name)
    }

    fun moveToFront() {
        viewModelScope.launch { bridge.invoke("moveToFront", bridge.encode(listOf(taskId))) }
    }

    suspend fun setCategory(categoryId: String) {
        bridge.invoke("setTaskCategory", bridge.encode(listOf(taskId)), categoryId)
    }

    suspend fun refreshFiles() {
        val files = try {
            bridge.query<List<TaskFile>>("taskFiles", taskId)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return
        }
        _queried.update { it.copy(files = files) }
    }

    private fun push(name: String, vararg args: Any?) {
        viewModelScope.launch { bridge.invoke(name, taskId, *args) }
    }

    private suspend fun refresh() {
        val queried = try {
            bridge.query<TaskDetail>("taskDetail", taskId)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return
        }
        if (queried.task.id.isNotEmpty()) _queried.value = queried
    }
}

private sealed interface DetailTab {
    data object Overview : DetailTab
    data object Files : DetailTab
    class Pack(val spec: PackDetailTab) : DetailTab
}

private val HERO_SECONDARY_ACTIONS = setOf(
    TaskAction.OPEN_FILE,
    TaskAction.SHARE_FILE,
    TaskAction.OPEN_FOLDER,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskDetailPage(
    taskId: String,
    onBack: () -> Unit,
    onNavigate: (Route) -> Unit,
    categories: CategoryState = CategoryState(),
    settingsViewModel: SettingsViewModel,
    viewModel: TaskDetailViewModel = viewModel(key = taskId) { TaskDetailViewModel(taskId) },
) {
    val detail by viewModel.detail.collectAsStateWithLifecycle()
    val task = detail.task
    val isRemoved by viewModel.isRemoved.collectAsStateWithLifecycle()
    val settings by settingsViewModel.settings.collectAsStateWithLifecycle()
    LaunchedEffect(isRemoved) { if (isRemoved) onBack() }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbarHostState = LocalSnackbar.current
    var isDeleting by remember { mutableStateOf(false) }
    var isRenaming by remember { mutableStateOf(false) }
    var shouldRedownload by remember { mutableStateOf(false) }
    var shouldCategorize by remember { mutableStateOf(false) }
    var isChecksumSheetOpen by remember { mutableStateOf(false) }

    val copiedLabel = stringResource(R.string.task_detail_copied)
    fun copyText(text: String) {
        context.getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("text", text))
        scope.launch { snackbarHostState.showSnackbar(copiedLabel) }
    }

    fun dispatchAction(action: TaskAction) {
        when (action) {
            TaskAction.FINISH -> viewModel.finish()
            TaskAction.PAUSE -> viewModel.pause()
            TaskAction.RESUME -> viewModel.resume()
            TaskAction.START_SEEDING -> viewModel.startSeeding()
            TaskAction.STOP_SEEDING -> viewModel.stopSeeding()
            TaskAction.OPEN_FILE -> context.openTaskFile(task.outputPath)
            TaskAction.OPEN_FOLDER -> context.openFolder(task.outputFolder)
            TaskAction.SHARE_FILE -> if (!context.shareTaskFile(task.outputPath)) {
                scope.launch {
                    snackbarHostState.showSnackbar(context.getString(R.string.task_share_unavailable))
                }
            }
            TaskAction.FILES -> onNavigate(TaskFilesRoute(taskId))
            TaskAction.EDIT -> onNavigate(TaskEditRoute(taskId))
            TaskAction.CATEGORY -> shouldCategorize = true
            TaskAction.COPY_URL -> copyText(task.url)
            TaskAction.COPY_PATH -> copyText(task.outputPath)
            TaskAction.SHARE_URL -> context.shareText(task.url)
            TaskAction.MOVE_TO_FRONT -> viewModel.moveToFront()
            TaskAction.REDOWNLOAD -> shouldRedownload = true
            TaskAction.CHECKSUM -> isChecksumSheetOpen = true
            TaskAction.CANCEL_CHECKSUM -> viewModel.cancelChecksum()
            TaskAction.DELETE -> isDeleting = true
        }
    }

    val actions = remember(task) {
        buildTaskActions(task, isCategoryEnabled = false)
    }
    val heroSecondary = remember(actions) {
        actions.inline.filter { it.action in HERO_SECONDARY_ACTIONS }
    }
    val topMenu = remember(actions, heroSecondary) {
        val heroIds = heroSecondary.map { it.action }.toSet()
        buildList {
            for (spec in actions.inline) {
                if (spec.action !in heroIds) add(spec)
            }
            for (spec in actions.menu) {
                if (spec.action != TaskAction.EDIT && spec.action != TaskAction.FILES && spec.action != TaskAction.CATEGORY) {
                    add(spec)
                }
            }
        }
    }

    val packUi = remember(task.packId) { PackRegistry[task.packId] }
    val hasMultiFiles = task.fileCount > 1 || detail.files.size > 1
    val tabs = remember(hasMultiFiles, packUi) {
        buildList {
            add(DetailTab.Overview)
            if (hasMultiFiles) add(DetailTab.Files)
            packUi?.detailTabs?.forEach { add(DetailTab.Pack(it)) }
        }
    }
    val isLive = task.status == TaskStatus.RUNNING || task.isSeeding
    val scrollBehavior = TopAppBarDefaults.pinnedScrollBehavior()

    Scaffold(
        modifier = Modifier.sharedContainer("task-$taskId").nestedScroll(scrollBehavior.nestedScrollConnection),
        contentWindowInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout),
        containerColor = MaterialTheme.colorScheme.surface,
        topBar = {
            TopAppBar(
                scrollBehavior = scrollBehavior,
                title = { Text(stringResource(R.string.task_detail_title), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    FilledTonalIconButton(
                        onClick = onBack,
                        colors = IconButtonDefaults.filledTonalIconButtonColors(
                            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                        ),
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ic_arrow_back),
                            contentDescription = stringResource(R.string.action_back),
                        )
                    }
                },
                actions = {
                    if (task.canEdit && task.status != TaskStatus.COMPLETED) {
                        TaskIconButton(R.drawable.ic_edit, stringResource(R.string.task_edit_options)) {
                            onNavigate(TaskEditRoute(taskId))
                        }
                    }
                    TaskMenu(topMenu, ::dispatchAction)
                },
            )
        },
    ) { padding ->
        val layoutDirection = LocalLayoutDirection.current
        val pagePadding = PaddingValues(
            start = padding.calculateStartPadding(layoutDirection),
            top = 8.dp,
            end = padding.calculateEndPadding(layoutDirection),
            bottom = padding.calculateBottomPadding() + 16.dp,
        )

        val overview: @Composable (Boolean) -> Unit = { isOverviewLive ->
            OverviewTab(
                detail = detail,
                isLive = isOverviewLive,
                mainAction = actions.main,
                secondaryActions = heroSecondary,
                categories = categories,
                contentPadding = pagePadding,
                onAction = ::dispatchAction,
                onRename = { isRenaming = true },
                onCategorize = { shouldCategorize = true },
                onCopy = ::copyText,
                onOpenFolder = { context.openFolder(task.outputFolder) },
                onOpenChecksum = { isChecksumSheetOpen = true },
                onCancelChecksum = viewModel::cancelChecksum,
                onMatchChecksum = viewModel::matchChecksum,
            )
        }

        Column(
            Modifier
                .fillMaxSize()
                .padding(top = padding.calculateTopPadding())
                .consumeWindowInsets(padding)
                .imePadding(),
        ) {
            if (tabs.size == 1) {
                overview(isLive)
            } else {
                val pagerState = rememberPagerState(pageCount = { tabs.size })
                PrimaryTabRow(selectedTabIndex = pagerState.currentPage.coerceIn(0, tabs.lastIndex)) {
                    tabs.forEachIndexed { index, tab ->
                        val title = when (tab) {
                            DetailTab.Overview -> stringResource(R.string.task_detail_tab_overview)
                            DetailTab.Files -> stringResource(R.string.task_detail_tab_files)
                            is DetailTab.Pack -> stringResource(tab.spec.title)
                        }
                        Tab(
                            selected = pagerState.currentPage == index,
                            onClick = { scope.launch { pagerState.animateScrollToPage(index) } },
                            text = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        )
                    }
                }
                HorizontalPager(
                    state = pagerState,
                    beyondViewportPageCount = 0,
                    modifier = Modifier.weight(1f),
                ) { index ->
                    val isTabLive = isLive && pagerState.currentPage == index
                    when (val tab = tabs[index]) {
                        DetailTab.Overview -> overview(isTabLive)
                        DetailTab.Files -> FilesTab(
                            taskId = taskId,
                            task = task,
                            files = detail.files,
                            isLive = isTabLive,
                            contentPadding = pagePadding,
                            onRefreshFiles = viewModel::refreshFiles,
                            onSelectFiles = { onNavigate(TaskFilesRoute(taskId)) },
                        )
                        is DetailTab.Pack -> tab.spec.content(taskId, isTabLive, ::copyText, pagePadding)
                    }
                }
            }
        }
    }

    if (isChecksumSheetOpen) ChecksumSheet(
        computed = task.checksums.keys,
        onStart = viewModel::startChecksum,
        onDismiss = { isChecksumSheetOpen = false },
    )
    if (isDeleting) {
        DeleteTasksDialog(
            count = 1,
            shouldDeleteFiles = settings?.shouldDeleteFilesOnRemove ?: false,
            onDismiss = { isDeleting = false },
            onConfirm = { shouldDeleteFiles ->
                viewModel.delete(shouldDeleteFiles)
                isDeleting = false
            },
        )
    }
    if (shouldCategorize) CategoryPicker(
        title = stringResource(R.string.task_change_category),
        categories = categories.categories,
        selected = task.categoryId,
        onSelect = { choice ->
            scope.launch {
                try {
                    viewModel.setCategory(choice.orEmpty())
                } catch (failure: CancellationException) {
                    throw failure
                } catch (failure: Exception) {
                    snackbarHostState.showSnackbar(context.engineText(failure))
                }
            }
        },
        onDismiss = { shouldCategorize = false },
        note = stringResource(R.string.task_category_label_only),
    )
    if (isRenaming) {
        RenameDialog(
            current = task.name,
            onDismiss = { isRenaming = false },
            onConfirm = { viewModel.setName(it) },
        )
    }
    if (shouldRedownload) AlertDialog(
        onDismissRequest = { shouldRedownload = false },
        title = { Text(stringResource(R.string.task_detail_redownload)) },
        text = { Text(stringResource(R.string.task_redownload_warning)) },
        confirmButton = {
            TextButton(onClick = {
                shouldRedownload = false
                viewModel.redownload()
            }) { Text(stringResource(R.string.task_detail_redownload)) }
        },
        dismissButton = {
            TextButton(onClick = { shouldRedownload = false }) {
                Text(stringResource(R.string.action_cancel))
            }
        },
    )
}

@Composable
private fun OverviewTab(
    detail: TaskDetail,
    isLive: Boolean,
    mainAction: TaskActionSpec,
    secondaryActions: List<TaskActionSpec>,
    categories: CategoryState,
    contentPadding: PaddingValues,
    onAction: (TaskAction) -> Unit,
    onRename: () -> Unit,
    onCategorize: () -> Unit,
    onCopy: (String) -> Unit,
    onOpenFolder: () -> Unit,
    onOpenChecksum: () -> Unit,
    onCancelChecksum: () -> Unit,
    onMatchChecksum: suspend (String) -> String?,
) {
    val task = detail.task
    val showChecksumCard = task.hasSingleFile && (
        task.checksums.isNotEmpty() ||
            task.checksumProgress != null ||
            (task.status == TaskStatus.COMPLETED && !task.isFileMissing)
        )
    val packDetailExtra = remember(task.packId) { PackRegistry[task.packId]?.detailExtra }

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = 600.dp).fillMaxSize(),
            contentPadding = contentPadding,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item(key = "hero") {
                HeroCard(
                    task = task,
                    canRename = task.canRename,
                    mainAction = mainAction,
                    secondaryActions = secondaryActions,
                    onRename = onRename,
                    onAction = onAction,
                )
            }

            task.error?.let { error ->
                item(key = "error") {
                    ErrorSection(error, onCopy)
                }
            }

            item(key = "info") {
                InfoSection(
                    task = task,
                    categories = categories,
                    onCopyUrl = { onCopy(task.url) },
                    onCopyPath = { onCopy(task.outputPath) },
                    onOpenFolder = onOpenFolder,
                    onCategorize = onCategorize,
                )
            }

            if (showChecksumCard) {
                item(key = "checksum") {
                    ChecksumSection(
                        checksums = task.checksums,
                        progress = task.checksumProgress,
                        canCompute = task.status == TaskStatus.COMPLETED && !task.isFileMissing,
                        onCopy = onCopy,
                        onCompute = onOpenChecksum,
                        onCancel = onCancelChecksum,
                        onMatch = onMatchChecksum,
                    )
                }
            }

            if (packDetailExtra != null) {
                item(key = "pack") {
                    packDetailExtra(detail, isLive, onCopy)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun HeroCard(
    task: Task,
    canRename: Boolean,
    mainAction: TaskActionSpec,
    secondaryActions: List<TaskActionSpec>,
    onRename: () -> Unit,
    onAction: (TaskAction) -> Unit,
) {
    Card(
        shape = MaterialTheme.shapes.largeIncreased,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
                Box(Modifier.weight(1f)) {
                    SelectionContainer {
                        Text(
                            text = task.name.ifEmpty { task.id },
                            style = MaterialTheme.typography.titleMedium,
                        )
                    }
                }
                if (canRename) {
                    IconButton(onClick = onRename, modifier = Modifier.size(32.dp)) {
                        Icon(
                            painterResource(R.drawable.ic_edit),
                            contentDescription = stringResource(R.string.task_detail_rename),
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }

            if (task.status == TaskStatus.FAILED) {
                Text(
                    text = stringResource(R.string.task_status_failed),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.error,
                )
            } else {
                TaskStatusLine(
                    status = task.status,
                    error = null,
                    statusText = task.statusText,
                    completedAt = task.completedAt,
                    speed = task.speed,
                    progress = task.progress,
                    isFileMissing = task.isFileMissing,
                    fileSize = task.fileSize,
                    received = task.received,
                    progressMode = task.progressMode,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }

            if (task.progressMode != "hidden" && task.status != TaskStatus.COMPLETED && task.status != TaskStatus.FAILED) {
                TaskProgress(
                    status = task.status,
                    progress = task.progress,
                    isIndeterminate = task.progressMode == "indeterminate" || (task.fileSize <= 0 && task.progress <= 0),
                )
            }

            val sizeText = formatTaskSize(task.status, task.received, task.fileSize)
            if (sizeText != null || task.uploadSpeed > 0) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (sizeText != null) {
                        Text(
                            text = sizeText,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (task.uploadSpeed > 0) {
                        Text(
                            text = "↑ ${formatSpeed(task.uploadSpeed)}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Button(
                    onClick = { onAction(mainAction.action) },
                    enabled = mainAction.isEnabled,
                    contentPadding = ButtonDefaults.ButtonWithIconContentPadding,
                ) {
                    Icon(painterResource(mainAction.icon), null, Modifier.size(ButtonDefaults.IconSize))
                    Spacer(Modifier.width(ButtonDefaults.IconSpacing))
                    Text(stringResource(mainAction.label), maxLines = 1)
                }
                for (spec in secondaryActions) {
                    FilledTonalButton(
                        onClick = { onAction(spec.action) },
                        enabled = spec.isEnabled,
                        contentPadding = ButtonDefaults.ButtonWithIconContentPadding,
                    ) {
                        Icon(painterResource(spec.icon), null, Modifier.size(ButtonDefaults.IconSize))
                        Spacer(Modifier.width(ButtonDefaults.IconSpacing))
                        Text(stringResource(spec.label), maxLines = 1)
                    }
                }
            }
        }
    }
}

@Composable
private fun InfoSection(
    task: Task,
    categories: CategoryState,
    onCopyUrl: () -> Unit,
    onCopyPath: () -> Unit,
    onOpenFolder: () -> Unit,
    onCategorize: () -> Unit,
) {
    SettingSection(title = stringResource(R.string.task_detail_info)) {
        InfoSettingRow(
            title = stringResource(R.string.task_detail_url),
            subtitle = task.url,
            isSelectable = true,
            trailing = {
                IconButton(onClick = onCopyUrl) {
                    Icon(
                        painter = painterResource(R.drawable.ic_copy),
                        contentDescription = stringResource(R.string.task_detail_copy_url),
                    )
                }
            },
        )
        InfoSettingRow(
            title = stringResource(R.string.task_detail_output_path),
            subtitle = task.outputPath,
            isSelectable = true,
            trailing = {
                Row {
                    IconButton(onClick = onCopyPath) {
                        Icon(
                            painter = painterResource(R.drawable.ic_copy),
                            contentDescription = stringResource(R.string.task_detail_copy_path),
                        )
                    }
                    IconButton(onClick = onOpenFolder) {
                        Icon(
                            painter = painterResource(R.drawable.ic_folder_open),
                            contentDescription = stringResource(R.string.task_detail_open_folder),
                        )
                    }
                }
            },
        )
        if (task.fileSize > 0) {
            InfoSettingRow(
                title = stringResource(R.string.task_detail_size),
                subtitle = formatSize(task.fileSize),
            )
        }
        if (categories.isEnabled) {
            val category = categories.categories.firstOrNull { it.categoryId == task.categoryId }
            ActionSettingRow(
                title = stringResource(R.string.task_detail_category),
                subtitle = category?.let { engineText(it) } ?: stringResource(R.string.task_uncategorized),
                leading = {
                    Icon(
                        painterResource(categoryIconRes(category?.icon ?: "DOCUMENT")),
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                },
                trailing = { ChevronIcon() },
                onClick = onCategorize,
            )
        }
        if (task.createdAt > 0) {
            InfoSettingRow(
                title = stringResource(R.string.task_detail_created),
                subtitle = formatTimestamp(task.createdAt),
            )
        }
        if (task.completedAt > 0) {
            InfoSettingRow(
                title = stringResource(R.string.task_detail_completed),
                subtitle = formatTimestamp(task.completedAt),
            )
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ChecksumSection(
    checksums: Map<String, String>,
    progress: Int?,
    canCompute: Boolean,
    onCopy: (String) -> Unit,
    onCompute: () -> Unit,
    onCancel: () -> Unit,
    onMatch: suspend (String) -> String?,
) {
    val context = LocalContext.current
    var expected by rememberSaveable { mutableStateOf("") }
    var checked by remember { mutableStateOf<Pair<String, String?>?>(null) }
    LaunchedEffect(expected, checksums) {
        checked = if (expected.isBlank()) null else {
            val matchedAlgorithm = try {
                onMatch(expected)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            expected to matchedAlgorithm
        }
    }
    val matched = checked?.takeIf { it.first == expected }

    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SettingsSectionTitle(stringResource(R.string.task_checksum_section), Modifier.weight(1f))
            if (progress != null) {
                TextButton(onClick = onCancel) { Text(stringResource(R.string.action_cancel)) }
            } else if (canCompute && checksums.isNotEmpty()) {
                TextButton(onClick = onCompute) { Text(stringResource(R.string.task_hash_title)) }
            }
        }
        Column(
            Modifier.fillMaxWidth().clip(MaterialTheme.shapes.largeIncreased),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            if (progress != null) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .background(MaterialTheme.colorScheme.surfaceContainerLow)
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    TaskProgress(TaskStatus.RUNNING, progress.toDouble(), isIndeterminate = false)
                    Text(
                        text = stringResource(R.string.task_hash_progress, progress),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (checksums.isEmpty() && progress == null && canCompute) {
                ActionSettingRow(
                    title = stringResource(R.string.task_hash_title),
                    subtitle = "MD5 / SHA-256 / SHA-512",
                    trailing = { ChevronIcon() },
                    onClick = onCompute,
                )
            }
            for ((algorithm, value) in checksums.toSortedMap()) {
                InfoSettingRow(
                    title = algorithm.uppercase(),
                    subtitle = value,
                    isMonospace = true,
                    isSelectable = true,
                    trailing = {
                        IconButton(onClick = { onCopy(value) }) {
                            Icon(
                                painter = painterResource(R.drawable.ic_copy),
                                contentDescription = stringResource(R.string.task_checksum_copy, algorithm.uppercase()),
                            )
                        }
                    },
                )
            }
            if (checksums.isNotEmpty()) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .background(MaterialTheme.colorScheme.surfaceContainerLow)
                        .padding(16.dp),
                ) {
                    OutlinedTextField(
                        value = expected,
                        onValueChange = { expected = it },
                        label = { Text(stringResource(R.string.task_checksum_expected)) },
                        singleLine = true,
                        isError = matched != null && matched.second == null,
                        trailingIcon = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (matched?.second != null) {
                                    Icon(
                                        painterResource(R.drawable.ic_check),
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.padding(end = 4.dp),
                                    )
                                }
                                if (expected.isNotEmpty()) {
                                    IconButton(onClick = { expected = "" }) {
                                        Icon(
                                            painterResource(R.drawable.ic_close),
                                            contentDescription = stringResource(R.string.action_clear),
                                        )
                                    }
                                } else {
                                    IconButton(onClick = {
                                        val clip = context.getSystemService(ClipboardManager::class.java)
                                            .primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)
                                            ?.coerceToText(context)?.toString().orEmpty()
                                        if (clip.isNotBlank()) expected = clip.trim()
                                    }) {
                                        Icon(
                                            painterResource(R.drawable.ic_paste),
                                            contentDescription = stringResource(R.string.draft_paste),
                                        )
                                    }
                                }
                            }
                        },
                        supportingText = matched?.let { (_, algorithm) ->
                            {
                                Text(
                                    text = if (algorithm != null) {
                                        stringResource(R.string.task_checksum_matched, algorithm.uppercase())
                                    } else {
                                        stringResource(R.string.task_checksum_mismatched)
                                    },
                                    color = if (algorithm != null) {
                                        MaterialTheme.colorScheme.primary
                                    } else {
                                        MaterialTheme.colorScheme.error
                                    },
                                )
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun FilesTab(
    taskId: String,
    task: Task,
    files: List<TaskFile>,
    isLive: Boolean,
    contentPadding: PaddingValues,
    onRefreshFiles: suspend () -> Unit,
    onSelectFiles: () -> Unit,
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(taskId, isLive, lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                onRefreshFiles()
                if (!isLive) break
                delay(1_000L)
            }
        }
    }

    val selectedCount = files.count { it.isSelected }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = 600.dp).fillMaxSize(),
            contentPadding = contentPadding,
        ) {
            item(key = "header") {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(R.string.task_selected_files, selectedCount, files.size),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                    )
                    if (task.canSelectFiles) {
                        FilledTonalButton(onClick = onSelectFiles) {
                            Text(task.toFileSelectLabel())
                        }
                    }
                }
            }
            itemsIndexed(files, key = { _, file -> file.index }) { index, file ->
                ListItem(
                    content = { Text(file.path, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    supportingContent = { Text(fileStatusText(file)) },
                    trailingContent = {
                        Text(
                            text = formatSize(file.size),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                    colors = ListItemDefaults.segmentedColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
                    modifier = Modifier
                        .padding(horizontal = 16.dp)
                        .padding(bottom = if (index == files.lastIndex) 0.dp else 2.dp)
                        .clip(segmentedItemShape(index, files.size)),
                )
            }
        }
    }
}

@Composable
private fun fileStatusText(file: TaskFile): String = when {
    !file.isSelected -> stringResource(R.string.task_file_unselected)
    file.isCompleted -> stringResource(R.string.task_status_completed)
    file.progress > 0.0 -> "${file.progress.toInt()}%"
    else -> stringResource(R.string.task_status_waiting)
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ErrorSection(error: TaskError, onCopy: (String) -> Unit) {
    val text = engineText(error)
    Card(
        shape = MaterialTheme.shapes.largeIncreased,
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.errorContainer,
            contentColor = MaterialTheme.colorScheme.onErrorContainer,
        ),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
    ) {
        Row(
            modifier = Modifier.padding(start = 16.dp, top = 12.dp, end = 4.dp, bottom = 12.dp),
            verticalAlignment = Alignment.Top,
        ) {
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.task_detail_error), style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.height(4.dp))
                SelectionContainer {
                    Text(text = text, style = MaterialTheme.typography.bodyMedium)
                }
            }
            IconButton(onClick = { onCopy(text) }) {
                Icon(
                    painterResource(R.drawable.ic_copy),
                    contentDescription = stringResource(R.string.task_checksum_copy, stringResource(R.string.task_detail_error)),
                )
            }
        }
    }
}
