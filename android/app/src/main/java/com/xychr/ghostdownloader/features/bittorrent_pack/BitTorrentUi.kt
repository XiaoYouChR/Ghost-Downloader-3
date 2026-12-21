package com.xychr.ghostdownloader.features.bittorrent_pack

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import com.xychr.ghostdownloader.packs.rememberTaskPackState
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
import com.xychr.ghostdownloader.ui.util.formatTimestamp
import com.xychr.ghostdownloader.ui.util.toUniqueKeys
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

private val btJson = Json { ignoreUnknownKeys = true }

@Serializable
private data class BtTorrentMeta(
    val infoHashV1: String = "",
    val infoHashV2: String = "",
    val comment: String = "",
    val creator: String = "",
    val createdAt: Long = 0,
    val pieceCount: Int = 0,
    val pieceSize: Long = 0,
    val isPrivate: Boolean = false,
)

@Serializable
private data class BtSwarm(
    val seeds: Int = 0,
    val totalSeeds: Int = -1,
    val peers: Int = 0,
    val totalPeers: Int = -1,
    val distributedCopies: Double = 0.0,
    val totalUpload: Long = 0,
    val totalDownload: Long = 0,
    val nextAnnounceSeconds: Long = 0,
)

@Serializable
internal data class BtTracker(
    val url: String = "",
    val status: String = "",
    val seeds: Int = -1,
    val leeches: Int = -1,
    val peers: Int = -1,
    val message: String = "",
)

@Serializable
internal data class BtPeer(
    val host: String = "",
    val port: Int = 0,
    val client: String = "",
    val flags: String = "",
    val progress: Double = 0.0,
    val downloadRate: Long = 0,
    val uploadRate: Long = 0,
)

internal enum class BtTrackerSort { DEFAULT, SEEDS, LEECHES, PEERS }

internal enum class BtPeerSort { DOWNLOAD, UPLOAD, PROGRESS }

internal fun sortTrackers(trackers: List<BtTracker>, sort: BtTrackerSort): List<BtTracker> = when (sort) {
    BtTrackerSort.DEFAULT -> trackers
    BtTrackerSort.SEEDS -> trackers.sortedWith(compareByDescending<BtTracker> { it.seeds }.thenBy { it.url })
    BtTrackerSort.LEECHES -> trackers.sortedWith(compareByDescending<BtTracker> { it.leeches }.thenBy { it.url })
    BtTrackerSort.PEERS -> trackers.sortedWith(compareByDescending<BtTracker> { it.peers }.thenBy { it.url })
}

internal fun sortPeers(peers: List<BtPeer>, sort: BtPeerSort): List<BtPeer> = when (sort) {
    BtPeerSort.DOWNLOAD -> peers.sortedWith(
        compareByDescending<BtPeer> { it.downloadRate }
            .thenByDescending { it.uploadRate }
            .thenBy { it.host }
            .thenBy { it.port },
    )
    BtPeerSort.UPLOAD -> peers.sortedWith(
        compareByDescending<BtPeer> { it.uploadRate }
            .thenByDescending { it.downloadRate }
            .thenBy { it.host }
            .thenBy { it.port },
    )
    BtPeerSort.PROGRESS -> peers.sortedWith(
        compareByDescending<BtPeer> { it.progress }
            .thenByDescending { it.downloadRate }
            .thenBy { it.host }
            .thenBy { it.port },
    )
}

object BitTorrentUi : PackUi {
    override val packId = "bt"

    override val settingsTitle = R.string.pack_bittorrent

    override val settingsIcon = R.drawable.ic_network

