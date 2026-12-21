package com.xychr.ghostdownloader

import com.xychr.ghostdownloader.features.bittorrent_pack.BtPeer
import com.xychr.ghostdownloader.features.bittorrent_pack.BtPeerSort
import com.xychr.ghostdownloader.features.bittorrent_pack.BtTracker
import com.xychr.ghostdownloader.features.bittorrent_pack.BtTrackerSort
import com.xychr.ghostdownloader.features.bittorrent_pack.sortPeers
import com.xychr.ghostdownloader.features.bittorrent_pack.sortTrackers
import com.xychr.ghostdownloader.features.ed2k_pack.Ed2kSource
import com.xychr.ghostdownloader.features.ed2k_pack.Ed2kSourceSort
import com.xychr.ghostdownloader.features.ed2k_pack.sortSources
import com.xychr.ghostdownloader.features.m3u8_pack.addMissingKids
import com.xychr.ghostdownloader.features.m3u8_pack.parseDecryptionKeys
import com.xychr.ghostdownloader.features.m3u8_pack.toRecordLimit
import com.xychr.ghostdownloader.ui.platform.EXTERNAL_STORAGE_AUTHORITY
import com.xychr.ghostdownloader.ui.platform.toLocalPath
import com.xychr.ghostdownloader.ui.util.toUniqueKeys
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PackTaskUiTest {

    @Test fun recordLimitFormatsValidDurationAndRejectsInvalid() {
        assertEquals("", toRecordLimit("   "))
        assertEquals("", toRecordLimit("00:00:00"))
        assertEquals("01:05:09", toRecordLimit("1:5:9"))
        assertEquals("99:59:59", toRecordLimit("99:59:59"))

        assertNull(toRecordLimit("10:00"))
        assertNull(toRecordLimit("01:60:00"))
        assertNull(toRecordLimit("01:00:60"))
        assertNull(toRecordLimit("100:00:00"))
        assertNull(toRecordLimit("abc"))
    }

    @Test fun addMissingKidsDeduplicatesCaseInsensitively() {
        val result = addMissingKids(
            existing = listOf("aabbcc:112233"),
            kids = listOf("AABBCC", "ddeeff", " "),
        )
        assertEquals(listOf("aabbcc:112233", "ddeeff:"), result)
    }

    @Test fun parseDecryptionKeysDropsIncompletePairs() {
        val result = parseDecryptionKeys("kid1:key1\nkid2:\n:key3\nrawkey\n   ")
        assertEquals(listOf("kid1:key1", "rawkey"), result)
    }

    @Test fun trackersSortWithStableTieBreaker() {
        val trackers = listOf(
            BtTracker(url = "udp://b", seeds = 5, leeches = 2, peers = 10),
            BtTracker(url = "udp://a", seeds = 5, leeches = 8, peers = 4),
            BtTracker(url = "udp://c", seeds = 12, leeches = 1, peers = 20),
        )
        assertEquals(
            listOf("udp://c", "udp://a", "udp://b"),
            sortTrackers(trackers, BtTrackerSort.SEEDS).map(BtTracker::url),
        )
        assertEquals(
            listOf("udp://a", "udp://b", "udp://c"),
            sortTrackers(trackers, BtTrackerSort.LEECHES).map(BtTracker::url),
        )
        assertEquals(
            listOf("udp://c", "udp://b", "udp://a"),
            sortTrackers(trackers, BtTrackerSort.PEERS).map(BtTracker::url),
        )
    }

    @Test fun peersSortByRateAndProgressWithStableOrder() {
        val peers = listOf(
            BtPeer(host = "2.2.2.2", port = 6881, downloadRate = 100, uploadRate = 50, progress = 0.9),
            BtPeer(host = "1.1.1.1", port = 6881, downloadRate = 100, uploadRate = 50, progress = 0.2),
            BtPeer(host = "3.3.3.3", port = 6881, downloadRate = 0, uploadRate = 500, progress = 1.0),
        )
        assertEquals(
            listOf("1.1.1.1", "2.2.2.2", "3.3.3.3"),
            sortPeers(peers, BtPeerSort.DOWNLOAD).map(BtPeer::host),
        )
        assertEquals(
            listOf("3.3.3.3", "1.1.1.1", "2.2.2.2"),
            sortPeers(peers, BtPeerSort.UPLOAD).map(BtPeer::host),
        )
        assertEquals(
            listOf("3.3.3.3", "2.2.2.2", "1.1.1.1"),
            sortPeers(peers, BtPeerSort.PROGRESS).map(BtPeer::host),
        )
    }

    @Test fun sourcesSortByStatusRankAndSpeed() {
        val sources = listOf(
            Ed2kSource(address = "h1", status = "held", downloadRate = 0),
            Ed2kSource(address = "q20", status = "queued", rank = 20),
            Ed2kSource(address = "t1", status = "transferring", downloadRate = 500),
            Ed2kSource(address = "q5", status = "queued", rank = 5),
        )
        assertEquals(
            listOf("t1", "q5", "q20", "h1"),
            sortSources(sources, Ed2kSourceSort.STATUS).map(Ed2kSource::address),
        )
        assertEquals(
            listOf("t1", "q20", "q5", "h1"),
            sortSources(sources, Ed2kSourceSort.DOWNLOAD).map(Ed2kSource::address),
        )
    }

    @Test fun uniqueKeysKeepDistinctItemsUnchangedAndDisambiguateDuplicates() {
        val keyed = listOf("a", "b", "a", "a").toUniqueKeys { it }
        assertEquals(listOf("a", "b", "a#2", "a#3"), keyed.map { it.first })
    }

    @Test fun localPathHandlesPrimaryVolumeRawAndRejectsUnknown() {
        assertEquals(
            "/storage/emulated/0/Download/keys.txt",
            toLocalPath(EXTERNAL_STORAGE_AUTHORITY, "primary:Download/keys.txt", "/storage/emulated/0"),
        )
        assertEquals(
            "/storage/ABCD-1234/keys.txt",
            toLocalPath(EXTERNAL_STORAGE_AUTHORITY, "ABCD-1234:keys.txt", "/storage/emulated/0"),
        )
        assertEquals(
            "/storage/emulated/0/Download/keys.txt",
            toLocalPath(
                "com.android.providers.downloads.documents",
                "raw:/storage/emulated/0/Download/keys.txt",
                "/storage/emulated/0",
            ),
        )
        assertNull(toLocalPath("com.google.android.apps.docs.storage", "doc:123", "/storage/emulated/0"))
        assertNull(toLocalPath("com.android.providers.downloads.documents", "msf:42", "/storage/emulated/0"))
    }
}
