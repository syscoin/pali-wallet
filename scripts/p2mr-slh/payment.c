// Compile with the SLH-DSA-SHAKE-128s implementation pinned in build.sh.
#include "slh_dsa.h"
#include "secure.h"
#include <string.h>

static uint8_t secret[64], digest[32], randomizer[16], signature[7856];
static const uint8_t context[] = "SYS_P2MR_SLH128S_SPEND_V1";

static int payment_sign(void) {
    uint8_t derived[64], pk[32];
    int valid = slh_keygen_internal(derived, pk, secret, secret + 16, secret + 32,
                                    &slh_dsa_shake_128s) == 0 &&
                memcmp(derived + 48, secret + 48, 16) == 0;
    syscoin_slhdsa_secure_zero(derived, sizeof(derived));
    if (!valid) return 0;
    return slh_sign(signature, digest, sizeof(digest), context, sizeof(context) - 1,
                    secret, randomizer, &slh_dsa_shake_128s) == sizeof(signature);
}

#define EXPORT(name) __attribute__((export_name(#name)))
EXPORT(secret_address) uint8_t *secret_address(void) { return secret; }
EXPORT(digest_address) uint8_t *digest_address(void) { return digest; }
EXPORT(randomizer_address) uint8_t *randomizer_address(void) { return randomizer; }
EXPORT(signature_address) uint8_t *signature_address(void) { return signature; }
EXPORT(sign_payment) int sign_payment(void) {
    int result = payment_sign();
    syscoin_slhdsa_secure_zero(secret, sizeof(secret));
    syscoin_slhdsa_secure_zero(randomizer, sizeof(randomizer));
    return result;
}
void syscoin_slhdsa_secure_zero(void *ptr, size_t len) {
    volatile uint8_t *bytes = ptr;
    while (len--) *bytes++ = 0;
}
