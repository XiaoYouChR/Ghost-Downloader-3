package com.xychr.ghostdownloader.ui.pages.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.model.TaskError
import com.xychr.ghostdownloader.ui.components.settings.RuntimeUiState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Serializable
data class UpdateSnapshot(
    val state: String = "idle",
    val version: String = "",
    val progress: Double = 0.0,
    val error: TaskError? = null,
    val ignoredVersion: String = "",
) {
    val isActive: Boolean get() = state != "idle" && state != "checking"
}

@Serializable
data class ReleaseNotes(
    val version: String = "",
    val publishedAt: String = "",
    val body: String = "",
    val releaseUrl: String = "",
    val prerelease: Boolean = false,
)

class UpdateViewModel : ViewModel() {

    val state: StateFlow<UpdateSnapshot> =
        bridge.observe<UpdateSnapshot>("update")
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), UpdateSnapshot())

    private val _promptedVersion = MutableStateFlow<String?>(null)

    private val _hasCheckedManually = MutableStateFlow(false)
    val hasCheckedManually: StateFlow<Boolean> = _hasCheckedManually.asStateFlow()

    private val _installFailed = MutableStateFlow(false)
    val installFailed: StateFlow<Boolean> = _installFailed.asStateFlow()

    val isIgnored: StateFlow<Boolean> =
        state.map { it.version.isNotEmpty() && it.version == it.ignoredVersion }
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), false)

    val badgeVersion: StateFlow<String?> =
        state.map { update ->
            update.version.takeIf { it.isNotEmpty() && update.isActive && it != update.ignoredVersion }
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    val badgeRuntime: StateFlow<String?> =
        bridge.observe<List<RuntimeUiState>>("runtimes")
            .map { runtimes ->
                runtimes.filter { it.hasUpdate }.joinToString(", ") { it.name }.ifEmpty { null }
            }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    val promptReadyVersion: StateFlow<String?> =
        combine(state, _promptedVersion) { update, prompted ->
            update.version.takeIf {
                update.state == "ready" && it.isNotEmpty() && it != update.ignoredVersion && it != prompted
            }
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    fun check() {
        if (state.value.state == "checking") return
        _hasCheckedManually.value = true
        _installFailed.value = false
        viewModelScope.launch {
            bridge.invoke("checkUpdate")
        }
    }

    fun clearInstallFailed() {
        _installFailed.value = false
    }

    fun download() {
        _installFailed.value = false
        viewModelScope.launch {
            bridge.invoke("downloadUpdate", "app")
        }
    }

    fun install() {
        _installFailed.value = false
        viewModelScope.launch {
            _installFailed.value = !bridge.query<Boolean>("applyUpdate")
        }
    }

    fun ignore() {
        val version = state.value.version.ifEmpty { return }
        viewModelScope.launch {
            bridge.invoke("setSetting", "ignoredUpdateVersion", version)
        }
    }

    fun dismissPrompt() {
        val version = state.value.version.ifEmpty { return }
        _promptedVersion.value = version
        _installFailed.value = false
    }

    suspend fun loadReleaseNotes(version: String): ReleaseNotes =
        bridge.query("releaseNotes", version)
}
