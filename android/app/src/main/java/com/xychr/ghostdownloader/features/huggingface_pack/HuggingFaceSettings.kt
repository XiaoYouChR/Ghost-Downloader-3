package com.xychr.ghostdownloader.features.huggingface_pack

import android.content.Intent
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.core.net.toUri
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackKeys
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.packs.str
import com.xychr.ghostdownloader.packs.strings
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SiteSettingRows
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import com.xychr.ghostdownloader.ui.components.settings.TextSettingRow
import com.xychr.ghostdownloader.ui.platform.start
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private const val CUSTOM_SITE_KEY = "__custom__"

@Composable
fun HuggingFaceSettings(
    config: JsonObject,
    k: PackKeys,
    set: (String, Any) -> Unit,
    send: suspend (String, List<Any?>) -> JsonElement,
) {
    val context = LocalContext.current
    var mirrorSites by remember { mutableStateOf<List<String>>(emptyList()) }
    var tokenUrl by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        val options = send("mirrorOptions", emptyList()).jsonObject
        mirrorSites = options.strings("sites")
        tokenUrl = options.str("tokenUrl")
    }

    SettingSection {
        SwitchSettingRow(
            title = stringResource(R.string.huggingface_enabled),
            subtitle = stringResource(R.string.huggingface_enabled_desc),
            checked = config.bool(k("isEnabled")),
            onCheckedChange = { set(k("isEnabled"), it) },
        )
        SiteSettingRows(
            title = stringResource(R.string.huggingface_mirror_site),
            description = stringResource(R.string.huggingface_mirror_site_desc),
            selectedSite = config.str(k("selectedSite")),
            customSite = config.str(k("customSite")),
            presetSites = mirrorSites,
            customKey = CUSTOM_SITE_KEY,
            onSelectSite = { set(k("selectedSite"), it) },
            onConfirmCustomSite = { set(k("customSite"), it) },
            onProbe = {
                (send("probeSites", emptyList()) as? JsonObject).orEmpty()
                    .mapValues { (_, value) -> value.jsonPrimitive.intOrNull ?: -1 }
            },
            latencyText = { latency ->
                if (latency < 0) stringResource(R.string.proxy_site_timeout) else "$latency ms"
            },
        )
        TextSettingRow(
            title = stringResource(R.string.huggingface_access_token),
            value = config.str(k("accessToken")),
            onConfirm = { set(k("accessToken"), it) },
            emptyHint = stringResource(R.string.huggingface_access_token_desc),
            placeholder = "hf_...",
            isSecret = true,
            trailing = {
                if (tokenUrl.isNotEmpty()) {
                    IconButton(onClick = { context.start(Intent(Intent.ACTION_VIEW, tokenUrl.toUri())) }) {
                        Icon(
                            painterResource(R.drawable.ic_open_in_new),
                            contentDescription = stringResource(R.string.huggingface_access_token_get),
                        )
                    }
                }
            },
        )
    }
}
