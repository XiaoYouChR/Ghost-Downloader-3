package com.xychr.ghostdownloader.ui.pages

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.xychr.ghostdownloader.App
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.i18n.toTaskError
import com.xychr.ghostdownloader.model.TaskError
import com.xychr.ghostdownloader.model.TaskOptions
import com.xychr.ghostdownloader.packs.PackRegistry
import com.xychr.ghostdownloader.ui.components.ErrorText
import com.xychr.ghostdownloader.ui.components.SubworkerSlider
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.ChevronIcon
import com.xychr.ghostdownloader.ui.components.settings.ClientProfileSheet
import com.xychr.ghostdownloader.ui.components.settings.ConfirmIconButton
import com.xychr.ghostdownloader.ui.components.settings.HeadersEditDialog
import com.xychr.ghostdownloader.ui.components.settings.PathSettingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.TextSettingRow
import com.xychr.ghostdownloader.ui.components.settings.clientProfileLabel
import com.xychr.ghostdownloader.ui.components.settings.matchHeaderValue
import com.xychr.ghostdownloader.ui.components.settings.matchIdentityPreset
import com.xychr.ghostdownloader.ui.pages.settings.ClientProfiles
import com.xychr.ghostdownloader.ui.pages.settings.IdentityState
import com.xychr.ghostdownloader.ui.platform.rememberFolderPicker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class TaskEditState(
    val options: TaskOptions? = null,
    val initial: TaskOptions? = null,
    val profiles: List<ClientProfiles> = emptyList(),
    val identity: IdentityState = IdentityState(),
    val isSaving: Boolean = false,
    val isDone: Boolean = false,
    val error: TaskError? = null,
) {
    val isFolderValid: Boolean get() = options?.outputFolder?.trim()?.startsWith("/") == true
    val hasChanges: Boolean get() = options != initial
    val canSave: Boolean get() = options != null && !isSaving && isFolderValid

    fun toSubmission(): TaskOptions? {
        val current = options?.takeIf { canSave } ?: return null
        return current.copy(
            outputFolder = current.outputFolder.trim(),
            url = current.url?.trim(),
            userAgent = current.userAgent?.trim(),
        )
    }
}

class TaskEditViewModel(
    private val fetch: suspend () -> TaskOptions,
    private val send: suspend (TaskOptions) -> Unit,
    private val cancel: () -> Unit = {},
    private val fetchProfiles: suspend () -> List<ClientProfiles> = { emptyList() },
    private val fetchIdentity: suspend () -> IdentityState = { IdentityState() },
) : ViewModel() {
    private val mutableState = MutableStateFlow(TaskEditState())
    val state = mutableState.asStateFlow()
    private var refreshJob: Job? = null
    private var saveJob: Job? = null

    init { refresh() }

    fun refresh() {
        refreshJob?.cancel()
        mutableState.update { it.copy(error = null) }
        refreshJob = viewModelScope.launch {
            try {
                val options = fetch()
                val profiles = if (options.clientProfile != null) fetchProfiles() else emptyList()
                val identity = if (options.clientProfile != null || options.headers != null) {
                    fetchIdentity()
                } else {
                    IdentityState()
                }
                mutableState.value = TaskEditState(options, options, profiles, identity)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                mutableState.update { it.copy(error = error.toTaskError()) }
            }
        }
    }

    fun update(options: TaskOptions) {
        if (!state.value.isSaving) mutableState.update { it.copy(options = options, error = null) }
    }

    fun save() {
        val submission = state.value.toSubmission() ?: return
        if (!state.value.hasChanges) {
            mutableState.update { it.copy(isDone = true) }
            return
        }
        mutableState.update { it.copy(isSaving = true, error = null) }
        val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            val current = coroutineContext[Job]
            try {
                send(submission)
                mutableState.update { it.copy(isSaving = false, isDone = true) }
            } catch (error: CancellationException) {
                if (saveJob === current) mutableState.update { it.copy(isSaving = false) }
                throw error
            } catch (error: Exception) {
                if (saveJob === current) mutableState.update { it.copy(isSaving = false, error = error.toTaskError()) }
            }
        }
        saveJob = job
        job.start()
    }

    fun cancelSave() {
        if (!state.value.isSaving) return
        saveJob?.cancel()
        cancel()
        mutableState.update { it.copy(isSaving = false) }
    }

    override fun onCleared() {
        if (saveJob?.isActive == true) cancel()
        super.onCleared()
    }
}

