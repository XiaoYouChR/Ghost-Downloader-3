package com.xychr.ghostdownloader.ui.pages.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.SettingRanges
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.NumberSettingRow
import com.xychr.ghostdownloader.ui.components.settings.OptionsSettingRow
import com.xychr.ghostdownloader.ui.components.settings.PathSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold
import com.xychr.ghostdownloader.ui.components.settings.SliderSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import com.xychr.ghostdownloader.ui.navigation.CategorySettingsRoute
import com.xychr.ghostdownloader.ui.navigation.Route
import com.xychr.ghostdownloader.ui.platform.defaultDownloadFolder
import com.xychr.ghostdownloader.ui.platform.rememberFolderPicker

@Composable
fun DownloadPage(
    onNavigate: (Route) -> Unit,
    onBack: () -> Unit,
    viewModel: SettingsViewModel,
) {
    val settings by viewModel.settings.collectAsStateWithLifecycle()

    SettingsScaffold(stringResource(R.string.settings_section_download), onBack) {
        val current = settings
        if (current == null) {
            LoadingRow()
            return@SettingsScaffold
        }
        val picker = rememberFolderPicker { viewModel.set("downloadFolder", it) }

        SettingSection(title = stringResource(R.string.settings_download_files)) {
            PathSettingRow(
                title = stringResource(R.string.settings_download_folder),
                path = current.downloadFolder,
                picker = picker,
                onReset = { viewModel.set("downloadFolder", defaultDownloadFolder()) },
            )
            SwitchSettingRow(
                title = stringResource(R.string.settings_use_last_folder),
                subtitle = stringResource(R.string.settings_use_last_folder_desc),
                checked = current.shouldUseLastFolder,
                onCheckedChange = { viewModel.set("shouldUseLastFolder", it) },
            )
            ActionSettingRow(
                title = stringResource(R.string.category_manage),
                subtitle = stringResource(
                    if (current.isCategoryEnabled) R.string.settings_enabled else R.string.settings_summary_category,
                ),
                trailing = { ChevronIcon() },
                onClick = { onNavigate(CategorySettingsRoute()) },
            )
            OptionsSettingRow(
                title = stringResource(R.string.settings_name_conflict),
                value = current.nameConflict,
                options = listOf(
                    "keepBoth" to stringResource(R.string.name_conflict_keep_both),
                    "overwrite" to stringResource(R.string.name_conflict_overwrite),
                    "ask" to stringResource(R.string.settings_name_conflict_ask),
                ),
                onSelect = { viewModel.set("nameConflict", it) },
            )
            SwitchSettingRow(
                title = stringResource(R.string.settings_preserve_modified),
                subtitle = stringResource(R.string.settings_preserve_modified_desc),
                checked = current.shouldPreserveLastModified,
                onCheckedChange = { viewModel.set("shouldPreserveLastModified", it) },
            )
            SwitchSettingRow(
                title = stringResource(R.string.settings_remove_missing_tasks),
                subtitle = stringResource(R.string.settings_remove_missing_tasks_desc),
                checked = current.shouldRemoveMissingTasks,
                onCheckedChange = { viewModel.set("shouldRemoveMissingTasks", it) },
            )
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

        SettingSection(title = stringResource(R.string.settings_download_speed)) {
            SliderSettingRow(
                title = stringResource(R.string.settings_max_task_num),
                value = current.maxTaskNum,
                range = SettingRanges["maxTaskNum"],
                valueText = { it.toString() },
                onCommit = { viewModel.set("maxTaskNum", it) },
            )
            SliderSettingRow(
                title = stringResource(R.string.settings_pre_block_num),
                value = current.preBlockNum,
                range = SettingRanges["preBlockNum"],
                valueText = { it.toString() },
                onCommit = { viewModel.set("preBlockNum", it) },
            )
            SwitchSettingRow(
                title = stringResource(R.string.settings_auto_speed_up),
                subtitle = stringResource(R.string.settings_auto_speed_up_desc),
                checked = current.autoSpeedUp,
                onCheckedChange = { viewModel.set("autoSpeedUp", it) },
            )
            NumberSettingRow(
                title = stringResource(R.string.settings_reassign_size),
                value = current.maxReassignSize,
                range = SettingRanges["maxReassignSize"],
                unit = "KB",
                onConfirm = { viewModel.set("maxReassignSize", it) },
            )
            SwitchSettingRow(
                title = stringResource(R.string.settings_speed_limit_enabled),
                checked = current.isSpeedLimitEnabled,
                onCheckedChange = { viewModel.set("isSpeedLimitEnabled", it) },
            )
            if (current.isSpeedLimitEnabled) {
                val limit = SettingRanges["speedLimitation"]
                NumberSettingRow(
                    title = stringResource(R.string.settings_speed_limit),
                    value = current.speedLimitation / 1024,
                    range = limit.first / 1024..limit.last / 1024,
                    unit = "KB/s",
                    onConfirm = { viewModel.set("speedLimitation", it * 1024) },
                )
            }
        }
    }
}
