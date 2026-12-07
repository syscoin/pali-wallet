// SPDX-License-Identifier: MIT
#include <stddef.h>
#include <stdint.h>

// Cached signing passes its optrand directly to gen_message_random.
// This build does not link a randombytes implementation or use a global RNG.
void set_rng_buffer(const unsigned char *buf, unsigned long long len) {
    (void)buf;
    (void)len;
}

void pali_slh_erase(void *bytes, size_t len) {
    volatile uint8_t *cursor = bytes;
    while (len--) *cursor++ = 0;
}
