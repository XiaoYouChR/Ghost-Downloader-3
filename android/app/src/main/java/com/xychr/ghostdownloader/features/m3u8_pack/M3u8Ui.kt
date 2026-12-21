package com.xychr.ghostdownloader.features.m3u8_pack

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.size
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.packs.PackDetailSection
import com.xychr.ghostdownloader.packs.PackDraftCardExtra
import com.xychr.ghostdownloader.packs.PackSettingsContent
import com.xychr.ghostdownloader.packs.PackUi
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.packs.optionList
import com.xychr.ghostdownloader.packs.str
import com.xychr.ghostdownloader.packs.strings
import com.xychr.ghostdownloader.packs.withField
import com.xychr.ghostdownloader.ui.components.draft.DraftChoicesSheet
import com.xychr.ghostdownloader.ui.components.draft.DraftTrimChip
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.FileSettingRow
import com.xychr.ghostdownloader.ui.components.settings.InfoSettingRow
import com.xychr.ghostdownloader.ui.components.settings.OptionsSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.TextSettingRow
import com.xychr.ghostdownloader.ui.components.task.TaskCardCaption
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal fun toRecordLimit(input: String): String? {
    val trimmed = input.trim()
    if (trimmed.isEmpty()) return ""
    val parts = trimmed.split(":")
    if (parts.size != 3) return null
    val hours = parts[0].toIntOrNull()?.takeIf { it in 0..99 } ?: return null
    val minutes = parts[1].toIntOrNull()?.takeIf { it in 0..59 } ?: return null
    val seconds = parts[2].toIntOrNull()?.takeIf { it in 0..59 } ?: return null
    return if (hours + minutes + seconds == 0) "" else "%02d:%02d:%02d".format(hours, minutes, seconds)
}

internal fun addMissingKids(existing: List<String>, kids: List<String>): List<String> {
    val present = existing.map { it.substringBefore(':').trim().lowercase() }.toSet()
    val missing = kids
        .map(String::trim)
        .filter { it.isNotEmpty() && it.lowercase() !in present }
        .map { "$it:" }
    return existing + missing
}

internal fun parseDecryptionKeys(text: String): List<String> = text.lines()
    .map(String::trim)
    .filter { line ->
        line.isNotEmpty() && (":" !in line || line.split(":", limit = 2).all(String::isNotBlank))
    }

object M3u8Ui : PackUi {
    override val packId = "m3u8"

    override val settingsTitle = R.string.pack_m3u8

    override val settingsIcon = R.drawable.ic_cat_video

    override val searchItems = listOf(
        R.string.m3u8_output_format to null,
        R.string.m3u8_subtitle_format to null,
        R.string.m3u8_omit_date_info to null,
        R.string.m3u8_allow_hls_multi_ext_map to R.string.m3u8_allow_hls_multi_ext_map_desc,
        R.string.m3u8_default_audio_selection to null,
        R.string.m3u8_subtitle_languages to R.string.m3u8_subtitle_languages_desc,
        R.string.m3u8_ad_keyword to R.string.m3u8_ad_keyword_desc,
        R.string.m3u8_thread_count to null,
        R.string.m3u8_retry_count to null,
        R.string.m3u8_request_timeout to null,
        R.string.m3u8_concurrent_download to null,
        R.string.m3u8_check_segments_count to null,
        R.string.m3u8_append_url_params to R.string.m3u8_append_url_params_desc,
        R.string.m3u8_decryption_engine to R.string.m3u8_decryption_engine_desc,
        R.string.m3u8_decryption_binary_path to R.string.m3u8_decryption_binary_path_desc,
        R.string.m3u8_decryption_key_file to R.string.m3u8_decryption_key_file_desc,
        R.string.m3u8_mp4_realtime_decryption to R.string.m3u8_mp4_realtime_decryption_desc,
        R.string.m3u8_live_wait_time to null,
        R.string.m3u8_live_take_count to null,
    )

    override val settingsContent: PackSettingsContent =
        { config, keys, set, _ -> M3U8Settings(config, keys, set) }

