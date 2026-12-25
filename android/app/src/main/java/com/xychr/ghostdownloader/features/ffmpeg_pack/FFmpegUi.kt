package com.xychr.ghostdownloader.features.ffmpeg_pack

import com.xychr.ghostdownloader.packs.PackDraftCardExtra
import com.xychr.ghostdownloader.packs.PackUi
import com.xychr.ghostdownloader.ui.components.draft.DraftTrimChip

object FFmpegUi : PackUi {
    override val packId = "ffmpeg"

    override val draftCardChips: PackDraftCardExtra = { item, draftId, isEnabled, _, onAction ->
        DraftTrimChip(item.url, draftId, item.packFields, isEnabled, onAction)
    }
}
