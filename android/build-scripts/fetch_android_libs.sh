#!/usr/bin/env bash
set -euo pipefail

# Download pre-built Android arm64 binaries for jniLibs
#
# Binaries:
#   - ffmpeg + ffprobe (Ghost-Downloader-FFmpeg)
#   - N_m3u8DL-RE
#   - QuickJS-NG (qjs)
#   - HDiffPatch (hpatchz)
#   - libc++_shared (from the NDK; wreq.abi3.so links it dynamically)
#
# Usage:
#   ./fetch_android_libs.sh
#
# Output:
#   ../app/src/main/jniLibs/arm64-v8a/lib{ffmpeg,ffprobe,nm3u8dlre,qjs,hpatchz,c++_shared}.so

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
JNILIBS_DIR="${SCRIPT_DIR}/../app/src/main/jniLibs/arm64-v8a"

FFMPEG_TAG="n8.1.2-gd1"
NM3U8_TAG="v0.6.0-beta"
NM3U8_ASSET="N_m3u8DL-RE_${NM3U8_TAG}_android-bionic-arm64_20260629.tar.gz"
QJS_TAG="v0.15.1"
HPATCHZ_TAG="v5.1.3"

mkdir -p "$JNILIBS_DIR"
TMP="$(mktemp -d)"
trap "rm -rf '$TMP'" EXIT

# --- FFmpeg + ffprobe ---

if [ -f "$JNILIBS_DIR/libffmpeg.so" ] && [ -f "$JNILIBS_DIR/libffprobe.so" ]; then
    echo "ffmpeg ($FFMPEG_TAG): already present"
else
    echo "Downloading ffmpeg ${FFMPEG_TAG}..."
    curl -fsSL "https://github.com/XiaoYouChR/Ghost-Downloader-FFmpeg/releases/download/${FFMPEG_TAG}/ffmpeg-android-arm64.tar.gz" \
        | tar xz -C "$TMP"
    cp "$TMP/ffmpeg" "$JNILIBS_DIR/libffmpeg.so"
    cp "$TMP/ffprobe" "$JNILIBS_DIR/libffprobe.so"
    chmod +x "$JNILIBS_DIR/libffmpeg.so" "$JNILIBS_DIR/libffprobe.so"
    echo "  -> $(ls -lh "$JNILIBS_DIR/libffmpeg.so" | awk '{print $5}') libffmpeg.so"
    echo "  -> $(ls -lh "$JNILIBS_DIR/libffprobe.so" | awk '{print $5}') libffprobe.so"
fi

# --- N_m3u8DL-RE ---

if [ -f "$JNILIBS_DIR/libnm3u8dlre.so" ]; then
    echo "N_m3u8DL-RE ($NM3U8_TAG): already present"
else
    echo "Downloading N_m3u8DL-RE ${NM3U8_TAG}..."
    curl -fsSL "https://github.com/nilaoda/N_m3u8DL-RE/releases/download/${NM3U8_TAG}/${NM3U8_ASSET}" \
        | tar xz -C "$TMP"
    cp "$TMP/N_m3u8DL-RE" "$JNILIBS_DIR/libnm3u8dlre.so"
    chmod +x "$JNILIBS_DIR/libnm3u8dlre.so"
    echo "  -> $(ls -lh "$JNILIBS_DIR/libnm3u8dlre.so" | awk '{print $5}') libnm3u8dlre.so"
fi

# --- QuickJS-NG ---

if [ -f "$JNILIBS_DIR/libqjs.so" ]; then
    echo "qjs ($QJS_TAG): already present"
else
    echo "Downloading QuickJS-NG ${QJS_TAG}..."
    curl -fsSL "https://github.com/quickjs-ng/quickjs/releases/download/${QJS_TAG}/qjs-linux-aarch64" \
        -o "$JNILIBS_DIR/libqjs.so"
    chmod +x "$JNILIBS_DIR/libqjs.so"
    echo "  -> $(ls -lh "$JNILIBS_DIR/libqjs.so" | awk '{print $5}') libqjs.so"
fi

# --- HDiffPatch (hpatchz) ---

if [ -f "$JNILIBS_DIR/libhpatchz.so" ]; then
    echo "hpatchz ($HPATCHZ_TAG): already present"
else
    echo "Downloading HDiffPatch Android SDK ${HPATCHZ_TAG}..."
    curl -fsSL "https://github.com/sisong/HDiffPatch/releases/download/${HPATCHZ_TAG}/hdiffpatch_${HPATCHZ_TAG}_sdk_android_hpatchz.zip" \
        -o "$TMP/hpatchz.zip"
    unzip -qo "$TMP/hpatchz.zip" "android_hpatchz/libs/arm64-v8a/libhpatchz.so" -d "$TMP"
    cp "$TMP/android_hpatchz/libs/arm64-v8a/libhpatchz.so" "$JNILIBS_DIR/libhpatchz.so"
    echo "  -> $(ls -lh "$JNILIBS_DIR/libhpatchz.so" | awk '{print $5}') libhpatchz.so"
fi

# --- libc++_shared (NDK) ---

if [ -f "$JNILIBS_DIR/libc++_shared.so" ]; then
    echo "libc++_shared: already present"
else
    case "$(uname -s)" in
        Darwin) HOST_TAG="darwin-x86_64"; DEFAULT_SDK="$HOME/Library/Android/sdk" ;;
        Linux)  HOST_TAG="linux-x86_64";  DEFAULT_SDK="$HOME/Android/Sdk" ;;
        *) echo "ERROR: Unsupported build host" >&2; exit 1 ;;
    esac

    NDK="${ANDROID_NDK_LATEST_HOME:-${ANDROID_NDK_HOME:-}}"
    if [ -z "$NDK" ]; then
        SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$DEFAULT_SDK}}"
        NDK="$(ls -d "$SDK/ndk/"* 2>/dev/null | sort -V | tail -1)"
    fi

    SRC="$NDK/toolchains/llvm/prebuilt/$HOST_TAG/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so"
    if [ ! -f "$SRC" ]; then
        echo "ERROR: libc++_shared.so not found. Set ANDROID_NDK_HOME to an installed NDK." >&2
        exit 1
    fi

    echo "Copying libc++_shared.so from $(basename "$NDK")..."
    cp "$SRC" "$JNILIBS_DIR/libc++_shared.so"
    echo "  -> $(ls -lh "$JNILIBS_DIR/libc++_shared.so" | awk '{print $5}') libc++_shared.so"
fi

echo ""
echo "Done. jniLibs:"
ls -lh "$JNILIBS_DIR"/lib*.so
