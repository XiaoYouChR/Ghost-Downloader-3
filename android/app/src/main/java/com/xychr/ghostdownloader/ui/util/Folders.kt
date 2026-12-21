package com.xychr.ghostdownloader.ui.util

fun isValidOutputFolder(folder: String): Boolean = folder.isBlank() || folder.trim().startsWith("/")

