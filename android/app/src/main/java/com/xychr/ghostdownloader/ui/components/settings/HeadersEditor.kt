package com.xychr.ghostdownloader.ui.components.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenu
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.ui.components.notice.LocalSnackbar
import com.xychr.ghostdownloader.ui.pages.settings.HeadersPreset
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal data class HeaderLine(val id: Int, val name: String, val value: String)

private val HeaderLineListSaver = listSaver<List<HeaderLine>, String>(
    save = { it.flatMap { row -> listOf(row.id.toString(), row.name, row.value) } },
    restore = { it.chunked(3).map { row -> HeaderLine(row[0].toInt(), row[1], row[2]) } },
)

private val HEADER_SUGGESTIONS = listOf(
    "Accept", "Accept-Encoding", "Accept-Language", "Authorization", "Cache-Control",
    "Cookie", "Origin", "Referer", "User-Agent", "Range",
)

@Stable
class HeadersEditorState internal constructor(
    private val initial: Map<String, String>,
    private val linesState: MutableState<List<HeaderLine>>,
    private val nextIdState: MutableIntState,
    private val textModeState: MutableState<Boolean>,
    private val rawState: MutableState<String>,
    private val fieldsSourceState: MutableState<String>,
    internal val focusIdState: MutableIntState,
    internal val textFocus: FocusRequester,
    private val snackbar: SnackbarHostState,
    private val scope: CoroutineScope,
    private val undoLabel: String,
) {
    private val initialEntries = initial.map { HeaderEntry(it.key, it.value) }
    private val initialText = toHeaderText(initialEntries)

    internal var lines: List<HeaderLine>
        get() = linesState.value
        set(value) { linesState.value = value }

    internal var isTextMode: Boolean
        get() = textModeState.value
        set(value) { textModeState.value = value }

    internal var raw: String
        get() = rawState.value
        set(value) { rawState.value = value }

    internal var fieldsSource: String
        get() = fieldsSourceState.value
        set(value) { fieldsSourceState.value = value }

    internal val parsed: HeaderParse by derivedStateOf { parseHeaderText(raw) }

    internal val entries: List<HeaderEntry>
        get() = if (isTextMode) parsed.entries else lines.map { HeaderEntry(it.name, it.value) }

    val isValid: Boolean
        get() = if (isTextMode) parsed.isValid else matchHeaderEntries(entries)

    val isChanged: Boolean
        get() = if (isTextMode) raw != initialText else entries != initialEntries

    fun toHeaders(): Map<String, String> =
        entries.associate { it.name.trim() to it.value.trim() }

    internal fun nextLineId(): Int = nextIdState.intValue++

    fun setHeaders(
        headers: Map<String, String>,
        message: String,
        canUndo: () -> Boolean = { true },
    ) {
        snackbar.currentSnackbarData?.dismiss()
        val previousLines = lines
        val previousRaw = raw
        lines = headers.map { HeaderLine(nextLineId(), it.key, it.value) }
        raw = toHeaderText(headers.map { HeaderEntry(it.key, it.value) })
        val updatedLines = lines
        val updatedRaw = raw
        scope.launch {
            if (snackbar.showSnackbar(message, undoLabel) == SnackbarResult.ActionPerformed &&
                canUndo() && lines == updatedLines && raw == updatedRaw
            ) {
                lines = previousLines
                raw = previousRaw
            }
        }
    }

    internal fun mergeImported(imported: List<HeaderEntry>) {
        val merged = buildMergedHeaders(entries, imported)
        lines = merged.map { HeaderLine(nextLineId(), it.name, it.value) }
        raw = toHeaderText(merged)
    }

    fun focusFirstInvalid() {
        if (isTextMode) {
            textFocus.requestFocus()
        } else {
            focusIdState.intValue = lines.firstOrNull { line ->
                !matchHeaderName(line.name) || !matchHeaderValue(line.value) ||
                    lines.count { it.name.trim().equals(line.name.trim(), true) } > 1
            }?.id ?: -1
        }
    }
}

