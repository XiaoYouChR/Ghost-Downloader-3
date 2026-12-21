package com.xychr.ghostdownloader.features.ed2k_pack

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.packs.PackDetailSection
import com.xychr.ghostdownloader.packs.PackDetailTab
import com.xychr.ghostdownloader.packs.PackSettingsContent
import com.xychr.ghostdownloader.packs.PackUi
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.packs.rememberTaskPackState
import com.xychr.ghostdownloader.packs.str
import com.xychr.ghostdownloader.ui.components.settings.EmptyRow
import com.xychr.ghostdownloader.ui.components.settings.InfoSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.segmentedItemShape
import com.xychr.ghostdownloader.ui.components.task.SortChipRow
import com.xychr.ghostdownloader.ui.components.task.SortOption
import com.xychr.ghostdownloader.ui.components.task.TaskCardCaption
import com.xychr.ghostdownloader.ui.util.formatDuration
import com.xychr.ghostdownloader.ui.util.formatSize
import com.xychr.ghostdownloader.ui.util.formatSpeed
import com.xychr.ghostdownloader.ui.util.toUniqueKeys
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

@Serializable
internal data class Ed2kSource(
    val address: String = "",
    val software: String = "",
    val status: String = "",
    val rank: Int = 0,
    val downloadRate: Long = 0,
    val channel: String = "",
)

internal enum class Ed2kSourceSort { DEFAULT, DOWNLOAD, STATUS }

private fun toStatusOrder(status: String): Int = when (status) {
    "transferring" -> 0
    "queued" -> 1
    "connecting" -> 2
    "held" -> 3
    else -> 4
}

internal fun sortSources(sources: List<Ed2kSource>, sort: Ed2kSourceSort): List<Ed2kSource> = when (sort) {
    Ed2kSourceSort.DEFAULT -> sources
    Ed2kSourceSort.DOWNLOAD -> sources.sortedWith(
        compareByDescending<Ed2kSource> { it.downloadRate }
            .thenBy { toStatusOrder(it.status) }
            .thenBy { it.address },
    )
    Ed2kSourceSort.STATUS -> sources.sortedWith(
        compareBy<Ed2kSource> { toStatusOrder(it.status) }
            .thenBy { if (it.rank > 0) it.rank else Int.MAX_VALUE }
            .thenByDescending { it.downloadRate }
            .thenBy { it.address },
    )
}

object Ed2kUi : PackUi {
    override val packId = "ed2k"

    override val settingsTitle = R.string.pack_ed2k

    override val settingsIcon = R.drawable.ic_network

    override val searchItems = listOf(
        R.string.ed2k_enable_kad to R.string.ed2k_enable_kad_desc,
        R.string.ed2k_enable_upnp to R.string.ed2k_enable_upnp_desc,
        R.string.ed2k_listen_port to null,
        R.string.ed2k_upload_rate_limit to R.string.ed2k_rate_limit_desc,
        R.string.ed2k_refresh_lists to R.string.ed2k_refresh_lists_desc,
        R.string.ed2k_server_list to null,
        R.string.ed2k_node_list to null,
        R.string.ed2k_stop to null,
        R.string.ed2k_seeding_ratio_limit to null,
        R.string.ed2k_seeding_time_limit to null,
    )

    override val settingsContent: PackSettingsContent =
        { config, keys, set, send -> ED2kSettings(config, keys, set, send) }

    override val taskExtra: (@Composable (JsonObject) -> Unit) = { packFields ->
        val peers = packFields["peers"] as? JsonObject
        val shareRatio = packFields["shareRatio"]?.jsonPrimitive?.double
        val seedingSeconds = packFields["seedingSeconds"]?.jsonPrimitive?.long

        if (peers != null) {
            val active = peers["active"]?.jsonPrimitive?.int ?: 0
            val total = peers["total"]?.jsonPrimitive?.int ?: 0
            TaskCardCaption(stringResource(R.string.ed2k_task_sources, active, total))
        }
        heldText(packFields, R.string.ed2k_held_sources_short)?.let {
            TaskCardCaption(it, color = MaterialTheme.colorScheme.tertiary)
        }
        if (shareRatio != null) {
            TaskCardCaption(stringResource(R.string.task_share_ratio, "%.1f%%".format(shareRatio)))
        }
        if (seedingSeconds != null && seedingSeconds > 0) {
            TaskCardCaption(stringResource(R.string.task_seeded_time, formatDuration(seedingSeconds)))
        }
    }

