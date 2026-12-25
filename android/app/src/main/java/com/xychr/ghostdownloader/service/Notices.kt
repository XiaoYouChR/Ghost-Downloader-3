package com.xychr.ghostdownloader.service

import android.app.Application
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.model.NameConflict
import com.xychr.ghostdownloader.model.Notice
import com.xychr.ghostdownloader.model.PairRequest
import com.xychr.ghostdownloader.ui.platform.buildLocalizedContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

class Notices(private val app: Application) {

    private val scope = CoroutineScope(Dispatchers.Main.immediate + SupervisorJob())
    private val notices = MutableSharedFlow<Notice>(extraBufferCapacity = 8)
    private var completedInBackground = 0

    val inApp: SharedFlow<Notice> = notices.asSharedFlow()

    fun start() {
        buildLocalizedContext(app).createNoticeChannels()
        val isForegroundFlow = notices.subscriptionCount.map { it > 0 }.distinctUntilChanged()
        scope.launch {
            isForegroundFlow.collect { if (it) completedInBackground = 0 }
        }
        scope.launch {
            bridge.observeEvent<Notice>("notice").collect { show(it, isForeground()) }
        }
        scope.launch {
            combine(bridge.observe<PairRequest?>("pairRequest"), isForegroundFlow) { pair, foreground ->
                pair.takeIf { !foreground }
            }.collect { buildLocalizedContext(app).sendPair(it) }
        }
        scope.launch {
            combine(bridge.observe<NameConflict?>("nameConflict"), isForegroundFlow) { conflict, foreground ->
                conflict.takeIf { !foreground }
            }.collect { buildLocalizedContext(app).sendNameConflict(it) }
        }
    }

    private suspend fun show(notice: Notice, isForeground: Boolean) {
        if (isForeground) completedInBackground = 0
        when (notice) {
            is Notice.TaskCompleted -> if (!isForeground) {
                completedInBackground++
                buildLocalizedContext(app).sendCompleted(notice, completedInBackground)
            }

            is Notice.TaskFailed,
            is Notice.TaskEditFailed,
            is Notice.DiskSpace,
            is Notice.DraftTaken,
            is Notice.AddFailed,
            is Notice.ParseFailed -> if (isForeground) notices.emit(notice) else buildLocalizedContext(app).send(notice)

            is Notice.ExtensionUpdated,
            is Notice.RestartRequired,
            is Notice.OverwriteFailed,
            is Notice.ChecksumCompleted,
            is Notice.ChecksumFailed -> if (isForeground) notices.emit(notice)
        }
    }

    private fun isForeground() = notices.subscriptionCount.value > 0
}