@Composable
fun rememberHeadersEditorState(initial: Map<String, String>): HeadersEditorState {
    val initialText = remember(initial) { toHeaderText(initial.map { HeaderEntry(it.key, it.value) }) }
    val nextId = rememberSaveable(initial) { mutableIntStateOf(initial.size) }
    val lines = rememberSaveable(initial, stateSaver = HeaderLineListSaver) {
        mutableStateOf(initial.entries.mapIndexed { id, entry -> HeaderLine(id, entry.key, entry.value) })
    }
    val isTextMode = rememberSaveable(initial) { mutableStateOf(false) }
    val raw = rememberSaveable(initial) { mutableStateOf(initialText) }
    val fieldsSource = rememberSaveable(initial) { mutableStateOf(initialText) }
    val focusId = remember { mutableIntStateOf(-1) }
    val textFocus = remember { FocusRequester() }
    val snackbar = LocalSnackbar.current
    val scope = rememberCoroutineScope()
    val undoLabel = stringResource(R.string.settings_undo)
    return remember(initial, snackbar, scope, undoLabel) {
        HeadersEditorState(initial, lines, nextId, isTextMode, raw, fieldsSource, focusId, textFocus, snackbar, scope, undoLabel)
    }
}

@Composable
fun HeadersEditor(
    state: HeadersEditorState,
    isEnabled: Boolean,
    shouldValidate: Boolean,
    onRequestValidation: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var isImporting by rememberSaveable { mutableStateOf(false) }
    val snackbar = LocalSnackbar.current
    val scope = rememberCoroutineScope()
    val isEnabledRef by rememberUpdatedState(isEnabled)
    val switchError = stringResource(R.string.headers_switch_invalid)
    val undoLabel = stringResource(R.string.settings_undo)
    val removedText = stringResource(R.string.headers_removed)
    val importedText = stringResource(R.string.headers_import_applied)

    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
            listOf(R.string.headers_mode_fields, R.string.headers_mode_text).forEachIndexed { index, label ->
                SegmentedButton(
                    selected = state.isTextMode == (index == 1),
                    enabled = isEnabled,
                    shape = SegmentedButtonDefaults.itemShape(index, 2),
                    label = { Text(stringResource(label), maxLines = 1) },
                    onClick = {
                        if (state.isTextMode == (index == 1)) return@SegmentedButton
                        snackbar.currentSnackbarData?.dismiss()
                        if (!state.isValid) {
                            onRequestValidation()
                            scope.launch { snackbar.showSnackbar(switchError) }
                        } else {
                            if (index == 1) {
                                state.raw = if (parseHeaderText(state.fieldsSource).entries == state.entries) {
                                    state.fieldsSource
                                } else {
                                    toHeaderText(state.entries)
                                }
                            } else {
                                state.fieldsSource = state.raw
                                state.lines = state.entries.map { HeaderLine(state.nextLineId(), it.name, it.value) }
                            }
                            state.isTextMode = index == 1
                        }
                    },
                )
            }
        }
        TextButton(
            enabled = isEnabled,
            onClick = {
                if (state.isValid) isImporting = true
                else {
                    onRequestValidation()
                    scope.launch { snackbar.showSnackbar(switchError) }
                }
            },
            modifier = Modifier.padding(horizontal = 8.dp),
        ) { Text(stringResource(R.string.headers_import)) }

        if (state.isTextMode) {
            val parsed = state.parsed
            OutlinedTextField(
                value = state.raw,
                onValueChange = { state.raw = it; snackbar.currentSnackbarData?.dismiss() },
                enabled = isEnabled,
                label = { Text(stringResource(R.string.headers_text_label)) },
                minLines = 8,
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                ),
                isError = shouldValidate && !parsed.isValid,
                supportingText = {
                    Text(
                        if (shouldValidate && !parsed.isValid) {
                            stringResource(R.string.headers_invalid_lines, parsed.invalidLines.joinToString(", "))
                        } else {
                            stringResource(R.string.headers_text_hint)
                        },
                    )
                },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).focusRequester(state.textFocus),
            )
        } else {
            val lines = state.lines
            lines.forEach { line ->
                key(line.id) {
                    val duplicate = lines.count { it.name.trim().equals(line.name.trim(), true) } > 1
                    HeaderFields(
                        name = line.name,
                        value = line.value,
                        shouldValidate = shouldValidate,
                        isDuplicate = duplicate,
                        shouldFocus = state.focusIdState.intValue == line.id,
                        isEnabled = isEnabled,
                        onName = { value ->
                            snackbar.currentSnackbarData?.dismiss()
                            state.lines = state.lines.map { if (it.id == line.id) it.copy(name = value) else it }
                        },
                        onValue = { value ->
                            snackbar.currentSnackbarData?.dismiss()
                            state.lines = state.lines.map { if (it.id == line.id) it.copy(value = value) else it }
                        },
                        onFocused = { state.focusIdState.intValue = -1 },
                        onRemove = {
                            snackbar.currentSnackbarData?.dismiss()
                            val position = state.lines.indexOf(line)
                            state.lines = state.lines.filterNot { it.id == line.id }
                            scope.launch {
                                if (snackbar.showSnackbar(removedText, undoLabel) == SnackbarResult.ActionPerformed &&
                                    isEnabledRef && state.lines.none { it.id == line.id }
                                ) {
                                    state.lines = state.lines.toMutableList().apply {
                                        add(position.coerceAtMost(size), line)
                                    }
                                }
                            }
                        },
                    )
                }
            }
            TextButton(
                enabled = isEnabled,
                onClick = {
                    snackbar.currentSnackbarData?.dismiss()
                    val id = state.nextLineId()
                    state.lines = state.lines + HeaderLine(id, "", "")
                    state.focusIdState.intValue = id
                },
                modifier = Modifier.padding(horizontal = 8.dp),
            ) { Text(stringResource(R.string.identity_header_add)) }
        }
    }

    if (isImporting) {
        HeaderImportDialog(
            onBack = { isImporting = false },
            onApply = { imported ->
                snackbar.currentSnackbarData?.dismiss()
                state.mergeImported(imported)
                isImporting = false
                scope.launch { snackbar.showSnackbar(importedText) }
            },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HeaderFields(
    name: String,
    value: String,
    shouldValidate: Boolean,
    isDuplicate: Boolean,
    shouldFocus: Boolean,
    isEnabled: Boolean,
    onName: (String) -> Unit,
    onValue: (String) -> Unit,
    onFocused: () -> Unit,
    onRemove: () -> Unit,
) {
    val focus = remember { FocusRequester() }
    var isSuggesting by remember { mutableStateOf(false) }
    val suggestions = HEADER_SUGGESTIONS.filter { it.contains(name, true) && !it.equals(name, true) }
    LaunchedEffect(shouldFocus) { if (shouldFocus) { focus.requestFocus(); onFocused() } }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            ExposedDropdownMenuBox(isSuggesting && suggestions.isNotEmpty(), { isSuggesting = it }) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { onName(it); isSuggesting = true },
                    enabled = isEnabled,
                    label = { Text(stringResource(R.string.identity_header_name)) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.None,
                        autoCorrectEnabled = false,
                    ),
                    isError = shouldValidate && (!matchHeaderName(name) || isDuplicate),
                    supportingText = {
                        if (shouldValidate && !matchHeaderName(name)) {
                            Text(stringResource(R.string.headers_name_invalid))
                        } else if (shouldValidate && isDuplicate) {
                            Text(stringResource(R.string.headers_duplicate))
                        }
                    },
                    modifier = Modifier.fillMaxWidth().focusRequester(focus)
                        .menuAnchor(ExposedDropdownMenuAnchorType.PrimaryEditable),
                )
                ExposedDropdownMenu(isSuggesting && suggestions.isNotEmpty() && isEnabled, { isSuggesting = false }) {
                    suggestions.forEach { suggestion ->
                        DropdownMenuItem(
                            text = { Text(suggestion) },
                            onClick = { onName(suggestion); isSuggesting = false },
                        )
                    }
                }
            }
            OutlinedTextField(
                value = value,
                onValueChange = onValue,
                enabled = isEnabled,
                label = { Text(stringResource(R.string.identity_header_value)) },
                isError = shouldValidate && !matchHeaderValue(value),
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    autoCorrectEnabled = false,
                ),
                supportingText = {
                    if (shouldValidate && !matchHeaderValue(value)) {
                        Text(stringResource(R.string.headers_value_invalid))
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        IconButton(onClick = onRemove, enabled = isEnabled) {
            Icon(painterResource(R.drawable.ic_close), stringResource(R.string.settings_delete) + " " + name)
        }
    }
}

@Composable
fun HeaderImportDialog(onApply: (List<HeaderEntry>) -> Unit, onBack: () -> Unit) {
    Dialog(
        onDismissRequest = onBack,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        var source by rememberSaveable { mutableStateOf("") }
        var isEmptyError by rememberSaveable { mutableStateOf(false) }
        var isParsing by remember { mutableStateOf(false) }
        val scope = rememberCoroutineScope()
        SettingsEditor(
            title = stringResource(R.string.headers_import),
            state = SettingsEditState(isSaving = isParsing),
            isChanged = source.isNotBlank(),
            canSave = source.isNotBlank(),
            onSave = {
                isParsing = true
                scope.launch {
                    val entries = try {
                        bridge.query<List<HeaderEntry>>("parseHeaders", source)
                            .filter { matchHeaderName(it.name) && matchHeaderValue(it.value) }
                    } catch (error: CancellationException) {
                        throw error
                    } catch (_: Exception) {
                        emptyList()
                    } finally {
                        isParsing = false
                    }
                    if (entries.isEmpty()) isEmptyError = true else onApply(entries)
                }
            },
            onBack = onBack,
            modifier = Modifier.fillMaxSize(),
            saveLabel = stringResource(R.string.headers_import_apply),
        ) {
            OutlinedTextField(
                value = source,
                onValueChange = { source = it; isEmptyError = false },
                label = { Text(stringResource(R.string.headers_import_source)) },
                minLines = 6,
                enabled = !isParsing,
                isError = isEmptyError,
                supportingText = if (isEmptyError) {
                    { Text(stringResource(R.string.headers_import_empty)) }
                } else null,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            )
        }
    }
}

@Composable
fun HeadersEditDialog(
    initial: Map<String, String>,
    presets: List<HeadersPreset>,
    onApply: (Map<String, String>) -> Unit,
    onBack: () -> Unit,
) {
    Dialog(
        onDismissRequest = onBack,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val snackbar = remember { SnackbarHostState() }
        var shouldValidate by rememberSaveable { mutableStateOf(false) }
        var isMenuOpen by remember { mutableStateOf(false) }
        var isPickingPreset by remember { mutableStateOf(false) }
        var defaults by remember { mutableStateOf<Map<String, String>?>(null) }
        LaunchedEffect(Unit) {
            defaults = runCatching { bridge.query<Map<String, String>>("defaultHeaders") }.getOrNull()
        }
        val restoredText = stringResource(R.string.headers_restored)
        val presetAppliedText = stringResource(R.string.headers_preset_applied)

        CompositionLocalProvider(LocalSnackbar provides snackbar) {
            val editorState = rememberHeadersEditorState(initial)
            SettingsEditor(
                title = stringResource(R.string.headers_title),
                state = SettingsEditState(),
                isChanged = editorState.isChanged,
                canSave = editorState.isValid,
                saveLabel = stringResource(R.string.task_apply),
                onInvalid = {
                    shouldValidate = true
                    editorState.focusFirstInvalid()
                },
                onSave = {
                    snackbar.currentSnackbarData?.dismiss()
                    onApply(editorState.toHeaders())
                },
                onBack = onBack,
                modifier = Modifier.fillMaxSize(),
                snackbarHost = { SnackbarHost(snackbar) },
                actions = {
                    Box {
                        IconButton(onClick = { isMenuOpen = true }) {
                            Icon(painterResource(R.drawable.ic_more_vert), stringResource(R.string.action_more))
                        }
                        DropdownMenu(isMenuOpen, { isMenuOpen = false }) {
                            if (presets.isNotEmpty()) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.headers_apply_preset)) },
                                    onClick = {
                                        isMenuOpen = false
                                        isPickingPreset = true
                                    },
                                )
                            }
                            defaults?.let { defaultHeaders ->
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.headers_restore)) },
                                    onClick = {
                                        isMenuOpen = false
                                        editorState.setHeaders(defaultHeaders, restoredText)
                                    },
                                )
                            }
                        }
                    }
                },
            ) {
                HeadersEditor(
                    state = editorState,
                    isEnabled = true,
                    shouldValidate = shouldValidate,
                    onRequestValidation = { shouldValidate = true },
                )
            }

            if (isPickingPreset) {
                AlertDialog(
                    onDismissRequest = { isPickingPreset = false },
                    title = { Text(stringResource(R.string.headers_apply_preset)) },
                    text = {
                        Column(Modifier.verticalScroll(rememberScrollState())) {
                            presets.forEach { preset ->
                                ListItem(
                                    content = { Text(engineText(preset.name, context = "Presets")) },
                                    supportingContent = {
                                        Text(stringResource(R.string.identity_headers_count, preset.headers.size))
                                    },
                                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                                    modifier = Modifier.clickable {
                                        isPickingPreset = false
                                        editorState.setHeaders(preset.headers, presetAppliedText)
                                    },
                                )
                            }
                        }
                    },
                    confirmButton = {
                        TextButton(onClick = { isPickingPreset = false }) {
                            Text(stringResource(R.string.action_cancel))
                        }
                    },
                )
            }
        }
    }
}
