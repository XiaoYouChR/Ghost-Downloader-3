package com.xychr.ghostdownloader.settings

import com.xychr.ghostdownloader.ui.components.settings.isValidSiteUrl
import com.xychr.ghostdownloader.ui.components.settings.toSiteUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SiteSettingRowsTest {
    @Test fun bareHostGetsHttpsAndDropsTrailingSlash() {
        assertEquals("https://gh-proxy.com", toSiteUrl("gh-proxy.com/"))
        assertEquals("https://hf-mirror.com/prefix", toSiteUrl("  https://hf-mirror.com/prefix///  "))
        assertEquals("http://127.0.0.1:8080", toSiteUrl("http://127.0.0.1:8080/"))
        assertEquals("", toSiteUrl("   "))
    }

    @Test fun blankInputIsAllowedToClearCustomSite() {
        assertTrue(isValidSiteUrl(""))
        assertTrue(isValidSiteUrl("   "))
    }

    @Test fun acceptsHttpAndHttpsSitesWithOptionalPath() {
        listOf(
            "gh-proxy.com",
            "https://gh-proxy.com/",
            "http://127.0.0.1:8080",
            "https://mirror.example.com/hf/",
        ).forEach {
            assertTrue(it, isValidSiteUrl(it))
        }
    }

    @Test fun rejectsUnsupportedSchemeQueryFragmentOrMalformedUrl() {
        listOf(
            "ftp://mirror.example.com",
            "https://mirror.example.com?a=1",
            "https://mirror.example.com#frag",
            "https://bad host.example.com",
            "https:///only-path",
        ).forEach {
            assertFalse(it, isValidSiteUrl(it))
        }
    }
}
