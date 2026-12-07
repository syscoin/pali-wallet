/* SHAKE256 subset of the public-domain SPHINCS+ reference fips202 API. */
#ifndef PALI_SLH_FIPS202_H
#define PALI_SLH_FIPS202_H
#include <stddef.h>
#include <stdint.h>
#define SHAKE256_RATE 136
#define shake256_inc_init pali_slh_shake256_inc_init
#define shake256_inc_absorb pali_slh_shake256_inc_absorb
#define shake256_inc_finalize pali_slh_shake256_inc_finalize
#define shake256_inc_squeeze pali_slh_shake256_inc_squeeze
#define shake256_absorb pali_slh_shake256_absorb
#define shake256_squeezeblocks pali_slh_shake256_squeezeblocks
#define shake256 pali_slh_shake256

void shake256_inc_init(uint64_t *s_inc);
void shake256_inc_absorb(uint64_t *s_inc, const uint8_t *input, size_t inlen);
void shake256_inc_finalize(uint64_t *s_inc);
void shake256_inc_squeeze(uint8_t *output, size_t outlen, uint64_t *s_inc);
void shake256_absorb(uint64_t *s, const uint8_t *input, size_t inlen);
void shake256_squeezeblocks(uint8_t *output, size_t nblocks, uint64_t *s);
void shake256(uint8_t *output, size_t outlen,
              const uint8_t *input, size_t inlen);
#endif
