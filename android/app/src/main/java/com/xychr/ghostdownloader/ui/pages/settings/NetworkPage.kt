package com.xychr.ghostdownloader.ui.pages.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import com.xychr.ghostdownloader.ui.components.settings.clientProfileLabel
import com.xychr.ghostdownloader.ui.navigation.ClientProfileRoute
import com.xychr.ghostdownloader.ui.navigation.HeadersPresetsRoute
import com.xychr.ghostdownloader.ui.navigation.IdentityPresetsRoute
import com.xychr.ghostdownloader.ui.navigation.ProxySettingsRoute
import com.xychr.ghostdownloader.ui.navigation.Route

@Composable
fun NetworkPage(
    onNavigate: (Route) -> Unit,
    onBack: () -> Unit,
    viewModel: SettingsViewModel,
    identityViewModel: IdentityViewModel,
) {
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val identityState by identityViewModel.identity.collectAsStateWithLifecycle()

    SettingsScaffold(stringResource(R.string.settings_section_network), onBack) {
        val current = settings
        if (current == null) {
            LoadingRow()
            return@SettingsScaffold
        }

        SettingSection {
            ActionSettingRow(
                title = stringResource(R.string.settings_proxy),
                subtitle = proxySummary(current.proxyServer),
                trailing = { ChevronIcon() },
                onClick = { onNavigate(ProxySettingsRoute) },
            )
            SwitchSettingRow(
                title = stringResource(R.string.settings_verify_ssl),
                checked = current.shouldVerifySsl,
                onCheckedChange = { viewModel.set("shouldVerifySsl", it) },
            )
        }

        identityState?.let { identity ->
            SettingSection(title = stringResource(R.string.settings_section_identity)) {
                ActionSettingRow(
                    title = stringResource(R.string.identity_default_profile),
                    subtitle = clientProfileLabel(identity.clientProfile),
                    trailing = { ChevronIcon() },
                    onClick = { onNavigate(ClientProfileRoute) },
                )
                ActionSettingRow(
                    title = stringResource(R.string.identity_rules),
                    subtitle = stringResource(
                        R.string.identity_rules_summary,
                        identity.identityPresets.size,
                        identity.identityPresets.count { it.isEnabled },
                    ),
                    trailing = { ChevronIcon() },
                    onClick = { onNavigate(IdentityPresetsRoute) },
                )
                val active = identity.headersPresets.getOrNull(identity.currentHeadersPreset)
                ActionSettingRow(
                    title = stringResource(R.string.identity_headers_presets),
                    subtitle = active?.let {
                        stringResource(R.string.identity_headers_summary, presetName(it.name), it.headers.size)
                    },
                    trailing = { ChevronIcon() },
                    onClick = { onNavigate(HeadersPresetsRoute) },
                )
            }
        }
    }
}
