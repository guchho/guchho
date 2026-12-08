#!/usr/bin/env bash

set -euo pipefail

# ========================================
# build-npm.sh
#
# Build the Guchho native binary for the
# current platform and copy it into:
#
# package/npm/@guchho/<platform>/bin/
#
# Supported platforms:
#   win32-x64
#   linux-x64
#   darwin-arm64
#   freebsd-x64
#   aix-ppc64
# ========================================


# ========================================
# Project root
# ========================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"


# ========================================
# Helpers
# ========================================

log() {
    echo "[Guchho] $*"
}

error() {
    echo
    echo "[ERROR] $*" >&2
    echo
    exit 1
}

success() {
    echo
    echo "[OK] $*"
}


# ========================================
# Detect platform
# ========================================

is_musl_linux() {
    if [[ -e /lib/ld-musl-aarch64.so.1 || -e /lib/ld-musl-armhf.so.1 || -e /lib/ld-musl-x86_64.so.1 ]]; then
        return 0
    fi
    if command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; then
        return 0
    fi
    return 1
}

detect_platform() {
    local os
    local arch
    local libc_suffix=""

    case "$(uname -s)" in
        Linux*)
            os="linux"
            ;;

        Darwin*)
            os="darwin"
            ;;

        FreeBSD*)
            os="freebsd"
            ;;

        AIX*)
            os="aix"
            ;;

        MINGW*|MSYS*|CYGWIN*|Windows_NT)
            os="win32"
            ;;

        *)
            error "Unsupported operating system: $(uname -s)"
            ;;
    esac

    # AIX reports a hardware identifier from `uname -m`, not a processor name,
    # so the architecture is taken from the platform rather than the command.
    local machine
    if [[ "${os}" == "aix" ]]; then
        machine="ppc64"
    else
        machine="$(uname -m)"
    fi

    case "${machine}" in
        x86_64|amd64)
            arch="x64"
            ;;

        aarch64|arm64)
            arch="arm64"
            ;;

        ppc64|powerpc64)
            arch="ppc64"
            ;;

        *)
            error "Unsupported architecture: ${machine}"
            ;;
    esac

    local platform="${os}-${arch}"
    if [[ "${platform}" == "linux-arm64" ]] && is_musl_linux; then
        platform="linux-arm64-musl"
    fi

    case "${platform}" in
        win32-x64|linux-x64|linux-arm64|linux-arm64-musl|darwin-arm64|freebsd-x64|aix-ppc64)
            echo "${platform}"
            ;;

        *)
            error "Guchho does not currently support platform: ${platform}"
            ;;
    esac
}


# ========================================
# Platform → CMake preset
# ========================================

platform_to_preset() {
    local platform="$1"

    case "${platform}" in
        win32-x64)
            echo "release-win32-x64-ninja"
            ;;

        linux-x64)
            echo "release-linux-x64"
            ;;

        linux-arm64)
            echo "release-linux-arm64"
            ;;

        linux-arm64-musl)
            echo "release-linux-arm64-musl"
            ;;

        darwin-arm64)
            echo "release-darwin-arm64"
            ;;

        freebsd-x64)
            echo "release-freebsd-x64"
            ;;

        aix-ppc64)
            echo "release-aix-ppc64"
            ;;

        *)
            error "No CMake preset configured for: ${platform}"
            ;;
    esac
}


# ========================================
# Platform → binary name
# ========================================

platform_to_binary_name() {
    local platform="$1"

    case "${platform}" in
        win32-x64)
            echo "guchho.exe"
            ;;

        linux-x64|linux-arm64|linux-arm64-musl|darwin-arm64|freebsd-x64|aix-ppc64)
            echo "guchho"
            ;;

        *)
            error "No binary name configured for: ${platform}"
            ;;
    esac
}


# ========================================
# Platform → npm package directory
# ========================================

platform_to_npm_dir() {
    local platform="$1"

    echo "${ROOT_DIR}/package/npm/@guchho/${platform}"
}


# ========================================
# Locate built binary
# ========================================

find_binary() {
    local preset="$1"
    local binary_name="$2"

    local build_dir="${ROOT_DIR}/build/${preset}"

    local search_paths=(
        "${build_dir}/bin/${binary_name}"
        "${build_dir}/bin/Release/${binary_name}"
        "${build_dir}/${binary_name}"
        "${build_dir}/Release/${binary_name}"
    )

    for candidate in "${search_paths[@]}"; do
        if [[ -f "${candidate}" ]]; then
            echo "${candidate}"
            return 0
        fi
    done

    return 1
}


# ========================================
# Main
# ========================================

