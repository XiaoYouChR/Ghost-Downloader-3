package com.xychr.ghostdownloader.ui.platform

import android.net.Uri
import android.os.Environment
import android.provider.DocumentsContract

const val EXTERNAL_STORAGE_AUTHORITY = "com.android.externalstorage.documents"

// SAF content:// → 裸路径；引擎走 java.io.File，写盘靠 MANAGE_EXTERNAL_STORAGE。
internal fun toExternalPath(documentId: String, primaryRoot: String): String {
    val volume = documentId.substringBefore(':')
    val relative = documentId.substringAfter(':', "")
    val base = if (volume == "primary") primaryRoot else "/storage/$volume"
    return if (relative.isEmpty()) base else "$base/$relative"
}

internal fun toLocalPath(authority: String?, documentId: String, primaryRoot: String): String? = when {
    documentId.startsWith("raw:") -> documentId.removePrefix("raw:").takeIf { it.startsWith("/") }
    authority == EXTERNAL_STORAGE_AUTHORITY -> toExternalPath(documentId, primaryRoot)
    else -> null
}

fun Uri.toFolderPath(): String =
    toExternalPath(
        DocumentsContract.getTreeDocumentId(this),
        Environment.getExternalStorageDirectory().absolutePath,
    )

fun Uri.toFilePath(): String? {
    val documentId = runCatching { DocumentsContract.getDocumentId(this) }.getOrNull() ?: return null
    return toLocalPath(
        authority,
        documentId,
        Environment.getExternalStorageDirectory().absolutePath,
    )
}

fun defaultDownloadFolder(): String =
    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).absolutePath
