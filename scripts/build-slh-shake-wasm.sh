#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
src="$root/apps/mobile/modules/pali-wallet-crypto/shared/slh"
assets="$root/source/assets/slh-dsa"
emcc -O3 -flto -I"$src" -I"$src/shake" -include "$src/shake/profile.h" \
  "$src"/{address,fors,utils,utilsx1,wots,wotsx1,pali_slh_secure_clear}.c \
  "$src"/shake/{fips202,hash_shake,thash_shake_simple}.c \
  "$assets/slhdsa_emscripten_wrapper.c" "$assets/shake_runtime.c" \
  -sMODULARIZE=1 -sEXPORT_NAME=SlhDsaModule -sENVIRONMENT=worker \
  -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDYNAMIC_EXECUTION=0 \
  -sEXPORTED_FUNCTIONS='["_malloc","_free","_slh_dsa_build_xmss_tree_chunk","_slh_dsa_build_xmss_leaf_chunk","_slh_dsa_sign_prelude","_slh_dsa_sign_fors_tree","_slh_dsa_finish_signature_with_fors_and_xmss_tree","_slh_dsa_sign_action_hash_with_sk_and_xmss_tree"]' \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8"]' -o "$assets/slhdsa-shake-128-24.js"