    @OptIn(ExperimentalLayoutApi::class)
    override val draftCardExtra: PackDraftCardExtra = { item, draftId, isEnabled, onOpenOptions, onAction ->
        val hasTrim = item.packFields.int("duration") > 0
        val isDrmMissing = item.packFields.str("drmStatus") == "missing"
        if (hasTrim || isDrmMissing) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DraftTrimChip(item.url, draftId, item.packFields, isEnabled, onAction)
                if (isDrmMissing) {
                    val systems = item.packFields.strings("drmSystems").joinToString(" / ").ifEmpty { "DRM" }
                    AssistChip(
                        onClick = onOpenOptions,
                        enabled = isEnabled,
                        leadingIcon = { Icon(painterResource(R.drawable.ic_info), null, Modifier.size(18.dp)) },
                        label = { Text(stringResource(R.string.m3u8_drm_missing, systems)) },
                        colors = AssistChipDefaults.assistChipColors(
                            labelColor = MaterialTheme.colorScheme.error,
                            leadingIconContentColor = MaterialTheme.colorScheme.error,
                        ),
                        border = AssistChipDefaults.assistChipBorder(
                            enabled = isEnabled,
                            borderColor = MaterialTheme.colorScheme.error.copy(alpha = 0.5f),
                        ),
                    )
                }
            }
        }
    }

    override val taskExtra: (@Composable (JsonObject) -> Unit) = { packFields ->
        val liveElapsed = packFields.str("liveElapsed")
        val recordLimit = packFields.str("recordLimit")

        if (liveElapsed.isNotEmpty()) {
            TaskCardCaption(
                stringResource(R.string.task_recorded, liveElapsed) +
                    recordLimit.takeIf(String::isNotEmpty)?.let { " / $it" }.orEmpty()
            )
        }
    }

    override val detailExtra: PackDetailSection = { detail, _, _ ->
        val packFields = detail.task.packFields
        val liveElapsed = packFields.str("liveElapsed")
        val recordLimit = packFields.str("recordLimit")

        if (liveElapsed.isNotEmpty() || recordLimit.isNotEmpty()) {
            SettingSection(title = stringResource(R.string.task_detail_live_info)) {
                if (liveElapsed.isNotEmpty()) {
                    InfoSettingRow(
                        title = stringResource(R.string.task_recorded_time),
                        subtitle = liveElapsed,
                    )
                }
                if (recordLimit.isNotEmpty()) {
                    InfoSettingRow(
                        title = stringResource(R.string.task_record_limit),
                        subtitle = recordLimit,
                    )
                }
            }
        }
    }

    override val editExtra: (@Composable (JsonObject, Boolean, (JsonObject) -> Unit) -> Unit) =
        { packFields, isEnabled, onChange ->
            val videoOptions = packFields.optionList("videoOptions")
            val audioOptions = packFields.optionList("audioOptions")
            val subtitleOptions = packFields.optionList("subtitleOptions")
            val hasRecordLimit = "recordLimit" in packFields
            val hasDecryptionKeys = "decryptionKeys" in packFields
            val hasKeyFile = "decryptionKeyFile" in packFields
            val hasMuxImports = "muxImports" in packFields
            if (videoOptions.isNotEmpty() || audioOptions.isNotEmpty() || subtitleOptions.isNotEmpty() ||
                hasRecordLimit || hasDecryptionKeys || hasKeyFile || hasMuxImports
            ) {
                SettingSection(title = stringResource(R.string.pack_m3u8)) {
                    val selectVideo = packFields.str("selectVideo")
                    val selectAudio = packFields.str("selectAudio")
                    if (videoOptions.isNotEmpty()) {
                        val canDisableVideo = audioOptions.isNotEmpty() && selectAudio != "none"
                        val choices = videoOptions
                            .filter { canDisableVideo || it.key != "none" }
                            .map { it.key to engineText(it) }
                        OptionsSettingRow(
                            title = stringResource(R.string.m3u8_video_track),
                            value = selectVideo,
                            options = choices,
                            isEnabled = isEnabled,
                            onSelect = { onChange(packFields.withField("selectVideo", JsonPrimitive(it))) },
                        )
                    }
                    if (audioOptions.isNotEmpty()) {
                        val canDisableAudio = selectVideo != "none"
                        val choices = audioOptions
                            .filter { canDisableAudio || it.key != "none" }
                            .map { it.key to engineText(it) }
                        OptionsSettingRow(
                            title = stringResource(R.string.m3u8_audio_track),
                            value = selectAudio,
                            options = choices,
                            isEnabled = isEnabled,
                            onSelect = { onChange(packFields.withField("selectAudio", JsonPrimitive(it))) },
                        )
                    }
                    if (subtitleOptions.isNotEmpty()) {
                        var isPickingSubtitles by rememberSaveable { mutableStateOf(false) }
                        val selectedSubtitles = packFields.strings("subtitleLanguages")
                        val labels = subtitleOptions.associate { it.key to engineText(it) }
                        val summary = selectedSubtitles
                            .map { labels[it] ?: it }
                            .joinToString(", ")
                            .ifEmpty { stringResource(R.string.m3u8_track_none) }
                        ActionSettingRow(
                            title = stringResource(R.string.m3u8_subtitles),
                            subtitle = summary,
                            isEnabled = isEnabled,
                            trailing = { ChevronIcon() },
                            onClick = { isPickingSubtitles = true },
                        )
                        if (isPickingSubtitles) {
                            DraftChoicesSheet(
                                title = stringResource(R.string.m3u8_subtitles),
                                options = subtitleOptions,
                                initialSelected = selectedSubtitles,
                                isOptional = true,
                                onDismiss = { isPickingSubtitles = false },
                                onApply = { chosen ->
                                    isPickingSubtitles = false
                                    onChange(packFields.withField(
                                        "subtitleLanguages",
                                        JsonArray(chosen.map(::JsonPrimitive)),
                                    ))
                                },
                            )
                        }
                    }
                    if (hasRecordLimit) {
                        TextSettingRow(
                            title = stringResource(R.string.task_record_limit),
                            value = packFields.str("recordLimit"),
                            emptyHint = stringResource(R.string.settings_not_set),
                            placeholder = "HH:MM:SS",
                            supportingText = stringResource(R.string.m3u8_record_limit_hint),
                            isValid = { toRecordLimit(it) != null },
                            errorText = stringResource(R.string.m3u8_record_limit_invalid),
                            isEnabled = isEnabled,
                            trailing = { ChevronIcon() },
                            onConfirm = {
                                val normalized = toRecordLimit(it) ?: return@TextSettingRow
                                onChange(packFields.withField("recordLimit", JsonPrimitive(normalized)))
                            },
                        )
                    }
                    if (hasDecryptionKeys) {
                        val kids = packFields.strings("drmKids")
                        when (packFields.str("drmStatus")) {
                            "missing" -> {
                                val systems = packFields.strings("drmSystems").joinToString(" / ").ifEmpty { "DRM" }
                                InfoSettingRow(title = stringResource(R.string.m3u8_drm_missing, systems))
                                if (kids.isNotEmpty()) {
                                    InfoSettingRow(
                                        title = stringResource(R.string.m3u8_drm_kids),
                                        subtitle = kids.joinToString("\n"),
                                        isMonospace = true,
                                        isSelectable = true,
                                    )
                                }
                            }
                            "ready" -> InfoSettingRow(title = stringResource(R.string.m3u8_drm_ready))
                        }
                        val keys = packFields.strings("decryptionKeys")
                        TextSettingRow(
                            title = stringResource(R.string.task_decryption_keys),
                            value = keys.joinToString("\n"),
                            emptyHint = stringResource(R.string.settings_not_set),
                            placeholder = if (kids.isNotEmpty()) {
                                kids.joinToString("\n") { "$it:<KEY>" }
                            } else {
                                "KID1:KEY1\nKID2:KEY2"
                            },
                            singleLine = false,
                            isEnabled = isEnabled,
                            trailing = { ChevronIcon() },
                            dialogFooter = if (kids.isNotEmpty()) {
                                { text, onTextChange ->
                                    TextButton(onClick = {
                                        val currentLines = text.lines().map(String::trim).filter(String::isNotEmpty)
                                        onTextChange(addMissingKids(currentLines, kids).joinToString("\n"))
                                    }) { Text(stringResource(R.string.m3u8_fill_kid)) }
                                }
                            } else null,
                            onConfirm = { draft ->
                                onChange(packFields.withField(
                                    "decryptionKeys",
                                    JsonArray(parseDecryptionKeys(draft).map(::JsonPrimitive)),
                                ))
                            },
                        )
                    }
                    if (hasKeyFile) {
                        FileSettingRow(
                            title = stringResource(R.string.task_key_file),
                            path = packFields.str("decryptionKeyFile"),
                            emptyHint = stringResource(R.string.settings_not_set),
                            isEnabled = isEnabled,
                            onConfirm = {
                                onChange(packFields.withField("decryptionKeyFile", JsonPrimitive(it)))
                            },
                        )
                    }
                    if (hasMuxImports) {
                        val imports = packFields.strings("muxImports")
                        TextSettingRow(
                            title = stringResource(R.string.task_mux_imports),
                            value = imports.joinToString("\n"),
                            emptyHint = stringResource(R.string.settings_not_set),
                            placeholder = """path="aud.m4a":lang=eng:name="Audio"""",
                            singleLine = false,
                            isEnabled = isEnabled,
                            trailing = { ChevronIcon() },
                            onConfirm = { text ->
                                val lines = text.lines().map(String::trim).filter(String::isNotEmpty)
                                onChange(packFields.withField("muxImports", JsonArray(lines.map(::JsonPrimitive))))
                            },
                        )
                    }
                }
            }
        }
}
