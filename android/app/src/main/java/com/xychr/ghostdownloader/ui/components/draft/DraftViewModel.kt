package com.xychr.ghostdownloader.ui.components.draft
import com.xychr.ghostdownloader.model.*

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.xychr.ghostdownloader.i18n.toTaskError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import com.xychr.ghostdownloader.ui.util.isValidOutputFolder

data class DraftState(
    val urls: String = "",
    val items: List<DraftItem> = emptyList(),
    val isWorking: Boolean = false,
    val error: TaskError? = null,
    val addError: TaskError? = null,
    val globalFolder: String = "",
    val subworkerCount: Int = 0,
    val hasLoaded: Boolean = false,
) {
    val isFolderValid: Boolean get() = isValidOutputFolder(globalFolder)

    val canConfirm: Boolean get() {
        val input = urls.lineSequence().map(String::trim).filter(String::isNotEmpty).distinct().toList()
        return !isWorking && isFolderValid && (items.any { it.error == null } || (input.isNotEmpty() && input != items.map { it.url }))
    }
}

data class DraftChange(val action: String, val arguments: List<Any?>)

class DraftViewModel(
    private val send: suspend (String, List<Any?>) -> Unit,
    draftFlow: Flow<DraftProjection>,
    categoriesFlow: Flow<CategoryState>,
    val draftId: String = "main",
    private val confirmDraft: suspend (Boolean, String) -> List<String> = { _, _ -> emptyList() },
    private val matchUrls: suspend (String) -> List<String> = { emptyList() },
) : ViewModel() {
    val categories: StateFlow<CategoryState> = categoriesFlow.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), CategoryState())
    private val mutableState = MutableStateFlow(DraftState())
    val state: StateFlow<DraftState> = mutableState.asStateFlow()
    private var inputJob: Job? = null
    private var parsedUrls = ""
    private var isFolderEdited = false
    private var isClearing = false
    private var lastProjection = DraftProjection()
    var lastClipTimestamp: Long = -1L

    init { viewModelScope.launch { draftFlow.collect(::onDraft) } }

    private fun onDraft(projection: DraftProjection) {
        if (isClearing) {
            if (projection.items.isNotEmpty()) return
            isClearing = false
        }
        val wasEmpty = state.value.items.isEmpty() && state.value.urls.isBlank()
        lastProjection = projection
        if (!state.value.isWorking) {
            val currentLines = state.value.urls.lineSequence().map(String::trim).filter(String::isNotEmpty).toList()
            val parsedSet = parsedUrls.lineSequence().map(String::trim).filter(String::isNotEmpty).toSet()
            val projectionUrls = projection.items.map { it.url }
            val removed = parsedSet - projectionUrls.toSet()
            val added = projectionUrls.filter { it !in parsedSet && it !in currentLines }
            if (added.isNotEmpty() || removed.isNotEmpty()) {
                val remaining = currentLines.filterNot { it in removed }
                val hasUnparsed = remaining.any { it !in parsedSet }
                val nextUrls = (remaining + added).joinToString("\n")
                parsedUrls = projectionUrls.joinToString("\n")
                if (!hasUnparsed) inputJob?.cancel()
                mutableState.value = state.value.copy(urls = nextUrls)
            }
        }
        var next = state.value.copy(
            items = projection.items,
            addError = projection.addError,
            hasLoaded = true,
        )
        if (!isFolderEdited) {
            val engineFolder = projection.outputFolder.ifEmpty {
                projection.items.firstOrNull { it.error == null && !it.isParsing }?.outputFolder.orEmpty()
            }
            if (engineFolder.isNotEmpty()) next = next.copy(globalFolder = engineFolder)
        }
        if (projection.subworkerCount > 0 && (next.subworkerCount == 0 || wasEmpty)) {
            next = next.copy(subworkerCount = projection.subworkerCount)
        }
        mutableState.value = next
    }

    fun setUrls(urls: String) {
        if (state.value.isWorking) return
        isClearing = false
        mutableState.value = state.value.copy(urls = urls)
        inputJob?.cancel()
        inputJob = viewModelScope.launch { delay(1000); parseInput() }
    }

    fun addUrls(text: String) {
        if (state.value.isWorking) return
        val next = buildMergedUrls(state.value.urls, text)
        if (next == state.value.urls) return
        isClearing = false
        mutableState.value = state.value.copy(urls = next)
        inputJob?.cancel()
        inputJob = viewModelScope.launch { parseInput() }
    }

    fun remove(url: String) {
        if (state.value.isWorking) return
        val next = state.value.urls.lineSequence()
            .map(String::trim)
            .filter { it.isNotEmpty() && it != url }
            .joinToString("\n")
        isClearing = false
        mutableState.value = state.value.copy(urls = next)
        inputJob?.cancel()
        inputJob = viewModelScope.launch {
            send("parse", listOf(next, draftId))
            parsedUrls = next
        }
    }

    private suspend fun parseInput() {
        val urls = state.value.urls.trim()
        if (urls == parsedUrls) return
        send("parse", listOf(urls, draftId))
        parsedUrls = urls
    }

    suspend fun setName(url: String, name: String) = sendDraft(url, "setName", listOf(name))

    fun setGlobalFolder(folder: String) {
        isFolderEdited = true
        mutableState.value = state.value.copy(globalFolder = folder)
        val trimmed = folder.trim()
        if (trimmed.isNotEmpty() && state.value.isFolderValid) {
            viewModelScope.launch { send("setDraftOutputFolder", listOf(trimmed, draftId)) }
        }
    }

    fun setSubworkerCount(count: Int) {
        mutableState.value = state.value.copy(subworkerCount = count)
        if (count > 0) viewModelScope.launch { send("setDraftSubworkerCount", listOf(count, draftId)) }
    }

    suspend fun setCategory(url: String, choice: String?): Boolean = update(url, listOf(DraftChange("setCategory", listOf(choice))))

    fun setControl(url: String, id: String, value: String) {
        viewModelScope.launch { update(url, listOf(DraftChange("setControl", listOf(id, value)))) }
    }

    fun sendPack(url: String, action: String, args: List<Any?> = emptyList()) {
        viewModelScope.launch {
            try {
                if (action == "probe") send("probeDraft", listOf(url) + args + draftId)
                else sendDraft(url, action, args)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                mutableState.value = state.value.copy(error = error.toTaskError())
            }
        }
    }

    suspend fun addClipboard(text: String?) {
        val trimmed = text?.trim()?.takeIf(String::isNotEmpty) ?: return
        val isEmpty = { !state.value.isWorking && state.value.urls.isBlank() && state.value.items.isEmpty() }
        if (!isEmpty()) return
        val matched = try {
            matchUrls(trimmed)
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            emptyList()
        }
        if (matched.isNotEmpty() && isEmpty()) addUrls(matched.joinToString("\n"))
    }

    suspend fun refresh(url: String? = null) = try {
        send("refreshDraft", listOf(url.orEmpty(), draftId))
    } catch (error: CancellationException) { throw error }
    catch (error: Exception) { mutableState.value = state.value.copy(error = error.toTaskError()) }

    fun updateFiles(url: String, initial: List<TaskFile>, edited: List<TaskFile>) {
        val changes = fileChanges(initial, edited)
        if (changes.isEmpty()) return
        viewModelScope.launch { update(url, changes) }
    }

    private suspend fun sendDraft(url: String, action: String, args: List<Any?>) {
        send("setDraft", listOf(draftId, url, action) + args)
    }

    private suspend fun update(url: String, changes: List<DraftChange>): Boolean = try {
        changes.forEach { sendDraft(url, it.action, it.arguments) }
        true
    } catch (error: CancellationException) { throw error }
    catch (error: Exception) { mutableState.value = state.value.copy(error = error.toTaskError()); false }

    suspend fun confirm(autoStart: Boolean = true): Boolean {
        var isConfirmed = false
        runWorking {
            inputJob?.cancel()
            parseInput()
            val remaining = confirmDraft(autoStart, draftId)
            if (remaining.isEmpty()) {
                stop()
                isConfirmed = true
            } else {
                val text = remaining.joinToString("\n")
                parsedUrls = text
                mutableState.value = state.value.copy(urls = text)
            }
        }
        return isConfirmed
    }
    suspend fun cancel(): Boolean = runWorking { inputJob?.cancel(); send("clearDraft", listOf(draftId)); stop() }

    suspend fun move(toId: String = "main"): Boolean = runWorking {
        inputJob?.cancel()
        send("moveDraft", listOf(draftId, toId))
        stop()
    }

    private fun stop() {
        parsedUrls = ""
        isFolderEdited = false
        isClearing = lastProjection.items.isNotEmpty()
        mutableState.value = DraftState(
            isWorking = true,
            globalFolder = lastProjection.outputFolder,
            subworkerCount = lastProjection.subworkerCount,
            hasLoaded = true,
        )
    }

    private suspend fun runWorking(block: suspend () -> Unit): Boolean {
        if (state.value.isWorking) return false
        mutableState.value = state.value.copy(isWorking = true, error = null)
        return try {
            withContext(NonCancellable) { block() }
            true
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) { mutableState.value = state.value.copy(error = error.toTaskError()); false }
        finally { mutableState.value = state.value.copy(isWorking = false) }
    }
}

