package com.xychr.ghostdownloader.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.model.Category
import com.xychr.ghostdownloader.model.TaskFile
import com.xychr.ghostdownloader.packs.PackFileAction
import com.xychr.ghostdownloader.packs.PackFileMeta
import com.xychr.ghostdownloader.ui.util.formatSize
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject

private const val INDENT_STEP = 16
private const val SEARCH_DELAY_MS = 200L

internal sealed interface TreeRow {
    val depth: Int
}

internal data class FolderRow(
    override val depth: Int,
    val key: List<String>,
    val descendants: List<Int>,
) : TreeRow

internal data class FileRow(override val depth: Int, val file: TaskFile) : TreeRow

private fun toKeys(groups: List<String>): List<List<String>> = groups.indices.map { groups.take(it + 1) }

internal fun buildCollapsed(files: List<TaskFile>, selected: Set<Int>): Set<List<String>> {
    val chosen = files.filter { it.index in selected }
    if (chosen.isEmpty() || chosen.size == files.size) return emptySet()
    return files.flatMap { toKeys(it.groups) }.toSet() - chosen.flatMap { toKeys(it.groups) }.toSet()
}

private data class ShownFiles(val query: String, val indexes: Set<Int>, val rows: List<TreeRow>)

private fun buildShownFiles(files: List<TaskFile>, query: String, collapsed: Set<List<String>>): ShownFiles {
    val shown = files.filter { it.path.contains(query, ignoreCase = true) }
    return ShownFiles(query, shown.map { it.index }.toSet(), buildRows(shown, collapsed))
}

// 不按 path 排序：path 不一定以 groups 开头，排序会把同一个文件夹拆成两段
internal fun buildRows(files: List<TaskFile>, collapsed: Set<List<String>>): List<TreeRow> {
    val rows = mutableListOf<TreeRow>()
    fun addRows(level: List<TaskFile>, parent: List<String>) {
        val depth = parent.size
        val folders = level.filter { it.groups.size > depth }.groupByTo(mutableMapOf()) { it.groups[depth] }
        level.forEach { file ->
            if (file.groups.size == depth) {
                rows += FileRow(depth, file)
                return@forEach
            }
            val members = folders.remove(file.groups[depth]) ?: return@forEach
            val key = parent + file.groups[depth]
            rows += FolderRow(depth, key, members.map { it.index })
            if (key !in collapsed) addRows(members, key)
        }
    }
    addRows(files, emptyList())
    return rows
}

