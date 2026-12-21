package com.xychr.ghostdownloader

import com.xychr.ghostdownloader.model.*
import com.xychr.ghostdownloader.ui.components.draft.parseTrimRange
import com.xychr.ghostdownloader.ui.pages.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TaskEditingTest {
    @Before fun setUp() {
        Dispatchers.setMain(Dispatchers.Unconfined)
    }

    @After fun tearDown() { Dispatchers.resetMain() }

    @Test fun optionsRoundTripPreservesCoreAndPackFields() {
        val packFields = JsonObject(mapOf("isBibtexEnabled" to JsonPrimitive(true)))
        val initial = TaskOptions(
            outputFolder = "/downloads",
            headers = mapOf("Referer" to "https://example.test:8443/video"),
            subworkerCount = 8,
            packId = "arxiv",
            packFields = packFields,
        )
        val updated = initial.copy(subworkerCount = 16)
        val sent = mutableListOf<TaskOptions>()
        val model = TaskEditViewModel(fetch = { initial }, send = { sent.add(it) })
        model.update(updated)
        model.save()
        assertEquals(listOf(updated), sent)
        assertTrue(model.state.value.isDone)
    }

    @Test fun invalidFolderCannotBeSubmitted() {
        val sent = mutableListOf<TaskOptions>()
        val model = TaskEditViewModel(fetch = { TaskOptions("/downloads") }, send = { sent.add(it) })
        model.update(TaskOptions("downloads"))
        assertFalse(model.state.value.canSave)
        model.save()
        model.update(TaskOptions("   "))
        assertFalse(model.state.value.canSave)
        model.save()
        assertTrue(sent.isEmpty())
        assertFalse(model.state.value.isDone)
    }

    @Test fun unchangedOptionsCloseWithoutSending() {
        val sent = mutableListOf<TaskOptions>()
        val model = TaskEditViewModel(
            fetch = { TaskOptions("/downloads") },
            send = { sent.add(it) },
        )
        assertFalse(model.state.value.hasChanges)
        assertTrue(model.state.value.canSave)
        model.save()
        assertTrue(sent.isEmpty())
        assertTrue(model.state.value.isDone)
    }

    @Test fun cancelSaveNotifiesCancelAndClearsSavingState() {
        val gate = CompletableDeferred<Unit>()
        var cancelled = false
        val model = TaskEditViewModel(
            fetch = { TaskOptions("/downloads", url = "https://example.test/old") },
            send = { gate.await() },
            cancel = { cancelled = true },
        )
        model.update(TaskOptions("/downloads", url = "https://example.test/new"))
        model.save()
        assertTrue(model.state.value.isSaving)

        model.cancelSave()
        assertTrue(cancelled)
        assertFalse(model.state.value.isSaving)
        assertFalse(model.state.value.isDone)
    }

    @Test fun fileSelectionIsIndependentFromEngineSnapshot() {
        val detail = TaskDetail(task = Task(id = "one"), files = listOf(TaskFile(index = 1, isSelected = true)))
        val initial = TaskFilesState(detail, detail.files, setOf(1), setOf(1))
        val edited = initial.copy(selected = emptySet())
        assertTrue(edited.hasChanges)
        assertTrue(detail.files.single().isSelected)
        assertFalse(initial.hasChanges)
    }

    @Test fun filePackFieldEditsCountAsChanges() {
        val detail = TaskDetail(task = Task(id = "one"), files = listOf(TaskFile(index = 1, size = 10)))
        val state = TaskFilesState(detail, detail.files, setOf(1), setOf(1))
        assertFalse(state.hasChanges)
        val edited = state.copy(
            files = listOf(
                TaskFile(
                    index = 1,
                    size = 10,
                    packFields = JsonObject(mapOf("startTime" to JsonPrimitive(30), "endTime" to JsonPrimitive(90))),
                ),
            ),
        )
        assertTrue(edited.hasChanges)
        assertTrue(detail.files.single().packFields.isEmpty())
    }

    @Test fun parseTrimRangeRejectsIncompleteOrOutOfBoundsInput() {
        assertNull(parseTrimRange("0:00", "26:", 1619))
        assertNull(parseTrimRange("", "1:00", 1619))
        assertNull(parseTrimRange("10:00", "10:00", 1619))
        assertNull(parseTrimRange("10:00", "5:00", 1619))
        assertNull(parseTrimRange("0:00", "30:00", 1619))
        assertNull(parseTrimRange("-1", "10", 1619))
    }

    @Test fun parseTrimRangeNormalizesFullDurationToZero() {
        assertEquals(0 to 0, parseTrimRange("0:00", "26:59", 1619))
        assertEquals(0 to 1560, parseTrimRange("0:00", "26:00", 1619))
        assertEquals(65 to 120, parseTrimRange("1:05", "2:00", 1619))
    }
}
