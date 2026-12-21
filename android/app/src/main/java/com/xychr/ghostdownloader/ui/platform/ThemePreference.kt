package com.xychr.ghostdownloader.ui.platform

import android.app.UiModeManager
import android.content.Context
import android.os.Build
import androidx.compose.runtime.compositionLocalOf

enum class ThemeMode { SYSTEM, LIGHT, DARK }

val LocalSetThemeMode = compositionLocalOf<(ThemeMode) -> Unit> { {} }

private const val PREFS_NAME = "theme"
private const val KEY_MODE = "mode"

fun loadThemeMode(context: Context): ThemeMode {
    val name = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .getString(KEY_MODE, null)
    return ThemeMode.entries.firstOrNull { it.name == name } ?: ThemeMode.SYSTEM
}

fun saveThemeMode(context: Context, mode: ThemeMode) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit().putString(KEY_MODE, mode.name).apply()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        context.getSystemService(UiModeManager::class.java).setApplicationNightMode(
            when (mode) {
                ThemeMode.SYSTEM -> UiModeManager.MODE_NIGHT_AUTO
                ThemeMode.LIGHT -> UiModeManager.MODE_NIGHT_NO
                ThemeMode.DARK -> UiModeManager.MODE_NIGHT_YES
            },
        )
    }
}