    override val searchItems = listOf(
        R.string.bt_enable_dht to R.string.bt_enable_dht_desc,
        R.string.bt_enable_lsd to R.string.bt_enable_lsd_desc,
        R.string.bt_enable_utp to R.string.bt_enable_utp_desc,
        R.string.bt_encryption_mode to null,
        R.string.bt_listen_port to null,
        R.string.bt_max_connections to null,
        R.string.bt_metadata_timeout to null,
        R.string.bt_enable_web_trackers to R.string.bt_enable_web_trackers_desc,
        R.string.bt_auto_refresh_web_trackers to null,
        R.string.bt_tracker_list to null,
        R.string.bt_stop to null,
        R.string.bt_sequential_download to R.string.bt_sequential_download_desc,
        R.string.bt_storage_mode to null,
        R.string.bt_parse_online_torrent to R.string.bt_parse_online_torrent_desc,
        R.string.bt_save_magnet_file to R.string.bt_save_magnet_file_desc,
        R.string.bt_max_upload_speed to null,
        R.string.bt_seeding_ratio_limit to null,
        R.string.bt_seeding_time_limit to null,
    )

    override val settingsContent: PackSettingsContent =
        { config, keys, set, send -> BitTorrentSettings(config, keys, set, send) }

    override val taskExtra: (@Composable (JsonObject) -> Unit) = { packFields ->
        val peers = packFields["peers"]?.jsonObject
        val shareRatio = packFields["shareRatio"]?.jsonPrimitive?.double
        val seedingSeconds = packFields["seedingSeconds"]?.jsonPrimitive?.long

        if (peers != null) {
            val active = peers["active"]?.jsonPrimitive?.int ?: 0
            val total = peers["total"]?.jsonPrimitive?.int ?: 0
            TaskCardCaption(stringResource(R.string.task_peers, active, total))
        }
        if (shareRatio != null) {
            TaskCardCaption(stringResource(R.string.task_share_ratio, "%.1f%%".format(shareRatio)))
        }
        if (seedingSeconds != null && seedingSeconds > 0) {
            TaskCardCaption(stringResource(R.string.task_seeded_time, formatDuration(seedingSeconds)))
        }
    }

