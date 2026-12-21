package com.xychr.ghostdownloader.ui.components.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.platform.rememberFilePicker

@Composable
fun FileSettingRow(
    title: String,
    path: String,
    onConfirm: (String) -> Unit,
    modifier: Modifier = Modifier,
    emptyHint: String = "",
    placeholder: String = "",
    isEnabled: Boolean = true,
) {
    val filePicker = rememberFilePicker(onConfirm)

    Column(modifier) {
        TextSettingRow(
            title = title,
            value = path,
            emptyHint = emptyHint,
            placeholder = placeholder,
            isEnabled = isEnabled,
            trailing = {
                Row {
                    if (path.isNotEmpty()) {
                        IconButton(
                            onClick = {
                                filePicker.clearRejected()
                                onConfirm("")
                            },
                            enabled = isEnabled,
                        ) {
                            Icon(
                                painterResource(R.drawable.ic_close),
                                contentDescription = stringResource(R.string.action_clear),
                            )
                        }
                    }
                    IconButton(onClick = { filePicker.launch() }, enabled = isEnabled) {
                        Icon(
                            painterResource(R.drawable.ic_folder_open),
                            contentDescription = stringResource(R.string.action_choose_file),
                        )
                    }
                }
            },
            onConfirm = {
                filePicker.clearRejected()
                onConfirm(it)
            },
        )
        if (filePicker.isRejected) {
            Text(
                text = stringResource(R.string.task_local_file_only),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
        }
    }
}
