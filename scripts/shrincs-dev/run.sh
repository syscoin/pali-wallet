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
mkdir "$build/wrapper"
cp "$here/Cargo.toml" "$here/Cargo.lock" "$here/signer.rs" "$build/wrapper/"
CARGO_TARGET_DIR="$build/target" cargo build --manifest-path "$build/wrapper/Cargo.toml" --locked --release --target wasm32-unknown-unknown
node "$here/check.mjs" "$build/target/wasm32-unknown-unknown/release/pali_shrincs_dev.wasm" "$@"
