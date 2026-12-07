/* SPDX-License-Identifier: MIT */
#include "pali_slh_shake_native.h"
#include "shake/profile.h"

/* Link both suites into one process. Contexts select distinct entry points,
 * while both engines share the same strict-RNG lease and erasure scopes. */
#undef SPX_NAMESPACE
#define SPX_NAMESPACE(s) PALI_SHAKE_##s
#define pali_slh_qualification_seed pali_slh_shake_qualification_seed
#define pali_slh_prelude pali_slh_shake_prelude
#define pali_slh_leaf_chunk pali_slh_shake_leaf_chunk
#define pali_slh_tree_level pali_slh_shake_tree_level
#define pali_slh_fors_tree pali_slh_shake_fors_tree
#define pali_slh_finish pali_slh_shake_finish
#define pali_slh_sign_cached pali_slh_shake_sign_cached
#define pali_slh_verify pali_slh_shake_verify
#define crypto_sign_secretkeybytes pali_shake_crypto_sign_secretkeybytes
#define crypto_sign_publickeybytes pali_shake_crypto_sign_publickeybytes
#define crypto_sign_bytes pali_shake_crypto_sign_bytes
#define crypto_sign_seedbytes pali_shake_crypto_sign_seedbytes
#define crypto_sign_seed_keypair pali_shake_crypto_sign_seed_keypair
#define crypto_sign_keypair pali_shake_crypto_sign_keypair
#define crypto_sign_signature pali_shake_crypto_sign_signature
#define crypto_sign_verify pali_shake_crypto_sign_verify
#define crypto_sign pali_shake_crypto_sign
#define crypto_sign_open pali_shake_crypto_sign_open
#define slh_dsa_build_xmss_tree_chunk pali_shake_slh_dsa_build_xmss_tree_chunk
#define slh_dsa_build_xmss_leaf_chunk pali_shake_slh_dsa_build_xmss_leaf_chunk
#define slh_dsa_sign_prelude pali_shake_slh_dsa_sign_prelude
#define slh_dsa_sign_fors_tree pali_shake_slh_dsa_sign_fors_tree
#define slh_dsa_finish_signature_with_fors_and_xmss_tree pali_shake_slh_dsa_finish_signature_with_fors_and_xmss_tree
#define slh_dsa_sign_action_hash_with_sk_and_xmss_tree pali_shake_slh_dsa_sign_action_hash_with_sk_and_xmss_tree

#include "shake/fips202.c"
#include "shake/hash_shake.c"
#include "shake/thash_shake_simple.c"
#include "address.c"
#include "utils.c"
#include "utilsx1.c"
#include "wots.c"
#include "wotsx1.c"
#include "fors.c"
#include "merkle.c"
#include "sign.c"
#include "slhdsa_emscripten_wrapper.c"
#include "pali_slh_native.c"
