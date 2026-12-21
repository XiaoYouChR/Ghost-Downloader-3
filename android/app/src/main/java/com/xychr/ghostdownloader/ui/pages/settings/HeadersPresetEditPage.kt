package com.xychr.ghostdownloader.ui.pages.settings

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.components.notice.LocalSnackbar
import com.xychr.ghostdownloader.ui.components.settings.HeadersEditor
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingsEdit
import com.xychr.ghostdownloader.ui.components.settings.SettingsEditState
import com.xychr.ghostdownloader.ui.components.settings.SettingsEditor
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold
import com.xychr.ghostdownloader.ui.components.settings.rememberHeadersEditorState

@Composable
fun HeadersPresetEditPage(
    index: Int,
    onBack: () -> Unit,
    viewModel: IdentityViewModel,
    modifier: Modifier = Modifier,
    copyFrom: Int = -1,
    onSaved: (Int) -> Unit = {},
    edit: SettingsEdit = viewModel(),
) {
    val identity by viewModel.identity.collectAsStateWithLifecycle()
    val defaultHeaders by viewModel.defaultHeaders.collectAsStateWithLifecycle()
    val editState by edit.state.collectAsStateWithLifecycle()
    val state = identity
    val defaults = defaultHeaders
    if (state == null || defaults == null) {
        SettingsScaffold(stringResource(R.string.identity_headers_preset_edit), onBack, modifier) { LoadingRow() }
        return
    }
    val existing = state.headersPresets.getOrNull(index)
    val source = state.headersPresets.getOrNull(copyFrom)
    if ((index >= 0 && existing == null) || (copyFrom >= 0 && source == null)) {
        SettingsScaffold(stringResource(R.string.identity_headers_preset_edit), onBack, modifier) { LoadingRow() }
        return
    }
    val targetIndex = rememberSaveable(index) { if (index < 0) state.headersPresets.size else index }
    val initial = existing ?: HeadersPreset(
        name = source?.let { stringResource(R.string.settings_copy_name, presetName(it.name)) }.orEmpty(),
        headers = source?.headers ?: state.headersPresets.getOrNull(state.currentHeadersPreset)?.headers.orEmpty(),
    )
    HeadersForm(
        initial = initial,
        defaults = defaults,
        isCreating = index < 0,
        state = editState,
        onSave = { preset ->
            edit.save {
                if (index < 0) viewModel.addHeadersPreset(preset) else viewModel.updateHeadersPreset(index, preset)
            }
        },
        onBack = {
            if (editState.isSaved) onSaved(targetIndex)
            onBack()
        },
        modifier = modifier,
    )
}

@Composable
fun HeadersForm(
    initial: HeadersPreset,
    defaults: Map<String, String>,
    isCreating: Boolean,
    state: SettingsEditState,
    onSave: (HeadersPreset) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val initialDisplayName = if (isCreating) initial.name else presetName(initial.name)
    var name by rememberSaveable { mutableStateOf(initialDisplayName) }
    val editorState = rememberHeadersEditorState(initial.headers)
    var shouldValidate by rememberSaveable { mutableStateOf(false) }
    var isMenuOpen by remember { mutableStateOf(false) }
    val nameFocus = remember { FocusRequester() }
    val snackbar = LocalSnackbar.current
    val trimmedName = name.trim()
    val storedName = if (!isCreating && trimmedName == initialDisplayName) initial.name else trimmedName
    val isChanged = storedName != initial.name || editorState.isChanged
    val restoredText = stringResource(R.string.headers_restored)
    val isSaving by rememberUpdatedState(state.isSaving)

    SettingsEditor(
        title = stringResource(if (isCreating) R.string.identity_headers_preset_add else R.string.identity_headers_preset_edit),
        state = state,
        isChanged = isChanged,
        canSave = name.isNotBlank() && editorState.isValid,
        canSubmitUnchanged = isCreating,
        onInvalid = {
            shouldValidate = true
            if (name.isBlank()) nameFocus.requestFocus() else editorState.focusFirstInvalid()
        },
        onSave = {
            snackbar.currentSnackbarData?.dismiss()
            onSave(HeadersPreset(storedName, editorState.toHeaders()))
        },
        onBack = onBack,
        modifier = modifier,
        actions = {
            Box {
                IconButton(onClick = { isMenuOpen = true }, enabled = !state.isSaving) {
                    Icon(painterResource(R.drawable.ic_more_vert), stringResource(R.string.settings_more_for, name))
                }
                DropdownMenu(isMenuOpen, { isMenuOpen = false }) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.headers_restore)) },
                        onClick = {
                            isMenuOpen = false
                            editorState.setHeaders(defaults, restoredText) { !isSaving }
                        },
                    )
                }
            }
        },
    ) {
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text(stringResource(R.string.identity_headers_preset_name)) },
            singleLine = true,
            enabled = !state.isSaving,
            isError = shouldValidate && name.isBlank(),
            supportingText = {
                if (shouldValidate && name.isBlank()) Text(stringResource(R.string.settings_name_required))
            },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).focusRequester(nameFocus),
        )
        HeadersEditor(
            state = editorState,
            isEnabled = !state.isSaving,
            shouldValidate = shouldValidate,
            onRequestValidation = { shouldValidate = true },
        )
    }
}
