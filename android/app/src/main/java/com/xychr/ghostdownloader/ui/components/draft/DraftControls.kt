package com.xychr.ghostdownloader.ui.components.draft

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.model.DraftControl
import com.xychr.ghostdownloader.model.DraftOption
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private const val SEARCH_THRESHOLD = 8

@Composable
fun DraftControls(
    controls: List<DraftControl>,
    isEnabled: Boolean,
    onSelect: (id: String, value: String) -> Unit,
    modifier: Modifier = Modifier,
    leading: (@Composable RowScope.() -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    Row(
        modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        leading?.invoke(this)
        controls.forEach { control -> DraftControlChip(control, isEnabled, onSelect) }
        trailing?.invoke(this)
    }
}

@Composable
private fun DraftControlChip(
    control: DraftControl,
    isEnabled: Boolean,
    onSelect: (id: String, value: String) -> Unit,
) {
    if (control.isToggle) {
        val isOn = control.value.isNotEmpty()
        FilterChip(
            selected = isOn,
            enabled = isEnabled && (!isOn || control.isOptional),
            onClick = { onSelect(control.id, if (isOn) "" else "1") },
            leadingIcon = if (isOn) {
                { Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp)) }
            } else null,
            label = { Text(engineText(control.title), maxLines = 1, overflow = TextOverflow.Ellipsis) },
            modifier = Modifier.widthIn(max = 200.dp),
        )
        return
    }

    var isOpen by rememberSaveable(control.id) { mutableStateOf(false) }
    val isSelected = if (control.isMultiple) control.values.isNotEmpty() else control.value.isNotEmpty()
    Box {
        FilterChip(
            selected = isSelected,
            enabled = isEnabled,
            onClick = { isOpen = true },
            label = { Text(controlLabel(control), maxLines = 1, overflow = TextOverflow.Ellipsis) },
            trailingIcon = {
                Icon(painterResource(R.drawable.ic_arrow_drop_down), null, Modifier.size(18.dp))
            },
            modifier = Modifier.widthIn(max = 200.dp),
        )
        if (!control.isMultiple) DropdownMenu(isOpen, { isOpen = false }) {
            if (control.isOptional) DraftControlEntry(
                label = stringResource(R.string.draft_control_off),
                isSelected = control.value.isEmpty(),
            ) { isOpen = false; onSelect(control.id, "") }
            control.options.forEach { option ->
                DraftControlEntry(engineText(option), option.key == control.value) {
                    isOpen = false
                    onSelect(control.id, option.key)
                }
            }
        }
    }
    if (control.isMultiple && isOpen) DraftChoicesSheet(
        title = engineText(control.title),
        options = control.options,
        initialSelected = control.values,
        isOptional = control.isOptional,
        onDismiss = { isOpen = false },
        onApply = { chosen ->
            isOpen = false
            onSelect(control.id, Json.encodeToString(chosen))
        },
    )
}

@Composable
private fun DraftControlEntry(label: String, isSelected: Boolean, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        trailingIcon = if (isSelected) {
            { Icon(painterResource(R.drawable.ic_check), null, Modifier.size(18.dp)) }
        } else null,
        onClick = onClick,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DraftChoicesSheet(
    title: String,
    options: List<DraftOption>,
    initialSelected: List<String>,
    isOptional: Boolean,
    onDismiss: () -> Unit,
    onApply: (List<String>) -> Unit,
) {
    var selected by rememberSaveable(title) { mutableStateOf(initialSelected.toSet()) }
    var query by rememberSaveable(title) { mutableStateOf("") }
    val context = LocalContext.current
    val resolved = remember(options, context) { options.map { it to context.engineText(it) } }
    val trimmed = query.trim()
    val shown = remember(resolved, trimmed) {
        if (trimmed.isEmpty()) resolved
        else resolved.filter { (_, label) -> label.contains(trimmed, ignoreCase = true) }
    }
    val shownKeys = remember(shown) { shown.map { (option, _) -> option.key }.toSet() }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
        ),
    ) {
        Column(
            Modifier.fillMaxWidth().imePadding().padding(bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (title.isNotEmpty()) Text(
                    title,
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.size(8.dp))
                Text(
                    stringResource(R.string.draft_files_selected, selected.size, options.size),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (options.size > SEARCH_THRESHOLD) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text(stringResource(R.string.action_search)) },
                    leadingIcon = { Icon(painterResource(R.drawable.ic_search), null) },
                    trailingIcon = if (query.isEmpty()) null else {
                        {
                            IconButton(onClick = { query = "" }) {
                                Icon(
                                    painterResource(R.drawable.ic_close),
                                    stringResource(R.string.file_select_clear_search),
                                )
                            }
                        }
                    },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                )
            }
            if (options.size > 1) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(
                        onClick = { selected = selected + shownKeys },
                        enabled = shownKeys.isNotEmpty(),
                    ) { Text(stringResource(R.string.file_select_all)) }
                    TextButton(
                        onClick = { selected = selected - shownKeys },
                        enabled = shownKeys.any { it in selected },
                    ) { Text(stringResource(R.string.file_select_none)) }
                }
            }
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = 360.dp)) {
                items(shown, key = { (option, _) -> option.key }) { (option, label) ->
                    val isChecked = option.key in selected
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .toggleable(isChecked, role = Role.Checkbox) { checked ->
                                selected = if (checked) selected + option.key else selected - option.key
                            }
                            .padding(horizontal = 24.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked = isChecked, onCheckedChange = null)
                        Text(label, Modifier.padding(start = 12.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            Button(
                onClick = { onApply(options.map(DraftOption::key).filter { it in selected }) },
                enabled = isOptional || selected.isNotEmpty(),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            ) { Text(stringResource(R.string.draft_apply)) }
        }
    }
}

@Composable
private fun controlLabel(control: DraftControl): String {
    val keys = if (control.isMultiple) control.values else listOfNotNull(control.value.takeIf(String::isNotEmpty))
    val title = engineText(control.title)
    val first = keys.firstOrNull()?.let { key ->
        control.options.firstOrNull { it.key == key }?.let { engineText(it) } ?: key
    } ?: return if (control.isMultiple) title else listOf(title, stringResource(R.string.draft_control_off))
        .filter(String::isNotEmpty).joinToString(" ")
    val valueText = if (keys.size > 1) stringResource(R.string.draft_control_more, first, keys.size - 1) else first
    return listOf(title, valueText).filter(String::isNotEmpty).joinToString(" ")
}
