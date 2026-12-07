#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
sh "$here/build.sh" "$here/signer.rs" "$build/signer.wasm"
node "$here/check.mjs" "$build/signer.wasm" "$@"
