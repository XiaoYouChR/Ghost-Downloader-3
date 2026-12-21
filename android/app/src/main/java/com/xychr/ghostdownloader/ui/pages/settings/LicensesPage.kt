package com.xychr.ghostdownloader.ui.pages.settings

import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import com.xychr.ghostdownloader.R
import com.xychr.ghostdownloader.ui.components.settings.ActionSettingRow
import com.xychr.ghostdownloader.ui.components.settings.InfoSettingRow
import com.xychr.ghostdownloader.ui.components.settings.LoadingRow
import com.xychr.ghostdownloader.ui.components.settings.SettingSection
import com.xychr.ghostdownloader.ui.components.settings.SettingsScaffold
import com.xychr.ghostdownloader.ui.platform.openUrl
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private data class BundledLicense(
    val name: String,
    val license: String,
    val files: List<String>,
)

private data class Library(
    val name: String,
    val license: String,
    val url: String,
)

private val BUNDLED_LICENSES = listOf(
    BundledLicense(
        name = "AndroidLiquidGlass / BiliTools",
        license = "Apache-2.0 / GPL-3.0",
        files = listOf(
            "licenses/liquid-bottom-bar.txt",
            "licenses/AndroidLiquidGlass-Apache-2.0.txt",
        ),
    ),
    BundledLicense(
        name = "Google Material Symbols",
        license = "Apache-2.0",
        files = listOf(
            "licenses/material-symbols.txt",
            "licenses/MaterialSymbols-Apache-2.0.txt",
        ),
    ),
)

private val LIBRARIES = listOf(
    Library("Jetpack Compose & AndroidX", "Apache-2.0", "https://developer.android.com/jetpack"),
    Library("Kotlin & kotlinx", "Apache-2.0", "https://github.com/JetBrains/kotlin"),
    Library("Kyant0 Backdrop", "Apache-2.0", "https://github.com/Kyant0/AndroidLiquidGlass"),
    Library("Multiplatform Markdown Renderer", "Apache-2.0", "https://github.com/mikepenz/multiplatform-markdown-renderer"),
    Library("ZXing Core", "Apache-2.0", "https://github.com/zxing/zxing"),
    Library("Chaquopy", "MIT", "https://github.com/chaquo/chaquopy"),
    Library("Python", "PSF-2.0", "https://www.python.org/"),
    Library("libtorrent", "BSD-3-Clause", "https://github.com/arvidn/libtorrent"),
    Library("wreq", "Apache-2.0", "https://github.com/0x676e67/wreq"),
    Library("Loguru", "MIT", "https://github.com/Delgan/loguru"),
    Library("aioftp", "Apache-2.0", "https://github.com/aio-libs/aioftp"),
    Library("websockets", "BSD-3-Clause", "https://github.com/python-websockets/websockets"),
    Library("certifi", "MPL-2.0", "https://github.com/certifi/python-certifi"),
)

@Composable
fun LicensesPage(onBack: () -> Unit) {
    val context = LocalContext.current
    var viewing by remember { mutableStateOf<BundledLicense?>(null) }

    SettingsScaffold(stringResource(R.string.settings_licenses), onBack) {
        SettingSection(title = stringResource(R.string.settings_licenses_app)) {
            InfoSettingRow(
                title = stringResource(R.string.app_name),
                subtitle = "GNU General Public License v3.0",
            )
        }

        SettingSection(title = stringResource(R.string.settings_licenses_bundled)) {
            BUNDLED_LICENSES.forEach { entry ->
                ActionSettingRow(
                    title = entry.name,
                    subtitle = entry.license,
                    onClick = { viewing = entry },
                )
            }
        }

        SettingSection(title = stringResource(R.string.settings_licenses_libraries)) {
            LIBRARIES.forEach { library ->
                ActionSettingRow(
                    title = library.name,
                    subtitle = library.license,
                    onClick = { context.openUrl(library.url) },
                )
            }
        }
    }

    viewing?.let { entry ->
        val content by produceState<String?>(null, entry) {
            value = withContext(Dispatchers.IO) {
                entry.files.joinToString("\n\n") { path ->
                    context.assets.open(path).bufferedReader().use { it.readText().trim() }
                }
            }
        }
        AlertDialog(
            onDismissRequest = { viewing = null },
            title = { Text(entry.name) },
            text = {
                val text = content
                if (text == null) {
                    LoadingRow()
                } else {
                    Text(
                        text = text,
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        modifier = Modifier.verticalScroll(rememberScrollState()),
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = { viewing = null }) {
                    Text(stringResource(R.string.action_close))
                }
            },
        )
    }
}
