package com.xychr.ghostdownloader.ui.pages

import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.model.CategoryState
import com.xychr.ghostdownloader.ui.components.draft.DiscardDialog
import com.xychr.ghostdownloader.ui.components.draft.DraftList
import com.xychr.ghostdownloader.ui.components.draft.DraftState
import com.xychr.ghostdownloader.ui.components.draft.DraftViewModel
import com.xychr.ghostdownloader.ui.components.notice.LocalSnackbar
import com.xychr.ghostdownloader.ui.navigation.DRAFT_CONTAINER
import com.xychr.ghostdownloader.ui.navigation.sharedContainer
import com.xychr.ghostdownloader.ui.platform.stageContentUri
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DraftPage(
    state: DraftState,
    draft: DraftViewModel,
    onConfirm: (autoStart: Boolean) -> Unit,
    onDiscard: () -> Unit,
    onBack: () -> Unit,
    onOpenEdit: (String) -> Unit,
    categories: CategoryState,
    modifier: Modifier = Modifier,
) {
    var isDiscarding by rememberSaveable { mutableStateOf(false) }
    val context = LocalContext.current
    val snackbar = LocalSnackbar.current
    val clipboardEmpty = stringResource(R.string.draft_clipboard_empty)
    val importFailed = stringResource(R.string.draft_import_failed)
    val scope = rememberCoroutineScope()
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            val urls = uris.mapNotNull { stageContentUri(it, context.cacheDir, context.contentResolver) }
            if (urls.isEmpty()) snackbar.showSnackbar(importFailed) else draft.addUrls(urls.joinToString("\n"))
        }
    }
    val paste: () -> Unit = {
        val text = context.clipboardText()
        if (text == null) scope.launch { snackbar.showSnackbar(clipboardEmpty) } else draft.addUrls(text)
    }

    val isWindowFocused = LocalWindowInfo.current.isWindowFocused
    LaunchedEffect(isWindowFocused) {
        if (!isWindowFocused) return@LaunchedEffect
        val description = context.getSystemService(ClipboardManager::class.java)?.primaryClipDescription ?: return@LaunchedEffect
        if (!description.hasMimeType("text/*") || description.timestamp == draft.lastClipTimestamp) return@LaunchedEffect
        draft.lastClipTimestamp = description.timestamp
        if (!state.isWorking && state.urls.isBlank() && state.items.isEmpty()) {
            draft.addClipboard(context.clipboardText())
        }
    }

    BackHandler(enabled = state.isWorking) { }

    Scaffold(
        modifier = modifier.sharedContainer(DRAFT_CONTAINER),
        contentWindowInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout),
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.draft_title), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = onBack, enabled = !state.isWorking) {
                        Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.action_back))
                    }
                },
                actions = {
                    IconButton(onClick = paste, enabled = !state.isWorking) {
                        Icon(painterResource(R.drawable.ic_paste), stringResource(R.string.draft_paste))
                    }
                    IconButton(onClick = { filePicker.launch(arrayOf("*/*")) }, enabled = !state.isWorking) {
                        Icon(painterResource(R.drawable.ic_folder_open), stringResource(R.string.draft_import_files))
                    }
                    if (state.urls.isNotBlank() || state.items.isNotEmpty()) {
                        IconButton(onClick = { isDiscarding = true }, enabled = !state.isWorking) {
                            Icon(painterResource(R.drawable.ic_delete), stringResource(R.string.draft_discard))
                        }
                    }
                    IconButton(onClick = { onConfirm(false) }, enabled = state.canConfirm) {
                        Icon(painterResource(R.drawable.ic_schedule), stringResource(R.string.draft_later))
                    }
                    FilledIconButton(
                        onClick = { onConfirm(true) },
                        enabled = state.canConfirm,
                        modifier = Modifier.padding(end = 4.dp),
                    ) {
                        Icon(painterResource(R.drawable.ic_download), stringResource(R.string.draft_start))
                    }
                },
            )
        },
    ) { padding ->
        val layoutDirection = LocalLayoutDirection.current
        DraftList(
            state = state,
            draft = draft,
            categories = categories,
            onOpenEdit = onOpenEdit,
            onRetryAdd = { onConfirm(true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()).consumeWindowInsets(padding).imePadding(),
            contentPadding = PaddingValues(
                start = padding.calculateStartPadding(layoutDirection) + 16.dp,
                top = 16.dp,
                end = padding.calculateEndPadding(layoutDirection) + 16.dp,
                bottom = padding.calculateBottomPadding() + 16.dp,
            ),
            header = {
                item {
                    OutlinedTextField(
                        value = state.urls, onValueChange = draft::setUrls, enabled = !state.isWorking,
                        minLines = 3, maxLines = 8,
                        label = { Text(stringResource(R.string.draft_url_hint)) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            footer = if (state.urls.isBlank() && state.items.isEmpty() && !state.isWorking) {
                {
                    item {
                        Column(
                            Modifier.fillMaxWidth().padding(vertical = 32.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(
                                painterResource(R.drawable.ic_cat_link),
                                contentDescription = null,
                                modifier = Modifier.size(32.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f),
                            )
                            Text(
                                stringResource(R.string.draft_empty_hint),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            } else null,
        )
    }

    if (isDiscarding) DiscardDialog(onDismiss = { isDiscarding = false }, onDiscard = { isDiscarding = false; onDiscard() })
}

private fun Context.clipboardText(): String? {
    val clip = getSystemService(ClipboardManager::class.java)?.primaryClip ?: return null
    if (clip.itemCount == 0) return null
    return clip.getItemAt(0).text?.toString()?.trim()?.takeIf(String::isNotEmpty)
}