@Composable
fun TaskEditPage(taskId: String, onBack: () -> Unit) {
    val appScope = (LocalContext.current.applicationContext as App).scope
    val model: TaskEditViewModel = viewModel(key = taskId) {
        TaskEditViewModel(
            fetch = { bridge.query("taskOptions", taskId) },
            send = { options -> bridge.invoke("applyTaskEdit", taskId, bridge.encode(options)) },
            cancel = { appScope.launch { runCatching { bridge.invoke("cancelTaskEdit", taskId) } } },
            fetchProfiles = { bridge.query("clientProfiles") },
            fetchIdentity = { bridge.observe<IdentityState>("settings").first() },
        )
    }
    val state by model.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.isDone) { if (state.isDone) onBack() }
    TaskOptionsEditor(
        state = state,
        onChange = model::update,
        onSave = model::save,
        onCancelSave = model::cancelSave,
        onBack = onBack,
        onRetry = model::refresh,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskOptionsEditor(
    state: TaskEditState,
    onChange: (TaskOptions) -> Unit,
    onSave: () -> Unit,
    onCancelSave: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    onRetry: () -> Unit = {},
    header: (@Composable ColumnScope.() -> Unit)? = null,
) {
    var shouldDiscard by remember { mutableStateOf(false) }
    var isEditingHeaders by rememberSaveable { mutableStateOf(false) }
    var isPickingProfile by rememberSaveable { mutableStateOf(false) }
    val scrollBehavior = TopAppBarDefaults.pinnedScrollBehavior()
    val close: () -> Unit = {
        when {
            state.isSaving -> onCancelSave()
            state.hasChanges -> shouldDiscard = true
            else -> onBack()
        }
    }
    val isKeyboardVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    BackHandler(enabled = (state.hasChanges || state.isSaving) && !isKeyboardVisible) { close() }

    Scaffold(
        modifier = modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        contentWindowInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout),
        containerColor = MaterialTheme.colorScheme.surface,
        topBar = {
            TopAppBar(
                scrollBehavior = scrollBehavior,
                title = {
                    Column {
                        Text(stringResource(R.string.task_edit_options), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        val name = state.options?.name.orEmpty()
                        if (name.isNotEmpty()) {
                            Text(
                                text = name,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = close) {
                        Icon(painterResource(R.drawable.ic_close), stringResource(R.string.settings_close_editor))
                    }
                },
                actions = {
                    ConfirmIconButton(stringResource(R.string.task_apply), state.canSave, onSave)
                },
            )
        },
    ) { padding ->
        val layoutDirection = LocalLayoutDirection.current
        Box(
            Modifier
                .fillMaxSize()
                .padding(top = padding.calculateTopPadding())
                .consumeWindowInsets(padding)
                .imePadding(),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(
                Modifier
                    .widthIn(max = 600.dp)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(
                        start = padding.calculateStartPadding(layoutDirection),
                        top = 8.dp,
                        end = padding.calculateEndPadding(layoutDirection),
                        bottom = padding.calculateBottomPadding() + 16.dp,
                    ),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (state.isSaving) LinearProgressIndicator(Modifier.fillMaxWidth())
                state.error?.let { Box(Modifier.padding(horizontal = 16.dp)) { ErrorText(it) } }
                val options = state.options
                if (options == null) {
                    Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                        if (state.error == null) CircularProgressIndicator()
                        else TextButton(onClick = onRetry) { Text(stringResource(R.string.task_retry)) }
                    }
                } else {
                    header?.invoke(this)
                    val folderPicker = rememberFolderPicker { onChange(options.copy(outputFolder = it)) }
                    SettingSection(title = stringResource(R.string.task_edit_basic)) {
                        PathSettingRow(
                            title = stringResource(R.string.settings_download_folder),
                            path = options.outputFolder,
                            picker = folderPicker,
                            isEnabled = !state.isSaving,
                            error = if (state.isFolderValid) null else stringResource(R.string.draft_folder_absolute),
                        )
                        options.url?.let { url ->
                            TextSettingRow(
                                title = stringResource(R.string.task_detail_url),
                                value = url,
                                onConfirm = { onChange(options.copy(url = it)) },
                                singleLine = false,
                                isEnabled = !state.isSaving,
                                supportingText = stringResource(R.string.task_edit_url_reparse_hint),
                                isValid = { it.isNotBlank() },
                                errorText = stringResource(R.string.task_edit_url_required),
                                trailing = { ChevronIcon() },
                            )
                        }
                        options.subworkerCount?.let { count ->
                            SubworkerSlider(
                                count = count,
                                isEnabled = !state.isSaving,
                                onChange = { onChange(options.copy(subworkerCount = it)) },
                            )
                        }
                    }

                    val hasNetworkOptions = options.clientProfile != null ||
                        options.userAgent != null || options.headers != null
                    if (hasNetworkOptions) {
                        SettingSection(title = stringResource(R.string.task_edit_network)) {
                            options.clientProfile?.let { profile ->
                                val matchedPreset = matchIdentityPreset(
                                    profile,
                                    options.userAgent.orEmpty(),
                                    state.identity.identityPresets,
                                )
                                val subtitle = when {
                                    matchedPreset != null -> engineText(matchedPreset.name, context = "Presets")
                                    profile.isEmpty() -> stringResource(
                                        R.string.identity_profile_current_global,
                                        clientProfileLabel(state.identity.clientProfile),
                                    )
                                    else -> clientProfileLabel(profile)
                                }
                                ActionSettingRow(
                                    title = stringResource(R.string.identity_client_profile),
                                    subtitle = subtitle,
                                    isEnabled = !state.isSaving,
                                    trailing = { ChevronIcon() },
                                    onClick = { isPickingProfile = true },
                                )
                            }
                            options.userAgent?.let { ua ->
                                TextSettingRow(
                                    title = stringResource(R.string.identity_user_agent),
                                    value = ua,
                                    onConfirm = { onChange(options.copy(userAgent = it)) },
                                    emptyHint = stringResource(R.string.identity_user_agent_desc),
                                    supportingText = stringResource(R.string.identity_user_agent_desc),
                                    isEnabled = !state.isSaving,
                                    isValid = ::matchHeaderValue,
                                    errorText = stringResource(R.string.headers_value_invalid),
                                    trailing = { ChevronIcon() },
                                )
                            }
                            options.headers?.let { headers ->
                                ActionSettingRow(
                                    title = stringResource(R.string.headers_title),
                                    subtitle = stringResource(R.string.identity_headers_count, headers.size),
                                    isEnabled = !state.isSaving,
                                    trailing = { ChevronIcon() },
                                    onClick = { isEditingHeaders = true },
                                )
                            }
                        }
                    }

                    PackRegistry[options.packId]?.editExtra?.invoke(options.packFields, !state.isSaving) {
                        onChange(options.copy(packFields = it))
                    }
                    Spacer(Modifier.height(8.dp))
                }
            }
        }
    }

    val currentOptions = state.options
    if (isPickingProfile && currentOptions?.clientProfile != null) {
        ClientProfileSheet(
            profile = currentOptions.clientProfile,
            userAgent = currentOptions.userAgent.orEmpty(),
            profiles = state.profiles,
            presets = state.identity.identityPresets,
            globalProfile = state.identity.clientProfile,
            onSelect = { profile, userAgent ->
                onChange(
                    currentOptions.copy(
                        clientProfile = profile,
                        userAgent = if (currentOptions.userAgent != null) userAgent else null,
                    ),
                )
            },
            onDismiss = { isPickingProfile = false },
        )
    }

    if (isEditingHeaders && currentOptions?.headers != null) {
        HeadersEditDialog(
            initial = currentOptions.headers,
            presets = state.identity.headersPresets,
            onApply = { headers ->
                onChange(currentOptions.copy(headers = headers))
                isEditingHeaders = false
            },
            onBack = { isEditingHeaders = false },
        )
    }

    if (shouldDiscard) DiscardTaskChanges(onDismiss = { shouldDiscard = false }, onDiscard = onBack)
}
