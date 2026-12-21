package com.xychr.ghostdownloader

import android.app.DownloadManager
import android.content.Intent
import android.provider.Browser
import com.xychr.ghostdownloader.model.TaskOptions
import com.xychr.ghostdownloader.ui.platform.parseIncoming
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class IntentUrlsTest {

    @Test fun parsesBrowserViewIntentWithHeadersAndFilename() {
        val result = parseIncoming(
            action = Intent.ACTION_VIEW,
            dataUri = "https://example.test/release.apk",
            extras = mapOf(
                Browser.EXTRA_HEADERS to mapOf("X-Custom" to "42"),
                "extra_cookies" to "sid=abc",
                "extra_referer" to "https://example.test/downloads",
                "extra_useragent" to "MobileBrowser/1.0",
                "extra_filename" to "GhostDownloader.apk",
            ),
        )
        assertEquals(
            listOf(
                TaskOptions(
                    url = "https://example.test/release.apk",
                    name = "GhostDownloader.apk",
                    headers = mapOf(
                        "X-Custom" to "42",
                        "Cookie" to "sid=abc",
                        "Referer" to "https://example.test/downloads",
                        "User-Agent" to "MobileBrowser/1.0",
                    ),
                ),
            ),
            result,
        )
    }

    @Test fun parses1dmUrlListAndAlternatingHeaders() {
        val result = parseIncoming(
            action = Intent.ACTION_VIEW,
            dataUri = null,
            extras = mapOf(
                "url_list" to arrayListOf("https://example.test/1.mp4", "https://example.test/2.mp4"),
                "url_list.filename" to arrayListOf("ep1.mp4", "ep2.mp4"),
                "headers" to arrayOf("Referer", "https://example.test/", "Cookie", "token=xyz"),
            ),
        )
        val expectedHeaders = mapOf("Referer" to "https://example.test/", "Cookie" to "token=xyz")
        assertEquals(
            listOf(
                TaskOptions(url = "https://example.test/1.mp4", name = "ep1.mp4", headers = expectedHeaders),
                TaskOptions(url = "https://example.test/2.mp4", name = "ep2.mp4", headers = expectedHeaders),
            ),
            result,
        )
    }

    @Test fun parsesAdmActionListAndNormalizesEscapedHttpHeaders() {
        val result = parseIncoming(
            action = Intent.ACTION_MAIN,
            dataUri = null,
            extras = mapOf(
                "com.dv.get.ACTION_LIST_ADD" to "https://example.test/a.zip<info>archive_a.zip<line>https://example.test/b.zip<info>archive_b.zip",
                "android.media.intent.extra.HTTP_HEADERS" to listOf("Referer: h_ttps://example.test/page"),
            ),
        )
        val expectedHeaders = mapOf("Referer" to "https://example.test/page")
        assertEquals(
            listOf(
                TaskOptions(url = "https://example.test/a.zip", name = "archive_a.zip", headers = expectedHeaders),
                TaskOptions(url = "https://example.test/b.zip", name = "archive_b.zip", headers = expectedHeaders),
            ),
            result,
        )
    }

    @Test fun parsesViaSendIntentAndIgnoresNonHttpReferrer() {
        val result = parseIncoming(
            action = Intent.ACTION_SEND,
            dataUri = null,
            extras = mapOf(
                Intent.EXTRA_TEXT to "https://example.test/via.bin",
                Intent.EXTRA_REFERRER to "android-app://mark.via",
            ),
        )
        assertEquals(
            listOf(TaskOptions(url = "https://example.test/via.bin")),
            result,
        )
    }

    @Test fun extractsUrlFromSharedTextWithTitleAndDescription() {
        val result = parseIncoming(
            action = Intent.ACTION_SEND,
            dataUri = null,
            extras = mapOf(
                Intent.EXTRA_TEXT to "【测试标题】\n分享链接 https://example.test/video.mp4 快来看看",
            ),
        )
        assertEquals(
            listOf(TaskOptions(url = "https://example.test/video.mp4")),
            result,
        )
    }

    @Test fun doesNotApplyExtraTitleToLocalCachedFileUri() {
        val result = parseIncoming(
            action = Intent.ACTION_VIEW,
            dataUri = "file:///data/user/0/com.xychr.ghostdownloader/cache/opened123.torrent",
            extras = mapOf(Intent.EXTRA_TITLE to "ubuntu.torrent"),
        )
        assertEquals(
            listOf(TaskOptions(url = "file:///data/user/0/com.xychr.ghostdownloader/cache/opened123.torrent", name = "")),
            result,
        )
    }

    @Test fun parsesSharedFileStreamUris() {
        val result = parseIncoming(
            action = Intent.ACTION_SEND_MULTIPLE,
            dataUri = null,
            streamUris = listOf(
                "file:///data/user/0/com.xychr.ghostdownloader/cache/a.torrent",
                "file:///data/user/0/com.xychr.ghostdownloader/cache/b.m3u8",
            ),
        )
        assertEquals(
            listOf(
                TaskOptions(url = "file:///data/user/0/com.xychr.ghostdownloader/cache/a.torrent"),
                TaskOptions(url = "file:///data/user/0/com.xychr.ghostdownloader/cache/b.m3u8"),
            ),
            result,
        )
    }

    @Test fun viewDownloadsActionProducesNoIncomingDownloads() {
        val result = parseIncoming(
            action = DownloadManager.ACTION_VIEW_DOWNLOADS,
            dataUri = "https://example.test/ignored.zip",
            extras = mapOf(Intent.EXTRA_TEXT to "https://example.test/ignored.zip"),
        )
        assertTrue(result.isEmpty())
    }
}
