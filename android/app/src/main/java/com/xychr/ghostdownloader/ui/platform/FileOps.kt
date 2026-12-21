package com.xychr.ghostdownloader.ui.platform

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.DocumentsContract
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.core.content.FileProvider
import com.xychr.ghostdownloader.R
import java.io.File

/**
 * 构建与启动分开：通知的动作只能是 PendingIntent，拿不到"启动失败再退回"的机会，
 * 所以"怎么打开一个下载产物"这段知识必须能脱离启动单独取用。
 */
fun Context.taskFileIntent(path: String): Intent? {
    val file = File(path)
    val uri = toContentUri(file) ?: return null
    return Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, file.toMimeType())
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
}

private fun Context.toContentUri(file: File): Uri? {
    if (!file.isFile) return null
    return try {
        FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
    } catch (error: IllegalArgumentException) {
        null
    }
}

private fun File.toMimeType(): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension.lowercase()) ?: "*/*"

fun Context.folderIntent(folder: String): Intent {
    val primary = Environment.getExternalStorageDirectory().absolutePath
    val documentId = when {
        folder == primary || folder.startsWith("$primary/") ->
            "primary:${folder.removePrefix(primary).trim('/')}"
        folder.startsWith("/storage/") -> {
            val rest = folder.removePrefix("/storage/")
            val volume = rest.substringBefore('/')
            val relative = rest.substringAfter('/', "")
            "$volume:$relative"
        }
        else -> "primary:${folder.trim('/')}"
    }
    val documentUri = DocumentsContract.buildDocumentUri(EXTERNAL_STORAGE_AUTHORITY, documentId)
    return Intent(Intent.ACTION_VIEW)
        .setDataAndType(documentUri, DocumentsContract.Document.MIME_TYPE_DIR)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
}

fun Context.openTaskFile(path: String) {
    val intent = taskFileIntent(path)
    if (intent == null || !start(intent)) {
        Toast.makeText(this, R.string.task_file_unavailable, Toast.LENGTH_LONG).show()
    }
}

fun Context.shareTaskFile(path: String): Boolean {
    val file = File(path)
    val uri = toContentUri(file) ?: return false
    val send = Intent(Intent.ACTION_SEND)
        .setType(file.toMimeType())
        .putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    return start(Intent.createChooser(send, null))
}

fun Context.openFolder(folder: String) {
    val intent = folderIntent(folder)
    if (start(intent)) return
    if (start(Intent(Intent.ACTION_VIEW).setDataAndType(intent.data, "*/*"))) return
    Toast.makeText(this, R.string.task_folder_unavailable, Toast.LENGTH_LONG).show()
}

fun Context.exportExtensionCrx(uri: Uri) {
    checkNotNull(contentResolver.openOutputStream(uri)).use { output ->
        assets.open("chrome_extension.crx").use { it.copyTo(output) }
    }
}
