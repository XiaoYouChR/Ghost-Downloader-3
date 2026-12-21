package com.xychr.ghostdownloader

import com.xychr.ghostdownloader.model.Task
import com.xychr.ghostdownloader.model.isFinished
import com.xychr.ghostdownloader.ui.components.task.buildTaskSections
import org.junit.Assert.*
import org.junit.Test

class TaskSectionsTest {
    @Test fun failedTasksRemainUnfinished() {
        val failed = Task(id = "failed", status = "FAILED")
        val completed = Task(id = "done", status = "COMPLETED")
        val sections = buildTaskSections(listOf(failed, completed), emptyMap())
        assertEquals(listOf(failed), sections.active)
        assertEquals(listOf(completed), sections.completed)
    }

    @Test fun completionUpdatesStateWithoutMovingAnInteractingCard() {
        val completed = Task(id = "task", status = "COMPLETED", progress = 100.0)
        val held = buildTaskSections(listOf(completed), mapOf("task" to false))
        assertTrue(held.active.single().isFinished)
        assertEquals(100.0, held.active.single().progress, 0.0)
        assertTrue(held.completed.isEmpty())
        assertEquals(listOf(completed), buildTaskSections(listOf(completed), emptyMap()).completed)
    }

    @Test fun fullProgressIsNotFinishedUntilTheStatusSaysSo() {
        val task = Task(id = "seed", status = "RUNNING", progress = 100.0)
        assertEquals(listOf(task), buildTaskSections(listOf(task), emptyMap()).active)
    }

    @Test fun removedTasksAreNotResurrectedByHeldPositions() {
        val sections = buildTaskSections(emptyList(), mapOf("gone" to false))
        assertTrue(sections.active.isEmpty())
        assertTrue(sections.completed.isEmpty())
    }

    @Test fun partitionKeepsTheRequestedSortOrder() {
        val tasks = listOf(
            Task(id = "a", status = "RUNNING"),
            Task(id = "b", status = "COMPLETED"),
            Task(id = "c", status = "PAUSED"),
        )
        assertEquals(listOf("a", "c"), buildTaskSections(tasks, emptyMap()).active.map { it.id })
    }
}
