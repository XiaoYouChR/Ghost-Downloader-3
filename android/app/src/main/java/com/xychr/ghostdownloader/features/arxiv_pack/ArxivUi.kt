package com.xychr.ghostdownloader.features.arxiv_pack

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackSettingsContent
import com.xychr.ghostdownloader.packs.PackUi
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.packs.withField
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

object ArxivUi : PackUi {
    override val packId = "arxiv"

    override val settingsTitle = R.string.pack_arxiv

    override val settingsIcon = R.drawable.ic_cat_document

    override val searchItems = listOf(
        R.string.arxiv_enabled to R.string.arxiv_enabled_desc,
        R.string.arxiv_download_source to R.string.arxiv_download_source_desc,
        R.string.arxiv_download_bibtex to R.string.arxiv_download_bibtex_desc,
    )

    override val settingsContent: PackSettingsContent =
        { config, keys, set, _ -> ArxivSettings(config, keys, set) }

    override val editExtra: (@Composable (JsonObject, Boolean, (JsonObject) -> Unit) -> Unit) =
        { packFields, isEnabled, onChange ->
            val hasSource = "isSourceEnabled" in packFields
            val hasBibtex = "isBibtexEnabled" in packFields
            if (hasSource || hasBibtex) {
                SettingSection(title = stringResource(R.string.pack_arxiv)) {
                    if (hasSource) {
                        SwitchSettingRow(
                            title = stringResource(R.string.arxiv_source),
                            checked = packFields.bool("isSourceEnabled"),
                            isEnabled = isEnabled,
                            onCheckedChange = {
                                onChange(packFields.withField("isSourceEnabled", JsonPrimitive(it)))
                            },
                        )
                    }
                    if (hasBibtex) {
                        SwitchSettingRow(
                            title = stringResource(R.string.arxiv_bibtex),
                            checked = packFields.bool("isBibtexEnabled"),
                            isEnabled = isEnabled,
                            onCheckedChange = {
                                onChange(packFields.withField("isBibtexEnabled", JsonPrimitive(it)))
                            },
                        )
                    }
                }
            }
        }
}
