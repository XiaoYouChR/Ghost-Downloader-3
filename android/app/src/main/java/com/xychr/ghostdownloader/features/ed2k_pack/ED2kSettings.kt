package com.xychr.ghostdownloader.features.ed2k_pack

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.SettingRanges
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.packs.PackKeys
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.ui.components.settings.BootstrapListRow
import com.xychr.ghostdownloader.ui.components.settings.InfoSettingRow
import com.xychr.ghostdownloader.ui.components.settings.NumberSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SwitchSettingRow
import com.xychr.ghostdownloader.ui.components.settings.toBootstrapListState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

@Composable
fun ED2kSettings(
    config: JsonObject,
    k: PackKeys,
    set: (String, Any) -> Unit,
    send: suspend (String, List<Any?>) -> JsonElement,
) {
    val auto = stringResource(R.string.value_auto)
    val unlimited = stringResource(R.string.value_unlimited)
    val enableKad = config.bool(k("enableKad"))
    val network by remember { bridge.observe<JsonObject?>("pack:${Ed2kUi.packId}:network") }
        .collectAsStateWithLifecycle(null)
    val isIdle by remember { bridge.observe<Boolean>("pack:${Ed2kUi.packId}:isIdle") }
        .collectAsStateWithLifecycle(true)
    var isStopping by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    SettingSection(title = stringResource(R.string.ed2k_section_network)) {
        SwitchSettingRow(
            title = stringResource(R.string.ed2k_enable_kad),
            subtitle = stringResource(R.string.ed2k_enable_kad_desc),
            checked = enableKad,
            onCheckedChange = { set(k("enableKad"), it) },
        )
        SwitchSettingRow(
            title = stringResource(R.string.ed2k_enable_upnp),
            subtitle = stringResource(R.string.ed2k_enable_upnp_desc),
            checked = config.bool(k("enableUpnp")),
            onCheckedChange = { set(k("enableUpnp"), it) },
        )
        NumberSettingRow(
            title = stringResource(R.string.ed2k_listen_port),
            value = config.int(k("listenPort")),
            range = SettingRanges[k("listenPort")],
            onConfirm = { set(k("listenPort"), it) },
            valueText = { if (it == 0) auto else "$it" },
        )
    }

    SettingSection(
        title = stringResource(R.string.ed2k_section_rate_limit),
        description = stringResource(R.string.ed2k_rate_limit_desc),
    ) {
        NumberSettingRow(
            title = stringResource(R.string.ed2k_upload_rate_limit),
            value = config.int(k("uploadRateLimit")) / 1024,
            range = SettingRanges[k("uploadRateLimit")].let { it.first / 1024..it.last / 1024 },
            onConfirm = { set(k("uploadRateLimit"), it * 1024) },
            unit = "KB/s",
            valueText = { if (it == 0) unlimited else "$it KB/s" },
        )
    }

    SettingSection(title = stringResource(R.string.ed2k_section_source)) {
        SwitchSettingRow(
            title = stringResource(R.string.ed2k_refresh_lists),
            subtitle = stringResource(R.string.ed2k_refresh_lists_desc),
            checked = config.bool(k("shouldRefreshLists")),
            onCheckedChange = { set(k("shouldRefreshLists"), it) },
        )
        BootstrapListRow(
            title = stringResource(R.string.ed2k_server_list),
            refreshKey = network,
            onLoad = { send("bootstrapListState", listOf("servers")).toBootstrapListState() },
            onRefresh = { send("refreshBootstrapList", listOf("servers")).toBootstrapListState() },
            onSave = { sources, _ ->
                send("setBootstrapListSources", listOf("servers", sources.joinToString("\n")))
            },
        )
        BootstrapListRow(
            title = stringResource(R.string.ed2k_node_list),
            refreshKey = network to enableKad,
            onLoad = { send("bootstrapListState", listOf("nodes")).toBootstrapListState() },
            onRefresh = { send("refreshBootstrapList", listOf("nodes")).toBootstrapListState() },
            onSave = { sources, _ ->
                send("setBootstrapListSources", listOf("nodes", sources.joinToString("\n")))
            },
        )
        InfoSettingRow(
            title = stringResource(R.string.ed2k_stop),
            subtitle = stringResource(
                when {
                    network == null -> R.string.ed2k_not_running
                    !isIdle -> R.string.ed2k_stop_busy
                    else -> R.string.ed2k_stop_desc
                }
            ),
            trailing = {
                TextButton(
                    onClick = {
                        if (isStopping) return@TextButton
                        isStopping = true
                        scope.launch {
                            try {
                                send("stop", emptyList())
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (_: Exception) {
                            } finally {
                                isStopping = false
                            }
                        }
                    },
                    enabled = network != null && isIdle && !isStopping,
                ) { Text(stringResource(R.string.ed2k_stop_action)) }
            },
        )
    }

    SettingSection(title = stringResource(R.string.ed2k_section_seeding)) {
        NumberSettingRow(
            title = stringResource(R.string.ed2k_seeding_ratio_limit),
            value = config.int(k("seedingRatioLimit")),
            range = SettingRanges[k("seedingRatioLimit")],
            onConfirm = { set(k("seedingRatioLimit"), it) },
            unit = "%",
            valueText = { if (it == 0) unlimited else "$it %" },
        )
        NumberSettingRow(
            title = stringResource(R.string.ed2k_seeding_time_limit),
            value = config.int(k("seedingTimeLimit")),
            range = SettingRanges[k("seedingTimeLimit")],
            onConfirm = { set(k("seedingTimeLimit"), it) },
            unit = "min",
            valueText = { if (it == 0) unlimited else "$it min" },
        )
    }
}
