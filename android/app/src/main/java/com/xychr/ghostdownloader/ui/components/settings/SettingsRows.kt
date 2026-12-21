package com.xychr.ghostdownloader.ui.components.settings

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemColors
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import kotlin.math.roundToInt

@Composable
internal fun ChevronIcon() {
    Icon(
        painterResource(R.drawable.ic_chevron_right),
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

fun segmentedItemShape(index: Int, count: Int): Shape = when {
    count <= 1 -> RoundedCornerShape(20.dp)
    index == 0 -> RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 4.dp, bottomEnd = 4.dp)
    index == count - 1 -> RoundedCornerShape(topStart = 4.dp, topEnd = 4.dp, bottomStart = 20.dp, bottomEnd = 20.dp)
    else -> RoundedCornerShape(4.dp)
}

@Composable
fun SettingsSectionTitle(text: String, modifier: Modifier = Modifier) {
    val anchor = settingsAnchor(text)
    Text(
        text = text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = modifier.then(anchor.modifier).padding(horizontal = 16.dp, vertical = 8.dp).semantics { heading() },
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SettingSection(
    modifier: Modifier = Modifier,
    title: String? = null,
    description: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        if (title != null) SettingsSectionTitle(title)
        if (description != null) {
            Text(
                text = description,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
            )
        }
        Column(
            modifier = Modifier.fillMaxWidth().clip(MaterialTheme.shapes.largeIncreased),
            verticalArrangement = Arrangement.spacedBy(2.dp),
            content = content,
        )
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SwitchSettingRow(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    isEnabled: Boolean = true,
) {
    val view = LocalView.current
    val anchor = settingsAnchor(title)
    ListItem(
        content = { Text(title) },
        supportingContent = subtitle?.let { { Text(it) } },
        trailingContent = { Switch(checked = checked, onCheckedChange = null, enabled = isEnabled) },
        shapes = ListItemDefaults.shapes(pressedShape = MaterialTheme.shapes.extraLarge),
        colors = ListItemDefaults.segmentedColors(
            containerColor = anchor.containerColor ?: MaterialTheme.colorScheme.surfaceContainerLow,
        ),
        modifier = modifier.then(anchor.modifier).semantics {
            role = Role.Switch
            toggleableState = ToggleableState(checked)
        },
        enabled = isEnabled,
        onClick = {
            view.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
            onCheckedChange(!checked)
        },
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ActionSettingRow(
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    isEnabled: Boolean = true,
    colors: ListItemColors = ListItemDefaults.segmentedColors(
        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
    ),
) {
    val view = LocalView.current
    val anchor = settingsAnchor(title)
    ListItem(
        content = { Text(title) },
        supportingContent = subtitle?.let { { Text(it) } },
        leadingContent = leading,
        trailingContent = trailing,
        shapes = ListItemDefaults.shapes(pressedShape = MaterialTheme.shapes.extraLarge),
        colors = anchor.containerColor?.let { ListItemDefaults.segmentedColors(containerColor = it) } ?: colors,
        modifier = modifier.then(anchor.modifier),
        enabled = isEnabled,
        onClick = {
            view.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
            onClick()
        },
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun InfoSettingRow(
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    trailing: (@Composable () -> Unit)? = null,
    footer: (@Composable () -> Unit)? = null,
    isMonospace: Boolean = false,
    isSelectable: Boolean = false,
) {
    val anchor = settingsAnchor(title)
    ListItem(
        content = { Text(title) },
        supportingContent = if (subtitle == null && footer == null) null else {
            {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    subtitle?.let {
                        val text: @Composable () -> Unit = {
                            Text(it, fontFamily = if (isMonospace) FontFamily.Monospace else null)
                        }
                        if (isSelectable) SelectionContainer(content = text) else text()
                    }
                    footer?.invoke()
                }
            }
        },
        trailingContent = trailing,
        colors = ListItemDefaults.segmentedColors(
            containerColor = anchor.containerColor ?: MaterialTheme.colorScheme.surfaceContainerLow,
        ),
        modifier = modifier.then(anchor.modifier),
    )
}

@Composable
fun SliderSettingRow(
    title: String,
    value: Int,
    range: IntRange,
    valueText: (Int) -> String,
    onCommit: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    var dragging by remember(value) { mutableFloatStateOf(value.toFloat()) }
    val span = range.last - range.first
    val anchor = settingsAnchor(title)

    Column(
        modifier.then(anchor.modifier)
            .fillMaxWidth()
            .background(anchor.containerColor ?: MaterialTheme.colorScheme.surfaceContainerLow)
            .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            Text(
                text = valueText(dragging.roundToInt()),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Slider(
            value = dragging,
            modifier = Modifier.semantics {
                contentDescription = title
                stateDescription = valueText(dragging.roundToInt())
            },
            onValueChange = { dragging = it },
            onValueChangeFinished = { onCommit(dragging.roundToInt()) },
            valueRange = range.first.toFloat()..range.last.toFloat(),
            steps = if (span <= 20) span - 1 else 0,
        )
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun RadioSettingRow(
    title: String,
    isSelected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    isEnabled: Boolean = true,
) {
    val view = LocalView.current
    val anchor = settingsAnchor(title)
    ListItem(
        content = { Text(title) },
        supportingContent = subtitle?.let { { Text(it) } },
        trailingContent = { RadioButton(selected = isSelected, onClick = null, enabled = isEnabled) },
        shapes = ListItemDefaults.shapes(pressedShape = MaterialTheme.shapes.extraLarge),
        colors = ListItemDefaults.segmentedColors(
            containerColor = anchor.containerColor ?: MaterialTheme.colorScheme.surfaceContainerLow,
        ),
        modifier = modifier.then(anchor.modifier).semantics {
            role = Role.RadioButton
            selected = isSelected
        },
        enabled = isEnabled,
        onClick = {
            view.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
            onClick()
        },
    )
}

@Composable
fun RadioRow(text: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Text(text, modifier = Modifier.padding(start = 8.dp))
    }
}


@Composable
fun NumberSettingRow(
    title: String,
    value: Int,
    range: IntRange,
    onConfirm: (Int) -> Unit,
    unit: String = "",
    valueText: (Int) -> String = { if (unit.isEmpty()) "$it" else "$it $unit" },
) {
    var editing by remember { mutableStateOf(false) }

    ActionSettingRow(title = title, subtitle = valueText(value), onClick = { editing = true })

    if (editing) {
        var text by remember { mutableStateOf(value.toString()) }
        val entered = text.toIntOrNull()
        AlertDialog(
            onDismissRequest = { editing = false },
            title = { Text(title) },
            text = {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it.filter { c -> c.isDigit() || c == '-' }.take(9) },
                    suffix = unit.takeIf(String::isNotEmpty)?.let { { Text(it) } },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        entered?.takeIf { it in range }?.let {
                            onConfirm(it)
                            editing = false
                        }
                    },
                    enabled = entered != null && entered in range,
                ) { Text(stringResource(R.string.action_ok)) }
            },
            dismissButton = {
                TextButton(onClick = { editing = false }) {
                    Text(stringResource(R.string.action_cancel))
                }
            },
        )
    }
}

@Composable
fun TextSettingRow(
    title: String,
    value: String,
    onConfirm: (String) -> Unit,
    emptyHint: String = "",
    placeholder: String = "",
    singleLine: Boolean = true,
    isSecret: Boolean = false,
    isEnabled: Boolean = true,
    supportingText: String? = null,
    isValid: (String) -> Boolean = { true },
    errorText: String? = null,
    trailing: (@Composable () -> Unit)? = null,
    dialogFooter: (@Composable (text: String, onTextChange: (String) -> Unit) -> Unit)? = null,
) {
    var editing by rememberSaveable(title) { mutableStateOf(false) }
    var text by rememberSaveable(title) { mutableStateOf("") }

    ActionSettingRow(
        title = title,
        subtitle = when {
            value.isEmpty() -> emptyHint
            isSecret -> "••••••••"
            else -> value
        },
        isEnabled = isEnabled,
        onClick = {
            text = value
            editing = true
        },
        trailing = trailing,
    )

    if (editing) {
        var isVisible by remember { mutableStateOf(false) }
        val valid = isValid(text)
        val field: @Composable () -> Unit = {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                placeholder = placeholder.takeIf(String::isNotEmpty)?.let { { Text(it) } },
                singleLine = singleLine,
                minLines = if (singleLine) 1 else 4,
                isError = !valid,
                supportingText = (if (!valid) errorText ?: supportingText else supportingText)?.let {
                    { Text(it) }
                },
                visualTransformation = if (isSecret && !isVisible) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = if (isSecret) KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false) else KeyboardOptions.Default,
                trailingIcon = if (isSecret) {
                    {
                        TextButton(onClick = { isVisible = !isVisible }) {
                            Text(stringResource(if (isVisible) R.string.proxy_hide_password else R.string.proxy_show_password))
                        }
                    }
                } else null,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        AlertDialog(
            onDismissRequest = { editing = false },
            title = { Text(title) },
            text = {
                if (dialogFooter == null) {
                    field()
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        field()
                        dialogFooter(text) { text = it }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = valid,
                    onClick = {
                        onConfirm(text.trim())
                        editing = false
                    },
                ) { Text(stringResource(R.string.action_ok)) }
            },
            dismissButton = {
                TextButton(onClick = { editing = false }) {
                    Text(stringResource(R.string.action_cancel))
                }
            },
        )
    }
}

@Composable
fun <T : Any> OptionsSettingRow(
    title: String,
    value: T,
    options: List<Pair<T, String>>,
    onSelect: (T) -> Unit,
    leading: (@Composable () -> Unit)? = null,
    isEnabled: Boolean = true,
    onOpen: (suspend () -> Unit)? = null,
    description: String? = null,
) {
    var picking by remember { mutableStateOf(false) }

    ActionSettingRow(
        title = title,
        subtitle = options.firstOrNull { it.first == value }?.second ?: value.toString(),
        leading = leading,
        onClick = { if (isEnabled) picking = true },
    )

    if (picking) {
        LaunchedEffect(Unit) { onOpen?.invoke() }
        AlertDialog(
            onDismissRequest = { picking = false },
            title = { Text(title) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()).selectableGroup()) {
                    if (description != null) {
                        Text(
                            text = description,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(bottom = 12.dp),
                        )
                    }
                    options.forEach { (option, label) ->
                        RadioRow(label, option == value) {
                            onSelect(option)
                            picking = false
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { picking = false }) {
                    Text(stringResource(R.string.action_cancel))
                }
            },
        )
    }
}
