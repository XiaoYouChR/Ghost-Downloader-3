package com.xychr.ghostdownloader

import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.service.startKeepAlive
import com.xychr.ghostdownloader.ui.components.draft.DraftList
import com.xychr.ghostdownloader.ui.components.draft.DraftViewModel
import com.xychr.ghostdownloader.ui.navigation.DESTINATION_DRAFT
import com.xychr.ghostdownloader.ui.navigation.EXTRA_DESTINATION
import com.xychr.ghostdownloader.ui.navigation.toDraftEdit
import com.xychr.ghostdownloader.ui.platform.ThemeMode
import com.xychr.ghostdownloader.ui.platform.buildLocalizedContext
import com.xychr.ghostdownloader.ui.platform.loadThemeMode
import com.xychr.ghostdownloader.ui.platform.parseIntent
import com.xychr.ghostdownloader.ui.theme.AppTheme
import kotlinx.coroutines.launch

class DraftActivity : ComponentActivity() {
    private val draft by viewModels<DraftViewModel> {
        viewModelFactory { initializer {
            DraftViewModel(
                send = { name, args -> bridge.invoke(name, *args.toTypedArray()) },
                draftFlow = bridge.observe("draftOverlay"),
                categoriesFlow = bridge.observe("categoryState"),
                draftId = "overlay",
                confirmDraft = { autoStart, id -> bridge.query("confirmDraft", autoStart, id) },
            )
        } }
    }
    private var isSheetVisible by mutableStateOf(false)
    private var isClosed = false

    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(buildLocalizedContext(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) {
            onIntent(intent)
        } else if (draft.state.value.items.isEmpty()) {
            finishAndRemoveTask()
            return
        } else {
            isSheetVisible = true
        }
        enableEdgeToEdge()
        setContent {
            val themeMode = remember { loadThemeMode(this) }
            val isDarkTheme = when (themeMode) {
                ThemeMode.SYSTEM -> isSystemInDarkTheme()
                ThemeMode.LIGHT -> false
                ThemeMode.DARK -> true
            }
            DisposableEffect(isDarkTheme) {
                val barStyle = if (isDarkTheme) {
                    SystemBarStyle.dark(AndroidColor.TRANSPARENT)
                } else {
                    SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                }
                enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
                onDispose {}
            }
            AppTheme(darkTheme = isDarkTheme) {
                if (isSheetVisible) {
                    DraftSheet(
                        draft = draft,
                        onConfirm = { autoStart ->
                            lifecycleScope.launch {
                                if (draft.confirm(autoStart)) {
                                    if (autoStart) startKeepAlive(this@DraftActivity)
                                    isClosed = true
                                    finishAndRemoveTask()
                                }
                            }
                        },
                        onDismiss = {
                            lifecycleScope.launch {
                                if (draft.cancel()) {
                                    isClosed = true
                                    finishAndRemoveTask()
                                }
                            }
                        },
                        onOpenDraft = { openInApp(DESTINATION_DRAFT) },
                        onOpenEdit = { openInApp(toDraftEdit(it)) },
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        onIntent(intent)
    }

    override fun onDestroy() {
        if (isSheetVisible && !isChangingConfigurations && !isClosed) {
            (application as App).scope.launch { bridge.invoke("clearDraft", "overlay") }
        }
        super.onDestroy()
    }

    private fun openInApp(destination: String) {
        lifecycleScope.launch {
            if (!draft.move()) return@launch
            isClosed = true
            startActivity(
                Intent(this@DraftActivity, MainActivity::class.java)
                    .putExtra(EXTRA_DESTINATION, destination)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            finishAndRemoveTask()
        }
    }

    private fun onIntent(intent: Intent) {
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
            if (!isSheetVisible) finishAndRemoveTask()
            return
        }
        lifecycleScope.launch {
            val tasks = parseIntent(intent, cacheDir, contentResolver)
            if (tasks.isEmpty()) {
                if (!isSheetVisible) finishAndRemoveTask()
                return@launch
            }
            if (bridge.query("submitTasks", bridge.encode(tasks), "overlay")) {
                isSheetVisible = true
            } else {
                startKeepAlive(this@DraftActivity)
                Toast.makeText(
                    this@DraftActivity,
                    resources.getQuantityString(R.plurals.draft_direct_added, tasks.size, tasks.size),
                    Toast.LENGTH_SHORT,
                ).show()
                if (!isSheetVisible) finishAndRemoveTask()
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DraftSheet(
    draft: DraftViewModel,
    onConfirm: (autoStart: Boolean) -> Unit,
    onDismiss: () -> Unit,
    onOpenDraft: () -> Unit,
    onOpenEdit: (String) -> Unit,
) {
    val state by draft.state.collectAsStateWithLifecycle()
    val categories by draft.categories.collectAsStateWithLifecycle()
    val isWorking by rememberUpdatedState(state.isWorking)
    val sheetState = rememberBottomSheetState(
        initialValue = SheetValue.Hidden,
        confirmValueChange = { !isWorking },
        enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
    )
    val canOpenFull = !state.isWorking && state.items.none { it.isParsing }

    ModalBottomSheet(
        onDismissRequest = { if (!state.isWorking) onDismiss() },
        sheetState = sheetState,
        properties = ModalBottomSheetProperties(
            shouldDismissOnBackPress = !state.isWorking,
            shouldDismissOnClickOutside = !state.isWorking,
        ),
    ) {
        Column(Modifier.fillMaxWidth()) {
            Row(
                Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    stringResource(R.string.draft_title),
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onOpenDraft, enabled = canOpenFull) {
                    Text(stringResource(R.string.draft_full_edit))
                }
            }

            DraftList(
                state = state,
                draft = draft,
                categories = categories,
                onOpenEdit = onOpenEdit,
                onRetryAdd = { onConfirm(true) },
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                headerBackground = BottomSheetDefaults.ContainerColor,
                onRemove = { url -> if (state.items.size <= 1) onDismiss() else draft.remove(url) },
            )

            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                OutlinedButton({ onConfirm(false) }, Modifier.weight(1f), enabled = state.canConfirm) {
                    Text(stringResource(R.string.draft_later))
                }
                Button({ onConfirm(true) }, Modifier.weight(1f), enabled = state.canConfirm) {
                    Text(stringResource(R.string.draft_start))
                }
            }
        }
    }
}
