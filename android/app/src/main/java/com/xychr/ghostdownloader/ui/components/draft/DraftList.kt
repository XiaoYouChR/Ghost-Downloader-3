package com.xychr.ghostdownloader.ui.components.draft

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.model.CategoryState
import com.xychr.ghostdownloader.model.DraftItem
import com.xychr.ghostdownloader.model.TaskError
import com.xychr.ghostdownloader.ui.components.ErrorText
import com.xychr.ghostdownloader.ui.components.RenameDialog
import com.xychr.ghostdownloader.ui.components.SubworkerSlider
import com.xychr.ghostdownloader.ui.components.category.CategoryPicker
import com.xychr.ghostdownloader.ui.components.settings.PathSettingRow
import com.xychr.ghostdownloader.ui.platform.hasStorageAccess
import com.xychr.ghostdownloader.ui.platform.openStorageAccessSettings
import com.xychr.ghostdownloader.ui.platform.rememberFolderPicker
import com.xychr.ghostdownloader.ui.util.formatSize
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun DraftList(
    state: DraftState,
    draft: DraftViewModel,
    categories: CategoryState,
    onOpenEdit: (String) -> Unit,
    onRetryAdd: () -> Unit,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(0.dp),
    headerBackground: Color = MaterialTheme.colorScheme.background,
    onRemove: (String) -> Unit = draft::remove,
    header: (LazyListScope.() -> Unit)? = null,
    footer: (LazyListScope.() -> Unit)? = null,
) {
    var categoryUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var renameUrl by rememberSaveable { mutableStateOf<String?>(null) }
    var filesUrl by rememberSaveable { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val folderPicker = rememberFolderPicker(draft::setGlobalFolder)

    LazyColumn(
        modifier = modifier,
        contentPadding = contentPadding,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        header?.invoke(this)
        if (state.isWorking) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
        state.addError?.let { error ->
            item {
                DraftAddErrorCard(
                    error = error,
                    isEnabled = !state.isWorking,
                    onChooseFolder = folderPicker.launch,
                    onRetry = onRetryAdd,
                )
            }
        }
        state.error?.let { item { ErrorText(it) } }
        if (state.items.size > 1) stickyHeader {
            DraftGroupHeader(state, !state.isWorking, headerBackground) {
                scope.launch { draft.refresh() }
            }
        }
        items(state.items, key = DraftItem::url) { item ->
            DraftCard(
                item = item,
                draftId = draft.draftId,
                onRemove = { onRemove(item.url) },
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
        footer?.invoke(this)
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
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun DraftAddErrorCard(
    error: TaskError,
    isEnabled: Boolean,
    onChooseFolder: () -> Unit,
    onRetry: () -> Unit,
) {
    val context = LocalContext.current
    var hasStorage by remember { mutableStateOf(context.hasStorageAccess()) }
    var didGrantStorage by remember { mutableStateOf(false) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        val granted = context.hasStorageAccess()
        if (!hasStorage && granted) didGrantStorage = true
        hasStorage = granted
    }
    val (labelRes, action) = when {
        !hasStorage -> R.string.draft_grant_storage to context::openStorageAccessSettings
        didGrantStorage -> R.string.draft_retry to onRetry
        else -> R.string.draft_change_folder to onChooseFolder
    }
    Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        contentColor = MaterialTheme.colorScheme.onErrorContainer,
        shape = MaterialTheme.shapes.largeIncreased,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(painterResource(R.drawable.ic_info), null, Modifier.size(20.dp))
                Text(
                    stringResource(R.string.draft_add_failed),
                    style = MaterialTheme.typography.titleSmall,
                )
            }
            Text(engineText(error), style = MaterialTheme.typography.bodySmall)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                FilledTonalButton(
                    onClick = action,
                    enabled = isEnabled,
                    colors = ButtonDefaults.filledTonalButtonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError,
                    ),
                ) {
                    Text(stringResource(labelRes))
                }
            }
        }
    }
}

@Composable
private fun DraftGroupHeader(
    state: DraftState,
    isEnabled: Boolean,
    backgroundColor: Color,
    onRetryFailed: () -> Unit,
) {
    val failures = state.items.count { it.error != null }
    val size = state.items.sumOf { if (it.sizeText.isEmpty() && it.fileSize > 1L) it.fileSize else 0L }
    Row(
        Modifier.fillMaxWidth().background(backgroundColor).padding(vertical = 4.dp),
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
