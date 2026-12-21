package com.xychr.ghostdownloader.ui.components.task

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.i18n.engineText
import com.xychr.ghostdownloader.model.Task
import com.xychr.ghostdownloader.model.TaskStatus
import com.xychr.ghostdownloader.model.hasSingleFile

enum class TaskAction {
    FINISH, PAUSE, RESUME, START_SEEDING, STOP_SEEDING,
    OPEN_FILE, OPEN_FOLDER, SHARE_FILE,
    FILES, EDIT, CATEGORY, COPY_URL, COPY_PATH, SHARE_URL, MOVE_TO_FRONT, REDOWNLOAD, CHECKSUM, CANCEL_CHECKSUM, DELETE,
}

data class TaskActionSpec(
    val action: TaskAction,
    @StringRes val label: Int,
    @DrawableRes val icon: Int,
    val isEnabled: Boolean = true,
    val engineLabel: String = "",
)

@Composable
fun Task.toFileSelectLabel(): String =
    if (fileSelectLabel.isNotEmpty()) engineText(fileSelectLabel) else stringResource(R.string.task_choose_files)

data class TaskActions(
    val main: TaskActionSpec,
    val inline: List<TaskActionSpec>,
    val menu: List<TaskActionSpec>,
)

fun buildTaskMainAction(task: Task): TaskActionSpec = when {
    task.canFinish -> TaskActionSpec(TaskAction.FINISH, R.string.task_stop_save, R.drawable.ic_check)
    task.status == TaskStatus.RUNNING -> TaskActionSpec(
        TaskAction.PAUSE, R.string.action_pause, R.drawable.ic_pause, isEnabled = task.canPause,
    )
    task.status == TaskStatus.FAILED ->
        TaskActionSpec(TaskAction.RESUME, R.string.task_retry, R.drawable.ic_refresh)
    task.isSeeding ->
        TaskActionSpec(TaskAction.STOP_SEEDING, R.string.task_stop_seeding, R.drawable.ic_pause)
    task.status == TaskStatus.COMPLETED && task.canSeed && !task.isFileMissing ->
        TaskActionSpec(TaskAction.START_SEEDING, R.string.task_start_seeding, R.drawable.ic_play)
    task.status == TaskStatus.COMPLETED && task.hasSingleFile && task.isFileMissing ->
        redownloadSpec
    task.status == TaskStatus.COMPLETED && task.hasSingleFile -> openFileSpec
    task.status == TaskStatus.COMPLETED -> openFolderSpec
    else -> TaskActionSpec(TaskAction.RESUME, R.string.action_resume, R.drawable.ic_play)
}

internal fun buildChecksumAction(task: Task): TaskActionSpec? = when {
    task.status != TaskStatus.COMPLETED || !task.hasSingleFile -> null
    task.checksumProgress != null ->
        TaskActionSpec(TaskAction.CANCEL_CHECKSUM, R.string.task_checksum_cancel, R.drawable.ic_fingerprint)
    else -> TaskActionSpec(TaskAction.CHECKSUM, R.string.task_hash_title, R.drawable.ic_fingerprint,
        isEnabled = !task.isFileMissing)
}

fun buildTaskActions(task: Task, isCategoryEnabled: Boolean): TaskActions {
    val main = buildTaskMainAction(task)

    val inline = when {
        task.status == TaskStatus.COMPLETED -> buildList {
            if (main.action in seedingActions && task.hasSingleFile) add(openFileSpec)
            if (main.action != TaskAction.OPEN_FOLDER) add(openFolderSpec)
            if (main.action == TaskAction.OPEN_FILE) add(shareFileSpec)
            if (main.action != TaskAction.REDOWNLOAD) add(redownloadSpec)
        }
        task.status == TaskStatus.FAILED -> listOf(redownloadSpec)
        task.status == TaskStatus.WAITING || task.status == TaskStatus.PAUSED -> listOf(moveToFrontSpec)
        else -> emptyList()
    }

    val menu = buildList {
        if (task.fileCount > 1 && task.canSelectFiles) {
            add(TaskActionSpec(
                TaskAction.FILES,
                R.string.task_choose_files,
                R.drawable.ic_file,
                engineLabel = task.fileSelectLabel,
            ))
        }
        if (task.canEdit && task.status != TaskStatus.COMPLETED) {
            add(TaskActionSpec(TaskAction.EDIT, R.string.task_edit_options, R.drawable.ic_edit))
        }
        if (isCategoryEnabled) {
            add(TaskActionSpec(TaskAction.CATEGORY, R.string.task_change_category, R.drawable.ic_folder))
        }
        buildChecksumAction(task)?.let { add(it) }
        add(copyUrlSpec)
        add(copyPathSpec)
        add(shareUrlSpec)
        if (main.action != TaskAction.REDOWNLOAD && redownloadSpec !in inline) add(redownloadSpec)
        add(deleteSpec)
    }

    return TaskActions(main, inline, menu)
}

private val seedingActions = setOf(TaskAction.START_SEEDING, TaskAction.STOP_SEEDING)

private val openFileSpec =
    TaskActionSpec(TaskAction.OPEN_FILE, R.string.task_detail_open_file, R.drawable.ic_open_in_new)

private val openFolderSpec =
    TaskActionSpec(TaskAction.OPEN_FOLDER, R.string.task_detail_open_folder, R.drawable.ic_folder_open)

internal val shareFileSpec =
    TaskActionSpec(TaskAction.SHARE_FILE, R.string.task_share_file, R.drawable.ic_share)

internal val copyUrlSpec =
    TaskActionSpec(TaskAction.COPY_URL, R.string.task_detail_copy_url, R.drawable.ic_copy)

internal val copyPathSpec =
    TaskActionSpec(TaskAction.COPY_PATH, R.string.task_detail_copy_path, R.drawable.ic_copy)

internal val shareUrlSpec =
    TaskActionSpec(TaskAction.SHARE_URL, R.string.task_share_url, R.drawable.ic_share)

internal val moveToFrontSpec =
    TaskActionSpec(TaskAction.MOVE_TO_FRONT, R.string.task_detail_move_to_front, R.drawable.ic_arrow_upward)

internal val redownloadSpec =
    TaskActionSpec(TaskAction.REDOWNLOAD, R.string.task_detail_redownload, R.drawable.ic_restore)

internal val deleteSpec =
    TaskActionSpec(TaskAction.DELETE, R.string.action_delete, R.drawable.ic_delete)
