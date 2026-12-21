package com.xychr.ghostdownloader.ui.pages.settings

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.res.stringResource
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.ui.components.settings.EmptyRow
import com.xychr.ghostdownloader.ui.components.settings.InfoSettingRow
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

@Serializable
private data class PackInfo(
    val name: String = "",
    val version: String = "",
    val capturedLinks: String = "",
)

@Composable
fun PackInfoPage(onBack: () -> Unit) {
    val packs by produceState<List<PackInfo>?>(null) {
        value = try {
            bridge.query<List<PackInfo>>("packInfos")
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            emptyList()
        }
    }

    SettingsScaffold(stringResource(R.string.settings_pack_info), onBack) {
        val loaded = packs
        if (loaded == null) {
            LoadingRow()
            return@SettingsScaffold
        }
        if (loaded.isEmpty()) {
            EmptyRow(stringResource(R.string.settings_packs_empty))
            return@SettingsScaffold
        }

        val (featurePacks, helperPacks) = remember(loaded) {
            loaded.partition { it.capturedLinks.isNotEmpty() }
        }
        if (featurePacks.isNotEmpty()) {
            SettingSection {
                featurePacks.forEach { pack -> PackInfoRow(pack) }
            }
        }
        if (helperPacks.isNotEmpty()) {
            SettingSection(title = stringResource(R.string.settings_pack_helpers)) {
                helperPacks.forEach { pack -> PackInfoRow(pack) }
            }
        }
    }
}

@Composable
private fun PackInfoRow(pack: PackInfo) {
    val hasDescription = pack.capturedLinks.isNotEmpty()
    InfoSettingRow(
        title = if (hasDescription) engineText(pack.capturedLinks, context = pack.name) else pack.name,
        subtitle = pack.name.takeIf { hasDescription },
        trailing = {
            Text(
                text = "v${pack.version}",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
    )
}