fun buildMergedUrls(current: String, incoming: String): String {
    val existing = current.lineSequence().map(String::trim).filter(String::isNotEmpty).toSet()
    val added = incoming.lineSequence().map(String::trim).filter(String::isNotEmpty)
        .distinct().filterNot { it in existing }.toList()
    if (added.isEmpty()) return current
    val appended = added.joinToString("\n")
    return if (current.isBlank()) appended else "${current.trimEnd('\r', '\n')}\n$appended"
}

fun fileChanges(initial: List<TaskFile>, edited: List<TaskFile>): List<DraftChange> = buildList {
    if (edited.map { it.index to it.isSelected } != initial.map { it.index to it.isSelected }) {
        add(DraftChange("setSelection", listOf(edited.filter { it.isSelected }.joinToString(",") { it.index.toString() })))
    }
    val initialByIndex = initial.associateBy { it.index }
    val packFieldEdits = linkedMapOf<String, JsonObject>()
    edited.forEach { file ->
        val before = initialByIndex[file.index] ?: return@forEach
        if (file.path != before.path) add(DraftChange("setFileName", listOf(file.index, file.path.trim())))
        if (file.packFields != before.packFields) packFieldEdits["${file.index}"] = file.packFields
    }
    if (packFieldEdits.isNotEmpty()) {
        add(DraftChange("applyFileEdits", listOf(Json.encodeToString(mapOf("packFields" to packFieldEdits)))))
    }
}
