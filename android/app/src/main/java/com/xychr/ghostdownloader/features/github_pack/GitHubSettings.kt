package com.xychr.ghostdownloader.features.github_pack

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackKeys
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.packs.str
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SiteSettingRows
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive

private const val AUTO_SITE_KEY = "__auto__"
private const val CUSTOM_SITE_KEY = "__custom__"
private const val PROBE_TIMEOUT = -2

@Composable
fun GitHubSettings(
    config: JsonObject,
    k: PackKeys,
    set: (String, Any) -> Unit,
    send: suspend (String, List<Any?>) -> JsonElement,
) {
    var proxySites by remember { mutableStateOf<List<String>>(emptyList()) }
    LaunchedEffect(Unit) {
        proxySites = send("proxySiteList", emptyList()).jsonArray.map { it.jsonPrimitive.content }
    }

    SettingSection {
        SwitchSettingRow(
            title = stringResource(R.string.github_enabled),
            subtitle = stringResource(R.string.github_enabled_desc),
            checked = config.bool(k("enabled")),
            onCheckedChange = { set(k("enabled"), it) },
        )
        SiteSettingRows(
            title = stringResource(R.string.proxy_site),
            description = stringResource(R.string.github_proxy_site_desc),
            selectedSite = config.str(k("selectedSite")),
            customSite = config.str(k("customSite")),
            presetSites = proxySites,
            customKey = CUSTOM_SITE_KEY,
            autoOption = AUTO_SITE_KEY to stringResource(R.string.value_auto),
            onSelectSite = { set(k("selectedSite"), it) },
            onConfirmCustomSite = { set(k("customSite"), it) },
            onProbe = {
                (send("probeSites", emptyList()) as? JsonObject).orEmpty()
                    .mapValues { (_, value) -> value.jsonPrimitive.intOrNull ?: -1 }
            },
            latencyText = { latency ->
                when {
                    latency == PROBE_TIMEOUT -> stringResource(R.string.proxy_site_timeout)
                    latency < 0 -> stringResource(R.string.proxy_site_unavailable)
                    else -> "$latency ms"
                }
            },
        )
    }
}
