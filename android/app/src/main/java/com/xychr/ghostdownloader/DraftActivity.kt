package com.xychr.ghostdownloader

import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.model.DraftItem
import com.xychr.ghostdownloader.service.startKeepAlive
import com.xychr.ghostdownloader.ui.components.ErrorText
import com.xychr.ghostdownloader.ui.components.RenameDialog
import com.xychr.ghostdownloader.ui.components.SubworkerSlider
import com.xychr.ghostdownloader.ui.components.category.CategoryPicker
import com.xychr.ghostdownloader.ui.components.draft.DraftCard
import com.xychr.ghostdownloader.ui.components.draft.DraftViewModel
import com.xychr.ghostdownloader.ui.components.draft.FileSelectSheet
import com.xychr.ghostdownloader.ui.components.settings.PathSettingRow
import com.xychr.ghostdownloader.ui.navigation.DESTINATION_DRAFT
import com.xychr.ghostdownloader.ui.navigation.EXTRA_DESTINATION
import com.xychr.ghostdownloader.ui.navigation.toDraftEdit
import com.xychr.ghostdownloader.ui.platform.ThemeMode
import com.xychr.ghostdownloader.ui.platform.buildLocalizedContext
import com.xychr.ghostdownloader.ui.platform.loadThemeMode
import com.xychr.ghostdownloader.ui.platform.parseIntent
import com.xychr.ghostdownloader.ui.platform.rememberFolderPicker
import com.xychr.ghostdownloader.ui.theme.AppTheme
import kotlinx.coroutines.launch

private const val KEY_SHEET_VISIBLE = "sheet_visible"

