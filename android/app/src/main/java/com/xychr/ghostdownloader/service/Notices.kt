package com.xychr.ghostdownloader.service

import android.app.Application
import com.xychr.ghostdownloader.bridge.bridge
import com.xychr.ghostdownloader.model.Notice
import com.xychr.ghostdownloader.model.PairRequest
import com.xychr.ghostdownloader.ui.platform.buildLocalizedContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch

class Notices(private val app: Application) {

    private val scope = CoroutineScope(Dispatchers.Main.immediate + SupervisorJob())
    private val notices = MutableSharedFlow<Notice>(extraBufferCapacity = 8)
    private var completedInBackground = 0

    val inApp: SharedFlow<Notice> = notices.asSharedFlow()

    fun start() {
        buildLocalizedContext(app).createNoticeChannels()
        scope.launch {
            bridge.observeEvent<Notice>("notice").collect { show(it, isForeground()) }
        }
        scope.launch {
            bridge.observe<PairRequest?>("pairRequest").collect { pair ->
                buildLocalizedContext(app).sendPair(pair.takeIf { !isForeground() })
            }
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
