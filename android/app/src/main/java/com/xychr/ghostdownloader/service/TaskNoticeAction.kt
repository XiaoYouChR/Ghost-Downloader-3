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
private const val EXTRA_TASK_ID = "taskId"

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

class TaskNoticeActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val taskId = intent.getStringExtra(EXTRA_TASK_ID) ?: return
        if (intent.action != ACTION_RETRY) return
        runAsync {
            bridge.invoke("resume", taskId)
            NotificationManagerCompat.from(context).cancel(taskNoticeId(taskId))
        }
    }
}
