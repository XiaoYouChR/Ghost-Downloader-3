package com.xychr.ghostdownloader.bridge

import com.xychr.ghostdownloader.model.TaskOptions
import com.xychr.ghostdownloader.ui.pages.settings.IdentityPreset
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BridgeTest {

    private fun capturePayload(send: suspend (Bridge) -> Unit): String {
        var sent: String? = null
        val target = Bridge(
            call = { _, args -> sent = args.first() as String; null },
            flows = BridgeFlows(),
        )
        runTest { send(target) }
        return checkNotNull(sent)
    }

    @Test fun encodePreservesInheritedIdentityPresetFields() {
        val raw = capturePayload { target ->
            target.invoke(
                "addIdentityPreset",
                target.encode(IdentityPreset(name = "Custom", hosts = listOf("*.example.com"))),
            )
        }
        val body = Json.parseToJsonElement(raw).jsonObject

        assertEquals("", body.getValue("clientProfile").jsonPrimitive.content)
        assertEquals("", body.getValue("userAgent").jsonPrimitive.content)
        assertEquals("true", body.getValue("isEnabled").jsonPrimitive.content)
        assertTrue("hosts" in body)
    }

    @Test fun encodeOmitsNullTaskOptionsFields() {
        val raw = capturePayload { target ->
            target.invoke(
                "applyDraftEdit",
                target.encode(TaskOptions(outputFolder = "/downloads", clientProfile = "")),
            )
        }
        val body = Json.parseToJsonElement(raw).jsonObject

        assertEquals("", body.getValue("clientProfile").jsonPrimitive.content)
        assertFalse("headers" in body)
        assertFalse("userAgent" in body)
        assertFalse("url" in body)
        assertFalse("subworkerCount" in body)
    }
}