main() {

    # ------------------------------------
    # Detect platform
    # ------------------------------------

    local platform
    platform="$(detect_platform)"

    local preset
    preset="$(platform_to_preset "${platform}")"

    local binary_name
    binary_name="$(platform_to_binary_name "${platform}")"

    local npm_dir
    npm_dir="$(platform_to_npm_dir "${platform}")"

    local bin_dir="${npm_dir}/bin"

    local build_dir="${ROOT_DIR}/build/${preset}"


    # ------------------------------------
    # Banner
    # ------------------------------------

    echo
    echo "========================================"
    echo " GUCHHO NPM BUILD"
    echo "========================================"
    echo
    echo "Platform : ${platform}"
    echo "Preset   : ${preset}"
    echo "Binary   : ${binary_name}"
    echo "npm dir  : ${npm_dir}"
    echo


    # ------------------------------------
    # Validate CMake preset
    # ------------------------------------

    log "Checking CMake preset..."

    if ! cmake --list-presets >/dev/null 2>&1; then
        error "CMake is not available."
    fi


    # ------------------------------------
    # Step 1: Build
    # ------------------------------------

    echo "========================================"
    echo "[1/3] Building binary"
    echo "========================================"
    echo

    log "Configuring: ${preset}"

    cmake --preset "${preset}" --fresh

    echo

    log "Building: ${preset}"

    cmake --build --preset "${preset}" --parallel


    # ------------------------------------
    # Step 2: Locate binary
    # ------------------------------------

    echo
    echo "========================================"
    echo "[2/3] Locating binary"
    echo "========================================"
    echo

    local binary_path

    if ! binary_path="$(find_binary "${preset}" "${binary_name}")"; then

        echo "Searched locations:"
        echo

        echo "  ${build_dir}/bin/${binary_name}"
        echo "  ${build_dir}/bin/Release/${binary_name}"
        echo "  ${build_dir}/${binary_name}"
        echo "  ${build_dir}/Release/${binary_name}"

        error "Could not find the built Guchho binary."
    fi

    log "Found:"
    echo "  ${binary_path}"


    # ------------------------------------
    # Step 3: Copy to npm package
    # ------------------------------------

    echo
    echo "========================================"
    echo "[3/3] Preparing npm package"
    echo "========================================"
    echo

    mkdir -p "${bin_dir}"

    local output_path="${bin_dir}/${binary_name}"

    cp "${binary_path}" "${output_path}"

    # ------------------------------------
    # MinGW runtime libraries
    # ------------------------------------
    #
    # A binary built with MinGW is not one file. The compiler leaves the C++
    # runtime in shared libraries beside the executable, and Windows finds them
    # by looking in the executable's own directory — so copying the executable
    # on its own produces a package that runs on the machine that built it and
    # fails everywhere else with STATUS_DLL_NOT_FOUND (0xC0000135), which is
    # indistinguishable from a corrupt download to whoever has to report it.
    #
    # The libraries are only present for a toolchain that needs them, so this
    # copies whatever the build actually produced rather than a fixed list, and
    # says so when there was nothing to copy.
    local runtime_dir
    runtime_dir="$(dirname "${binary_path}")"

    local copied_runtime=0
    for candidate in "${runtime_dir}"/*.dll; do
        [[ -f "${candidate}" ]] || continue

        # Only the runtime, not the test executables that sit beside it.
        case "$(basename "${candidate}")" in
            g*_tests.exe) continue ;;
        esac

        cp "${candidate}" "${bin_dir}/"
        copied_runtime=$(( copied_runtime + 1 ))
    done

    if [[ ${copied_runtime} -gt 0 ]]; then
        log "Copied ${copied_runtime} runtime library/libraries beside the binary:"
        for copied in "${bin_dir}"/*.dll; do
            [[ -f "${copied}" ]] && echo "  $(basename "${copied}")"
        done
    fi


    # ------------------------------------
    # Unix binary permissions
    # ------------------------------------

    if [[ "${platform}" != "win32-x64" ]]; then

        chmod +x "${output_path}"

        if command -v strip >/dev/null 2>&1; then
            log "Stripping debug symbols..."
            strip "${output_path}" 2>/dev/null || true
        fi

    fi


    # ------------------------------------
    # Validate output
    # ------------------------------------

    if [[ ! -f "${output_path}" ]]; then
        error "Failed to create npm binary: ${output_path}"
    fi

    if [[ ! -s "${output_path}" ]]; then
        error "Output binary is empty: ${output_path}"
    fi


    # ------------------------------------
    # Binary size
    # ------------------------------------

    local size

    if command -v du >/dev/null 2>&1; then
        size="$(du -h "${output_path}" | cut -f1)"
    else
        size="unknown"
    fi


    # ------------------------------------
    # Result
    # ------------------------------------

    echo
    echo "========================================"
    echo " BUILD COMPLETE"
    echo "========================================"
    echo
    echo "Platform : ${platform}"
    echo "Preset   : ${preset}"
    echo "Binary   : ${output_path}"
    echo "Size     : ${size}"
    echo
    echo "Next step:"
    echo "  scripts/publish-npm.sh"
    echo
}


main "$@"