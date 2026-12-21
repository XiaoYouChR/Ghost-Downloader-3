package com.xychr.ghostdownloader.ui.platform

import android.app.DownloadManager
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Browser
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import com.xychr.ghostdownloader.model.TaskOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

private val SAFE_EXTENSION = Regex("[A-Za-z0-9]{1,8}")
private val ADM_HTTP_SCHEME = Regex("^h_ttp(s?)://", RegexOption.IGNORE_CASE)
private val HTTP_REFERER_SCHEME = Regex("^https?://", RegexOption.IGNORE_CASE)
private val EMBEDDED_URL = Regex("(?:(?:https?|ftps?|ed2k|thunder|flashget|qqdl)://|magnet:\\?)\\S+", RegexOption.IGNORE_CASE)

private val HEADER_CONTAINERS = listOf(
    Browser.EXTRA_HEADERS,
    "android.media.intent.extra.HTTP_HEADERS",
    "extra_headers",
    "headers",
    "request",
)

suspend fun parseIntent(
    intent: Intent,
    cacheDir: File,
    resolver: ContentResolver,
): List<TaskOptions> {
    if (intent.action == DownloadManager.ACTION_VIEW_DOWNLOADS) return emptyList()
    val dataUri = parseDataUri(intent.data, cacheDir, resolver)
    val streamUris = when (intent.action) {
        Intent.ACTION_SEND -> listOfNotNull(
            IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java),
        )
        Intent.ACTION_SEND_MULTIPLE ->
            IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        else -> emptyList()
    }.mapNotNull { parseDataUri(it, cacheDir, resolver) }
    val extras = intent.extras?.toMap().orEmpty()
    return parseIncoming(intent.action, dataUri, extras, streamUris)
}

fun parseIncoming(
    action: String?,
    dataUri: String?,
    extras: Map<String, Any?> = emptyMap(),
    streamUris: List<String> = emptyList(),
): List<TaskOptions> {
    if (action == DownloadManager.ACTION_VIEW_DOWNLOADS) return emptyList()

    val headers = parseHeaders(extras)
    val rawItems = mutableListOf<Pair<String, String>>()

    val urlList = toStringList(extras["url_list"])
    val nameList = toStringList(extras["url_list.filename"])
    urlList.forEachIndexed { index, rawUrl ->
        val url = rawUrl.trim()
        if (url.isNotEmpty()) {
            rawItems.add(url to nameList.getOrNull(index)?.trim().orEmpty())
        }
    }

    val admList = toFirstText(extras, "com.dv.get.ACTION_LIST_ADD")
    if (admList.isNotEmpty()) {
        rawItems.addAll(parseTextEntries(admList))
    }

    val sendEntries = toStringList(extras[Intent.EXTRA_TEXT]).flatMap(::parseTextEntries)
    if (action == Intent.ACTION_SEND || action == Intent.ACTION_SEND_MULTIPLE) {
        rawItems.addAll(sendEntries)
        if (!dataUri.isNullOrBlank()) rawItems.add(dataUri to "")
        streamUris.filter(String::isNotBlank).forEach { rawItems.add(it to "") }
    } else {
        if (!dataUri.isNullOrBlank()) rawItems.add(dataUri to "")
        if (rawItems.isEmpty()) rawItems.addAll(sendEntries)
    }

    if (rawItems.isEmpty()) return emptyList()

    val fallbackName = toFirstText(
        extras,
        "extra_filename",
        "com.android.extra.filename",
        "filename",
        "file_name",
        Intent.EXTRA_TITLE,
        "title",
    )

    val byUrl = LinkedHashMap<String, String>()
    for ((url, itemName) in rawItems) {
        val current = byUrl[url]
        if (current == null || (current.isEmpty() && itemName.isNotEmpty())) {
            byUrl[url] = itemName
        }
    }

    val singleUrl = byUrl.keys.singleOrNull()
    return byUrl.map { (url, itemName) ->
        val resolvedName = when {
            url.startsWith("file:") -> ""
            itemName.isNotEmpty() -> itemName
            singleUrl != null -> fallbackName
            else -> ""
        }
        TaskOptions(
            url = url,
            name = resolvedName,
            headers = headers.takeIf { it.isNotEmpty() },
        )
    }
}