class DraftActivity : ComponentActivity() {
    private val draft by viewModels<DraftViewModel> {
        viewModelFactory { initializer {
            DraftViewModel(
                send = { name, args -> bridge.invoke(name, *args.toTypedArray()) },
                draftFlow = bridge.observe("draftOverlay"),
                categoriesFlow = bridge.observe("categoryState"),
                draftId = "overlay",
            )
        } }
    }
    private var isSheetVisible by mutableStateOf(false)
    private var isClosed = false

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(buildLocalizedContext(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) onIntent(intent)
        else isSheetVisible = savedInstanceState.getBoolean(KEY_SHEET_VISIBLE, false)
        setContent {
            val themeMode = remember { loadThemeMode(this) }
            val isDarkTheme = when (themeMode) {
                ThemeMode.SYSTEM -> isSystemInDarkTheme()
                ThemeMode.LIGHT -> false
                ThemeMode.DARK -> true
            }
            DisposableEffect(isDarkTheme) {
                val barStyle = if (isDarkTheme) {
                    SystemBarStyle.dark(AndroidColor.TRANSPARENT)
                } else {
                    SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                }
                enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
                onDispose {}
            }
            AppTheme(darkTheme = isDarkTheme) {
                if (isSheetVisible) {
                    DraftSheet(
                        draft = draft,
                        onConfirm = { autoStart ->
                            lifecycleScope.launch {
                                if (draft.confirm(autoStart)) {
                                    if (autoStart) startKeepAlive(this@DraftActivity)
                                    isClosed = true
                                    finishAndRemoveTask()
                                }
                            }
                        },
                        onDismiss = {
                            lifecycleScope.launch {
                                if (draft.cancel()) {
                                    isClosed = true
                                    finishAndRemoveTask()
                                }
                            }
                        },
                        onOpenDraft = { openInApp(DESTINATION_DRAFT) },
                        onOpenEdit = { openInApp(toDraftEdit(it)) },
                    )
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(KEY_SHEET_VISIBLE, isSheetVisible)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        onIntent(intent)
    }

    override fun onDestroy() {
        if (isSheetVisible && !isChangingConfigurations && !isClosed) {
            (application as App).scope.launch { bridge.invoke("clearDraft", "overlay") }
        }
        super.onDestroy()
    }

    private fun openInApp(destination: String) {
        lifecycleScope.launch {
            if (!draft.move()) return@launch
            isClosed = true
            startActivity(
                Intent(this@DraftActivity, MainActivity::class.java)
                    .putExtra(EXTRA_DESTINATION, destination)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            finishAndRemoveTask()
        }
    }

    private fun onIntent(intent: Intent) {
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
            if (!isSheetVisible) finishAndRemoveTask()
            return
        }
        lifecycleScope.launch {
            val tasks = parseIntent(intent, cacheDir, contentResolver)
            if (tasks.isEmpty()) {
                if (!isSheetVisible) finishAndRemoveTask()
                return@launch
            }
            if (bridge.query("submitTasks", bridge.encode(tasks), "overlay")) {
                isSheetVisible = true
            } else {
                startKeepAlive(this@DraftActivity)
                Toast.makeText(
                    this@DraftActivity,
                    resources.getQuantityString(R.plurals.draft_direct_added, tasks.size, tasks.size),
                    Toast.LENGTH_SHORT,
                ).show()
                if (!isSheetVisible) finishAndRemoveTask()
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun DraftSheet(
    draft: DraftViewModel,
    onConfirm: (autoStart: Boolean) -> Unit,
    onDismiss: () -> Unit,
    onOpenDraft: () -> Unit,
    onOpenEdit: (String) -> Unit,
) {
    val state by draft.state.collectAsStateWithLifecycle()
    val categories by draft.categories.collectAsStateWithLifecycle()
    val isWorking by rememberUpdatedState(state.isWorking)
    val sheetState = rememberBottomSheetState(
        initialValue = SheetValue.Hidden,
        confirmValueChange = { !isWorking },
        enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
    )
    var categoryUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var renameUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var filesUrl by rememberSaveable { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val folderPicker = rememberFolderPicker(draft::setGlobalFolder)
    val canOpenFull = !state.isWorking && state.items.none { it.isParsing }

    ModalBottomSheet(
        onDismissRequest = { if (!state.isWorking) onDismiss() },
        sheetState = sheetState,
        properties = ModalBottomSheetProperties(
            shouldDismissOnBackPress = !state.isWorking,
            shouldDismissOnClickOutside = !state.isWorking,
        ),
    ) {
        Column(Modifier.fillMaxWidth()) {
            Row(
                Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        stringResource(R.string.draft_title),
                        style = MaterialTheme.typography.titleLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (state.items.size > 1) {
                        Text(
                            stringResource(R.string.draft_count, state.items.size),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                TextButton(onClick = onOpenDraft, enabled = canOpenFull) {
                    Text(stringResource(R.string.draft_full_edit))
                }
            }

            LazyColumn(
                Modifier.fillMaxWidth().weight(1f, fill = false),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (state.isWorking) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
                state.error?.let { item { ErrorText(it) } }
                items(state.items, key = DraftItem::url) { item ->
                    DraftCard(
                        item = item,
                        draftId = draft.draftId,
                        onRename = { renameUrl = item.url },
                        onOpenOptions = { onOpenEdit(item.url) },
                        onCategorize = { categoryUrl = item.url },
                        onRefresh = { scope.launch { draft.refresh(item.url) } },
                        onSelectFiles = { filesUrl = item.url },
                        onSelectControl = { id, value -> draft.setControl(item.url, id, value) },
                        onPackAction = { action, args -> draft.sendPack(item.url, action, args) },
                        modifier = Modifier.animateItem(),
                        category = categories.categories.firstOrNull { it.categoryId == item.categoryId },
                        isCategoryEnabled = categories.isEnabled,
                        isEnabled = !state.isWorking,
                    )
                }
                item {
                    Column(
                        Modifier.fillMaxWidth().clip(MaterialTheme.shapes.largeIncreased),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        PathSettingRow(
                            title = stringResource(R.string.settings_download_folder),
                            path = state.globalFolder,
                            picker = folderPicker,
                            isEnabled = !state.isWorking,
                            error = if (state.isFolderValid) null else stringResource(R.string.draft_folder_absolute),
                            onReset = categories.defaultFolder.takeIf(String::isNotEmpty)?.let { default ->
                                { draft.setGlobalFolder(default) }
                            },
                        )
                        if (state.subworkerCount > 0) {
                            SubworkerSlider(state.subworkerCount, isEnabled = !state.isWorking, onChange = draft::setSubworkerCount)
                        }
                    }
                }
            }

            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedButton({ onConfirm(false) }, Modifier.weight(1f), enabled = state.canConfirm) {
                    Text(stringResource(R.string.draft_later))
                }
                Button({ onConfirm(true) }, Modifier.weight(1f), enabled = state.canConfirm) {
                    Text(stringResource(R.string.draft_start))
                }
            }
        }
    }

    val categoryItem = state.items.firstOrNull { it.url == categoryUrl }
    if (categories.isEnabled && categoryItem != null) CategoryPicker(
        title = stringResource(R.string.task_change_category),
        categories = categories.categories,
        selected = categoryItem.categoryChoice,
        onSelect = { choice -> scope.launch { draft.setCategory(categoryItem.url, choice) } },
        onDismiss = { categoryUrl = null },
        hasAuto = true,
        note = listOfNotNull(
            categoryItem.name,
            stringResource(R.string.draft_category_multiple).takeIf { categoryItem.files.size > 1 },
        ).joinToString("\n"),
    )

    state.items.firstOrNull { it.url == renameUrl }?.let { renameItem ->
        RenameDialog(renameItem.name, onDismiss = { renameUrl = null }, onConfirm = { draft.setName(renameItem.url, it) })
    }

    state.items.firstOrNull { it.url == filesUrl }?.takeIf { it.canSelectFiles && it.files.size > 1 }?.let { filesItem ->
        FileSelectSheet(
            packId = filesItem.packId,
            files = filesItem.files,
            canRename = filesItem.canRenameFiles,
            categories = if (categories.isEnabled) categories.categories else emptyList(),
            onApply = { draft.updateFiles(filesItem.url, filesItem.files, it) },
            onDismiss = { filesUrl = null },
        )
    }
}
