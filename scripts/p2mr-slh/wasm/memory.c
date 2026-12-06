// Freestanding Wasm has no libc imports. Bulk memory instructions copy/fill bytes.
#include "string.h"
#include <stdint.h>
void *memcpy(void *out, const void *in, size_t size) {
    __builtin_memcpy(out, in, size);
    return out;
}
void *memset(void *out, int byte, size_t size) {
    __builtin_memset(out, byte, size);
    return out;
}
int memcmp(const void *left, const void *right, size_t size) {
    const uint8_t *a = left, *b = right;
    while (size--) {
        int difference = (int)*a++ - (int)*b++;
        if (difference) return difference;
    }
    return 0;
}
