package com.xychr.ghostdownloader.ui.pages.settings

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.EmptyRow
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold
import com.xychr.ghostdownloader.ui.components.settings.clientProfileLabel
import com.xychr.ghostdownloader.ui.navigation.IdentityPresetEditRoute
import com.xychr.ghostdownloader.ui.navigation.Route

@Composable
fun IdentityPresetsPage(
    onNavigate: (Route) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    viewModel: IdentityViewModel,
) {
    val identity by viewModel.identity.collectAsStateWithLifecycle()
    val isBusy by viewModel.isBusy.collectAsStateWithLifecycle()
    val state = identity
    var removing by remember { mutableStateOf<IdentityPreset?>(null) }

    SettingsScaffold(
        title = stringResource(R.string.identity_rules),
        onBack = onBack,
        modifier = modifier,
        actions = {
            IconButton(
                onClick = { onNavigate(IdentityPresetEditRoute()) },
                enabled = state != null && !isBusy,
            ) {
                Icon(painterResource(R.drawable.ic_add), stringResource(R.string.identity_rule_add))
            }
        },
    ) {
        if (state == null) {
            LoadingRow()
            return@SettingsScaffold
        }
        if (isBusy) LinearProgressIndicator(Modifier.fillMaxWidth())
        SettingSection(description = stringResource(R.string.identity_rules_desc)) {
            if (state.identityPresets.isEmpty()) {
                EmptyRow(stringResource(R.string.identity_rules_empty))
            } else {
                state.identityPresets.forEachIndexed { index, preset ->
                    var isMenuOpen by remember(preset) { mutableStateOf(false) }
                    val displayName = presetName(preset.name)
                    val switchLabel = stringResource(R.string.identity_enabled_for, displayName)
                    val profileLabel = clientProfileLabel(
                        preset.clientProfile.ifEmpty { state.clientProfile },
                    )
                    ActionSettingRow(
                        title = displayName,
                        subtitle = "$profileLabel: ${preset.hosts.joinToString(", ")}",
                        onClick = { if (!isBusy) onNavigate(IdentityPresetEditRoute(index)) },
                        trailing = {
                            Row {
                                Switch(
                                    preset.isEnabled,
                                    { viewModel.setIdentityEnabled(index, it) },
                                    enabled = !isBusy,
                                    modifier = Modifier.semantics { contentDescription = switchLabel },
                                )
                                Box {
                                    IconButton(onClick = { isMenuOpen = true }, enabled = !isBusy) {
                                        Icon(
                                            painterResource(R.drawable.ic_more_vert),
                                            stringResource(R.string.settings_more_for, displayName),
                                        )
                                    }
                                    DropdownMenu(isMenuOpen, { isMenuOpen = false }) {
                                        DropdownMenuItem(
                                            text = { Text(stringResource(R.string.settings_move_up)) },
                                            enabled = index > 0,
                                            onClick = { isMenuOpen = false; viewModel.setIdentityOrder(index, index - 1) },
                                        )
                                        DropdownMenuItem(
                                            text = { Text(stringResource(R.string.settings_move_down)) },
                                            enabled = index < state.identityPresets.lastIndex,
                                            onClick = { isMenuOpen = false; viewModel.setIdentityOrder(index, index + 1) },
                                        )
                                        DropdownMenuItem(
                                            text = { Text(stringResource(R.string.settings_delete)) },
                                            onClick = { isMenuOpen = false; removing = preset },
                                        )
                                    }
                                }
                            }
                        },
                    )
                }
            }
        }
    }

    removing?.let { preset ->
        val index = state?.identityPresets?.indexOf(preset) ?: -1
        AlertDialog(
            onDismissRequest = { removing = null },
            title = { Text(stringResource(R.string.identity_rule_remove_title)) },
            text = { Text(stringResource(R.string.identity_rule_remove_message, presetName(preset.name))) },
            confirmButton = {
                TextButton(
                    enabled = index >= 0 && !isBusy,
                    onClick = { removing = null; viewModel.removeIdentityPreset(index) },
                ) {
                    Text(stringResource(R.string.settings_delete))
                }
            },
            dismissButton = {
                TextButton(onClick = { removing = null }) { Text(stringResource(R.string.action_cancel)) }
            },
        )
    }
}
