package com.xychr.ghostdownloader.ui.components.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.i18n.toTaskError
import com.xychr.ghostdownloader.model.TaskError
import com.xychr.ghostdownloader.ui.components.ErrorText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.decodeFromJsonElement
import java.net.URI

private const val FAILURE_NOTICE_AGE = 7 * 86400.0

private val stateJson = Json { ignoreUnknownKeys = true }

@Immutable
@Serializable
data class SubscriptionStatus(
    val url: String,
    val count: Int? = null,
    val updatedAt: Double? = null,
    val error: String = "",
)

@Immutable
@Serializable
data class BootstrapListState(
    val sources: List<String>,
    val defaults: List<String>,
    val statuses: List<SubscriptionStatus>,
    val entryCount: Int,
    val isRefreshing: Boolean,
    val custom: String? = null,
    val networkText: String = "",
    val networkParams: Map<String, String> = emptyMap(),
)

fun JsonElement.toBootstrapListState(): BootstrapListState = stateJson.decodeFromJsonElement(this)

private fun nowSeconds() = System.currentTimeMillis() / 1000.0

@Composable
private fun agoText(seconds: Double): String = when {
    seconds < 60 -> stringResource(R.string.time_just_now)
    seconds < 3600 -> stringResource(R.string.time_minutes_ago, (seconds / 60).toInt())
    seconds < 86400 -> stringResource(R.string.time_hours_ago, (seconds / 3600).toInt())
    else -> stringResource(R.string.time_days_ago, (seconds / 86400).toInt())
}

@Composable
private fun statusText(status: SubscriptionStatus?): String {
    val separator = stringResource(R.string.list_separator)
    val base = if (status?.count == null || status.updatedAt == null) {
        stringResource(
            if (status != null && status.error.isNotEmpty()) R.string.bootstrap_failed
            else R.string.bootstrap_never
        )
    } else {
        val parts = mutableListOf(
            stringResource(R.string.bootstrap_count, status.count),
            stringResource(R.string.bootstrap_updated, agoText(nowSeconds() - status.updatedAt)),
        )
        if (status.error.isNotEmpty()) parts += stringResource(R.string.bootstrap_failed)
        parts.joinToString(separator)
    }
    return if (status != null && status.error.isNotEmpty()) "$base\n${status.error}" else base
}

@Composable
private fun summaryText(state: BootstrapListState): String {
    if (state.isRefreshing) return stringResource(R.string.bootstrap_refreshing)
    val cached = state.statuses.filter { it.count != null && it.updatedAt != null }
    val hasError = state.statuses.any { it.error.isNotEmpty() }
    val parts = mutableListOf(stringResource(R.string.bootstrap_subscriptions, state.statuses.size))
    if (cached.isNotEmpty()) {
        val newest = cached.maxOf { it.updatedAt!! }
        parts += stringResource(R.string.bootstrap_total, state.entryCount)
        parts += stringResource(R.string.bootstrap_updated, agoText(nowSeconds() - newest))
        if (hasError && nowSeconds() - newest > FAILURE_NOTICE_AGE) parts += stringResource(R.string.bootstrap_failed)
    } else {
        parts += stringResource(R.string.bootstrap_builtin)
        if (hasError) parts += stringResource(R.string.bootstrap_failed)
    }
    if (state.networkText.isNotEmpty()) {
        parts += engineText(state.networkText, state.networkParams, context = "BootstrapList")
    }
    return parts.joinToString(stringResource(R.string.list_separator))
}