@Composable
fun SelectableFileList(
    files: List<TaskFile>,
    selectedIndexes: Set<Int>,
    onSelectionChange: (Set<Int>) -> Unit,
    modifier: Modifier = Modifier,
    isEnabled: Boolean = true,
    categories: List<Category> = emptyList(),
    onRename: ((index: Int, newPath: String) -> Unit)? = null,
    fileMeta: PackFileMeta? = null,
    fileAction: PackFileAction? = null,
    onUpdatePackFields: ((index: Int, packFields: JsonObject) -> Unit)? = null,
    bottomContentPadding: Dp = 16.dp,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var renaming by rememberSaveable { mutableStateOf<Int?>(null) }
    var collapsed by rememberSaveable { mutableStateOf(buildCollapsed(files, selectedIndexes)) }

    val shownQuery = query.trim()
    val isSearching = shownQuery.isNotEmpty()
    val canToggleCollapse = !isSearching
    val collapsedNow = if (canToggleCollapse) collapsed else emptySet<List<String>>()
    val shown by produceState(remember { buildShownFiles(files, shownQuery, collapsedNow) }, files, shownQuery, collapsedNow) {
        if (shownQuery != value.query) delay(SEARCH_DELAY_MS)
        value = withContext(Dispatchers.Default) { buildShownFiles(files, shownQuery, collapsedNow) }
    }
    val visibleIndexes = shown.indexes
    val rows = shown.rows
    val canSelectShown = isEnabled && visibleIndexes.isNotEmpty()
    val topKeys = remember(files) { files.mapNotNull { it.groups.firstOrNull()?.let { one -> listOf(one) } }.toSet() }

    Column(modifier) {
        OutlinedTextField(
            query, { query = it }, label = { Text(stringResource(R.string.file_select_search)) },
            leadingIcon = { Icon(painterResource(R.drawable.ic_search), null) },
            trailingIcon = if (query.isEmpty()) null else {
                {
                    IconButton(onClick = { query = "" }) {
                        Icon(painterResource(R.drawable.ic_close), stringResource(R.string.file_select_clear_search))
                    }
                }
            },
            supportingText = if (isSearching) {
                { Text(stringResource(R.string.file_select_shown, visibleIndexes.size, files.size)) }
            } else null,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp), singleLine = true,
        )
        Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { onSelectionChange(selectedIndexes + visibleIndexes) }, enabled = canSelectShown) {
                Text(stringResource(R.string.file_select_all))
            }
            TextButton(onClick = { onSelectionChange(selectedIndexes - visibleIndexes) }, enabled = canSelectShown) {
                Text(stringResource(R.string.file_select_none))
            }
            TextButton(onClick = {
                val turnedOn = visibleIndexes.filterNot { it in selectedIndexes }.toSet()
                onSelectionChange(selectedIndexes - visibleIndexes + turnedOn)
            }, enabled = canSelectShown) {
                Text(stringResource(R.string.file_select_invert))
            }
            Spacer(Modifier.weight(1f))
            IconButton(onClick = { collapsed = emptySet() }, enabled = isEnabled && canToggleCollapse) {
                Icon(painterResource(R.drawable.ic_folder_open), stringResource(R.string.file_select_expand_all))
            }
            IconButton(onClick = { collapsed = topKeys }, enabled = isEnabled && canToggleCollapse) {
                Icon(painterResource(R.drawable.ic_folder), stringResource(R.string.file_select_collapse_all))
            }
        }
        if (categories.isNotEmpty()) FileCategoryMenu(files, categories, visibleIndexes, isEnabled = canSelectShown,
            onSelect = { chosen -> onSelectionChange(selectedIndexes - visibleIndexes + chosen) })
        if (rows.isEmpty() && isSearching) Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            Text(stringResource(R.string.file_select_empty), color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = bottomContentPadding)) {
            items(
                rows,
                key = { row ->
                    when (row) {
                        is FolderRow -> "d:${row.key}"
                        is FileRow -> "f:${row.file.index}"
                    }
                },
            ) { row ->
                when (row) {
                    is FolderRow -> {
                        val onExpand: (() -> Unit)? = if (canToggleCollapse) {
                            { collapsed = if (row.key in collapsed) collapsed - setOf(row.key) else collapsed + setOf(row.key) }
                        } else null
                        FolderItem(
                            row = row,
                            isExpanded = row.key !in collapsedNow,
                            selectedCount = row.descendants.count { it in selectedIndexes },
                            isEnabled = isEnabled,
                            onToggleExpand = onExpand,
                            onToggleSelect = { isOn ->
                                onSelectionChange(
                                    if (isOn) selectedIndexes + row.descendants else selectedIndexes - row.descendants
                                )
                            },
                        )
                    }

                    is FileRow -> {
                        val file = row.file
                        val rename = onRename
                        val updatePack = onUpdatePackFields
                        FileItem(
                            file = file,
                            depth = row.depth,
                            isSelected = file.index in selectedIndexes,
                            isRenaming = renaming == file.index,
                            isEnabled = isEnabled,
                            onToggleRename = { renaming = if (renaming == file.index) null else file.index },
                            onSelect = { isOn ->
                                onSelectionChange(
                                    if (isOn) selectedIndexes + file.index else selectedIndexes - file.index
                                )
                            },
                            onRenamePath = rename?.let { callback -> { path -> callback(file.index, path) } },
                            fileMeta = fileMeta,
                            fileAction = if (fileAction != null && updatePack != null) {
                                { fileAction(file, isEnabled) { updated -> updatePack(file.index, updated) } }
                            } else null,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FileCategoryMenu(files: List<TaskFile>, categories: List<Category>, visibleIndexes: Set<Int>,
                             isEnabled: Boolean, onSelect: (Set<Int>) -> Unit) {
    var isOpen by remember { mutableStateOf(false) }
    val choices = listOf(Category(name = stringResource(R.string.task_uncategorized))) + categories
    val shownByCategory = remember(files, visibleIndexes) {
        files.filter { it.index in visibleIndexes }.groupBy { it.categoryId }
    }
    Column(Modifier.padding(horizontal = 16.dp)) {
        Box {
            TextButton(onClick = { isOpen = true }, enabled = isEnabled) {
                Text(stringResource(R.string.task_select_category_files))
            }
            DropdownMenu(expanded = isOpen && isEnabled, onDismissRequest = { isOpen = false }) {
                choices.forEach { category ->
                    val matches = shownByCategory[category.categoryId].orEmpty()
                    DropdownMenuItem(text = {
                        Text(stringResource(R.string.task_select_category_count, engineText(category), matches.size))
                    }, enabled = matches.isNotEmpty(), onClick = {
                        isOpen = false
                        onSelect(matches.map { it.index }.toSet())
                    })
                }
            }
        }
        Text(stringResource(R.string.task_select_category_hint), style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun FolderItem(
    row: FolderRow,
    isExpanded: Boolean,
    selectedCount: Int,
    isEnabled: Boolean,
    onToggleExpand: (() -> Unit)?,
    onToggleSelect: (Boolean) -> Unit,
) {
    val selection = when (selectedCount) {
        0 -> ToggleableState.Off
        row.descendants.size -> ToggleableState.On
        else -> ToggleableState.Indeterminate
    }
    ListItem(
        supportingContent = { Text("$selectedCount/${row.descendants.size}") },
        leadingContent = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Spacer(Modifier.width((row.depth * INDENT_STEP).dp))
                TriStateCheckbox(
                    selection,
                    onClick = { onToggleSelect(selection != ToggleableState.On) },
                    enabled = isEnabled,
                )
                Icon(painterResource(R.drawable.ic_folder), null, Modifier.padding(start = 4.dp).size(20.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        trailingContent = {
            Icon(painterResource(R.drawable.ic_chevron_right), null,
                Modifier.size(20.dp).graphicsLayer { rotationZ = if (isExpanded) 90f else 0f },
                tint = MaterialTheme.colorScheme.onSurfaceVariant)
        },
        modifier = if (onToggleExpand == null) Modifier else Modifier.clickable(
            enabled = isEnabled,
            onClickLabel = stringResource(if (isExpanded) R.string.file_select_collapse else R.string.file_select_expand),
            onClick = onToggleExpand,
        ),
    ) {
        Text(row.key.last(), style = MaterialTheme.typography.titleSmall,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun FileItem(
    file: TaskFile,
    depth: Int,
    isSelected: Boolean,
    isRenaming: Boolean,
    isEnabled: Boolean,
    onToggleRename: () -> Unit,
    onSelect: (Boolean) -> Unit,
    onRenamePath: ((String) -> Unit)?,
    fileMeta: PackFileMeta?,
    fileAction: (@Composable () -> Unit)?,
) {
    ListItem(
        supportingContent = {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (file.size > 0L || fileMeta == null) Text(formatSize(file.size))
                fileMeta?.invoke(file)
            }
        },
        leadingContent = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Spacer(Modifier.width((depth * INDENT_STEP).dp))
                Checkbox(isSelected, onCheckedChange = null, enabled = isEnabled)
            }
        },
        trailingContent = if (onRenamePath == null && fileAction == null) null else {
            {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    fileAction?.invoke()
                    if (onRenamePath != null) IconButton(onClick = onToggleRename, enabled = isEnabled) {
                        Icon(painterResource(R.drawable.ic_edit), stringResource(R.string.file_rename))
                    }
                }
            }
        },
        modifier = if (isRenaming) Modifier else Modifier.toggleable(
            isSelected, enabled = isEnabled, role = Role.Checkbox, onValueChange = onSelect,
        ),
    ) {
        if (isRenaming) OutlinedTextField(
            file.path.substringAfterLast('/'),
            { name -> onRenamePath?.invoke(
                file.path.substringBeforeLast('/', "").let { if (it.isEmpty()) name else "$it/$name" }
            ) },
            singleLine = true, label = { Text(stringResource(R.string.file_name)) },
            modifier = Modifier.fillMaxWidth(),
        ) else Text(file.path.substringAfterLast('/'), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
