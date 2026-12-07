/* SPDX-License-Identifier: MIT */
#ifndef PALI_SLH_SHAKE_NATIVE_H
#define PALI_SLH_SHAKE_NATIVE_H
#include "pali_slh_native.h"

enum pali_slh_status pali_slh_shake_prelude(
    const uint8_t *secret, size_t secret_size,
    const uint8_t *action, size_t action_size,
    const uint8_t *optrand, size_t optrand_size,
    uint8_t *output, size_t output_size);

enum pali_slh_status pali_slh_shake_leaf_chunk(
    const uint8_t *seed, size_t seed_size,
    uint32_t start, uint32_t count,
    uint8_t *output, size_t output_size);

enum pali_slh_status pali_slh_shake_tree_level(
    const uint8_t *seed, size_t seed_size,
    uint8_t *tree, size_t tree_size,
    uint32_t level, uint32_t start, uint32_t count);

enum pali_slh_status pali_slh_shake_fors_tree(
    const uint8_t *secret, size_t secret_size,
    const uint8_t *prelude, size_t prelude_size,
    uint32_t tree_index,
    uint8_t *output, size_t output_size);

enum pali_slh_status pali_slh_shake_finish(
    const uint8_t *secret, size_t secret_size,
    const uint8_t *action, size_t action_size,
    const uint8_t *prelude, size_t prelude_size,
    const uint8_t *fors_signature, size_t fors_signature_size,
    const uint8_t *fors_roots, size_t fors_roots_size,
    const uint8_t *tree, size_t tree_size,
    uint8_t *output, size_t output_size);

enum pali_slh_status pali_slh_shake_sign_cached(
    const uint8_t *secret, size_t secret_size,
    const uint8_t *action, size_t action_size,
    const uint8_t *optrand, size_t optrand_size,
    const uint8_t *tree, size_t tree_size,
    uint8_t *output, size_t output_size);

enum pali_slh_status pali_slh_shake_verify(
    const uint8_t *public_key, size_t public_key_size,
    const uint8_t *action, size_t action_size,
    const uint8_t *signature, size_t signature_size);
#endif