@Composable
fun BootstrapListRow(
    title: String,
    refreshKey: Any?,
    onLoad: suspend () -> BootstrapListState,
    onRefresh: suspend () -> BootstrapListState,
    onSave: suspend (sources: List<String>, custom: String?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val latestLoad by rememberUpdatedState(onLoad)
    val latestRefresh by rememberUpdatedState(onRefresh)
    val latestSave by rememberUpdatedState(onSave)
    var state by remember { mutableStateOf<BootstrapListState?>(null) }
    var isManaging by rememberSaveable(title) { mutableStateOf(false) }
    var refreshJob by remember { mutableStateOf<Job?>(null) }

    suspend fun loadState(): BootstrapListState? = try {
        latestLoad()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }

    fun refresh() {
        if (refreshJob?.isActive == true) return
        state = state?.copy(isRefreshing = true)
        refreshJob = scope.launch {
            state = try {
                latestRefresh()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                loadState() ?: state?.copy(isRefreshing = false)
            }
        }
    }

    LaunchedEffect(refreshKey) {
        val latest = loadState() ?: return@LaunchedEffect
        state = if (refreshJob?.isActive == true) latest.copy(isRefreshing = true) else latest
        if (latest.isRefreshing && refreshJob?.isActive != true) {
            refresh()
        }
    }

    val current = state
    ActionSettingRow(
        title = title,
        subtitle = current?.let { summaryText(it) },
        onClick = { if (current != null) isManaging = true },
        modifier = modifier,
        trailing = {
            IconButton(
                onClick = ::refresh,
                enabled = current != null && !current.isRefreshing,
            ) {
                if (current?.isRefreshing == true) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                } else {
                    Icon(
                        painterResource(R.drawable.ic_refresh),
                        contentDescription = stringResource(R.string.bootstrap_refresh),
                    )
                }
            }
        },
    )

    if (isManaging && current != null) {
        BootstrapListSheet(
            title = title,
            state = current,
            onSave = { sources, custom ->
                latestSave(sources, custom)
                state = state?.copy(sources = sources, custom = custom)
                refresh()
            },
            onDismiss = { isManaging = false },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BootstrapListSheet(
    title: String,
    state: BootstrapListState,
    onSave: suspend (sources: List<String>, custom: String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val statuses = remember(state) { state.statuses.associateBy { it.url } }
    var sources by rememberSaveable { mutableStateOf(state.sources) }
    var customText by rememberSaveable { mutableStateOf(state.custom) }
    var hasValidated by rememberSaveable { mutableStateOf(false) }
    var isSaving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<TaskError?>(null) }

    fun save() {
        if (isSaving) return
        hasValidated = true
        val normalized = sources.map(String::trim).filter(String::isNotEmpty).distinct()
        if (normalized.any { !isSubscriptionUrl(it) }) return
        isSaving = true
        error = null
        scope.launch {
            try {
                onSave(normalized, customText?.lines()?.map(String::trim)?.filter(String::isNotEmpty)?.joinToString("\n"))
                onDismiss()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                error = failure.toTaskError()
            } finally {
                isSaving = false
            }
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!isSaving) onDismiss() },
        sheetState = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        ),
    ) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleLarge)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.bootstrap_sources),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { sources = state.defaults }) {
                    Text(stringResource(R.string.bootstrap_restore))
                }
                TextButton(onClick = { sources = sources + "" }) {
                    Text(stringResource(R.string.bootstrap_add))
                }
            }

            sources.forEachIndexed { index, url ->
                val isInvalid = hasValidated && url.isNotBlank() && !isSubscriptionUrl(url)
                OutlinedTextField(
                    value = url,
                    onValueChange = { sources = sources.toMutableList().also { list -> list[index] = it } },
                    isError = isInvalid,
                    singleLine = true,
                    placeholder = { Text("https://") },
                    supportingText = {
                        Text(
                            if (isInvalid) stringResource(R.string.bootstrap_invalid)
                            else statusText(statuses[url.trim()])
                        )
                    },
                    trailingIcon = {
                        IconButton(onClick = { sources = sources.filterIndexed { i, _ -> i != index } }) {
                            Icon(
                                painterResource(R.drawable.ic_delete),
                                contentDescription = stringResource(R.string.action_delete),
                            )
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            customText?.let { text ->
                Text(
                    stringResource(R.string.bootstrap_custom),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(top = 8.dp),
                )
                OutlinedTextField(
                    value = text,
                    onValueChange = { customText = it },
                    placeholder = { Text(stringResource(R.string.bootstrap_custom_desc)) },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            error?.let { ErrorText(it) }

            Button(
                onClick = { save() },
                enabled = !isSaving,
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            ) {
                Text(
                    if (isSaving) stringResource(R.string.bootstrap_refreshing)
                    else stringResource(R.string.bootstrap_save)
                )
            }
        }
    }
}

private fun isSubscriptionUrl(url: String): Boolean {
    val parsed = runCatching { URI(url.trim()) }.getOrNull() ?: return false
    return parsed.scheme?.lowercase() in setOf("http", "https") && !parsed.host.isNullOrEmpty()
}
