package com.xychr.ghostdownloader.features.yt_dlp_pack

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.toTaskError
import com.xychr.ghostdownloader.model.TaskError
import com.xychr.ghostdownloader.packs.PackKeys
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.packs.str
import com.xychr.ghostdownloader.ui.components.ErrorText
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.OptionsSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

@Composable
fun YtDlpSettings(
    config: JsonObject,
    k: PackKeys,
    set: (String, Any) -> Unit,
    send: suspend (String, List<Any?>) -> JsonElement,
) {
    YtDlpCookieRows(send)

    SettingSection {
        OptionsSettingRow(
            title = stringResource(R.string.ytdlp_default_quality),
            value = config.int(k("defaultQuality")).toString(),
            options = listOf(
                "0" to stringResource(R.string.ytdlp_quality_best),
                "2160" to "4K",
                "1440" to "2K",
                "1080" to "1080P",
                "720" to "720P",
                "480" to "480P",
                "360" to "360P",
            ),
            onSelect = { set(k("defaultQuality"), it.toInt()) },
        )
        OptionsSettingRow(
            title = stringResource(R.string.ytdlp_video_codec),
            value = config.str(k("videoCodec")),
            options = listOf(
                "auto" to stringResource(R.string.ytdlp_codec_auto),
                "h264" to stringResource(R.string.ytdlp_codec_h264),
                "vp9" to "VP9",
                "av1" to "AV1",
            ),
            onSelect = { set(k("videoCodec"), it) },
        )
        OptionsSettingRow(
            title = stringResource(R.string.ytdlp_default_audio_quality),
            value = config.int(k("defaultAudioQuality")).toString(),
            options = listOf(
                "0" to stringResource(R.string.ytdlp_quality_best),
                "256" to "256K",
                "160" to "160K",
                "128" to "128K",
                "64" to "64K",
            ),
            onSelect = { set(k("defaultAudioQuality"), it.toInt()) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.ytdlp_embed_metadata),
            subtitle = stringResource(R.string.ytdlp_embed_metadata_desc),
            checked = config.bool(k("shouldEmbedMetadata")),
            onCheckedChange = { set(k("shouldEmbedMetadata"), it) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.ytdlp_embed_chapters),
            subtitle = stringResource(R.string.ytdlp_embed_chapters_desc),
            checked = config.bool(k("shouldEmbedChapters")),
            onCheckedChange = { set(k("shouldEmbedChapters"), it) },
        )
    }
}

@Composable
private fun YtDlpCookieRows(send: suspend (String, List<Any?>) -> JsonElement) {
    val scope = rememberCoroutineScope()
    var hasCookies by remember { mutableStateOf(false) }
    var isImporting by rememberSaveable { mutableStateOf(false) }
    var clearError by remember { mutableStateOf<TaskError?>(null) }

    suspend fun refresh() {
        val state = try {
            send("cookieState", emptyList()) as? JsonObject
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
        hasCookies = state?.bool("hasCookies") == true
    }

    LaunchedEffect(Unit) { refresh() }

    SettingSection {
        ActionSettingRow(
            title = stringResource(R.string.ytdlp_cookie),
            subtitle = if (hasCookies) stringResource(R.string.ytdlp_cookie_imported)
            else stringResource(R.string.ytdlp_cookie_desc),
            onClick = { isImporting = true },
        )
        if (hasCookies) {
            ActionSettingRow(
                title = stringResource(R.string.ytdlp_cookie_clear),
                onClick = {
                    scope.launch {
                        clearError = null
                        try {
                            send("clearCookies", emptyList())
                            refresh()
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (failure: Exception) {
                            clearError = failure.toTaskError()
                        }
                    }
                },
            )
        }
        ErrorText(clearError)
    }

    if (isImporting) {
        CookieImportDialog(
            onDismiss = { isImporting = false },
            onSave = { text ->
                send("saveCookies", listOf(text))
                refresh()
            },
        )
    }
}

@Composable
private fun CookieImportDialog(
    onDismiss: () -> Unit,
    onSave: suspend (String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var text by rememberSaveable { mutableStateOf("") }
    var isSaving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<TaskError?>(null) }

    AlertDialog(
        onDismissRequest = { if (!isSaving) onDismiss() },
        title = { Text(stringResource(R.string.ytdlp_cookie_import)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    stringResource(R.string.ytdlp_cookie_hint),
                    style = MaterialTheme.typography.bodyMedium,
                )
                OutlinedTextField(
                    value = text,
                    onValueChange = {
                        text = it
                        error = null
                    },
                    placeholder = { Text("LOGIN_INFO=xxx; SAPISID=xxx; ... / Netscape cookies.txt") },
                    minLines = 4,
                    enabled = !isSaving,
                    modifier = Modifier.fillMaxWidth(),
                )
                ErrorText(error)
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    if (isSaving) return@TextButton
                    isSaving = true
                    error = null
                    scope.launch {
                        try {
                            onSave(text.trim())
                            onDismiss()
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (failure: Exception) {
                            error = failure.toTaskError()
                        } finally {
                            isSaving = false
                        }
                    }
                },
                enabled = text.isNotBlank() && !isSaving,
            ) {
                Text(stringResource(R.string.action_ok))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !isSaving) {
                Text(stringResource(R.string.action_cancel))
            }
        },
    )
}
