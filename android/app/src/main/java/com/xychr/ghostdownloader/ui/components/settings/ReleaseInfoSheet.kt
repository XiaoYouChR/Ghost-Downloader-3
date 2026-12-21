package com.xychr.ghostdownloader.ui.components.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.m3.Markdown
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.pages.settings.ReleaseNotes

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReleaseInfoSheet(
    version: String,
    isReady: Boolean,
    installFailed: Boolean,
    loadNotes: suspend () -> ReleaseNotes,
    onDismiss: () -> Unit,
    onPrimaryAction: () -> Unit,
    onOpenInBrowser: (String) -> Unit,
    onIgnore: (() -> Unit)? = null,
    onFixPermission: (() -> Unit)? = null,
) {
    var notes by remember(version) { mutableStateOf<ReleaseNotes?>(null) }
    LaunchedEffect(version) {
        notes = loadNotes()
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        ),
    ) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 24.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(notes?.version?.ifEmpty { version } ?: version, style = MaterialTheme.typography.titleLarge)
                notes?.publishedAt?.take(10)?.takeIf(String::isNotEmpty)?.let {
                    Spacer(Modifier.width(8.dp))
                    Text(it, style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (notes?.prerelease == true) {
                Text(
                    stringResource(R.string.settings_update_prerelease),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
            Spacer(Modifier.height(16.dp))
            val loaded = notes
            if (loaded == null) {
                CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
            } else {
                Markdown(
                    loaded.body.ifEmpty { stringResource(R.string.settings_update_no_notes) },
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState()),
                )
            }
            if (isReady && installFailed && onFixPermission != null) {
                Spacer(Modifier.height(8.dp))
                TextButton(onClick = onFixPermission) {
                    Text(stringResource(R.string.settings_update_install_failed),
                        color = MaterialTheme.colorScheme.error)
                }
            }
            Spacer(Modifier.height(16.dp))
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                notes?.releaseUrl?.takeIf(String::isNotEmpty)?.let { url ->
                    TextButton(onClick = { onOpenInBrowser(url) }) {
                        Text(stringResource(R.string.settings_update_open_in_browser))
                    }
                }
                if (onIgnore != null) {
                    TextButton(onClick = onIgnore) {
                        Text(stringResource(R.string.settings_update_ignore))
                    }
                }
                Button(onClick = {
                    onPrimaryAction()
                    if (!isReady) onDismiss()
                }) {
                    Text(stringResource(
                        if (isReady) R.string.settings_update_install else R.string.settings_update_download
                    ))
                }
            }
        }
    }
}
