package com.xychr.ghostdownloader.model

import androidx.compose.runtime.Immutable
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

@Serializable
data class DraftOption(
    val key: String = "",
    val label: String = "",
    val params: Map<String, String> = emptyMap(),
)

data class DraftControl(
    val id: String,
    val options: List<DraftOption> = emptyList(),
    val title: String = "",
    val value: String = "",
    val values: List<String> = emptyList(),
    val isMultiple: Boolean = false,
    val isToggle: Boolean = false,
    val isOptional: Boolean = false,
)

@Serializable
data class DraftProjection(
    val items: List<DraftItem> = emptyList(),
    val outputFolder: String = "",
    val subworkerCount: Int = 0,
    val addError: TaskError? = null,
)

@Immutable
@Serializable
data class DraftItem(
    val url: String = "",
    val isParsing: Boolean = true,
    val name: String = "",
    val categoryChoice: String? = null,
    val categoryId: String = "",
    val outputFolder: String = "",
    val fileSize: Long = 0,
    val sizeText: String = "",
    val files: List<TaskFile> = emptyList(),
    val error: TaskError? = null,
    val canSelectFiles: Boolean = true,
    val canRenameFiles: Boolean = false,
    val canEdit: Boolean = false,
    val hasConflict: Boolean = false,
    val probingKinds: List<String> = emptyList(),
    val probeErrors: Map<String, TaskError> = emptyMap(),
    val packId: String = "",
    val packFields: JsonObject = JsonObject(emptyMap()),
)
