package com.xychr.ghostdownloader.ui.pages.settings

import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.i18n.engineText
import androidx.compose.runtime.Composable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Composable
internal fun presetName(name: String): String = engineText(name, context = "Presets")

@Serializable
data class IdentityPreset(
    val name: String = "",
    val clientProfile: String = "",
    val userAgent: String = "",
    val hosts: List<String> = emptyList(),
    val isEnabled: Boolean = true,
)

@Serializable
data class HeadersPreset(
    val name: String = "",
    val headers: Map<String, String> = emptyMap(),
)

@Serializable
data class ClientProfiles(val family: String, val versions: List<String>)

@Serializable
data class IdentityState(
    val clientProfile: String = "auto",
    val identityPresets: List<IdentityPreset> = emptyList(),
    val headersPresets: List<HeadersPreset> = emptyList(),
    val currentHeadersPreset: Int = 0,
)

class IdentityViewModel : ViewModel() {

    val identity: StateFlow<IdentityState?> =
        bridge.observe<IdentityState>("settings")
            .stateIn(viewModelScope, SharingStarted.Eagerly, null)

    val profiles: StateFlow<List<ClientProfiles>?> =
        flow { emit(bridge.query<List<ClientProfiles>>("clientProfiles")) }
            .stateIn(viewModelScope, SharingStarted.Lazily, null)

    val defaultHeaders: StateFlow<Map<String, String>?> =
        flow { emit(bridge.query<Map<String, String>>("defaultHeaders")) }
            .stateIn(viewModelScope, SharingStarted.Lazily, null)

    private val _isBusy = MutableStateFlow(false)
    val isBusy = _isBusy.asStateFlow()

    suspend fun setClientProfile(profile: String) {
        bridge.invoke("setSetting", "clientProfile", profile)
    }

    fun setActiveHeadersPreset(index: Int) = write {
        bridge.invoke("setSetting", "currentHeadersPreset", index)
    }

    suspend fun addIdentityPreset(preset: IdentityPreset) {
        bridge.invoke("addIdentityPreset", bridge.encode(preset))
    }

    suspend fun updateIdentityPreset(index: Int, preset: IdentityPreset) {
        bridge.invoke("updateIdentityPreset", index, bridge.encode(preset))
    }

    fun setIdentityEnabled(index: Int, isEnabled: Boolean) = write {
        val presets = identity.value?.identityPresets ?: return@write
        updateIdentityPreset(index, presets[index].copy(isEnabled = isEnabled))
    }

    fun setIdentityOrder(index: Int, target: Int) = write {
        bridge.invoke("setIdentityOrder", index, target)
    }

    fun removeIdentityPreset(index: Int) = write {
        bridge.invoke("removeIdentityPreset", index)
    }

    suspend fun addHeadersPreset(preset: HeadersPreset) {
        bridge.invoke("addHeadersPreset", bridge.encode(preset))
    }

    suspend fun updateHeadersPreset(index: Int, preset: HeadersPreset) {
        bridge.invoke("updateHeadersPreset", index, bridge.encode(preset))
    }

    fun removeHeadersPreset(index: Int) = write {
        val current = identity.value ?: return@write
        if (current.headersPresets.size <= 1) return@write
        bridge.invoke("removeHeadersPreset", index)
        bridge.invoke("setSetting", "currentHeadersPreset", when {
            index < current.currentHeadersPreset -> current.currentHeadersPreset - 1
            index == current.currentHeadersPreset -> 0
            else -> current.currentHeadersPreset
        })
    }

    private fun write(block: suspend () -> Unit) {
        if (_isBusy.value) return
        _isBusy.value = true
        viewModelScope.launch {
            try {
                block()
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { }
            finally { _isBusy.value = false }
        }
    }
}
