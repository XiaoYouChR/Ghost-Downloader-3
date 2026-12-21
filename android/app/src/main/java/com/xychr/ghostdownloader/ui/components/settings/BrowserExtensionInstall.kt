package com.xychr.ghostdownloader.ui.components.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.model.TaskError
import com.xychr.ghostdownloader.ui.platform.exportExtensionCrx
import com.xychr.ghostdownloader.ui.platform.openUrl
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable

private const val EXTENSIONS_URL = "chrome://extensions"

@Serializable
private data class ExtensionStores(
    val chromeWebstore: String = "",
    val edgeAddons: String = "",
    val firefoxAddons: String = "",
)

@Serializable
private data class ExtensionInstall(
    val folder: String = "",
    val error: TaskError? = null,
)

@Composable
fun BrowserExtensionInstallRows() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val stores = remember { bridge.observe<ExtensionStores>("browserExtension") }
        .collectAsStateWithLifecycle(ExtensionStores())
    var installedFolder by remember { mutableStateOf("") }
    var installError by remember { mutableStateOf<TaskError?>(null) }
    var isExportFailed by remember { mutableStateOf(false) }
    val exportLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/x-chrome-extension"),
    ) { uri ->
        if (uri != null) scope.launch {
            isExportFailed = try {
                withContext(Dispatchers.IO) { context.exportExtensionCrx(uri) }
                false
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                true
            }
        }
    }

    ActionSettingRow(
        title = stringResource(R.string.settings_browser_store_chrome),
        onClick = { context.openUrl(stores.value.chromeWebstore) },
    )
    ActionSettingRow(
        title = stringResource(R.string.settings_browser_store_edge),
        onClick = { context.openUrl(stores.value.edgeAddons) },
    )
    ActionSettingRow(
        title = stringResource(R.string.settings_browser_store_firefox),
        onClick = { context.openUrl(stores.value.firefoxAddons) },
    )
    ActionSettingRow(
        title = stringResource(R.string.settings_browser_install),
        subtitle = installError?.let { stringResource(R.string.settings_browser_install_failed, engineText(it)) }
            ?: stringResource(R.string.settings_browser_install_desc),
        onClick = {
            scope.launch {
                val result = bridge.query<ExtensionInstall>("installBrowserExtension")
                installError = result.error
                installedFolder = result.folder
            }
        },
    )
    ActionSettingRow(
        title = stringResource(R.string.settings_browser_export_crx),
        subtitle = if (isExportFailed) stringResource(R.string.settings_browser_export_failed) else null,
        onClick = { exportLauncher.launch("Extension.crx") },
    )

    if (installedFolder.isNotEmpty()) {
        ExtensionInstallDialog(installedFolder, onDismiss = { installedFolder = "" })
    }
}

private class InstallStep(val id: Int, vararg val chips: Pair<String, SpanStyle>)

@Composable
private fun ExtensionInstallDialog(folder: String, onDismiss: () -> Unit) {
    val context = LocalContext.current
    var isCopied by remember { mutableStateOf(false) }
    val chip = SpanStyle(background = MaterialTheme.colorScheme.surfaceContainerHighest)
    val code = chip.copy(fontFamily = FontFamily.Monospace)
    val steps = listOf(
        InstallStep(R.string.extension_install_step_open, EXTENSIONS_URL to code),
        InstallStep(R.string.extension_install_step_developer,
            stringResource(R.string.extension_install_developer_mode) to chip),
        InstallStep(R.string.extension_install_step_load,
            stringResource(R.string.extension_install_load_unpacked) to chip, folder to code),
        InstallStep(R.string.extension_install_step_enable),
        InstallStep(R.string.extension_install_step_pair,
            stringResource(R.string.extension_install_popup) to chip,
            stringResource(R.string.extension_install_auto_pair) to chip),
    )

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.extension_install_title)) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                steps.forEachIndexed { index, step -> InstallStepRow(index + 1, step) }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                context.copyText(EXTENSIONS_URL)
                isCopied = true
            }) {
                Text(stringResource(if (isCopied) R.string.extension_install_copied else R.string.extension_install_copy))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_close)) }
        },
    )
}

@Composable
private fun InstallStepRow(number: Int, step: InstallStep) {
    val template = stringResource(step.id, *Array(step.chips.size) { "\u0000$it\u0000" })
    val text = buildAnnotatedString {
        var last = 0
        Regex("\u0000(\\d)\u0000").findAll(template).forEach { match ->
            append(template.substring(last, match.range.first))
            val (chipText, style) = step.chips[match.groupValues[1].toInt()]
            withStyle(style) { append("\u00A0$chipText\u00A0") }
            last = match.range.last + 1
        }
        append(template.substring(last))
    }
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primary, modifier = Modifier.size(24.dp)) {
            Box(contentAlignment = Alignment.Center) {
                Text(number.toString(), style = MaterialTheme.typography.labelLarge)
            }
        }
        Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
    }
}

private fun Context.copyText(text: String) {
    getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("url", text))
}
