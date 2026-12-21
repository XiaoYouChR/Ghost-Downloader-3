package com.xychr.ghostdownloader.ui.util

fun <T> List<T>.toUniqueKeys(keyOf: (T) -> String): List<Pair<String, T>> {
    val counts = HashMap<String, Int>(size)
    return map { item ->
        val raw = keyOf(item)
        val seen = counts.merge(raw, 1, Int::plus) ?: 1
        (if (seen == 1) raw else "$raw#$seen") to item
    }
}
