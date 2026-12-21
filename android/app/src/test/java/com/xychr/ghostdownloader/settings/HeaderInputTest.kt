package com.xychr.ghostdownloader.settings

import com.xychr.ghostdownloader.ui.components.settings.*

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertEquals
import org.junit.Test

class HeaderInputTest {
    @Test fun textRoundTripPreservesEmptyAndColonValues() {
        val entries = listOf(HeaderEntry("X-Empty", ""), HeaderEntry("Referer", "https://example.com:8080/a"))
        val result = parseHeaderText(toHeaderText(entries))
        assertTrue(result.isValid)
        assertEquals(entries, result.entries)
    }

    @Test fun textReportsEveryInvalidLineWithoutDiscardingIt() {
        val result = parseHeaderText("Accept: a\naccept: b\nmissing colon\nBad Name: c\n\nX-Ok: yes")
        assertEquals(listOf(2, 3, 4), result.invalidLines)
        assertEquals(5, result.entries.size)
    }

    @Test fun importReplacesMatchingNamesAndDeduplicatesIncoming() {
        val current = listOf(HeaderEntry("Accept", "old"), HeaderEntry("Cookie", "keep"))
        val incoming = listOf(HeaderEntry("accept", "mid"), HeaderEntry("Accept", "new"), HeaderEntry("X-Test", "added"))
        assertEquals(
            listOf(HeaderEntry("Cookie", "keep"), HeaderEntry("Accept", "new"), HeaderEntry("X-Test", "added")),
            buildMergedHeaders(current, incoming),
        )
        assertEquals("old", current[0].value)
    }

    @Test fun controlCharactersAreNotValidValues() {
        assertFalse(matchHeaderValue("a\nb"))
        assertFalse(matchHeaderValue("a\u0000b"))
        assertTrue(matchHeaderValue("a\tb"))
    }
    @Test
    fun matchNames() {
        listOf("User-Agent", "Accept", "X-Custom", " Sec-CH-UA ").forEach {
            assertTrue(it, matchHeaderName(it))
        }
        listOf("", " ", "Bad Name", "Name: value", "请求头", "Bad\r\nName").forEach {
            assertFalse(it, matchHeaderName(it))
        }
    }
}