private fun parseHeaders(extras: Map<String, Any?>): Map<String, String> {
    val headers = LinkedHashMap<String, String>()
    for (key in HEADER_CONTAINERS) {
        when (val raw = extras[key]) {
            is Map<*, *> -> raw.forEach { (k, v) ->
                if (k != null && v != null) setHeader(headers, k.toString(), v.toString())
            }
            is Array<*> -> parseHeaderList(headers, raw.mapNotNull { it?.toString() })
            is Iterable<*> -> parseHeaderList(headers, raw.mapNotNull { it?.toString() })
            is CharSequence -> parseHeaderLines(headers, raw.toString())
        }
    }

    val cookie = toFirstText(extras, "extra_cookies", "cookies", "cookie", "Cookie")
    if (cookie.isNotEmpty()) setHeader(headers, "Cookie", cookie)

    val referer = toFirstText(
        extras,
        "extra_referer",
        "referer",
        "referrer",
        "Referer",
        Intent.EXTRA_REFERRER,
        Intent.EXTRA_REFERRER_NAME,
    )
    if (referer.isNotEmpty()) {
        val normalizedReferer = toHeaderValue(referer)
        if (HTTP_REFERER_SCHEME.containsMatchIn(normalizedReferer)) {
            setHeader(headers, "Referer", normalizedReferer)
        }
    }

    val userAgent = toFirstText(extras, "extra_useragent", "user_agent", "userAgent", "user-agent", "User-Agent")
    if (userAgent.isNotEmpty()) setHeader(headers, "User-Agent", userAgent)

    val authorization = toFirstText(extras, "authorization", "Authorization")
    if (authorization.isNotEmpty()) setHeader(headers, "Authorization", authorization)

    return headers
}

private fun parseHeaderList(headers: MutableMap<String, String>, items: List<String>) {
    if (items.size >= 2 && items.size % 2 == 0 && items.indices.step(2).all { ":" !in items[it] }) {
        for (i in items.indices step 2) {
            setHeader(headers, items[i], items[i + 1])
        }
        return
    }
    items.forEach { parseHeaderLines(headers, it) }
}

private fun parseHeaderLines(headers: MutableMap<String, String>, text: String) {
    for (line in text.lines()) {
        val index = line.indexOf(':')
        if (index > 0) {
            setHeader(headers, line.substring(0, index), line.substring(index + 1))
        }
    }
}

private fun setHeader(headers: MutableMap<String, String>, rawName: String, rawValue: String) {
    val name = rawName.trim()
    val value = toHeaderValue(rawValue.trim())
    if (name.isEmpty() || value.isEmpty()) return
    headers.keys.removeAll { it.equals(name, ignoreCase = true) }
    headers[name] = value
}

private fun toHeaderValue(value: String): String =
    value.replace(ADM_HTTP_SCHEME) { "http${it.groupValues[1].lowercase()}://" }

private fun parseTextEntries(text: String): List<Pair<String, String>> =
    text.split("<line>", "\n", "\r\n")
        .map(String::trim)
        .filter(String::isNotEmpty)
        .flatMap { entry ->
            if ("<info>" in entry) {
                val parts = entry.split("<info>", limit = 2)
                val url = parts[0].trim()
                if (url.isEmpty()) emptyList() else listOf(url to parts.getOrNull(1)?.trim().orEmpty())
            } else {
                EMBEDDED_URL.findAll(entry).map { it.value to "" }.toList()
            }
        }

private fun toFirstText(extras: Map<String, Any?>, vararg keys: String): String {
    for (key in keys) {
        val value = extras[key]?.toString()?.trim().orEmpty()
        if (value.isNotEmpty()) return value
    }
    return ""
}

private fun toStringList(value: Any?): List<String> = when (value) {
    is CharSequence -> listOf(value.toString())
    is Array<*> -> value.mapNotNull { it?.toString() }
    is Iterable<*> -> value.mapNotNull { it?.toString() }
    else -> emptyList()
}

private fun Bundle.toMap(): Map<String, Any?> = keySet().associateWith { key ->
    @Suppress("DEPRECATION")
    when (val value = get(key)) {
        is Bundle -> value.toMap()
        else -> value
    }
}

// 副本不删：m3u8 任务每次运行都要重读本地清单
suspend fun stageContentUri(uri: Uri, cacheDir: File, resolver: ContentResolver): String? =
    withContext(Dispatchers.IO) {
        runCatching {
            val extension = probeDisplayName(uri, resolver)?.substringAfterLast('.', "")
                ?.takeIf(SAFE_EXTENSION::matches) ?: return@runCatching null
            val input = resolver.openInputStream(uri) ?: return@runCatching null
            val dest = File.createTempFile("opened", ".$extension", cacheDir)
            input.use { dest.outputStream().use(it::copyTo) }
            Uri.fromFile(dest).toString()
        }.getOrNull()
    }

private suspend fun parseDataUri(uri: Uri?, cacheDir: File, resolver: ContentResolver): String? {
    if (uri == null) return null
    return when (uri.scheme) {
        "content" -> stageContentUri(uri, cacheDir, resolver)
        "file", "ghostdownloader" -> null
        else -> uri.toString()
    }
}

private fun probeDisplayName(uri: Uri, resolver: ContentResolver): String? =
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
    }
