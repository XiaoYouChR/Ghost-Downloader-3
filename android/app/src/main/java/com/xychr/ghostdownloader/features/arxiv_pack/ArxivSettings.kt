package com.xychr.ghostdownloader.features.arxiv_pack

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackKeys
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import kotlinx.serialization.json.JsonObject

@Composable
fun ArxivSettings(config: JsonObject, k: PackKeys, set: (String, Any) -> Unit) {
    SettingSection {
        SwitchSettingRow(
            title = stringResource(R.string.arxiv_enabled),
            subtitle = stringResource(R.string.arxiv_enabled_desc),
            checked = config.bool(k("isEnabled")),
            onCheckedChange = { set(k("isEnabled"), it) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.arxiv_download_source),
            subtitle = stringResource(R.string.arxiv_download_source_desc),
            checked = config.bool(k("shouldDownloadSource")),
            onCheckedChange = { set(k("shouldDownloadSource"), it) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.arxiv_download_bibtex),
            subtitle = stringResource(R.string.arxiv_download_bibtex_desc),
            checked = config.bool(k("shouldDownloadBibtex")),
            onCheckedChange = { set(k("shouldDownloadBibtex"), it) },
        )
    }
}
