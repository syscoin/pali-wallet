#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
sh "$here/build.sh" "$here/signer.rs" "$build/signer.wasm"
if [ "${1:-}" = "--private-profile" ]; then
    shift
    node "$here/private-profile.mjs" "$build/signer.wasm" "$@"
    exit
fi
if [ "${1:-}" = "--private-ledger" ]; then
    [ "$#" -eq 3 ] || { echo 'Usage: run.sh --private-ledger ABSOLUTE_EXECUTABLE SHA256' >&2; exit 2; }
    node "$here/private-ledger-wallet.mjs" "$build/signer.wasm" "$2" "$3"
    exit
fi
node "$here/check.mjs" "$build/signer.wasm" "$@"
