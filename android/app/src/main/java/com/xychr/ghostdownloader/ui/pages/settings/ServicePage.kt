package com.xychr.ghostdownloader.ui.pages.settings

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.SettingRanges
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.model.TaskError
import com.xychr.ghostdownloader.ui.components.notice.LocalSnackbar
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.BrowserExtensionInstallRows
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.ConfirmDialog
import com.xychr.ghostdownloader.ui.components.settings.InfoSettingRow
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.NumberSettingRow
import com.xychr.ghostdownloader.ui.components.settings.OptionsSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import com.xychr.ghostdownloader.ui.components.settings.TextSettingRow
import com.xychr.ghostdownloader.ui.navigation.PermissionsSettingsRoute
import com.xychr.ghostdownloader.ui.navigation.Route
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Composable
fun ServicePage(
    onNavigate: (Route) -> Unit,
    onBack: () -> Unit,
    viewModel: SettingsViewModel,
) {
    val settings by viewModel.settings.collectAsStateWithLifecycle()

    SettingsScaffold(stringResource(R.string.settings_section_local_service), onBack) {
        val current = settings
        if (current == null) {
            LoadingRow()
            return@SettingsScaffold
        }

        val browserState = if (current.isBrowserExtensionEnabled) {
            remember { bridge.observe<BrowserExtension>("browserExtension") }
                .collectAsStateWithLifecycle(BrowserExtension()).value
        } else null

        val aria2State = if (current.isAria2RpcEnabled) {
            remember { bridge.observe<ListenState>("aria2Rpc") }
                .collectAsStateWithLifecycle(ListenState()).value
        } else null

        SettingSection {
            OptionsSettingRow(
                title = stringResource(R.string.settings_external_task),
                value = current.shouldDraftTakenDownload,
                options = listOf(
                    false to stringResource(R.string.settings_external_task_start),
                    true to stringResource(R.string.settings_external_task_edit),
                ),
                onSelect = { viewModel.set("shouldDraftTakenDownload", it) },
                description = stringResource(R.string.settings_external_task_desc),
            )
        }

        SettingSection(title = stringResource(R.string.settings_browser_extension)) {
            SwitchSettingRow(
                title = stringResource(R.string.settings_browser_extension),
                subtitle = if (browserState == null) {
                    stringResource(R.string.settings_browser_extension_desc)
                } else {
                    when (browserState.status) {
                        "connected" -> stringResource(
                            if (browserState.installType == "development") R.string.settings_browser_connected_development
                            else R.string.settings_browser_connected_store,
                            browserState.extensionVersion,
                        )
                        "listening" -> stringResource(R.string.settings_browser_listening, current.browserExtensionPort)
                        "failed" -> browserState.error?.let { engineText(it) }.orEmpty()
                        else -> stringResource(R.string.settings_browser_disconnected)
                    }
                },
                checked = current.isBrowserExtensionEnabled,
                onCheckedChange = { viewModel.set("isBrowserExtensionEnabled", it) },
            )
            if (browserState != null) {
                SwitchSettingRow(
                    title = stringResource(R.string.settings_browser_auto_port),
                    subtitle = stringResource(R.string.settings_browser_auto_port_desc),
                    checked = current.shouldAutoSelectBrowserPort,
                    onCheckedChange = { viewModel.set("shouldAutoSelectBrowserPort", it) },
                )
                if (current.shouldAutoSelectBrowserPort) {
                    InfoSettingRow(
                        title = stringResource(R.string.settings_browser_port),
                        subtitle = current.browserExtensionPort.toString(),
                    )
                } else {
                    NumberSettingRow(
                        title = stringResource(R.string.settings_browser_port),
                        value = current.browserExtensionPort,
                        range = SettingRanges["browserExtensionPort"],
                        onConfirm = { viewModel.set("browserExtensionPort", it) },
                    )
                }
                PairTokenRow(browserState.token)
            }
        }

        if (browserState != null) {
            SettingSection(description = stringResource(R.string.settings_browser_store_note)) {
                BrowserExtensionInstallRows()
            }
        }

        SettingSection(title = stringResource(R.string.settings_aria2_rpc)) {
            SwitchSettingRow(
                title = stringResource(R.string.settings_aria2_rpc),
                subtitle = if (aria2State == null) {
                    stringResource(R.string.settings_aria2_rpc_desc)
                } else when (aria2State.status) {
                    "failed" -> aria2State.error?.let { engineText(it) }.orEmpty()
                    else -> stringResource(R.string.settings_aria2_rpc_listening, current.aria2RpcPort)
                },
                checked = current.isAria2RpcEnabled,
                onCheckedChange = { viewModel.set("isAria2RpcEnabled", it) },
            )
            if (aria2State != null) {
                NumberSettingRow(
                    title = stringResource(R.string.settings_aria2_rpc_port),
                    value = current.aria2RpcPort,
                    range = SettingRanges["aria2RpcPort"],
                    onConfirm = { viewModel.set("aria2RpcPort", it) },
                )
                TextSettingRow(
                    title = stringResource(R.string.settings_aria2_rpc_token),
                    value = current.aria2RpcToken,
                    onConfirm = { viewModel.set("aria2RpcToken", it) },
                    emptyHint = stringResource(R.string.settings_aria2_rpc_token_desc),
                    isSecret = true,
                )
                SwitchSettingRow(
                    title = stringResource(R.string.settings_aria2_rpc_emulate),
                    subtitle = stringResource(R.string.settings_aria2_rpc_emulate_desc),
                    checked = current.aria2RpcEmulateFingerprint,
                    onCheckedChange = { viewModel.set("aria2RpcEmulateFingerprint", it) },
                )
            }
        }

        if (browserState != null || aria2State != null) {
            SettingSection(title = stringResource(R.string.settings_background_running)) {
                ActionSettingRow(
                    title = stringResource(R.string.settings_section_permissions),
                    subtitle = stringResource(R.string.settings_summary_permissions),
                    trailing = { ChevronIcon() },
                    onClick = { onNavigate(PermissionsSettingsRoute) },
                )
            }
        }
    }
}

@Serializable
private data class ListenState(
    val status: String = "",
    val port: Int = 0,
    val error: TaskError? = null,
)

@Serializable
private data class BrowserExtension(
    val status: String = "",
    val error: TaskError? = null,
    val token: String = "",
    val installType: String = "",
    val extensionVersion: String = "",
)

@Composable
private fun PairTokenRow(token: String) {
    val context = LocalContext.current
    val snackbar = LocalSnackbar.current
    val scope = rememberCoroutineScope()
    var isConfirming by remember { mutableStateOf(false) }

    ActionSettingRow(
        title = stringResource(R.string.settings_browser_token),
        subtitle = token,
        trailing = {
            IconButton(onClick = { isConfirming = true }) {
                Icon(
                    painterResource(R.drawable.ic_refresh),
                    contentDescription = stringResource(R.string.settings_browser_regenerate),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        onClick = {
            val clip = ClipData.newPlainText("token", token).apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    description.extras = PersistableBundle().apply {
                        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                    }
                }
            }
            context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                scope.launch {
                    snackbar.showSnackbar(context.getString(R.string.settings_browser_token_copied))
                }
            }
        },
    )

    if (isConfirming) {
        ConfirmDialog(
            title = stringResource(R.string.settings_browser_regenerate),
            message = stringResource(R.string.settings_browser_regenerate_confirm),
            onDismiss = { isConfirming = false },
            onConfirm = { scope.launch { bridge.invoke("regenerateBrowserToken") } },
        )
    }
}
