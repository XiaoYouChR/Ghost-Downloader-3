package com.xychr.ghostdownloader.ui.components.settings

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.ui.components.ChoiceField
import com.xychr.ghostdownloader.ui.pages.settings.ClientProfiles
import com.xychr.ghostdownloader.ui.pages.settings.IdentityPreset

private sealed interface ProfileMode {
    data object Inherit : ProfileMode
    data object Auto : ProfileMode
    data object Raw : ProfileMode
    data object Custom : ProfileMode
}

private fun toMode(value: String, canInherit: Boolean): ProfileMode = when {
    canInherit && value.isEmpty() -> ProfileMode.Inherit
    value == "auto" || (!canInherit && value.isEmpty()) -> ProfileMode.Auto
    value == "raw" -> ProfileMode.Raw
    else -> ProfileMode.Custom
}

@Composable
fun ClientProfileRow(
    value: String,
    profiles: List<ClientProfiles>,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
    canInherit: Boolean = false,
    isEnabled: Boolean = true,
    globalProfile: String = "auto",
) {
    val mode = toMode(value, canInherit)
    val isCustom = mode is ProfileMode.Custom
    val family = profiles.firstOrNull { it.family == value || value in it.versions }
    var customValue by rememberSaveable {
        mutableStateOf(if (isCustom) value else profiles.firstOrNull()?.family.orEmpty())
    }
    LaunchedEffect(value) { if (isCustom) customValue = value }

    val modes = buildList {
        if (canInherit) add(ProfileMode.Inherit)
        add(ProfileMode.Auto)
        add(ProfileMode.Raw)
        if (profiles.isNotEmpty()) add(ProfileMode.Custom)
    }

    Column(modifier) {
        SettingSection(modifier = Modifier.selectableGroup()) {
            modes.forEach { m ->
                RadioSettingRow(
                    title = when (m) {
                        ProfileMode.Inherit -> stringResource(R.string.identity_profile_inherit)
                        ProfileMode.Auto -> stringResource(R.string.identity_profile_auto)
                        ProfileMode.Raw -> stringResource(R.string.identity_profile_raw)
                        ProfileMode.Custom -> stringResource(R.string.identity_profile_custom)
                    },
                    subtitle = if (m is ProfileMode.Inherit) stringResource(
                        R.string.identity_profile_current_global, clientProfileLabel(globalProfile),
                    ) else null,
                    isSelected = mode == m,
                    isEnabled = isEnabled,
                    onClick = {
                        when (m) {
                            ProfileMode.Inherit -> onSelect("")
                            ProfileMode.Auto -> onSelect("auto")
                            ProfileMode.Raw -> onSelect("raw")
                            ProfileMode.Custom -> onSelect(
                                customValue.ifEmpty { profiles.first().family },
                            )
                        }
                    },
                )
            }
        }

        AnimatedVisibility(isCustom, enter = expandVertically(), exit = shrinkVertically()) {
            Column(
                Modifier.padding(horizontal = 16.dp).padding(bottom = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                ChoiceField(
                    stringResource(R.string.identity_profile_family),
                    family?.family ?: value,
                    profiles.map { it.family to toProfileFamilyLabel(it.family) },
                    onSelect,
                    isEnabled = isEnabled,
                )
                if (family != null) {
                    ChoiceField(
                        stringResource(R.string.identity_profile_version),
                        value,
                        listOf(
                            family.family to stringResource(
                                R.string.identity_profile_latest,
                                toProfileFamilyLabel(family.family),
                            ),
                        ) + family.versions.map { it to toProfileVersionLabel(it) },
                        onSelect,
                        isEnabled = isEnabled,
                    )
                } else {
                    Text(
                        stringResource(R.string.identity_profile_unsupported),
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }
        }
    }
}

fun matchIdentityPreset(
    profile: String,
    userAgent: String,
    presets: List<IdentityPreset>,
): IdentityPreset? =
    if (userAgent.isEmpty()) null
    else presets.firstOrNull { it.clientProfile == profile && it.userAgent == userAgent }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ClientProfileSheet(
    profile: String,
    userAgent: String,
    profiles: List<ClientProfiles>,
    presets: List<IdentityPreset>,
    globalProfile: String,
    onSelect: (profile: String, userAgent: String) -> Unit,
    onDismiss: () -> Unit,
) {
    val matchedPreset = matchIdentityPreset(profile, userAgent, presets)
    var isCustomMode by rememberSaveable(profile, userAgent) {
        mutableStateOf(matchedPreset == null && toMode(profile, canInherit = true) is ProfileMode.Custom)
    }
    var selectedProfile by rememberSaveable(profile) { mutableStateOf(profile) }
    val mode = if (isCustomMode) ProfileMode.Custom else toMode(selectedProfile, canInherit = true)
    val family = profiles.firstOrNull { it.family == selectedProfile || selectedProfile in it.versions }
    var customValue by rememberSaveable {
        mutableStateOf(
            if (toMode(selectedProfile, canInherit = true) is ProfileMode.Custom) selectedProfile
            else profiles.firstOrNull()?.family.orEmpty(),
        )
    }
    val modes = buildList {
        add(ProfileMode.Inherit)
        add(ProfileMode.Auto)
        add(ProfileMode.Raw)
        if (profiles.isNotEmpty()) add(ProfileMode.Custom)
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 24.dp),
        ) {
            Text(
                stringResource(R.string.identity_client_profile),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )

            if (presets.isNotEmpty()) {
                Text(
                    stringResource(R.string.identity_rules),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
                )
                presets.forEach { preset ->
                    val isMatched = !isCustomMode && matchedPreset == preset
                    val presetProfile = preset.clientProfile.ifEmpty { globalProfile }
                    ListItem(
                        content = { Text(engineText(preset.name, context = "Presets")) },
                        supportingContent = { Text(clientProfileLabel(presetProfile)) },
                        trailingContent = { RadioButton(selected = isMatched, onClick = null) },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        modifier = Modifier.clickable {
                            onSelect(preset.clientProfile, preset.userAgent)
                            onDismiss()
                        },
                    )
                }
                HorizontalDivider(Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            }

            Column(Modifier.selectableGroup()) {
                modes.forEach { m ->
                    val isSelected = if (isCustomMode) m is ProfileMode.Custom else matchedPreset == null && mode == m
                    ListItem(
                        content = {
                            Text(
                                when (m) {
                                    ProfileMode.Inherit -> stringResource(R.string.identity_profile_inherit)
                                    ProfileMode.Auto -> stringResource(R.string.identity_profile_auto)
                                    ProfileMode.Raw -> stringResource(R.string.identity_profile_raw)
                                    ProfileMode.Custom -> stringResource(R.string.identity_profile_custom)
                                },
                            )
                        },
                        supportingContent = if (m is ProfileMode.Inherit) {
                            { Text(stringResource(R.string.identity_profile_current_global, clientProfileLabel(globalProfile))) }
                        } else null,
                        trailingContent = { RadioButton(selected = isSelected, onClick = null) },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        modifier = Modifier.clickable {
                            when (m) {
                                ProfileMode.Inherit -> { onSelect("", ""); onDismiss() }
                                ProfileMode.Auto -> { onSelect("auto", ""); onDismiss() }
                                ProfileMode.Raw -> { onSelect("raw", ""); onDismiss() }
                                ProfileMode.Custom -> {
                                    val target = customValue.ifEmpty { profiles.first().family }
                                    selectedProfile = target
                                    customValue = target
                                    isCustomMode = true
                                }
                            }
                        },
                    )
                }
            }

            AnimatedVisibility(isCustomMode, enter = expandVertically(), exit = shrinkVertically()) {
                Column(
                    Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    ChoiceField(
                        stringResource(R.string.identity_profile_family),
                        family?.family ?: selectedProfile,
                        profiles.map { it.family to toProfileFamilyLabel(it.family) },
                        onSelect = { selectedProfile = it; customValue = it },
                    )
                    if (family != null) {
                        ChoiceField(
                            stringResource(R.string.identity_profile_version),
                            selectedProfile,
                            listOf(
                                family.family to stringResource(
                                    R.string.identity_profile_latest,
                                    toProfileFamilyLabel(family.family),
                                ),
                            ) + family.versions.map { it to toProfileVersionLabel(it) },
                            onSelect = { selectedProfile = it; customValue = it },
                        )
                    } else {
                        Text(
                            stringResource(R.string.identity_profile_unsupported),
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                    Button(
                        onClick = {
                            onSelect(selectedProfile, "")
                            onDismiss()
                        },
                        enabled = matchClientProfile(selectedProfile, profiles, canInherit = true),
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text(stringResource(R.string.action_ok)) }
                }
            }
        }
    }
}

fun matchClientProfile(
    value: String,
    profiles: List<ClientProfiles>,
    canInherit: Boolean = false,
): Boolean =
    (canInherit && value.isEmpty()) || value in listOf("auto", "raw") ||
        profiles.any { it.family == value || value in it.versions }

@Composable
fun clientProfileLabel(value: String): String = when (value) {
    "" -> stringResource(R.string.identity_profile_inherit)
    "auto" -> stringResource(R.string.identity_profile_auto)
    "raw" -> stringResource(R.string.identity_profile_raw)
    else -> if (value.any(Char::isDigit)) toProfileVersionLabel(value)
    else stringResource(R.string.identity_profile_latest, toProfileFamilyLabel(value))
}

private fun toProfileVersionLabel(value: String): String =
    value.replace(Regex("(?<=[A-Za-z])(?=\\d)"), " ").replace('_', '.')

private fun toProfileFamilyLabel(family: String): String = when (family) {
    "chrome" -> "Chrome"
    "edge" -> "Edge"
    "firefox" -> "Firefox"
    "firefox-android" -> "Firefox Android"
    "opera" -> "Opera"
    "safari" -> "Safari"
    "safari-ios" -> "Safari iOS"
    "safari-ipad" -> "Safari iPad"
    "okhttp" -> "OkHttp"
    else -> family
}
