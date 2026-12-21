package com.xychr.ghostdownloader.ui.pages.settings

import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.xychr.ghostdownloader.BuildConfig
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.components.notice.LocalSnackbar
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.InfoSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ReleaseInfoSheet
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import com.xychr.ghostdownloader.ui.components.settings.UpdateCard
import com.xychr.ghostdownloader.ui.navigation.LicensesRoute
import com.xychr.ghostdownloader.ui.navigation.PackInfoRoute
import com.xychr.ghostdownloader.ui.navigation.PermissionsSettingsRoute
import com.xychr.ghostdownloader.ui.navigation.Route
import com.xychr.ghostdownloader.ui.platform.openUrl
import kotlinx.coroutines.launch

private const val FEEDBACK_URL = "https://github.com/XiaoYouChR/Ghost-Downloader-3/issues"
private const val AUTHOR_URL = "https://space.bilibili.com/437313511"
private const val COPYRIGHT = "© 2026 XiaoYouChR"

@Composable
fun AboutPage(
    onNavigate: (Route) -> Unit,
    onBack: () -> Unit,
    viewModel: SettingsViewModel,
    updateViewModel: UpdateViewModel,
) {
    val context = LocalContext.current
    val snackbar = LocalSnackbar.current
    val scope = rememberCoroutineScope()
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val updateState by updateViewModel.state.collectAsStateWithLifecycle()
    val hasCheckedManually by updateViewModel.hasCheckedManually.collectAsStateWithLifecycle()
    val installFailed by updateViewModel.installFailed.collectAsStateWithLifecycle()
    val isIgnored by updateViewModel.isIgnored.collectAsStateWithLifecycle()
    var showReleaseInfo by remember { mutableStateOf(false) }

    val onIgnore = if (isIgnored) null else updateViewModel::ignore
    val onFixPermission = {
        updateViewModel.clearInstallFailed()
        onNavigate(PermissionsSettingsRoute)
    }

    SettingsScaffold(stringResource(R.string.settings_section_about), onBack) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 16.dp, bottom = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Image(
                painter = painterResource(R.drawable.ghost_logo),
                contentDescription = null,
                modifier = Modifier.size(72.dp),
            )
            Spacer(Modifier.height(12.dp))
            Text(
                text = stringResource(R.string.app_name),
                style = MaterialTheme.typography.headlineSmall,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = "v${BuildConfig.VERSION_NAME}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .clip(MaterialTheme.shapes.small)
                    .clickable {
                        val label = "${context.getString(R.string.app_name)} v${BuildConfig.VERSION_NAME}"
                        context.getSystemService(ClipboardManager::class.java)
                            .setPrimaryClip(ClipData.newPlainText("version", label))
                        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                            scope.launch { snackbar.showSnackbar(context.getString(R.string.task_detail_copied)) }
                        }
                    }
                    .padding(horizontal = 8.dp, vertical = 2.dp),
            )
            Text(
                text = COPYRIGHT,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        if (updateState.isActive) {
            UpdateCard(
                state = updateState,
                installFailed = installFailed,
                onViewNotes = { showReleaseInfo = true },
                onDownload = updateViewModel::download,
                onInstall = updateViewModel::install,
                onIgnore = onIgnore,
                onFixPermission = onFixPermission,
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }

        if (!updateState.isActive || settings != null) {
            SettingSection {
                if (!updateState.isActive) {
                    if (updateState.state == "checking") {
                        InfoSettingRow(
                            title = stringResource(R.string.settings_check_update),
                            subtitle = stringResource(R.string.settings_checking_update),
                        )
                    } else {
                        ActionSettingRow(
                            title = stringResource(R.string.settings_check_update),
                            subtitle = when {
                                updateState.error != null -> stringResource(R.string.settings_update_failed)
                                hasCheckedManually -> stringResource(R.string.settings_update_latest)
                                else -> null
                            },
                            onClick = updateViewModel::check,
                        )
                    }
                }
                settings?.let {
                    SwitchSettingRow(
                        title = stringResource(R.string.settings_check_update_at_startup),
                        subtitle = stringResource(R.string.settings_check_update_at_startup_desc),
                        checked = it.shouldCheckUpdateAtStartup,
                        onCheckedChange = { checked -> viewModel.set("shouldCheckUpdateAtStartup", checked) },
                    )
                }
            }
        }

        SettingSection {
            ActionSettingRow(
                title = stringResource(R.string.settings_pack_info),
                trailing = { ChevronIcon() },
                onClick = { onNavigate(PackInfoRoute) },
            )
            ActionSettingRow(
                title = stringResource(R.string.settings_feedback),
                subtitle = FEEDBACK_URL,
                onClick = { context.openUrl(FEEDBACK_URL) },
            )
            ActionSettingRow(
                title = stringResource(R.string.settings_author),
                subtitle = stringResource(R.string.settings_author_desc),
                onClick = { context.openUrl(AUTHOR_URL) },
            )
            ActionSettingRow(
                title = stringResource(R.string.settings_licenses),
                trailing = { ChevronIcon() },
                onClick = { onNavigate(LicensesRoute) },
            )
        }
    }

    if (showReleaseInfo && updateState.version.isNotEmpty()) {
        val isReady = updateState.state == "ready"
        ReleaseInfoSheet(
            version = updateState.version,
            isReady = isReady,
            installFailed = installFailed,
            loadNotes = { updateViewModel.loadReleaseNotes(updateState.version) },
            onDismiss = { showReleaseInfo = false },
            onPrimaryAction = if (isReady) updateViewModel::install else updateViewModel::download,
            onOpenInBrowser = { context.openUrl(it) },
            onIgnore = onIgnore?.let { ignore -> { ignore(); showReleaseInfo = false } },
            onFixPermission = {
                showReleaseInfo = false
                onFixPermission()
            },
        )
    }
}
