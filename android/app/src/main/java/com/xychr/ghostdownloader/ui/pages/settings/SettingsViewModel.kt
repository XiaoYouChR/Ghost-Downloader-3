package com.xychr.ghostdownloader.ui.pages.settings

import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.model.Settings
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

class SettingsViewModel : ViewModel() {

    val config: StateFlow<JsonObject?> =
        bridge.observe<JsonObject>("settings")
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    val settings: StateFlow<Settings?> =
        bridge.observe<Settings>("settings")
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    fun set(name: String, value: Any) {
        viewModelScope.launch {
            save(name, value)
        }
    }

    suspend fun save(name: String, value: Any) {
        bridge.invoke("setSetting", name, value)
    }
}
