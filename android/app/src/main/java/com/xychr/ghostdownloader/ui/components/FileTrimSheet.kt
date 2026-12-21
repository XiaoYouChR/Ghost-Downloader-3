package com.xychr.ghostdownloader.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.model.TaskFile
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.packs.withField
import com.xychr.ghostdownloader.ui.util.formatDuration
import com.xychr.ghostdownloader.ui.util.parseDuration
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@Composable
fun FileTrimMeta(packFields: JsonObject) {
    val duration = packFields.int("duration")
    val start = packFields.int("startTime")
    val end = packFields.int("endTime")
    if (duration > 0) Text(formatDuration(duration.toLong()))
    if (start > 0 || end > 0) Text("${formatDuration(start.toLong())}–${formatDuration(end.toLong())}")
}

@Composable
fun FileTrimAction(
    file: TaskFile,
    isEnabled: Boolean,
    onUpdate: (JsonObject) -> Unit,
) {
    if ("startTime" !in file.packFields) return
    var isOpen by rememberSaveable(file.index) { mutableStateOf(false) }
    IconButton(onClick = { isOpen = true }, enabled = isEnabled) {
        Icon(painterResource(R.drawable.ic_cut), stringResource(R.string.task_trim_title))
    }
    if (isOpen) FileTrimSheet(
        name = file.path.substringAfterLast('/'),
        startTime = file.packFields.int("startTime"),
        endTime = file.packFields.int("endTime"),
        onApply = { start, end ->
            onUpdate(
                file.packFields
                    .withField("startTime", JsonPrimitive(start))
                    .withField("endTime", JsonPrimitive(end)),
            )
            isOpen = false
        },
        onDismiss = { isOpen = false },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FileTrimSheet(
    name: String,
    startTime: Int,
    endTime: Int,
    onApply: (Int, Int) -> Unit,
    onDismiss: () -> Unit,
) {
    var start by rememberSaveable(name, startTime) { mutableStateOf(if (startTime > 0) formatDuration(startTime.toLong()) else "") }
    var end by rememberSaveable(name, endTime) { mutableStateOf(if (endTime > 0) formatDuration(endTime.toLong()) else "") }

    val parsedStart = parseDuration(start)
    val parsedEnd = parseDuration(end)
    val isCleared = start.isBlank() && end.isBlank()
    val isValid = isCleared || (parsedStart != null && parsedEnd != null && parsedStart < parsedEnd)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        ),
    ) {
        Column(Modifier.imePadding().padding(horizontal = 24.dp).padding(bottom = 24.dp)) {
            Text(stringResource(R.string.task_trim_title), style = MaterialTheme.typography.titleLarge)
            Text(
                text = name,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 4.dp),
            )
            Spacer(Modifier.height(16.dp))
            Row {
                OutlinedTextField(
                    value = start,
                    onValueChange = { start = it },
                    label = { Text(stringResource(R.string.draft_trim_start)) },
                    singleLine = true,
                    isError = start.isNotBlank() && parsedStart == null,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(12.dp))
                OutlinedTextField(
                    value = end,
                    onValueChange = { end = it },
                    label = { Text(stringResource(R.string.draft_trim_end)) },
                    singleLine = true,
                    isError = end.isNotBlank() && parsedEnd == null,
                    modifier = Modifier.weight(1f),
                )
            }
            Text(
                text = stringResource(R.string.task_trim_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 8.dp),
            )
            Spacer(Modifier.height(16.dp))
            Row(Modifier.fillMaxWidth()) {
                TextButton(onClick = { start = ""; end = "" }) {
                    Text(stringResource(R.string.task_trim_clear))
                }
                Spacer(Modifier.weight(1f))
                Button(
                    onClick = { onApply(parsedStart ?: 0, parsedEnd ?: 0) },
                    enabled = isValid,
                ) {
                    Text(stringResource(R.string.task_apply))
                }
            }
        }
    }
}
