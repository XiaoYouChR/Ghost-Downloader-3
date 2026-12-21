package com.xychr.ghostdownloader.ui.components.settings

import kotlinx.serialization.Serializable

@Serializable
data class HeaderEntry(val name: String, val value: String)

data class HeaderParse(val entries: List<HeaderEntry>, val invalidLines: List<Int>) {
    val isValid: Boolean get() = invalidLines.isEmpty()
}

fun matchHeaderName(name: String): Boolean =
    name.trim().isNotEmpty() && name.trim().all {
        it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it in "!#$%&'*+-.^_`|~"
    }

fun matchHeaderValue(value: String): Boolean = value.none { it.code < 32 && it != '\t' || it.code == 127 }

fun parseHeaderText(text: String): HeaderParse {
    val entries = mutableListOf<HeaderEntry>()
    val invalid = mutableListOf<Int>()
    val names = mutableSetOf<String>()
    text.lines().forEachIndexed { index, line ->
        if (line.isBlank()) return@forEachIndexed
        val colon = line.indexOf(':')
        val name = line.substringBefore(':').trim()
        val value = if (colon >= 0) line.substring(colon + 1).trim() else ""
        if (colon < 1 || !matchHeaderName(name) || !matchHeaderValue(value) || !names.add(name.lowercase())) {
            invalid += index + 1
        }
        entries += HeaderEntry(name, value)
    }
    return HeaderParse(entries, invalid)
}

fun toHeaderText(entries: List<HeaderEntry>): String = entries.joinToString("\n") { "${it.name}: ${it.value}" }

fun matchHeaderEntries(entries: List<HeaderEntry>): Boolean = entries.all {
    matchHeaderName(it.name) && matchHeaderValue(it.value)
} && entries.map { it.name.trim().lowercase() }.distinct().size == entries.size

fun buildMergedHeaders(current: List<HeaderEntry>, incoming: List<HeaderEntry>): List<HeaderEntry> {
    val deduped = LinkedHashMap<String, HeaderEntry>()
    for (entry in incoming) {
        val key = entry.name.trim().lowercase()
        deduped.remove(key)
        deduped[key] = entry
    }
    return current.filterNot { it.name.trim().lowercase() in deduped } + deduped.values
}
