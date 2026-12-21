package com.xychr.ghostdownloader

import com.xychr.ghostdownloader.model.*
import com.xychr.ghostdownloader.ui.components.task.*
import org.junit.Assert.*
import org.junit.Test

class TaskListStateTest {
    @Test fun totalSpeedSumsRunningTasksAndIgnoresPausedOrCompletedOnes() {
        val tasks = listOf(
            Task(id = "video", categoryId = "video", status = "RUNNING", speed = 100),
            Task(id = "other", categoryId = "other", status = "RUNNING", speed = 200),
            Task(id = "paused", status = "PAUSED", speed = 500),
            Task(id = "waiting", status = "WAITING"),
            Task(id = "done", status = "COMPLETED", speed = 400),
        )
        assertEquals(300L, buildTotalSpeed(tasks))
    }

    @Test fun buildStartTargetsIncludesRetriesButNeverCompletedOrRunning() {
        val tasks = listOf("PAUSED", "WAITING", "FAILED", "COMPLETED", "RUNNING")
            .map { Task(id = it, status = it) }
        assertEquals(listOf("PAUSED", "WAITING", "FAILED"), buildTaskBatchTargets(tasks).startIds)
    }

    @Test fun buildPauseTargetsIncludesQueuedTasksButSkipsUnpausableOnes() {
        val tasks = listOf(
            Task(id = "safe", status = "RUNNING", canPause = true),
            Task(id = "live", status = "RUNNING", canPause = false),
            Task(id = "waiting", status = "WAITING", canPause = true),
            Task(id = "paused", status = "PAUSED"),
            Task(id = "failed", status = "FAILED"),
        )
        val targets = buildTaskBatchTargets(tasks)
        assertEquals(listOf("safe", "waiting"), targets.pauseIds)
    }

    @Test fun initialListIsNotLoadedYet() {
        assertFalse(TaskListState().hasLoaded)
    }
}
