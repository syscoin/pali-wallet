#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
ref=0ba917d9f0a9989d033d9fc2a31b97de9e1de35f
src=${SHRINCS_SOURCE:-https://github.com/AppliedPQC/shrincs-rs.git}
git init -q "$build/impl"
git -C "$build/impl" fetch -q --depth=1 "$src" "$ref"
git -C "$build/impl" checkout -q --detach "$ref"
git -C "$build/impl" apply "$here/grind-padding.patch"
git -C "$build/impl" apply "$here/sha256-prefix-cache.patch"
mkdir "$build/wrapper"
cp "$here/Cargo.toml" "$here/Cargo.lock" "$build/wrapper/"
cp "$1" "$build/wrapper/signer.rs"
# Rust crate disambiguators in the WASM name section vary with the temporary checkout.
export CARGO_PROFILE_RELEASE_STRIP=symbols
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="${CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS:-} --remap-path-prefix=$build=/shrincs-source"
CARGO_TARGET_DIR="$build/target" cargo build --manifest-path "$build/wrapper/Cargo.toml" --locked --release --target wasm32-unknown-unknown
cp "$build/target/wasm32-unknown-unknown/release/pali_shrincs_dev.wasm" "$2"
