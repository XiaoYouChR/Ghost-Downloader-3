import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.chaquopy)
}

val engineVersion = file("../../app/config/constants.py").readLines()
    .first { it.startsWith("VERSION") }
    .substringAfter('"').substringBefore('"')

val uvLock = file("../../uv.lock").readText()
fun lockedVersion(name: String) =
    Regex("""name = "$name"\r?\nversion = "([^"]+)"""").find(uvLock)!!.groupValues[1]

val signing = Properties().apply {
    rootProject.file("keystore.properties").takeIf(File::exists)?.inputStream()?.use(::load)
}

android {
    namespace = "com.xychr.ghostdownloader"
    compileSdk {
        version = release(37)
    }

    defaultConfig {
        applicationId = "com.xychr.ghostdownloader"
        minSdk = 28
        targetSdk = 37
        versionName = engineVersion
        versionCode = (engineVersion.substringBefore('-').split('.').map(String::toInt) + listOf(0, 0))
            .let { (major, minor, patch) -> major * 10000 + minor * 100 + patch }

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        // 语言列表跟着 Crowdin 下载的 values-*/strings.xml 走，加语言不必改代码
        val languageTags = file("src/main/res").listFiles().orEmpty()
            .filter { it.name.startsWith("values-") && it.resolve("strings.xml").exists() }
            .map { it.name.removePrefix("values-").replace("-r", "-") }
            // 资源文件夹沿用 Java 的旧代码 in，系统返回的语言标签是 id
            .map { if (it.startsWith("in-")) "id" + it.removePrefix("in") else it }
            .sorted()
        buildConfigField(
            "String[]", "LANGUAGE_TAGS",
            (listOf("zh-CN") + languageTags).joinToString(prefix = "{", postfix = "}") { "\"$it\"" },
        )

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    signingConfigs {
        create("release") {
            storeFile = signing.getProperty("storeFile")?.let(rootProject::file)
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
            enableV1Signing = false
            enableV2Signing = true
            enableV3Signing = true
        }
    }

    buildTypes {
        release {
            optimization {
                enable = true
            }
            signingConfig = signingConfigs.getByName("release").takeIf { it.storeFile != null }
        }
        create("benchmark") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += "release"
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    composeCompiler {
        val isReporting = providers.gradleProperty("composeCompilerReports").orNull == "true"
        if (isReporting) {
            reportsDestination = layout.buildDirectory.dir("compose-reports")
        }
    }
    androidResources {
        generateLocaleConfig = true
    }
}

val syncEngineSource = tasks.register<Sync>("syncEngineSource") {
    from("../../app") {
        include("**/*.py")
        exclude("view/**")
        exclude("startup.py")
        exclude("signal_bus.py")
        exclude("cli.py")
        exclude("config/cfg.py")
        exclude("config/paths.py")
        exclude("platform/application.py")
        exclude("platform/cli_install.py")
        exclude("platform/desktop.py")
        exclude("platform/desktop_keepalive.py")
        exclude("platform/desktop_notification.py")
        exclude("platform/file_association.py")
        exclude("platform/hidden_subprocess.py")
        exclude("platform/instance.py")
        exclude("platform/run_at_login.py")
        exclude("platform/url_scheme.py")
        exclude("platform/windows.py")
        exclude("services/plan.py")
    }
    into(layout.buildDirectory.dir("python-engine/app"))
}

val androidPacks = listOf(
    "http_pack", "ftp_pack", "github_pack", "huggingface_pack", "arxiv_pack", "bittorrent_pack",
    "ed2k_pack", "ffmpeg_pack", "m3u8_pack", "yt_dlp_pack", "bili_pack", "zip_pack",
    "wrapped_link_pack",
)

val syncFeatureSource = tasks.register<Sync>("syncFeatureSource") {
    androidPacks.forEach { pack ->
        from("../../features/$pack") {
            include("**/*.py", "manifest.toml", "lists/**")
            exclude("cards.py", "setting_cards.py")
            exclude("web_tracker/card.py", "web_tracker/dialog.py")
            into(pack)
        }
    }
    into(layout.buildDirectory.dir("python-engine/features"))
    val initFile = layout.buildDirectory.file("python-engine/features/__init__.py")
    doLast {
        initFile.get().asFile.apply {
            parentFile.mkdirs()
            writeText("")
        }
    }
}

abstract class CopyExtensionCrx : DefaultTask() {
    @get:InputFile
    abstract val crx: RegularFileProperty

    @get:OutputDirectory
    abstract val outputDirectory: DirectoryProperty

    @TaskAction
    fun copy() {
        crx.get().asFile.copyTo(outputDirectory.file("chrome_extension.crx").get().asFile, overwrite = true)
    }
}

val copyExtensionCrx = tasks.register<CopyExtensionCrx>("copyExtensionCrx") {
    crx.set(layout.projectDirectory.file("../../app/assets/chrome_extension.crx"))
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(copyExtensionCrx, CopyExtensionCrx::outputDirectory)
    }
}

tasks.configureEach {
    if (name.contains("Python") && name.contains("merge", ignoreCase = true)) {
        dependsOn(syncEngineSource, syncFeatureSource)
    }
}

chaquopy {
    defaultConfig {
        version = "3.14"
        buildPython(System.getenv("BUILD_PYTHON") ?: "python3.14")
        extractPackages("features")
        pip {
            install("${projectDir}/../build-scripts/dist/wreq-${lockedVersion("wreq")}-cp314-abi3-android_24_arm64_v8a.whl")
            install("${projectDir}/../build-scripts/dist/libtorrent-${lockedVersion("libtorrent")}-cp314-cp314-android_24_arm64_v8a.whl")
            install("loguru")

            install("aioftp")
            install("certifi")
            install("websockets")
        }
    }
    sourceSets {
        getByName("main") {
            srcDir("src/main/python")
            srcDir(layout.buildDirectory.dir("python-engine"))
        }
    }
}

dependencies {
    implementation(libs.backdrop)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.core.splashscreen)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.markdown.renderer.m3)
    implementation(libs.zxing.core)
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
    debugImplementation(libs.androidx.compose.ui.tooling)
}
