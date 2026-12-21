package com.xychr.ghostdownloader.ui.components.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.net.URI

internal fun toSiteUrl(input: String): String {
    val trimmed = input.trim()
    if (trimmed.isEmpty()) return ""
    val withScheme = if ("://" in trimmed) trimmed else "https://$trimmed"
    return withScheme.trimEnd('/')
}

internal fun isValidSiteUrl(input: String): Boolean {
    val site = toSiteUrl(input)
    if (site.isEmpty()) return true
    val parsed = runCatching { URI(site) }.getOrNull() ?: return false
    return parsed.scheme?.lowercase() in setOf("http", "https") &&
        !parsed.host.isNullOrEmpty() &&
        parsed.rawQuery == null &&
        parsed.rawFragment == null
}

private fun toSiteHost(url: String): String = url.substringAfter("://").trimEnd('/')

@Composable
private fun siteLabel(
    base: String,
    latency: Int?,
    latencyText: @Composable (Int) -> String,
): String = latency?.let { "$base (${latencyText(it)})" } ?: base

@Composable
fun SiteSettingRows(
    title: String,
    description: String,
    selectedSite: String,
    customSite: String,
    presetSites: List<String>,
    customKey: String,
    onSelectSite: (String) -> Unit,
    onConfirmCustomSite: (String) -> Unit,
    onProbe: suspend () -> Map<String, Int>,
    latencyText: @Composable (Int) -> String,
    autoOption: Pair<String, String>? = null,
) {
    val scope = rememberCoroutineScope()
    val latestProbe by rememberUpdatedState(onProbe)
    var isPicking by rememberSaveable(title) { mutableStateOf(false) }
    var latencies by remember { mutableStateOf<Map<String, Int>>(emptyMap()) }
    var isProbing by remember { mutableStateOf(false) }

    fun probe() {
        if (isProbing) return
        isProbing = true
        scope.launch {
            try {
                latencies = latestProbe()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
            } finally {
                isProbing = false
            }
        }
    }

    LaunchedEffect(isPicking) {
        if (isPicking && latencies.isEmpty() && !isProbing) {
            probe()
        }
    }

    val customTitle = stringResource(R.string.proxy_site_custom)
    val customLatency = customSite.takeIf(String::isNotEmpty)?.let(latencies::get)
    val selectedSubtitle = when {
        autoOption != null && selectedSite == autoOption.first -> autoOption.second
        selectedSite == customKey -> siteLabel(
            if (customSite.isNotEmpty()) toSiteHost(customSite) else customTitle,
            customLatency,
            latencyText,
        )
        else -> siteLabel(toSiteHost(selectedSite), latencies[selectedSite], latencyText)
    }

    ActionSettingRow(
        title = title,
        subtitle = selectedSubtitle,
        onClick = { isPicking = true },
        trailing = {
            IconButton(onClick = ::probe, enabled = !isProbing) {
                if (isProbing) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                } else {
                    Icon(
                        painterResource(R.drawable.ic_refresh),
                        contentDescription = stringResource(R.string.proxy_site_refresh),
                    )
                }
            }
        },
    )

    if (selectedSite == customKey) {
        TextSettingRow(
            title = customTitle,
            value = customSite,
            onConfirm = { onConfirmCustomSite(toSiteUrl(it)) },
            emptyHint = stringResource(R.string.proxy_site_custom_desc),
            placeholder = "https://example.com",
            isValid = ::isValidSiteUrl,
            errorText = stringResource(R.string.bootstrap_invalid),
        )
    }

    if (isPicking) {
        AlertDialog(
            onDismissRequest = { isPicking = false },
            title = { Text(title) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = description,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (isProbing) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                    }
                    val options = listOfNotNull(autoOption) +
                        presetSites.map { site -> site to siteLabel(toSiteHost(site), latencies[site], latencyText) } +
                        (customKey to siteLabel(customTitle, customLatency, latencyText))
                    Column(Modifier.verticalScroll(rememberScrollState()).selectableGroup()) {
                        options.forEach { (key, label) ->
                            RadioRow(label, selectedSite == key) {
                                onSelectSite(key)
                                isPicking = false
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = ::probe, enabled = !isProbing) {
                    Text(stringResource(R.string.proxy_site_refresh))
                }
            },
            dismissButton = {
                TextButton(onClick = { isPicking = false }) {
                    Text(stringResource(R.string.action_cancel))
                }
            },
        )
    }
}
