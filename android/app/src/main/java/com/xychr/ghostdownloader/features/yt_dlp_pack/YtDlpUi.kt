package com.xychr.ghostdownloader.features.yt_dlp_pack

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.AssistChip
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.model.DraftItem
import com.xychr.ghostdownloader.packs.PackDraftCardExtra
import com.xychr.ghostdownloader.packs.PackFileAction
import com.xychr.ghostdownloader.packs.PackFileMeta
import com.xychr.ghostdownloader.packs.PackSettingsContent
import com.xychr.ghostdownloader.packs.PackUi
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.packs.str
import com.xychr.ghostdownloader.ui.components.FileTrimAction
import com.xychr.ghostdownloader.ui.components.FileTrimMeta
import com.xychr.ghostdownloader.ui.components.draft.DraftTrimChip
import com.xychr.ghostdownloader.ui.components.task.TaskCardCaption
import kotlinx.serialization.json.JsonObject

object YtDlpUi : PackUi {
    override val packId = "ytdlp"

    override val settingsTitle = R.string.pack_yt_dlp

    override val settingsIcon = R.drawable.ic_cat_video

    override val searchItems = listOf(
        R.string.ytdlp_cookie to R.string.ytdlp_cookie_desc,
        R.string.ytdlp_default_quality to null,
        R.string.ytdlp_video_codec to null,
        R.string.ytdlp_default_audio_quality to null,
        R.string.ytdlp_embed_metadata to R.string.ytdlp_embed_metadata_desc,
        R.string.ytdlp_embed_chapters to R.string.ytdlp_embed_chapters_desc,
    )

    override val settingsContent: PackSettingsContent =
        { config, keys, set, send -> YtDlpSettings(config, keys, set, send) }

    override val taskExtra: (@Composable (JsonObject) -> Unit) = { packFields ->
        val currentVideo = packFields.str("currentVideo")
        val currentIndex = packFields.int("currentIndex")
        val totalVideos = packFields.int("totalVideos")
        val videoCount = packFields.int("videoCount")
        if (currentVideo.isNotEmpty() && totalVideos > 0) {
            TaskCardCaption("$currentVideo ($currentIndex/$totalVideos)", maxLines = 1)
        } else if (videoCount > 0) {
            TaskCardCaption(stringResource(R.string.ytdlp_video_count, videoCount))
        }
    }

    override val draftCardChips: PackDraftCardExtra = { item, draftId, isEnabled, _, onAction ->
        DraftTrimChip(item.url, draftId, item.packFields, isEnabled, onAction)
    }

    override val draftCardExtra: PackDraftCardExtra = { item, _, isEnabled, _, onAction ->
        YtDlpProbeBanner(item, isEnabled, onAction)
    }

    override val fileMeta: PackFileMeta = { FileTrimMeta(it.packFields) }

    override val fileAction: PackFileAction = { file, isEnabled, onUpdate ->
        FileTrimAction(file, isEnabled, onUpdate)
    }
}

@Composable
private fun YtDlpProbeBanner(
    item: DraftItem,
    isEnabled: Boolean,
    onAction: (String, List<Any?>) -> Unit,
) {
    val isProbingMedia = "media" in item.probingKinds
    val isProbingPlaylist = "playlist" in item.probingKinds
    val mediaError = item.probeErrors["media"]
    val playlistError = item.probeErrors["playlist"]
    val canProbePlaylist = item.packFields.bool("canProbePlaylist")

    if (!isProbingMedia && mediaError == null && !canProbePlaylist && !isProbingPlaylist && playlistError == null) {
        return
    }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (isProbingMedia) {
            Text(
                stringResource(R.string.draft_media_loading),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        if (mediaError != null) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    engineText(mediaError),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    onClick = { onAction("probe", listOf("media")) },
                    enabled = isEnabled && !isProbingMedia,
                ) { Text(stringResource(R.string.draft_retry)) }
            }
        }
        if (canProbePlaylist || isProbingPlaylist || playlistError != null) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AssistChip(
                    onClick = { onAction("probe", listOf("playlist")) },
                    enabled = isEnabled && !isProbingPlaylist,
                    leadingIcon = if (isProbingPlaylist) {
                        { CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp) }
                    } else null,
                    label = { Text(stringResource(R.string.draft_load_playlist)) },
                )
                if (playlistError != null) {
                    Text(
                        engineText(playlistError),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.weight(1f).padding(start = 4.dp),
                    )
                }
            }
        }
    }
}
