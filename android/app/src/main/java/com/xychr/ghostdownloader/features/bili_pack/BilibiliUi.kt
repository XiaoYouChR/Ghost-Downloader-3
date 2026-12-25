package com.xychr.ghostdownloader.features.bili_pack

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackDraftCardExtra
import com.xychr.ghostdownloader.packs.PackFileAction
import com.xychr.ghostdownloader.packs.PackFileMeta
import com.xychr.ghostdownloader.packs.PackSettingsContent
import com.xychr.ghostdownloader.packs.PackUi
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.ui.components.FileTrimAction
import com.xychr.ghostdownloader.ui.components.FileTrimMeta
import com.xychr.ghostdownloader.ui.components.draft.DraftTrimChip
import com.xychr.ghostdownloader.ui.components.task.TaskCardCaption
import kotlinx.serialization.json.JsonObject

object BilibiliUi : PackUi {
    override val packId = "bili"

    override val settingsTitle = R.string.pack_bilibili

    override val settingsIcon = R.drawable.ic_cat_video

    override val searchItems = listOf(
        R.string.bili_login to null,
        R.string.bili_import_cookie to null,
        R.string.bili_logout to null,
        R.string.bili_default_quality to null,
        R.string.bili_default_audio_quality to null,
        R.string.bili_default_danmaku to null,
        R.string.bili_alternative_quality to null,
    )

    override val settingsContent: PackSettingsContent =
        { config, keys, set, send ->
            BilibiliLoginRows()
            BilibiliSettings(config, keys, set, send)
        }

    override val taskExtra: (@Composable (JsonObject) -> Unit) = { packFields ->
        val total = packFields.int("totalVideos")
        if (total > 0) {
            TaskCardCaption(stringResource(R.string.bili_selected_videos, packFields.int("selectedVideos"), total))
        }
    }

    override val draftCardChips: PackDraftCardExtra = { item, draftId, isEnabled, _, onAction ->
        DraftTrimChip(item.url, draftId, item.packFields, isEnabled, onAction)
    }

    override val fileMeta: PackFileMeta = { FileTrimMeta(it.packFields) }

    override val fileAction: PackFileAction = { file, isEnabled, onUpdate ->
        FileTrimAction(file, isEnabled, onUpdate)
    }
}
