package com.xychr.ghostdownloader.ui.components.draft

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RangeSlider
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.packs.bool
import com.xychr.ghostdownloader.packs.int
import com.xychr.ghostdownloader.ui.util.formatDuration
import com.xychr.ghostdownloader.ui.util.parseDuration
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.coroutines.coroutineContext
import kotlin.math.abs
import kotlin.math.roundToInt

@Serializable
data class PreviewSheet(
    val url: String,
    val columns: Int,
    val rows: Int,
    val times: List<Double>,
)

@Serializable
data class DraftPreview(
    val sheets: List<PreviewSheet> = emptyList(),
    val headers: Map<String, String> = emptyMap(),
)

data class PreviewFrame(val sheet: Int, val index: Int)

fun DraftPreview.frameAt(seconds: Int): PreviewFrame? {
    var result: PreviewFrame? = null
    sheets.forEachIndexed { sheetIndex, sheet ->
        sheet.times.forEachIndexed { index, time ->
            if (index < sheet.columns * sheet.rows && (result == null || time <= seconds)) {
                result = PreviewFrame(sheetIndex, index)
            }
        }
    }
    return result
}

fun parseTrimRange(startText: String, endText: String, duration: Int): Pair<Int, Int>? {
    val start = parseDuration(startText) ?: return null
    val end = parseDuration(endText) ?: return null
    if (start !in 0..<end || end > duration) return null
    return if (start == 0 && end == duration) 0 to 0 else start to end
}

internal fun resolvePreviewPosition(
    rangeStart: Int,
    rangeEnd: Int,
    newStart: Float,
    newEnd: Float,
    current: Int,
): Int {
    val startDelta = abs(newStart - rangeStart)
    val endDelta = abs(newEnd - rangeEnd)
    return when {
        startDelta > endDelta -> newStart.roundToInt()
        endDelta > startDelta -> newEnd.roundToInt()
        else -> current
    }
}

@Composable
fun DraftTrimChip(
    url: String,
    draftId: String,
    packFields: JsonObject,
    isEnabled: Boolean,
    onAction: (String, List<Any?>) -> Unit,
    modifier: Modifier = Modifier,
) {
    val duration = packFields.int("duration")
    if (duration <= 0) return
    val start = packFields.int("startTime")
    val end = packFields.int("endTime")
    val hasPreview = packFields.bool("hasPreview")
    val isTrimmed = start > 0 || (end in 1..<duration)
    var isOpen by rememberSaveable(url) { mutableStateOf(false) }

    FilterChip(
        selected = isTrimmed,
        enabled = isEnabled,
        onClick = { isOpen = true },
        leadingIcon = { Icon(painterResource(R.drawable.ic_cut), null, Modifier.size(18.dp)) },
        label = {
            Text(
                if (isTrimmed) {
                    val endAt = end.takeIf { it > 0 } ?: duration
                    "${formatDuration(start.toLong())}–${formatDuration(endAt.toLong())}"
                } else stringResource(R.string.task_trim_title),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        modifier = modifier,
    )

    if (isOpen) DraftTrimSheet(
        url = url,
        draftId = draftId,
        duration = duration,
        hasPreview = hasPreview,
        start = start,
        end = end,
        onApply = { from, to -> onAction("setTrim", listOf(from, to)) },
        onDismiss = { isOpen = false },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DraftTrimSheet(
    url: String,
    draftId: String,
    duration: Int,
    hasPreview: Boolean,
    start: Int,
    end: Int,
    onApply: (Int, Int) -> Unit,
    onDismiss: () -> Unit,
) {
    val initialEnd = end.takeIf { it > 0 } ?: duration
    var startText by rememberSaveable(url, duration, start, end) { mutableStateOf(formatDuration(start.toLong())) }
    var endText by rememberSaveable(url, duration, start, end) { mutableStateOf(formatDuration(initialEnd.toLong())) }
    var position by rememberSaveable(url, duration, start, end) { mutableIntStateOf(start) }
    val parsed = parseTrimRange(startText, endText, duration)
    val rangeStart = (parseDuration(startText) ?: 0).coerceIn(0, duration)
    val rangeEnd = (parseDuration(endText) ?: duration).coerceIn(rangeStart, duration)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        ),
    ) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding()
                .padding(horizontal = 24.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.task_trim_title), style = MaterialTheme.typography.titleLarge)
            if (hasPreview) DraftPreviewImage(url, position, { bridge.query("draftPreview", it, draftId) })
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    startText,
                    { startText = it; position = parseDuration(it)?.coerceIn(0, duration) ?: position },
                    label = { Text(stringResource(R.string.draft_trim_start)) },
                    isError = parsed == null, singleLine = true, modifier = Modifier.weight(1f),
                )
                OutlinedTextField(
                    endText,
                    { endText = it; position = parseDuration(it)?.coerceIn(0, duration) ?: position },
                    label = { Text(stringResource(R.string.draft_trim_end)) },
                    isError = parsed == null, singleLine = true, modifier = Modifier.weight(1f),
                )
            }
            if (parsed == null) Text(
                stringResource(R.string.draft_invalid_range),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
            RangeSlider(
                value = rangeStart.toFloat()..rangeEnd.toFloat(),
                onValueChange = {
                    val from = it.start.roundToInt()
                    val to = it.endInclusive.roundToInt()
                    position = resolvePreviewPosition(rangeStart, rangeEnd, it.start, it.endInclusive, position)
                    startText = formatDuration(from.toLong())
                    endText = formatDuration(to.toLong())
                },
                valueRange = 0f..duration.toFloat(),
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton(onClick = { onApply(0, 0); onDismiss() }, Modifier.weight(1f)) {
                    Text(stringResource(R.string.draft_trim_off))
                }
                Button(
                    onClick = { parsed?.let { (from, to) -> onApply(from, to); onDismiss() } },
                    enabled = parsed != null,
                    modifier = Modifier.weight(1f),
                ) { Text(stringResource(R.string.draft_apply)) }
            }
        }
    }
}

