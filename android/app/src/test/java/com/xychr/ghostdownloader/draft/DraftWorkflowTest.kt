package com.xychr.ghostdownloader.draft

import androidx.lifecycle.ViewModelStore
import com.xychr.ghostdownloader.model.*
import com.xychr.ghostdownloader.ui.components.draft.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.test.resetMain
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Before
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DraftWorkflowTest {
    @Before fun setMain() { Dispatchers.setMain(Dispatchers.Unconfined) }
    @After fun clearMain() { Dispatchers.resetMain() }

    @Test fun confirmFlushesLatestInputWithoutOverwritingUnchangedGlobalOptions() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = MutableStateFlow(DraftProjection(subworkerCount = 8)),
            categoriesFlow = emptyFlow(),
            confirmDraft = { autoStart, id ->
                calls.add("confirmDraft" to listOf(autoStart, id))
                emptyList()
            },
        )
        store.put("draft", draft)
        try {
            draft.setUrls("https://example.test/latest")
            assertTrue(draft.confirm())
            assertTrue(calls.any { it.first == "parse" })
            assertFalse(calls.any { it.first == "setDraftSubworkerCount" })
            assertEquals("confirmDraft", calls.last().first)
            assertEquals("", draft.state.value.urls)
        } finally { store.clear() }
    }

    @Test fun confirmStaysInDraftWhenFailedItemsRemain() = runBlocking {
        val failed = DraftItem(url = "https://example.test/bad", isParsing = false, error = TaskError("fail"))
        val flow = MutableStateFlow(
            DraftProjection(items = listOf(DraftItem(url = "https://example.test/ok", isParsing = false), failed)),
        )
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
            confirmDraft = { _, _ ->
                flow.value = DraftProjection(items = listOf(failed))
                listOf(failed.url)
            },
        )
        store.put("draft", draft)
        try {
            assertFalse(draft.confirm())
            assertEquals("https://example.test/bad", draft.state.value.urls)
        } finally { store.clear() }
    }

    @Test fun confirmStaysOpenWhenRemainingUrlsArriveBeforeProjection() = runBlocking {
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = MutableStateFlow(DraftProjection()),
            categoriesFlow = emptyFlow(),
            confirmDraft = { _, _ -> listOf("https://example.test/add-failed") },
        )
        store.put("draft", draft)
        try {
            draft.setUrls("https://example.test/add-failed")
            assertFalse(draft.confirm())
            assertEquals("https://example.test/add-failed", draft.state.value.urls)
        } finally { store.clear() }
    }

    @Test fun confirmClosesWhenEngineClearsDespiteStaleFailedItemInState() = runBlocking {
        val staleFailed = DraftItem(url = "https://example.test/old-bad", isParsing = false, error = TaskError("fail"))
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = MutableStateFlow(DraftProjection(items = listOf(staleFailed))),
            categoriesFlow = emptyFlow(),
            confirmDraft = { _, _ -> emptyList() },
        )
        store.put("draft", draft)
        try {
            draft.setUrls("https://example.test/valid")
            assertTrue(draft.confirm())
            assertEquals("", draft.state.value.urls)
        } finally { store.clear() }
    }

    @Test fun nextDraftAfterConfirmDoesNotSendUnknownSubworkerCount() = runBlocking {
        val flow = MutableSharedFlow<DraftProjection>(replay = 1)
        flow.tryEmit(DraftProjection(subworkerCount = 8))
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
            confirmDraft = { autoStart, id ->
                calls.add("confirmDraft" to listOf(autoStart, id))
                flow.tryEmit(DraftProjection(subworkerCount = 8))
                emptyList()
            },
        )
        store.put("draft", draft)
        try {
            draft.setUrls("https://example.test/one")
            assertTrue(draft.confirm())
            draft.setUrls("https://example.test/two")
            assertTrue(draft.confirm())
            assertFalse(calls.contains("setDraftSubworkerCount" to listOf<Any?>(0, "main")))
        } finally { store.clear() }
    }

    @Test fun clearingFolderIsNotOverwrittenByLaterProjections() = runBlocking {
        val flow = MutableStateFlow(
            DraftProjection(items = listOf(DraftItem(url = "one", isParsing = false, outputFolder = "/default")))
        )
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            assertEquals("/default", draft.state.value.globalFolder)
            draft.setGlobalFolder("")
            flow.value = DraftProjection(
                items = listOf(
                    DraftItem(url = "one", isParsing = false, outputFolder = "/default"),
                    DraftItem(url = "two"),
                )
            )
            assertEquals("", draft.state.value.globalFolder)
        } finally { store.clear() }
    }

    @Test fun categoryApplyReadsDestinationFromPushedProjection() = runBlocking {
        var item = DraftItem(url = "one", isParsing = false)
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val flow = MutableStateFlow(DraftProjection(listOf(item)))
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args ->
                calls.add(name to args)
                item = item.copy(categoryChoice = "video", categoryId = "video")
                flow.value = DraftProjection(listOf(item))
            },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            assertTrue(draft.setCategory("one", "video"))
            assertEquals(listOf("setDraft" to listOf<Any?>("main", "one", "setCategory", "video")), calls)
            assertEquals("video", draft.state.value.items.single().categoryId)
            assertFalse(draft.state.value.isWorking)
        } finally { store.clear() }
    }

    @Test fun failedCategoryApplyDoesNotPublishAnOptimisticDestination() = runBlocking {
        val item = DraftItem(url = "one", isParsing = false)
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> error("Save failed") },
            draftFlow = MutableStateFlow(DraftProjection(listOf(item))),
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            assertFalse(draft.setCategory("one", "video"))
            assertEquals(item, draft.state.value.items.single())
            assertFalse(draft.state.value.error == null)
            assertFalse(draft.state.value.isWorking)
        } finally { store.clear() }
    }

    @Test fun sendPackRoutesProbeToSeparateEngineMethod() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = emptyFlow(),
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            draft.sendPack("one", "probe", listOf("media"))
            draft.sendPack("one", "setTrack", listOf("video", true))
            assertEquals("probeDraft", calls[0].first)
            assertEquals(listOf<Any?>("one", "media", "main"), calls[0].second)
            assertEquals("setDraft", calls[1].first)
            assertEquals(listOf<Any?>("main", "one", "setTrack", "video", true), calls[1].second)
        } finally { store.clear() }
    }

    @Test fun nullCategoryChoiceCrossesAsNullNotEmptyString() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = emptyFlow(),
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            draft.setCategory("one", null)
            assertEquals(listOf<Any?>("main", "one", "setCategory", null), calls.single().second)
        } finally { store.clear() }
    }

    @Test fun enginePushedDraftItemsSyncUrlsWithoutReParsingOnConfirm() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val flow = MutableStateFlow(DraftProjection())
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
            confirmDraft = { autoStart, id ->
                calls.add("confirmDraft" to listOf(autoStart, id))
                emptyList()
            },
        )
        store.put("draft", draft)
        try {
            flow.value = DraftProjection(
                items = listOf(DraftItem(url = "https://example.test/taken.apk", isParsing = false)),
            )
            assertEquals("https://example.test/taken.apk", draft.state.value.urls)
            assertTrue(draft.confirm())
            assertFalse(calls.any { it.first == "parse" })
            assertEquals("confirmDraft", calls.last().first)
        } finally { store.clear() }
    }

    @Test fun incomingExternalDraftPreservesUnparsedUserInput() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val flow = MutableStateFlow(DraftProjection())
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
            confirmDraft = { _, _ -> emptyList() },
        )
        store.put("draft", draft)
        try {
            draft.setUrls("https://example.test/typed.apk")
            flow.value = DraftProjection(
                items = listOf(DraftItem(url = "https://example.test/external.apk", isParsing = false)),
            )
            assertEquals("https://example.test/typed.apk\nhttps://example.test/external.apk", draft.state.value.urls)
            assertTrue(draft.confirm())
            assertEquals(
                listOf("parse" to listOf<Any?>("https://example.test/typed.apk\nhttps://example.test/external.apk", "main")),
                calls,
            )
        } finally { store.clear() }
    }

    @Test fun userTypedUrlIsNotDuplicatedWhenDraftProjectionEmitsDuringParse() = runBlocking {
        val flow = MutableStateFlow(DraftProjection())
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args ->
                if (name == "parse") {
                    val url = (args.first() as String).trim()
                    flow.value = DraftProjection(
                        items = listOf(DraftItem(url = url, isParsing = false)),
                    )
                }
            },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            draft.setUrls("https://example.test/typed.apk")
            kotlinx.coroutines.delay(1100)
            assertEquals("https://example.test/typed.apk", draft.state.value.urls)
        } finally { store.clear() }
    }

    @Test fun fileChangesReportsOnlyEditedFields() {
        val initial = listOf(
            TaskFile(index = 0, path = "a/b.mp4", size = 10),
            TaskFile(index = 1, path = "a/c.mp4", size = 20),
        )
        assertTrue(fileChanges(initial, initial).isEmpty())

        val deselected = initial.map { if (it.index == 1) it.copy(isSelected = false) else it }
        assertEquals(listOf(DraftChange("setSelection", listOf<Any?>("0"))), fileChanges(initial, deselected))

        val renamed = initial.map { if (it.index == 0) it.copy(path = "a/z.mp4") else it }
        assertEquals(listOf(DraftChange("setFileName", listOf<Any?>(0, "a/z.mp4"))), fileChanges(initial, renamed))

        val both = listOf(initial[0].copy(path = "a/z.mp4"), initial[1].copy(isSelected = false))
        assertEquals(
            listOf(
                DraftChange("setSelection", listOf<Any?>("0")),
                DraftChange("setFileName", listOf<Any?>(0, "a/z.mp4")),
            ),
            fileChanges(initial, both),
        )

        val editedPack = initial.map {
            if (it.index == 0) it.copy(packFields = buildJsonObject { put("startTime", 5); put("endTime", 30) })
            else it
        }
        assertEquals(
            listOf(DraftChange("applyFileEdits", listOf<Any?>("""{"packFields":{"0":{"startTime":5,"endTime":30}}}"""))),
            fileChanges(initial, editedPack),
        )
    }

    @Test fun sendPackAndSetControlRouteViaViewModelScope() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = emptyFlow(),
            categoriesFlow = emptyFlow(),
            draftId = "overlay",
        )
        store.put("draft", draft)
        try {
            draft.sendPack("https://example.test/v", "setTrim", listOf(10, 60))
            draft.sendPack("https://example.test/v", "probe", listOf("playlist"))
            draft.setControl("https://example.test/v", "cover", "1")
            assertEquals("setDraft" to listOf<Any?>("overlay", "https://example.test/v", "setTrim", 10, 60), calls[0])
            assertEquals("probeDraft" to listOf<Any?>("https://example.test/v", "playlist", "overlay"), calls[1])
            assertEquals("setDraft" to listOf<Any?>("overlay", "https://example.test/v", "setControl", "cover", "1"), calls[2])
        } finally { store.clear() }
    }

    @Test fun addUrlsParsesImmediatelyAppendsNewLinesAndDeduplicates() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = emptyFlow(),
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            draft.addUrls("  https://example.test/a  \r\n\r\nhttps://example.test/a")
            assertEquals("https://example.test/a", draft.state.value.urls)
            assertEquals(listOf("parse" to listOf<Any?>("https://example.test/a", "main")), calls)

            draft.addUrls("https://example.test/a\nhttps://example.test/b")
            assertEquals("https://example.test/a\nhttps://example.test/b", draft.state.value.urls)
            assertEquals(
                listOf(
                    "parse" to listOf<Any?>("https://example.test/a", "main"),
                    "parse" to listOf<Any?>("https://example.test/a\nhttps://example.test/b", "main"),
                ),
                calls,
            )

            draft.addUrls("https://example.test/b")
            assertEquals(2, calls.size)
        } finally { store.clear() }
    }

    @Test fun buildMergedUrlsPreservesExistingTextAndAppendsOnlyNewLines() {
        assertEquals("https://example.test/a", buildMergedUrls("  \n ", " https://example.test/a "))
        assertEquals(
            "https://example.test/a\nhttps://example.test/b",
            buildMergedUrls("https://example.test/a\n", "https://example.test/a\r\nhttps://example.test/b"),
        )
        assertEquals("https://example.test/a", buildMergedUrls("https://example.test/a", "  \n  "))
    }

    @Test fun overlayDraftRoutesAllCommandsToOverlayDraftId() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = MutableStateFlow(DraftProjection(subworkerCount = 8)),
            categoriesFlow = emptyFlow(),
            draftId = "overlay",
            confirmDraft = { autoStart, id ->
                calls.add("confirmDraft" to listOf(autoStart, id))
                emptyList()
            },
        )
        store.put("overlay", draft)
        try {
            draft.setName("https://example.test/a", "renamed.bin")
            assertTrue(draft.confirm(autoStart = false))
            assertTrue(draft.cancel())
            assertEquals("setDraft" to listOf<Any?>("overlay", "https://example.test/a", "setName", "renamed.bin"), calls[0])
            assertTrue(calls.contains("confirmDraft" to listOf<Any?>(false, "overlay")))
            assertEquals("clearDraft" to listOf<Any?>("overlay"), calls.last())
        } finally { store.clear() }
    }

    @Test fun addClipboardFillsEmptyDraftAndSkipsNonEmptyDraft() = runBlocking {
        val matchedQueries = mutableListOf<String>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = emptyFlow(),
            categoriesFlow = emptyFlow(),
            matchUrls = { text ->
                matchedQueries.add(text)
                listOf("https://example.test/clip.zip")
            },
        )
        store.put("draft", draft)
        try {
            draft.addClipboard("https://example.test/clip.zip")
            assertEquals("https://example.test/clip.zip", draft.state.value.urls)
            assertEquals(1, matchedQueries.size)

            draft.setUrls("https://example.test/typed.zip")
            draft.addClipboard("https://example.test/other.zip")
            assertEquals("https://example.test/typed.zip", draft.state.value.urls)
            assertEquals(1, matchedQueries.size)
        } finally { store.clear() }
    }

    @Test fun idleDraftFollowsUpdatedDefaultsAndKeepsThemAfterConfirm() = runBlocking {
        val flow = MutableStateFlow(DraftProjection(outputFolder = "/downloads", subworkerCount = 8))
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
            confirmDraft = { _, _ ->
                flow.value = DraftProjection(outputFolder = "/recent", subworkerCount = 16)
                emptyList()
            },
        )
        store.put("draft", draft)
        try {
            assertEquals("/downloads", draft.state.value.globalFolder)
            assertEquals(8, draft.state.value.subworkerCount)

            flow.value = DraftProjection(outputFolder = "/movies", subworkerCount = 12)
            assertEquals("/movies", draft.state.value.globalFolder)
            assertEquals(12, draft.state.value.subworkerCount)

            draft.setGlobalFolder("/custom")
            flow.value = DraftProjection(
                items = listOf(DraftItem(url = "https://example.test/a", isParsing = false)),
                outputFolder = "/movies",
                subworkerCount = 12,
            )
            assertEquals("/custom", draft.state.value.globalFolder)

            assertTrue(draft.confirm())
            assertEquals("/recent", draft.state.value.globalFolder)
            assertEquals(16, draft.state.value.subworkerCount)
        } finally { store.clear() }
    }

    @Test fun cancelIgnoresStaleNonEmptyProjectionUntilCleared() = runBlocking {
        val item = DraftItem(url = "https://example.test/stale.bin", isParsing = false)
        val flow = MutableStateFlow(DraftProjection(items = listOf(item), outputFolder = "/downloads", subworkerCount = 8))
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            assertEquals("https://example.test/stale.bin", draft.state.value.urls)
            assertTrue(draft.cancel())
            assertEquals("", draft.state.value.urls)
            assertTrue(draft.state.value.items.isEmpty())

            flow.value = DraftProjection(items = listOf(item.copy(name = "late.bin")), outputFolder = "/downloads", subworkerCount = 8)
            assertEquals("", draft.state.value.urls)
            assertTrue(draft.state.value.items.isEmpty())

            flow.value = DraftProjection(outputFolder = "/fresh", subworkerCount = 12)
            assertEquals("/fresh", draft.state.value.globalFolder)
            assertEquals(12, draft.state.value.subworkerCount)
        } finally { store.clear() }
    }

    @Test fun addErrorFollowsProjectionAndClearsOnRecoveryOrCancel() = runBlocking {
        val addError = TaskError("无法写入文件夹 {folder}：{reason}", mapOf("folder" to "/Download", "reason" to "Permission denied"))
        val item = DraftItem(url = "https://example.test/a.apk", isParsing = false)
        val flow = MutableStateFlow(DraftProjection(items = listOf(item)))
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
            confirmDraft = { _, _ ->
                flow.value = DraftProjection(items = listOf(item), addError = addError)
                listOf(item.url)
            },
        )
        store.put("draft", draft)
        try {
            assertFalse(draft.confirm())
            assertEquals(addError, draft.state.value.addError)

            flow.value = DraftProjection(items = listOf(item), outputFolder = "/other", addError = null)
            assertNull(draft.state.value.addError)

            flow.value = DraftProjection(items = listOf(item), addError = addError)
            assertEquals(addError, draft.state.value.addError)
            assertTrue(draft.cancel())
            assertNull(draft.state.value.addError)
        } finally { store.clear() }
    }

    @Test fun removeDropsSingleUrlAndReparsesRemaining() = runBlocking {
        val calls = mutableListOf<Pair<String, List<Any?>>>()
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { name, args -> calls.add(name to args) },
            draftFlow = MutableStateFlow(
                DraftProjection(
                    items = listOf(
                        DraftItem(url = "https://example.test/a", isParsing = false),
                        DraftItem(url = "https://example.test/b", isParsing = false),
                    ),
                ),
            ),
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            draft.remove("https://example.test/a")
            assertEquals("https://example.test/b", draft.state.value.urls)
            assertEquals(listOf("parse" to listOf<Any?>("https://example.test/b", "main")), calls)
        } finally { store.clear() }
    }

    @Test fun externalDraftConfirmClearsConfirmedUrlsWhileKeepingUnparsedInput() = runBlocking {
        val flow = MutableStateFlow(
            DraftProjection(items = listOf(DraftItem(url = "https://example.test/taken.apk", isParsing = false))),
        )
        val store = ViewModelStore()
        val draft = DraftViewModel(
            send = { _, _ -> },
            draftFlow = flow,
            categoriesFlow = emptyFlow(),
        )
        store.put("draft", draft)
        try {
            assertEquals("https://example.test/taken.apk", draft.state.value.urls)
            flow.value = DraftProjection(items = emptyList())
            assertEquals("", draft.state.value.urls)

            flow.value = DraftProjection(items = listOf(DraftItem(url = "https://example.test/taken2.apk", isParsing = false)))
            draft.setUrls("https://example.test/taken2.apk\nhttps://example.test/typing.apk")
            flow.value = DraftProjection(items = emptyList())
            assertEquals("https://example.test/typing.apk", draft.state.value.urls)
        } finally { store.clear() }
    }
}
