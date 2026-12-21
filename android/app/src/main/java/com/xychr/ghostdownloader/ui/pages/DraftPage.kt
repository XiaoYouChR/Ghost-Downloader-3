package com.xychr.ghostdownloader.ui.pages

import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.model.CategoryState
import com.xychr.ghostdownloader.model.DraftItem
import com.xychr.ghostdownloader.ui.components.ErrorText
import com.xychr.ghostdownloader.ui.components.RenameDialog
import com.xychr.ghostdownloader.ui.components.SubworkerSlider
import com.xychr.ghostdownloader.ui.components.category.CategoryPicker
import com.xychr.ghostdownloader.ui.components.draft.*
import com.xychr.ghostdownloader.ui.components.notice.LocalSnackbar
import com.xychr.ghostdownloader.ui.components.settings.PathSettingRow
import com.xychr.ghostdownloader.ui.navigation.DRAFT_CONTAINER
import com.xychr.ghostdownloader.ui.navigation.sharedContainer
import com.xychr.ghostdownloader.ui.platform.rememberFolderPicker
import com.xychr.ghostdownloader.ui.platform.stageContentUri
import com.xychr.ghostdownloader.ui.util.formatSize
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun DraftPage(
    state: DraftState,
    draft: DraftViewModel,
    onConfirm: (autoStart: Boolean) -> Unit,
    onDiscard: () -> Unit,
    onBack: () -> Unit,
    onOpenEdit: (String) -> Unit,
    categories: CategoryState,
    modifier: Modifier = Modifier,
) {
    var isDiscarding by rememberSaveable { mutableStateOf(false) }
    var categoryUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var renameUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var filesUrl by rememberSaveable { mutableStateOf<String?>(null) }
    val context = LocalContext.current
    val snackbar = LocalSnackbar.current
    val clipboardEmpty = stringResource(R.string.draft_clipboard_empty)
    val importFailed = stringResource(R.string.draft_import_failed)
    val scope = rememberCoroutineScope()
    val folderPicker = rememberFolderPicker(draft::setGlobalFolder)
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            val urls = uris.mapNotNull { stageContentUri(it, context.cacheDir, context.contentResolver) }
            if (urls.isEmpty()) snackbar.showSnackbar(importFailed) else draft.addUrls(urls.joinToString("\n"))
        }
    }
    val paste: () -> Unit = {
        val text = context.clipboardText()
        if (text == null) scope.launch { snackbar.showSnackbar(clipboardEmpty) } else draft.addUrls(text)
    }

    val isWindowFocused = LocalWindowInfo.current.isWindowFocused
    LaunchedEffect(isWindowFocused) {
        if (!isWindowFocused) return@LaunchedEffect
        val description = context.getSystemService(ClipboardManager::class.java)?.primaryClipDescription ?: return@LaunchedEffect
        if (!description.hasMimeType("text/*") || description.timestamp == draft.lastClipTimestamp) return@LaunchedEffect
        draft.lastClipTimestamp = description.timestamp
        if (!state.isWorking && state.urls.isBlank() && state.items.isEmpty()) {
            draft.addClipboard(context.clipboardText())
        }
    }

    BackHandler(enabled = state.isWorking) { }

    Scaffold(
        modifier = modifier.sharedContainer(DRAFT_CONTAINER),
        contentWindowInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout),
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.draft_title), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = onBack, enabled = !state.isWorking) {
                        Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.action_back))
                    }
                },
                actions = {
                    IconButton(onClick = paste, enabled = !state.isWorking) {
                        Icon(painterResource(R.drawable.ic_paste), stringResource(R.string.draft_paste))
                    }
                    IconButton(onClick = { filePicker.launch(arrayOf("*/*")) }, enabled = !state.isWorking) {
                        Icon(painterResource(R.drawable.ic_folder_open), stringResource(R.string.draft_import_files))
                    }
                    if (state.urls.isNotBlank() || state.items.isNotEmpty()) {
                        IconButton(onClick = { isDiscarding = true }, enabled = !state.isWorking) {
                            Icon(painterResource(R.drawable.ic_delete), stringResource(R.string.draft_discard))
                        }
                    }
                    IconButton(onClick = { onConfirm(false) }, enabled = state.canConfirm) {
                        Icon(painterResource(R.drawable.ic_schedule), stringResource(R.string.draft_later))
                    }
                    FilledIconButton(
                        onClick = { onConfirm(true) },
                        enabled = state.canConfirm,
                        modifier = Modifier.padding(end = 4.dp),
                    ) {
                        Icon(painterResource(R.drawable.ic_download), stringResource(R.string.draft_start))
                    }
                },
            )
        },
    ) { padding ->
        val layoutDirection = LocalLayoutDirection.current
        LazyColumn(
            Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()).consumeWindowInsets(padding).imePadding(),
            contentPadding = PaddingValues(
                start = padding.calculateStartPadding(layoutDirection) + 16.dp,
                top = 16.dp,
                end = padding.calculateEndPadding(layoutDirection) + 16.dp,
                bottom = padding.calculateBottomPadding() + 16.dp,
            ),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                OutlinedTextField(
                    value = state.urls, onValueChange = draft::setUrls, enabled = !state.isWorking,
                    minLines = 3, maxLines = 8,
                    label = { Text(stringResource(R.string.draft_url_hint)) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (state.isWorking) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            state.error?.let { item { ErrorText(it) } }
            if (state.items.size > 1) stickyHeader {
                DraftGroupHeader(state, !state.isWorking) { scope.launch { draft.refresh() } }
            }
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
            if (state.urls.isBlank() && state.items.isEmpty() && !state.isWorking) {
                item {
                    Column(
                        Modifier.fillMaxWidth().padding(vertical = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            painterResource(R.drawable.ic_cat_link),
                            contentDescription = null,
                            modifier = Modifier.size(32.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f),
                        )
                        Text(
                            stringResource(R.string.draft_empty_hint),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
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
            onApply = { initial, edited -> draft.updateFiles(filesItem.url, initial, edited) },
            onDismiss = { filesUrl = null },
        )
    }

    if (isDiscarding) DiscardDialog(onDismiss = { isDiscarding = false }, onDiscard = { isDiscarding = false; onDiscard() })
}

@Composable
private fun DraftGroupHeader(state: DraftState, isEnabled: Boolean, onRetryFailed: () -> Unit) {
    val failures = state.items.count { it.error != null }
    val size = state.items.sumOf { if (it.sizeText.isEmpty() && it.fileSize > 1L) it.fileSize else 0L }
    Row(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.draft_count, state.items.size), style = MaterialTheme.typography.titleSmall)
        Spacer(Modifier.weight(1f))
        if (failures > 0) {
            Text(stringResource(R.string.draft_parse_failed, failures), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error)
            TextButton(onClick = onRetryFailed, enabled = isEnabled) { Text(stringResource(R.string.draft_retry)) }
        }
        if (size > 0) {
            if (failures > 0) Spacer(Modifier.width(4.dp))
            Text(formatSize(size), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

private fun Context.clipboardText(): String? {
    val clip = getSystemService(ClipboardManager::class.java)?.primaryClip ?: return null
    if (clip.itemCount == 0) return null
    return clip.getItemAt(0).text?.toString()?.trim()?.takeIf(String::isNotEmpty)
}
