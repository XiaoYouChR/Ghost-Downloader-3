package com.xychr.ghostdownloader.ui.platform

import android.app.LocaleManager
import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import android.os.Build
import android.os.LocaleList
import java.util.Locale

private const val PREFS_NAME = "language"
private const val KEY_TAG = "tag"

fun loadLanguageTag(context: Context): String? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val locales = context.getSystemService(LocaleManager::class.java).applicationLocales
        return if (locales.isEmpty) null else locales.get(0)?.toLanguageTag()
    }
    return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .getString(KEY_TAG, null)
}

fun saveLanguageTag(context: Context, tag: String?) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.getSystemService(LocaleManager::class.java).applicationLocales =
            if (tag == null) LocaleList.getEmptyLocaleList() else LocaleList.forLanguageTags(tag)
        return
    }
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit().apply {
            if (tag == null) remove(KEY_TAG) else putString(KEY_TAG, tag)
        }.apply()
}

fun systemLanguageName(): String {
    val locale = Resources.getSystem().configuration.locales[0]
    return locale.getDisplayName(locale)
}

// 中文的本地名称分不出简繁，单独写
private val chineseNames = mapOf(
    "zh-CN" to "简体中文",
    "zh-TW" to "繁體中文（台灣）",
    "zh-HK" to "繁體中文（香港）",
)

fun toLanguageName(tag: String): String {
    chineseNames[tag]?.let { return it }
    val locale = Locale.forLanguageTag(tag)
    return locale.getDisplayName(locale).replaceFirstChar { it.titlecase(locale) }
}

fun buildLocalizedContext(base: Context): Context {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return base
    val tag = base.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(KEY_TAG, null)
    if (tag == null) {
        Locale.setDefault(Resources.getSystem().configuration.locales[0])
        return base
    }
    val locale = Locale.forLanguageTag(tag)
    Locale.setDefault(locale)
    val config = Configuration(base.resources.configuration)
    config.setLocale(locale)
    config.setLocales(LocaleList(locale))
    return base.createConfigurationContext(config)
}
