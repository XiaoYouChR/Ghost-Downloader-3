package com.xychr.ghostdownloader.features.bili_pack

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.packs.PackKeys
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.packs.str
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.OptionsSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

@Composable
fun BilibiliSettings(
    config: JsonObject,
    k: PackKeys,
    set: (String, Any) -> Unit,
    send: suspend (String, List<Any?>) -> JsonElement,
) {
    var qualities by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    var audioQualities by remember { mutableStateOf<List<Pair<String, String>>>(emptyList()) }
    LaunchedEffect(Unit) {
        val options = send("settingOptions", emptyList()).jsonObject
        qualities = toOptions(options["qualities"]!!)
        audioQualities = toOptions(options["audioQualities"]!!)
    }

    SettingSection {
        if (qualities.isEmpty() || audioQualities.isEmpty()) {
            LoadingRow()
            return@SettingSection
        }
        OptionsSettingRow(
            title = stringResource(R.string.bili_default_quality),
            value = config.int(k("defaultQuality")).toString(),
            options = qualities.map { (value, label) -> value to engineText(label, context = "BilibiliConfig") },
            onSelect = { set(k("defaultQuality"), it.toInt()) },
        )
        OptionsSettingRow(
            title = stringResource(R.string.bili_default_audio_quality),
            value = config.int(k("defaultAudioQuality")).toString(),
            options = audioQualities.map { (value, label) -> value to engineText(label, context = "BilibiliConfig") },
            onSelect = { set(k("defaultAudioQuality"), it.toInt()) },
        )
        OptionsSettingRow(
            title = stringResource(R.string.bili_default_danmaku),
            value = config.str(k("defaultDanmaku")),
            options = listOf(
                "none" to stringResource(R.string.draft_control_off),
                "ass" to "ASS",
                "xml" to "XML",
            ),
            onSelect = { set(k("defaultDanmaku"), it) },
        )
        OptionsSettingRow(
            title = stringResource(R.string.bili_alternative_quality),
            value = config.str(k("alternativeQuality")),
            options = listOf(
                "max" to stringResource(R.string.bili_quality_max),
                "min" to stringResource(R.string.bili_quality_min),
            ),
            onSelect = { set(k("alternativeQuality"), it) },
        )
    }
}

private fun toOptions(json: JsonElement): List<Pair<String, String>> = json.jsonArray.map {
    val obj = it.jsonObject
    obj["value"]!!.jsonPrimitive.content to obj["label"]!!.jsonPrimitive.content
}
