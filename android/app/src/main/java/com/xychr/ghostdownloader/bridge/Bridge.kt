package com.xychr.ghostdownloader.bridge

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json

@JvmInline
value class Encoded(@PublishedApi internal val value: String)

lateinit var bridge: Bridge
    private set

fun createBridge(
    call: suspend (String, Array<out Any?>) -> String?,
    flows: BridgeFlows,
): Bridge {
    bridge = Bridge(call, flows)
    return bridge
}

class Bridge(
    private val call: suspend (String, Array<out Any?>) -> String?,
    @PublishedApi internal val flows: BridgeFlows,
) {
    @OptIn(ExperimentalSerializationApi::class)
    @PublishedApi internal val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    @PublishedApi internal suspend fun request(name: String, vararg args: Any?): String? {
        val unwrapped = Array(args.size) { i -> val a = args[i]; if (a is Encoded) a.value else a }
        return withContext(Dispatchers.IO) { call(name, unwrapped) }
    }

    suspend inline fun <reified T> query(name: String, vararg args: Any?): T =
        withContext(Dispatchers.IO) { json.decodeFromString(request(name, *args) ?: "null") }

    suspend fun invoke(name: String, vararg args: Any?) {
        request(name, *args)
    }

    inline fun <reified T> observe(key: String): Flow<T> =
        flows.observe(key).conflate().map { json.decodeFromString<T>(it) }.flowOn(Dispatchers.Default)

    inline fun <reified T> observeEvent(key: String): Flow<T> =
        flows.observeEvent(key).map { json.decodeFromString<T>(it) }.flowOn(Dispatchers.Default)

    inline fun <reified T> encode(value: T): Encoded = Encoded(json.encodeToString(value))
}
