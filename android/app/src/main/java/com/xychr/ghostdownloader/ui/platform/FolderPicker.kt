package com.xychr.ghostdownloader.ui.platform

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue

class FilePickerState(
    val launch: () -> Unit,
    val isRejected: Boolean,
    val clearRejected: () -> Unit,
)

@Composable
fun rememberFilePicker(onPicked: (String) -> Unit): FilePickerState {
    var isRejected by rememberSaveable { mutableStateOf(false) }
    val sink = rememberUpdatedState(onPicked)

    val launcher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val path = uri.toFilePath()
        if (path != null) {
            isRejected = false
            sink.value(path)
        } else {
            isRejected = true
        }
    }

    val launch = remember(launcher) { { launcher.launch(arrayOf("*/*")) } }
    val clearRejected = remember { { isRejected = false } }
    return remember(launch, isRejected, clearRejected) { FilePickerState(launch, isRejected, clearRejected) }
}

class FolderPickerState(
    val launch: () -> Unit,
    val onPicked: (String) -> Unit,
    val isRejected: Boolean,
)

@Composable
fun rememberFolderPicker(onPicked: (String) -> Unit): FolderPickerState {
    var isRejected by remember { mutableStateOf(false) }
    val sink = rememberUpdatedState(onPicked)

    val launcher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocumentTree()
    ) { uri ->
        when {
            uri == null -> Unit
            uri.authority == EXTERNAL_STORAGE_AUTHORITY -> {
                isRejected = false
                sink.value(uri.toFolderPath())
            }

            else -> isRejected = true
        }
    }

    val launch = remember(launcher) { { launcher.launch(null) } }
    val deliver = remember { { path: String -> sink.value(path) } }
    return remember(launch, deliver, isRejected) { FolderPickerState(launch, deliver, isRejected) }
}
