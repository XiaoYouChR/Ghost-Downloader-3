package com.xychr.ghostdownloader.ui.platform

import android.app.ActivityManager
import android.content.Context

private const val PREFS_NAME = "recents"
private const val KEY_EXCLUDED = "excluded"

fun loadExcludedFromRecents(context: Context): Boolean =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .getBoolean(KEY_EXCLUDED, false)

fun saveExcludedFromRecents(context: Context, isExcluded: Boolean) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit().putBoolean(KEY_EXCLUDED, isExcluded).apply()
    context.getSystemService(ActivityManager::class.java)
        .appTasks.forEach { it.setExcludeFromRecents(isExcluded) }
}

fun syncExcludedFromRecents(context: Context) {
    if (loadExcludedFromRecents(context)) {
        context.getSystemService(ActivityManager::class.java)
            .appTasks.forEach { it.setExcludeFromRecents(true) }
    }
}