@Composable
fun DraftPreviewImage(
    url: String,
    seconds: Int,
    fetchPreview: suspend (String) -> DraftPreview,
    modifier: Modifier = Modifier,
    fetchSheet: suspend (PreviewSheet, Map<String, String>) -> Bitmap = ::fetchPreviewSheet,
) {
    val currentSeconds by rememberUpdatedState(seconds)
    val currentFetch by rememberUpdatedState(fetchPreview)
    val currentFetchSheet by rememberUpdatedState(fetchSheet)
    var preview by remember(url) { mutableStateOf<DraftPreview?>(null) }
    var loadedSheet by remember(url) { mutableStateOf<Pair<Int, Bitmap>?>(null) }
    var lastFrame by remember(url) { mutableStateOf<ImageBitmap?>(null) }
    var error by remember(url) { mutableStateOf<String?>(null) }
    var retry by remember(url) { mutableIntStateOf(0) }
    var isLoading by remember(url) { mutableStateOf(false) }
    val cache = remember(url) { linkedMapOf<String, Bitmap>() }

    LaunchedEffect(url, retry) {
        isLoading = true
        error = null
        val data = try {
            preview ?: currentFetch(url).also { preview = it }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            error = failure.message ?: failure.toString()
            isLoading = false
            return@LaunchedEffect
        }
        isLoading = false
        snapshotFlow { data.frameAt(currentSeconds)?.sheet }
            .distinctUntilChanged()
            .collectLatest { sheetIndex ->
                if (sheetIndex == null) return@collectLatest
                val sheet = data.sheets[sheetIndex]
                val cached = cache[sheet.url]
                if (cached != null) {
                    error = null
                    loadedSheet = sheetIndex to cached
                    return@collectLatest
                }
                if (loadedSheet != null) delay(120)
                isLoading = true
                error = null
                try {
                    val bitmap = currentFetchSheet(sheet, data.headers)
                    cache[sheet.url] = bitmap
                    if (cache.size > 6) cache.remove(cache.keys.first())
                    loadedSheet = sheetIndex to bitmap
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (failure: Exception) {
                    error = failure.message ?: failure.toString()
                } finally {
                    isLoading = false
                }
            }
    }

    val address = preview?.frameAt(seconds)
    val frame = remember(preview, loadedSheet, address) {
        cropPreviewFrame(preview, loadedSheet, address)?.asImageBitmap()
    }
    SideEffect { if (frame != null) lastFrame = frame }
    val shownFrame = frame ?: lastFrame

    Column(modifier) {
        Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainer) {
            Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f), contentAlignment = Alignment.Center) {
                shownFrame?.let {
                    Image(it, stringResource(R.string.draft_preview), Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                }
                if (isLoading) CircularProgressIndicator()
                else if (shownFrame == null && error == null && preview?.sheets?.isEmpty() == true) {
                    Text(stringResource(R.string.draft_preview_unavailable))
                }
            }
        }
        if (error != null) {
            Text(stringResource(R.string.draft_preview_failed), color = MaterialTheme.colorScheme.error)
            TextButton(onClick = { retry++ }) { Text(stringResource(R.string.draft_retry)) }
        }
    }
}

private fun cropPreviewFrame(
    preview: DraftPreview?,
    loadedSheet: Pair<Int, Bitmap>?,
    address: PreviewFrame?,
): Bitmap? {
    val data = preview ?: return null
    val target = address ?: return null
    val (index, bitmap) = loadedSheet ?: return null
    if (index != target.sheet) return null
    val sheet = data.sheets[index]
    if (sheet.columns <= 0 || sheet.rows <= 0) return null
    val width = bitmap.width / sheet.columns
    val height = bitmap.height / sheet.rows
    if (width <= 0 || height <= 0) return null
    return Bitmap.createBitmap(
        bitmap,
        target.index % sheet.columns * width,
        target.index / sheet.columns * height,
        width,
        height,
    )
}

private suspend fun fetchPreviewSheet(sheet: PreviewSheet, headers: Map<String, String>): Bitmap =
    withContext(Dispatchers.IO) {
        val connection = URL(sheet.url).openConnection() as HttpURLConnection
        val cancelHook = coroutineContext.job.invokeOnCompletion { if (it != null) connection.disconnect() }
        connection.connectTimeout = 15000
        connection.readTimeout = 15000
        headers.forEach { (name, value) -> connection.setRequestProperty(name, value) }
        try {
            val bytes = connection.inputStream.use { it.readBytes() }
            ensureActive()
            val expected = connection.contentLengthLong
            if (expected > 0 && bytes.size < expected) error("Incomplete preview image")
            val options = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.RGB_565 }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: error("Invalid preview image")
        } finally {
            cancelHook.dispose()
            connection.disconnect()
        }
    }
