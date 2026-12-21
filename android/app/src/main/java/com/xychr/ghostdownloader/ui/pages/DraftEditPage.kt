package com.xychr.ghostdownloader.ui.pages

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.model.DraftItem
import com.xychr.ghostdownloader.ui.components.draft.DraftViewModel
import com.xychr.ghostdownloader.ui.components.draft.FileSelectSheet
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.pages.settings.IdentityState
import kotlinx.coroutines.flow.first

@Composable
fun DraftEditPage(item: DraftItem, draft: DraftViewModel, onBack: () -> Unit) {
    val categories by draft.categories.collectAsStateWithLifecycle()
    val url = item.url
    val model: TaskEditViewModel = viewModel(key = "${draft.draftId}:$url") {
        TaskEditViewModel(
            fetch = { bridge.query("draftOptions", url, draft.draftId) },
            send = { options -> bridge.invoke("applyDraftEdit", url, bridge.encode(options), draft.draftId) },
            fetchProfiles = { bridge.query("clientProfiles") },
            fetchIdentity = { bridge.observe<IdentityState>("settings").first() },
        )
    }
    val state by model.state.collectAsStateWithLifecycle()
    var isSelectingFiles by rememberSaveable(url) { mutableStateOf(false) }

    LaunchedEffect(state.isDone) { if (state.isDone) onBack() }

    TaskOptionsEditor(
        state = state,
        onChange = model::update,
        onSave = model::save,
        onCancelSave = model::cancelSave,
        onBack = onBack,
        onRetry = model::refresh,
    ) {
        if (item.canSelectFiles && item.files.size > 1) {
            SettingSection {
                ActionSettingRow(
                    title = stringResource(R.string.draft_select_files),
                    subtitle = stringResource(
                        R.string.draft_files_selected,
                        item.files.count { it.isSelected },
                        item.files.size,
                    ),
                    isEnabled = !state.isSaving,
                    trailing = { ChevronIcon() },
                    onClick = { isSelectingFiles = true },
                )
            }
        }
    }

    if (isSelectingFiles) FileSelectSheet(
        packId = item.packId,
        files = item.files,
        canRename = item.canRenameFiles,
        categories = if (categories.isEnabled) categories.categories else emptyList(),
        onApply = { initial, edited -> draft.updateFiles(item.url, initial, edited) },
        onDismiss = { isSelectingFiles = false },
    )
}
