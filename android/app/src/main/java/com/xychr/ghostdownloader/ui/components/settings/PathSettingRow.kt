package com.xychr.ghostdownloader.ui.components.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.model.Settings
import com.xychr.ghostdownloader.ui.platform.FolderPickerState
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

@Composable
fun PathSettingRow(
    title: String,
    path: String,
    picker: FolderPickerState,
    subtitle: String? = null,
    isEnabled: Boolean = true,
    error: String? = null,
    onReset: (() -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    val recents = remember {
        bridge.observe<Settings>("settings").map { it.recentFolders }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(emptyList())
    var isChoosing by remember { mutableStateOf(false) }

    val choose: () -> Unit = {
        isChoosing = false
        picker.launch()
    }
    val pick: (String) -> Unit = { folder ->
        isChoosing = false
        picker.onPicked(folder)
    }
    val remove: (String) -> Unit = { folder ->
        scope.launch { bridge.invoke("removeRecentFolder", folder) }
        if (recents.value.size <= 1) isChoosing = false
    }

    Column {
        ActionSettingRow(
            title = title,
            subtitle = subtitle ?: path,
            onClick = {
                if (!isEnabled) return@ActionSettingRow
                if (recents.value.isEmpty()) choose() else isChoosing = true
            },
            trailing = onReset?.let { reset ->
                {
                    IconButton(onClick = reset, enabled = isEnabled) {
                        Icon(
                            painterResource(R.drawable.ic_restore),
                            contentDescription = stringResource(R.string.settings_restore_default),
                        )
                    }
                }
            },
        )
        val note = if (picker.isRejected) stringResource(R.string.task_local_folder_only) else error
        if (note != null) Text(
            note,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }

    if (isChoosing) {
        val folders = recents.value
        if (folders.isNotEmpty()) AlertDialog(
            onDismissRequest = { isChoosing = false },
            title = { Text(title) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()).selectableGroup()) {
                    folders.forEach { folder ->
                        RecentFolderRow(
                            folder = folder,
                            isSelected = folder == path,
                            onPick = { pick(folder) },
                            onRemove = { remove(folder) },
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = choose) { Text(stringResource(R.string.path_choose_folder)) }
            },
            dismissButton = {
                TextButton(onClick = { isChoosing = false }) {
                    Text(stringResource(R.string.action_cancel))
                }
            },
        )
    }
}

@Composable
private fun RecentFolderRow(
    folder: String,
    isSelected: Boolean,
    onPick: () -> Unit,
    onRemove: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .selectable(selected = isSelected, role = Role.RadioButton, onClick = onPick)
                .padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RadioButton(selected = isSelected, onClick = null)
            Text(folder, modifier = Modifier.padding(start = 8.dp))
        }
        IconButton(onClick = onRemove) {
            Icon(
                painterResource(R.drawable.ic_close),
                contentDescription = stringResource(R.string.path_remove_recent),
            )
        }
    }
}
