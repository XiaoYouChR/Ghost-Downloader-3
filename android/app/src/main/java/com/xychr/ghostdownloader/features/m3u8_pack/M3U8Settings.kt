package com.xychr.ghostdownloader.features.m3u8_pack

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackKeys
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.packs.str
import com.xychr.ghostdownloader.bridge.SettingRanges
import com.xychr.ghostdownloader.ui.components.settings.FileSettingRow
import com.xychr.ghostdownloader.ui.components.settings.NumberSettingRow
import com.xychr.ghostdownloader.ui.components.settings.OptionsSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SliderSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import com.xychr.ghostdownloader.ui.components.settings.TextSettingRow
import kotlinx.serialization.json.JsonObject

@Composable
fun M3U8Settings(config: JsonObject, k: PackKeys, set: (String, Any) -> Unit) {
    val auto = stringResource(R.string.value_auto)

    SettingSection(title = stringResource(R.string.m3u8_section_output)) {
        OptionsSettingRow(
            title = stringResource(R.string.m3u8_output_format),
            value = config.str(k("outputFormat")),
            options = listOf("mp4" to "MP4", "mkv" to "MKV"),
            onSelect = { set(k("outputFormat"), it) },
        )
        OptionsSettingRow(
            title = stringResource(R.string.m3u8_subtitle_format),
            value = config.str(k("subtitleFormat")),
            options = listOf("SRT" to "SRT", "VTT" to "VTT"),
            onSelect = { set(k("subtitleFormat"), it) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.m3u8_omit_date_info),
            checked = config.bool(k("shouldOmitDateInfo")),
            onCheckedChange = { set(k("shouldOmitDateInfo"), it) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.m3u8_allow_hls_multi_ext_map),
            subtitle = stringResource(R.string.m3u8_allow_hls_multi_ext_map_desc),
            checked = config.bool(k("shouldAllowHlsMultiExtMap")),
            onCheckedChange = { set(k("shouldAllowHlsMultiExtMap"), it) },
        )
    }

    SettingSection(title = stringResource(R.string.m3u8_section_select)) {
        OptionsSettingRow(
            title = stringResource(R.string.m3u8_default_audio_selection),
            value = config.str(k("defaultAudioSelection")),
            options = listOf(
                "all" to stringResource(R.string.m3u8_audio_all),
                "best" to stringResource(R.string.m3u8_audio_best),
            ),
            onSelect = { set(k("defaultAudioSelection"), it) },
        )
        TextSettingRow(
            title = stringResource(R.string.m3u8_subtitle_languages),
            value = config.str(k("subtitleLanguages")),
            onConfirm = { set(k("subtitleLanguages"), it) },
            emptyHint = stringResource(R.string.m3u8_subtitle_languages_desc),
            placeholder = "zh,en",
        )
        TextSettingRow(
            title = stringResource(R.string.m3u8_ad_keyword),
            value = config.str(k("adKeyword")),
            onConfirm = { set(k("adKeyword"), it) },
            emptyHint = stringResource(R.string.m3u8_ad_keyword_desc),
        )
    }

    SettingSection(title = stringResource(R.string.m3u8_section_network)) {
        SliderSettingRow(
            title = stringResource(R.string.m3u8_thread_count),
            value = config.int(k("threadCount")),
            range = SettingRanges[k("threadCount")],
            valueText = { "$it" },
            onCommit = { set(k("threadCount"), it) },
        )
        SliderSettingRow(
            title = stringResource(R.string.m3u8_retry_count),
            value = config.int(k("retryCount")),
            range = SettingRanges[k("retryCount")],
            valueText = { "$it" },
            onCommit = { set(k("retryCount"), it) },
        )
        NumberSettingRow(
            title = stringResource(R.string.m3u8_request_timeout),
            value = config.int(k("requestTimeout")),
            range = SettingRanges[k("requestTimeout")],
            onConfirm = { set(k("requestTimeout"), it) },
            unit = "s",
        )
        SwitchSettingRow(
            title = stringResource(R.string.m3u8_concurrent_download),
            checked = config.bool(k("shouldConcurrentDownload")),
            onCheckedChange = { set(k("shouldConcurrentDownload"), it) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.m3u8_check_segments_count),
            checked = config.bool(k("shouldCheckSegmentsCount")),
            onCheckedChange = { set(k("shouldCheckSegmentsCount"), it) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.m3u8_append_url_params),
            subtitle = stringResource(R.string.m3u8_append_url_params_desc),
            checked = config.bool(k("shouldAppendUrlParams")),
            onCheckedChange = { set(k("shouldAppendUrlParams"), it) },
        )
    }

    SettingSection(title = stringResource(R.string.m3u8_section_decrypt)) {
        val decryptionEngine = config.str(k("decryptionEngine"))
        OptionsSettingRow(
            title = stringResource(R.string.m3u8_decryption_engine),
            value = decryptionEngine,
            options = listOf("FFmpeg" to "FFmpeg", "MP4Decrypt" to "MP4Decrypt", "Shaka Packager" to "Shaka Packager"),
            onSelect = { set(k("decryptionEngine"), it) },
        )
        if (decryptionEngine != "FFmpeg") {
            FileSettingRow(
                title = stringResource(R.string.m3u8_decryption_binary_path),
                path = config.str(k("decryptionBinaryPath")),
                onConfirm = { set(k("decryptionBinaryPath"), it) },
                emptyHint = stringResource(R.string.m3u8_decryption_binary_path_desc),
                placeholder = "/storage/emulated/0/mp4decrypt",
            )
        }
        FileSettingRow(
            title = stringResource(R.string.m3u8_decryption_key_file),
            path = config.str(k("decryptionKeyFile")),
            onConfirm = { set(k("decryptionKeyFile"), it) },
            emptyHint = stringResource(R.string.m3u8_decryption_key_file_desc),
            placeholder = "/storage/emulated/0/keys.txt",
        )
        SwitchSettingRow(
            title = stringResource(R.string.m3u8_mp4_realtime_decryption),
            subtitle = stringResource(R.string.m3u8_mp4_realtime_decryption_desc),
            checked = config.bool(k("shouldUseMp4RealTimeDecryption")),
            onCheckedChange = { set(k("shouldUseMp4RealTimeDecryption"), it) },
        )
    }

    SettingSection(title = stringResource(R.string.m3u8_section_live)) {
        NumberSettingRow(
            title = stringResource(R.string.m3u8_live_wait_time),
            value = config.int(k("liveWaitTime")),
            range = SettingRanges[k("liveWaitTime")],
            onConfirm = { set(k("liveWaitTime"), it) },
            unit = "s",
            valueText = { if (it == 0) auto else "$it s" },
        )
        NumberSettingRow(
            title = stringResource(R.string.m3u8_live_take_count),
            value = config.int(k("liveTakeCount")),
            range = SettingRanges[k("liveTakeCount")],
            onConfirm = { set(k("liveTakeCount"), it) },
            valueText = { if (it == 0) auto else "$it" },
        )
    }
}
