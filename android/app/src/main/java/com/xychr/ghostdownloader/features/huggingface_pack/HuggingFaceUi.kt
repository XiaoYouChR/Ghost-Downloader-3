package com.xychr.ghostdownloader.features.huggingface_pack

import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackSettingsContent
import com.xychr.ghostdownloader.packs.PackUi

object HuggingFaceUi : PackUi {
    override val packId = "huggingface"

    override val settingsTitle = R.string.pack_huggingface

    override val settingsIcon = R.drawable.ic_cat_dataset

    override val searchItems = listOf(
        R.string.huggingface_enabled to R.string.huggingface_enabled_desc,
        R.string.huggingface_mirror_site to R.string.huggingface_mirror_site_desc,
        R.string.proxy_site_custom to null,
        R.string.huggingface_access_token to R.string.huggingface_access_token_desc,
    )

    override val settingsContent: PackSettingsContent =
        { config, keys, set, send -> HuggingFaceSettings(config, keys, set, send) }
}
