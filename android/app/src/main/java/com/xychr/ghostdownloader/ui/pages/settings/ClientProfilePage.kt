package com.xychr.ghostdownloader.ui.pages.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.components.settings.ClientProfileRow
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.matchClientProfile
import com.xychr.ghostdownloader.ui.components.settings.SettingsEdit
import com.xychr.ghostdownloader.ui.components.settings.SettingsEditor
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold

@Composable
fun ClientProfilePage(
    onBack: () -> Unit,
    viewModel: IdentityViewModel,
    modifier: Modifier = Modifier,
    edit: SettingsEdit = viewModel(),
) {
    val identity by viewModel.identity.collectAsStateWithLifecycle()
    val profiles by viewModel.profiles.collectAsStateWithLifecycle()
    val editState by edit.state.collectAsStateWithLifecycle()
    val current = identity
    val availableProfiles = profiles
    if (current == null || availableProfiles == null) {
        SettingsScaffold(stringResource(R.string.identity_profile_choose), onBack, modifier) { LoadingRow() }
        return
    }
    var value by rememberSaveable { mutableStateOf(current.clientProfile) }
    SettingsEditor(
        stringResource(R.string.identity_profile_choose), editState,
        isChanged = value != current.clientProfile,
        canSave = matchClientProfile(value, availableProfiles),
        onSave = { val selected = value; edit.save { viewModel.setClientProfile(selected) } },
        onBack = onBack, modifier = modifier,
    ) {
        ClientProfileRow(value, availableProfiles, { value = it }, isEnabled = !editState.isSaving)
    }
}
