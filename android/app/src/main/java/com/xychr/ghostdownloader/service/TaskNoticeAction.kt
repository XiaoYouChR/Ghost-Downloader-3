package com.xychr.ghostdownloader.service

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import com.xychr.ghostdownloader.bridge.bridge
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

private const val ACTION_RETRY = "com.xychr.ghostdownloader.RETRY_TASK"
private const val ACTION_CONFIRM_DRAFT = "com.xychr.ghostdownloader.CONFIRM_DRAFT"
private const val ACTION_NAME_CONFLICT = "com.xychr.ghostdownloader.NAME_CONFLICT"
private const val EXTRA_TASK_ID = "taskId"
private const val EXTRA_CHOICE = "choice"

private val receiverScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

internal fun BroadcastReceiver.runAsync(block: suspend () -> Unit) {
    val pending = goAsync()
    receiverScope.launch {
        try {
            block()
        } catch (_: Exception) {
        } finally {
            pending.finish()
        }
    }
}

fun retryAction(context: Context, taskId: String): PendingIntent =
    PendingIntent.getBroadcast(
        context, taskId.hashCode(),
        Intent(context, TaskNoticeActionReceiver::class.java)
            .setAction(ACTION_RETRY)
            .putExtra(EXTRA_TASK_ID, taskId),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

fun confirmDraftAction(context: Context): PendingIntent =
    PendingIntent.getBroadcast(
        context, ACTION_CONFIRM_DRAFT.hashCode(),
        Intent(context, TaskNoticeActionReceiver::class.java)
            .setAction(ACTION_CONFIRM_DRAFT),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

fun nameConflictAction(context: Context, taskId: String, choice: String): PendingIntent =
    PendingIntent.getBroadcast(
        context, "$taskId:$choice".hashCode(),
        Intent(context, TaskNoticeActionReceiver::class.java)
            .setAction(ACTION_NAME_CONFLICT)
            .putExtra(EXTRA_TASK_ID, taskId)
            .putExtra(EXTRA_CHOICE, choice),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

class TaskNoticeActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_RETRY -> {
                val taskId = intent.getStringExtra(EXTRA_TASK_ID) ?: return
                runAsync {
                    bridge.invoke("resume", taskId)
                    NotificationManagerCompat.from(context).cancel(taskNoticeId(taskId))
                }
            }
            ACTION_CONFIRM_DRAFT -> runAsync {
                bridge.invoke("confirmDraft", true, "main", true)
                NotificationManagerCompat.from(context).cancel(NOTIF_ID_DRAFT)
            }
            ACTION_NAME_CONFLICT -> {
                val taskId = intent.getStringExtra(EXTRA_TASK_ID) ?: return
                val choice = intent.getStringExtra(EXTRA_CHOICE) ?: return
                runAsync {
                    bridge.invoke("setNameConflictChoice", taskId, choice, false)
                    NotificationManagerCompat.from(context).cancel(NOTIF_ID_NAME_CONFLICT)
                }
            }
        }
    }
}