    override val detailExtra: PackDetailSection = { detail, isLive, onCopy ->
        val packFields = detail.task.packFields
        val meta = remember(detail.packDetail) {
            detail.packDetail.takeIf { it.isNotEmpty() }?.let {
                runCatching { btJson.decodeFromJsonElement<BtTorrentMeta>(it) }.getOrNull()
            }
        }
        val swarm = rememberTaskPackState<BtSwarm?>(
            taskId = detail.task.id,
            name = "swarm",
            isLive = isLive,
            initial = null,
        )
        val shareRatio = packFields["shareRatio"]?.jsonPrimitive?.double
        val seedingSeconds = packFields["seedingSeconds"]?.jsonPrimitive?.long ?: 0L
        val upload = detail.task.uploadSpeed

        if (meta != null || swarm != null || shareRatio != null || seedingSeconds > 0L || upload > 0L) {
            SettingSection(title = stringResource(R.string.task_detail_bt_info)) {
                if (meta != null) {
                    if (meta.infoHashV1.isNotEmpty()) {
                        InfoSettingRow(
                            title = stringResource(R.string.bt_detail_hash_v1),
                            subtitle = meta.infoHashV1,
                            isMonospace = true,
                            isSelectable = true,
                            trailing = {
                                IconButton(onClick = { onCopy(meta.infoHashV1) }) {
                                    Icon(
                                        painterResource(R.drawable.ic_copy),
                                        contentDescription = stringResource(
                                            R.string.task_checksum_copy,
                                            stringResource(R.string.bt_detail_hash_v1),
                                        ),
                                    )
                                }
                            },
                        )
                    }
                    if (meta.infoHashV2.isNotEmpty()) {
                        InfoSettingRow(
                            title = stringResource(R.string.bt_detail_hash_v2),
                            subtitle = meta.infoHashV2,
                            isMonospace = true,
                            isSelectable = true,
                            trailing = {
                                IconButton(onClick = { onCopy(meta.infoHashV2) }) {
                                    Icon(
                                        painterResource(R.drawable.ic_copy),
                                        contentDescription = stringResource(
                                            R.string.task_checksum_copy,
                                            stringResource(R.string.bt_detail_hash_v2),
                                        ),
                                    )
                                }
                            },
                        )
                    }
                    if (meta.comment.isNotEmpty()) {
                        InfoSettingRow(
                            title = stringResource(R.string.bt_detail_comment),
                            subtitle = meta.comment,
                            isSelectable = true,
                        )
                    }
                    if (meta.creator.isNotEmpty()) {
                        InfoSettingRow(
                            title = stringResource(R.string.bt_detail_creator),
                            subtitle = meta.creator,
                        )
                    }
                    if (meta.createdAt > 0L) {
                        InfoSettingRow(
                            title = stringResource(R.string.task_detail_created),
                            subtitle = formatTimestamp(meta.createdAt),
                        )
                    }
                    if (meta.pieceCount > 0 && meta.pieceSize > 0L) {
                        val pieces = "${meta.pieceCount} × ${formatSize(meta.pieceSize)}" +
                            if (meta.isPrivate) stringResource(R.string.bt_detail_private_suffix) else ""
                        InfoSettingRow(
                            title = stringResource(R.string.bt_detail_pieces),
                            subtitle = pieces,
                        )
                    }
                }
                if (swarm != null) {
                    InfoSettingRow(
                        title = stringResource(R.string.bt_detail_seeds),
                        subtitle = stringResource(
                            R.string.bt_detail_connected_total,
                            swarm.seeds,
                            if (swarm.totalSeeds >= 0) swarm.totalSeeds.toString() else "?",
                        ),
                    )
                    InfoSettingRow(
                        title = stringResource(R.string.bt_detail_leeches),
                        subtitle = stringResource(
                            R.string.bt_detail_connected_total,
                            swarm.peers,
                            if (swarm.totalPeers >= 0) swarm.totalPeers.toString() else "?",
                        ),
                    )
                    InfoSettingRow(
                        title = stringResource(R.string.bt_detail_copies),
                        subtitle = "%.2f".format(swarm.distributedCopies),
                    )
                    InfoSettingRow(
                        title = stringResource(R.string.bt_detail_uploaded),
                        subtitle = formatSize(swarm.totalUpload),
                    )
                    InfoSettingRow(
                        title = stringResource(R.string.bt_detail_downloaded),
                        subtitle = formatSize(swarm.totalDownload),
                    )
                    InfoSettingRow(
                        title = stringResource(R.string.bt_detail_next_announce),
                        subtitle = formatDuration(swarm.nextAnnounceSeconds.coerceAtLeast(0L)),
                    )
                }
                if (upload > 0L) {
                    InfoSettingRow(
                        title = stringResource(R.string.task_detail_upload_speed),
                        subtitle = formatSpeed(upload),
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
    }

    override val detailTabs: List<PackDetailTab> = listOf(
        PackDetailTab(R.string.bt_detail_tab_trackers) { taskId, isLive, onCopy, contentPadding ->
            val trackers = rememberTaskPackState(taskId, "trackers", isLive, emptyList<BtTracker>())
            BtTrackerTab(taskId, trackers, onCopy, contentPadding)
        },
        PackDetailTab(R.string.bt_detail_tab_peers) { taskId, isLive, onCopy, contentPadding ->
            val peers = rememberTaskPackState(taskId, "peers", isLive, emptyList<BtPeer>())
            BtPeerTab(taskId, peers, onCopy, contentPadding)
        },
    )
}

private val TRACKER_SORT_OPTIONS = listOf(
    SortOption(BtTrackerSort.DEFAULT, R.string.sort_default),
    SortOption(BtTrackerSort.SEEDS, R.string.bt_detail_seeds),
    SortOption(BtTrackerSort.LEECHES, R.string.bt_detail_leeches),
    SortOption(BtTrackerSort.PEERS, R.string.bt_detail_tab_peers),
)

private val PEER_SORT_OPTIONS = listOf(
    SortOption(BtPeerSort.DOWNLOAD, R.string.sort_download),
    SortOption(BtPeerSort.UPLOAD, R.string.sort_upload),
    SortOption(BtPeerSort.PROGRESS, R.string.sort_progress),
)

@Composable
private fun BtTrackerTab(
    taskId: String,
    trackers: List<BtTracker>,
    onCopy: (String) -> Unit,
    contentPadding: PaddingValues,
) {
    var sort by rememberSaveable(taskId) { mutableStateOf(BtTrackerSort.DEFAULT) }
    if (trackers.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            EmptyRow(stringResource(R.string.task_detail_running_only))
        }
        return
    }
    val sorted = remember(trackers, sort) {
        sortTrackers(trackers, sort).toUniqueKeys(BtTracker::url)
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = 600.dp).fillMaxSize(),
            contentPadding = contentPadding,
        ) {
            item(key = "sort") {
                SortChipRow(TRACKER_SORT_OPTIONS, sort, { sort = it })
            }
            itemsIndexed(sorted, key = { _, (key, _) -> key }) { index, (_, tracker) ->
                val statusLabel = when (tracker.status) {
                    "working" -> stringResource(R.string.bt_tracker_working)
                    "updating" -> stringResource(R.string.bt_tracker_updating)
                    "notContacted" -> stringResource(R.string.bt_tracker_not_contacted)
                    "error" -> stringResource(R.string.bt_tracker_error)
                    "disabled" -> stringResource(R.string.bt_tracker_disabled)
                    else -> tracker.status
                }
                val statusText = if (tracker.message.isNotEmpty()) "$statusLabel: ${tracker.message}" else statusLabel
                val counts = buildList {
                    if (tracker.seeds >= 0) add("${stringResource(R.string.bt_detail_seeds)} ${tracker.seeds}")
                    if (tracker.leeches >= 0) add("${stringResource(R.string.bt_detail_leeches)} ${tracker.leeches}")
                    if (tracker.peers >= 0) add("Peer ${tracker.peers}")
                }.joinToString("  ")
                InfoSettingRow(
                    title = tracker.url,
                    subtitle = listOf(statusText, counts).filter(String::isNotEmpty).joinToString("\n"),
                    trailing = {
                        IconButton(onClick = { onCopy(tracker.url) }) {
                            Icon(
                                painterResource(R.drawable.ic_copy),
                                contentDescription = stringResource(R.string.task_detail_copy_url),
                            )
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

@Composable
private fun BtPeerTab(
    taskId: String,
    peers: List<BtPeer>,
    onCopy: (String) -> Unit,
    contentPadding: PaddingValues,
) {
    var sort by rememberSaveable(taskId) { mutableStateOf(BtPeerSort.DOWNLOAD) }
    if (peers.isEmpty()) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            EmptyRow(stringResource(R.string.task_detail_running_only))
        }
        return
    }
    val sorted = remember(peers, sort) {
        sortPeers(peers, sort).toUniqueKeys { "${it.host}:${it.port}" }
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = 600.dp).fillMaxSize(),
            contentPadding = contentPadding,
        ) {
            item(key = "sort") {
                SortChipRow(PEER_SORT_OPTIONS, sort, { sort = it })
            }
            itemsIndexed(sorted, key = { _, (key, _) -> key }) { index, (_, peer) ->
                val endpoint = if (':' in peer.host) "[${peer.host}]:${peer.port}" else "${peer.host}:${peer.port}"
                val meta = buildList {
                    if (peer.client.isNotEmpty()) add(peer.client)
                    add("%.1f%%".format(peer.progress * 100.0))
                    if (peer.flags.isNotEmpty()) add(peer.flags)
                }.joinToString("  ")
                InfoSettingRow(
                    title = endpoint,
                    subtitle = meta,
                    trailing = {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            if (peer.downloadRate > 0L || peer.uploadRate > 0L) {
                                Column(
                                    horizontalAlignment = Alignment.End,
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    if (peer.downloadRate > 0L) {
                                        Text(
                                            "↓ ${formatSpeed(peer.downloadRate)}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.primary,
                                        )
                                    }
                                    if (peer.uploadRate > 0L) {
                                        Text(
                                            "↑ ${formatSpeed(peer.uploadRate)}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                            IconButton(onClick = { onCopy(endpoint) }) {
                                Icon(
                                    painterResource(R.drawable.ic_copy),
                                    contentDescription = stringResource(R.string.task_checksum_copy, endpoint),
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