    override val detailExtra: PackDetailSection = { detail, _, onCopy ->
        val packFields = detail.task.packFields
        val packDetail = detail.packDetail
        val fileHash = packDetail.str("hash")
        val aichHash = packDetail.str("aichHash")
        val partCount = packDetail.int("partCount")
        val partSize = packDetail["partSize"]?.jsonPrimitive?.long ?: 0L
        val peers = packFields["peers"] as? JsonObject
        val shareRatio = packFields["shareRatio"]?.jsonPrimitive?.double
        val seedingSeconds = packFields["seedingSeconds"]?.jsonPrimitive?.long ?: 0L
        val upload = detail.task.uploadSpeed
        val uploadedBytes = packFields["uploadedBytes"]?.jsonPrimitive?.long ?: 0L

        SettingSection(title = stringResource(R.string.task_detail_ed2k_info)) {
            if (fileHash.isNotEmpty()) {
                InfoSettingRow(
                    title = stringResource(R.string.ed2k_detail_hash),
                    subtitle = fileHash,
                    isMonospace = true,
                    isSelectable = true,
                    trailing = {
                        IconButton(onClick = { onCopy(fileHash) }) {
                            Icon(
                                painterResource(R.drawable.ic_copy),
                                contentDescription = stringResource(
                                    R.string.task_checksum_copy,
                                    stringResource(R.string.ed2k_detail_hash),
                                ),
                            )
                        }
                    },
                )
            }
            if (aichHash.isNotEmpty()) {
                InfoSettingRow(
                    title = stringResource(R.string.ed2k_detail_aich_hash),
                    subtitle = aichHash,
                    isMonospace = true,
                    isSelectable = true,
                    trailing = {
                        IconButton(onClick = { onCopy(aichHash) }) {
                            Icon(
                                painterResource(R.drawable.ic_copy),
                                contentDescription = stringResource(
                                    R.string.task_checksum_copy,
                                    stringResource(R.string.ed2k_detail_aich_hash),
                                ),
                            )
                        }
                    },
                )
            }
            if (partCount > 0 && partSize > 0L) {
                InfoSettingRow(
                    title = stringResource(R.string.bt_detail_pieces),
                    subtitle = "$partCount × ${formatSize(partSize)}",
                )
            }
            if (peers != null) {
                val active = peers["active"]?.jsonPrimitive?.int ?: 0
                val total = peers["total"]?.jsonPrimitive?.int ?: 0
                InfoSettingRow(
                    title = stringResource(R.string.ed2k_detail_sources),
                    subtitle = stringResource(R.string.ed2k_detail_sources_value, active, total),
                )
            }
            heldText(packFields, R.string.ed2k_held_sources)?.let { text ->
                InfoSettingRow(
                    title = stringResource(R.string.ed2k_detail_held),
                    subtitle = text,
                )
            }
            if (upload > 0L) {
                InfoSettingRow(
                    title = stringResource(R.string.task_detail_upload_speed),
                    subtitle = formatSpeed(upload),
                )
            }
            if (uploadedBytes > 0L) {
                InfoSettingRow(
                    title = stringResource(R.string.bt_detail_uploaded),
                    subtitle = formatSize(uploadedBytes),
                )
            }
            if (shareRatio != null || seedingSeconds > 0L) {
                val ratioValue = if (shareRatio != null && seedingSeconds > 0L) {
                    stringResource(
                        R.string.task_detail_ratio_seeded,
                        "%.2f".format(shareRatio / 100.0),
                        formatDuration(seedingSeconds),
                    )
                } else if (shareRatio != null) {
                    "%.2f".format(shareRatio / 100.0)
                } else {
                    formatDuration(seedingSeconds)
                }
                InfoSettingRow(
                    title = stringResource(R.string.bt_detail_ratio),
                    subtitle = ratioValue,
                )
            }
        }
    }

