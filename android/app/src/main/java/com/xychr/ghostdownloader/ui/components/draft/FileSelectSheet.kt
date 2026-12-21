package com.xychr.ghostdownloader.ui.components.draft

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.model.Category
import com.xychr.ghostdownloader.model.TaskFile
import com.xychr.ghostdownloader.packs.PackRegistry
import com.xychr.ghostdownloader.ui.components.SelectableFileList

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FileSelectSheet(
    packId: String,
    files: List<TaskFile>,
    canRename: Boolean,
    categories: List<Category>,
    onApply: (initial: List<TaskFile>, edited: List<TaskFile>) -> Unit,
    onDismiss: () -> Unit,
) {
    val packUi = PackRegistry[packId]
    val initialFiles = remember { files }
    var editedFiles by remember { mutableStateOf(initialFiles) }
    // editedFiles 的 isSelected 在编辑期间保持陈旧，应用时才由 selectedIndexes 落回去
    var selectedIndexes by remember {
        mutableStateOf(files.filter { it.isSelected }.map { it.index }.toSet())
    }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        ),
    ) {
        Column(Modifier.fillMaxHeight(0.85f).imePadding()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    stringResource(R.string.draft_select_files),
                    style = MaterialTheme.typography.titleLarge,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    stringResource(R.string.draft_files_selected, selectedIndexes.size, editedFiles.size),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            SelectableFileList(
                files = editedFiles,
                selectedIndexes = selectedIndexes,
                onSelectionChange = { selectedIndexes = it },
                categories = categories,
                onRename = if (canRename) ({ index, path ->
                    editedFiles = editedFiles.map { if (it.index == index) it.copy(path = path) else it }
                }) else null,
                fileMeta = packUi?.fileMeta,
                fileAction = packUi?.fileAction,
                onUpdatePackFields = { index, packFields ->
                    editedFiles = editedFiles.map { if (it.index == index) it.copy(packFields = packFields) else it }
                },
                modifier = Modifier.weight(1f),
            )
            Button(
                onClick = {
                    onApply(initialFiles, editedFiles.map { it.copy(isSelected = it.index in selectedIndexes) })
                    onDismiss()
                },
                enabled = selectedIndexes.isNotEmpty(),
                modifier = Modifier.fillMaxWidth().padding(16.dp),
            ) {
                Text(stringResource(R.string.draft_apply))
            }
        }
    }
}
