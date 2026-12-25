package com.xychr.ghostdownloader.packs

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.model.DraftItem
import com.xychr.ghostdownloader.model.TaskDetail
import com.xychr.ghostdownloader.model.TaskFile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

typealias PackSettingsContent = @Composable (
    config: JsonObject,
    keys: PackKeys,
    set: (String, Any) -> Unit,
    send: suspend (String, List<Any?>) -> JsonElement,
) -> Unit

typealias PackDetailSection = @Composable (
    detail: TaskDetail,
    isLive: Boolean,
    onCopy: (String) -> Unit,
) -> Unit

typealias PackDraftCardExtra = @Composable (
    item: DraftItem,
    draftId: String,
    isEnabled: Boolean,
    onOpenOptions: () -> Unit,
    onAction: (String, List<Any?>) -> Unit,
) -> Unit

typealias PackFileMeta = @Composable (file: TaskFile) -> Unit

typealias PackFileAction = @Composable (
    file: TaskFile,
    isEnabled: Boolean,
    onUpdate: (JsonObject) -> Unit,
) -> Unit

@Immutable
class PackDetailTab(
    @StringRes val title: Int,
    val content: @Composable (
        taskId: String,
        isLive: Boolean,
        onCopy: (String) -> Unit,
        contentPadding: PaddingValues,
    ) -> Unit,
)

interface PackUi {
    val packId: String

    val settingsTitle: Int get() = 0

    @get:DrawableRes
    val settingsIcon: Int? get() = null

    val searchItems: List<Pair<Int, Int?>> get() = emptyList()

    val settingsContent: PackSettingsContent?
        get() = null

    val taskExtra: (@Composable (packFields: JsonObject) -> Unit)?
        get() = null

    val detailExtra: PackDetailSection?
        get() = null

    val detailTabs: List<PackDetailTab>
        get() = emptyList()

    val draftCardChips: PackDraftCardExtra?
        get() = null

    val draftCardExtra: PackDraftCardExtra?
        get() = null

    val fileMeta: PackFileMeta?
        get() = null

    val fileAction: PackFileAction?
        get() = null

    val editExtra: (@Composable (packFields: JsonObject, isEnabled: Boolean, onChange: (JsonObject) -> Unit) -> Unit)?
        get() = null
}

@Composable
inline fun <reified T> rememberTaskPackState(
    taskId: String,
    name: String,
    isLive: Boolean,
    initial: T,
): T {
    val lifecycleOwner = LocalLifecycleOwner.current
    var state by remember(taskId, name) { mutableStateOf(initial) }
    LaunchedEffect(taskId, name, isLive, lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                try {
                    state = bridge.query<T>("taskPackState", taskId, name)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                }
                if (!isLive) break
                delay(1_000L)
            }
        }
    }
    return state
}