    override val detailTabs: List<PackDetailTab> = listOf(
        PackDetailTab(R.string.ed2k_detail_sources) { taskId, isLive, onCopy, contentPadding ->
            val sources = rememberTaskPackState(taskId, "sources", isLive, emptyList<Ed2kSource>())
            Ed2kSourceTab(taskId, sources, onCopy, contentPadding)
        },
    )

    @Composable
    private fun heldText(packFields: JsonObject, format: Int): String? {
        val held = packFields["held"] as? JsonObject ?: return null
        val sources = held["sources"]?.jsonPrimitive?.int ?: return null
        val minutes = held["minutes"]?.jsonPrimitive?.int ?: return null
        val wait = if (minutes == 0) stringResource(R.string.ed2k_held_under_minute)
        else stringResource(R.string.ed2k_held_minutes, minutes)
        return stringResource(format, sources, wait)
    }
}

private val ED2K_SORT_OPTIONS = listOf(
    SortOption(Ed2kSourceSort.DEFAULT, R.string.sort_default),
    SortOption(Ed2kSourceSort.DOWNLOAD, R.string.sort_download),
    SortOption(Ed2kSourceSort.STATUS, R.string.sort_status),
)

@Composable
private fun Ed2kSourceTab(
    taskId: String,
    sources: List<Ed2kSource>,
    onCopy: (String) -> Unit,
    contentPadding: PaddingValues,
) {
    var sort by rememberSaveable(taskId) { mutableStateOf(Ed2kSourceSort.DEFAULT) }
    if (sources.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            EmptyRow(stringResource(R.string.task_detail_running_only))
        }
        return
    }
    val sorted = remember(sources, sort) {
        sortSources(sources, sort).toUniqueKeys(Ed2kSource::address)
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = 600.dp).fillMaxSize(),
            contentPadding = contentPadding,
        ) {
            item(key = "sort") {
                SortChipRow(ED2K_SORT_OPTIONS, sort, { sort = it })
            }
            itemsIndexed(sorted, key = { _, (key, _) -> key }) { index, (_, source) ->
                val status = when (source.status) {
                    "transferring" -> stringResource(R.string.ed2k_source_transferring)
                    "queued" -> if (source.rank > 0) {
                        stringResource(R.string.ed2k_source_queued_rank, source.rank)
                    } else {
                        stringResource(R.string.ed2k_source_queued)
                    }
                    "connecting" -> stringResource(R.string.ed2k_source_connecting)
                    "held" -> stringResource(R.string.ed2k_detail_held)
                    else -> source.status
                }
                val channel = when (source.channel) {
                    "link" -> stringResource(R.string.ed2k_channel_link)
                    "server" -> stringResource(R.string.ed2k_channel_server)
                    "kad" -> "KAD"
                    "exchange" -> stringResource(R.string.ed2k_channel_exchange)
                    "incoming" -> stringResource(R.string.ed2k_channel_incoming)
                    else -> source.channel
                }
                InfoSettingRow(
                    title = source.address,
                    subtitle = listOf(source.software, status, channel).filter(String::isNotEmpty).joinToString("  "),
                    trailing = {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            if (source.downloadRate > 0L) {
                                Text(
                                    "↓ ${formatSpeed(source.downloadRate)}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                            IconButton(onClick = { onCopy(source.address) }) {
                                Icon(
                                    painterResource(R.drawable.ic_copy),
                                    contentDescription = stringResource(R.string.task_checksum_copy, source.address),
                                )
                            }
                        }
                    },
                    modifier = Modifier
                        .padding(horizontal = 16.dp)
                        .padding(bottom = if (index == sorted.lastIndex) 0.dp else 2.dp)
                        .clip(segmentedItemShape(index, sorted.size)),
                )
            }
        }
    }
}
