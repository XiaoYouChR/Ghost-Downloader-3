package com.xychr.ghostdownloader.model

import androidx.compose.runtime.Immutable
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

object TaskStatus {
    const val RUNNING = "RUNNING"
    const val WAITING = "WAITING"
    const val PAUSED = "PAUSED"
    const val COMPLETED = "COMPLETED"
    const val FAILED = "FAILED"
}

@Immutable
@Serializable
data class TaskError(
    val message: String,
    val params: Map<String, String> = emptyMap(),
)

@Immutable
@Serializable
data class Task(
    val id: String = "",
    val packId: String = "",
    val canPause: Boolean = false,
    val canEdit: Boolean = false,
    val categoryId: String = "",
    val outputPath: String = "",
    val outputFolder: String = "",
    val hasOutputFile: Boolean = false,
    val isOutputFolder: Boolean = false,
    val isFileMissing: Boolean = false,
    val selectedFileCount: Int = 0,
    val name: String = "",
    val url: String = "",
    val progress: Double = 0.0,
    val speed: Long = 0,
    val received: Long = 0,
    val status: String = "",
    val fileSize: Long = 0,
    val fileCount: Int = 0,
    val createdAt: Long = 0,
    val completedAt: Long = 0,
    val queueOrder: Int? = null,
    val error: TaskError? = null,
    val progressMode: String = "determinate",
    val statusText: String = "",
    val uploadSpeed: Long = 0,
    val canFinish: Boolean = false,
    val canSeed: Boolean = false,
    val isSeeding: Boolean = false,
    val fileSelectLabel: String = "",
    val canSelectFiles: Boolean = true,
    val packFields: JsonObject = JsonObject(emptyMap()),
    val checksums: Map<String, String> = emptyMap(),
    val checksumProgress: Int? = null,
)

val Task.hasSingleFile: Boolean get() = hasOutputFile && !isOutputFolder
val Task.canRename: Boolean get() = canEdit && status != TaskStatus.RUNNING && status != TaskStatus.COMPLETED && received == 0L
val Task.isActive: Boolean get() = status != TaskStatus.COMPLETED
val Task.isFinished: Boolean get() = status == TaskStatus.COMPLETED

fun Task.withProgress(activeTasks: Map<String, Task>): Task = activeTasks[id] ?: this

@Immutable
@Serializable
data class TaskDetail(
    val task: Task = Task(),
    val files: List<TaskFile> = emptyList(),
    val packDetail: JsonObject = JsonObject(emptyMap()),
    val canRenameFiles: Boolean = false,
)

@Immutable
@Serializable
data class TaskFile(
    val index: Int = 0,
    val categoryId: String = "",
    val path: String = "",
    val groups: List<String> = emptyList(),
    val size: Long = 0,
    val isSelected: Boolean = true,
    val isCompleted: Boolean = false,
    val progress: Double = 0.0,
    val packFields: JsonObject = JsonObject(emptyMap()),
)
