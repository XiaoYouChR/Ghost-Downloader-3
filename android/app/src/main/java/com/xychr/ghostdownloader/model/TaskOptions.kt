package com.xychr.ghostdownloader.model

import androidx.compose.runtime.Immutable
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

@Immutable
@Serializable
data class TaskOptions(
    val outputFolder: String = "",
    val url: String? = null,
    val name: String = "",
    val headers: Map<String, String>? = null,
    val clientProfile: String? = null,
    val userAgent: String? = null,
    val subworkerCount: Int? = null,
    val packId: String = "",
    val packFields: JsonObject = JsonObject(emptyMap()),
)
