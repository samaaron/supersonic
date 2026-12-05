#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Sam Aaron
#
# build-sandbox-module.sh — SuperSonic as a sandbox module.
#
# Clockwork's core, its Rust crates and the scsynth guest, compiled by
# Emscripten to one WebAssembly module and translated to C by wasm2c
# (clockwork/CMakeLists.txt, CLOCKWORK_SANDBOX_MODULE). The generated C
# range-checks every memory access against the module's own memory. A native
# host compiles it into the clockwork_sandboxed library (clockwork/src/sandbox):
# configure the native build with
# -DCLOCKWORK_SANDBOX_DIR=<the folder this script prints on its last line>.
# That folder holds everything the native build needs, so it can be copied to
# a machine with no Emscripten, WABT or Rust.
#
#   scripts/build-sandbox-module.sh [build dir] [--sbom]     default: build/sandbox-module
#
# --sbom also writes the module's SBOMs to <that folder>/sbom: a CycloneDX
# document each for SuperSonic and Clockwork (clockwork/scripts/sbom.mjs,
# target module). They list the crates, the vendored code and the Emscripten
# system libraries in the module. Writing them fails if the build compiled a
# file that no component list covers, or if the Emscripten on the PATH is not
# the version Clockwork's list records. A native build's SBOMs refer to these
# documents, so a build whose SBOMs are published needs --sbom.
#
# The module is the web module's sources (scripts/build-web.sh), built without
# threads and with a private memory. It needs the same tools: emcc on the
# PATH (source <emsdk>/emsdk_env.sh), the nightly Rust the web build uses and
# node, and also a C++ compiler for this machine, because CMake builds wasm2c
# from the WABT release pinned in clockwork/external/fetch-wabt.cmake.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR=""
SBOM=0
for arg in "$@"; do
    case "$arg" in
        --sbom) SBOM=1 ;;
        *) BUILD_DIR="$arg" ;;
    esac
done
BUILD_DIR="${BUILD_DIR:-$ROOT/build/sandbox-module}"

command -v emcc >/dev/null || {
    echo "emcc not found. Run: source <emsdk>/emsdk_env.sh" >&2; exit 1; }
[ -f "$ROOT/clockwork/external/fetch-wabt.cmake" ] || {
    echo "clockwork has no external/fetch-wabt.cmake: git submodule update --init clockwork" >&2; exit 1; }

mkdir -p "$(dirname "$BUILD_DIR")"
emcc --version | head -1
# CLOCKWORK_WEB_KEEP_NAMES keeps the functions' names in the module, so the
# generated C has them too and a trap's stack or a profile can be read.
emcmake cmake -B "$BUILD_DIR" -S "$ROOT" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCLOCKWORK_SCHEDULER=ON \
    -DCLOCKWORK_SANDBOX_MODULE=ON \
    -DCLOCKWORK_WEB_KEEP_NAMES=ON \
    -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
    ${CLOCKWORK_RUST_NIGHTLY:+-DCLOCKWORK_RUST_NIGHTLY="$CLOCKWORK_RUST_NIGHTLY"} \
    > "$BUILD_DIR.configure.log" 2>&1 || { cat "$BUILD_DIR.configure.log"; exit 1; }
cmake --build "$BUILD_DIR" --parallel

[ -f "$BUILD_DIR/sandbox/clockwork_module.h" ] || {
    echo "the build wrote no $BUILD_DIR/sandbox/clockwork_module.h" >&2; exit 1; }

# The SBOMs are written from the build's compile_commands.json and
# CMakeCache.txt. Any from an earlier build are removed first, so a failed
# write leaves none.
if [ "$SBOM" = 1 ]; then
    rm -rf "$BUILD_DIR/sandbox/sbom"
    node "$ROOT/clockwork/scripts/sbom.mjs" --root "$ROOT" target module "$BUILD_DIR/sandbox/sbom" \
        "$(git -C "$ROOT" rev-parse --short=7 HEAD)" --build "$BUILD_DIR"
fi
echo "$BUILD_DIR/sandbox"
