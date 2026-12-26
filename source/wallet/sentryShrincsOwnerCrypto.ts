import { hexToBytes } from '@noble/hashes/utils';
import { loadShrincsWorker } from './regtestShrincsPayment.ts';

const ownerContext = 'SYS_SENTRY_SHRINCS_OWNER_V1';

async function deriveOrSign(
  seed: Uint8Array,
  digest?: Uint8Array,
  reservedKey?: string
) {
  if (seed.length !== 48 || (digest && digest.length !== 32))
    throw new Error('Invalid SHRINCS owner signing input');
  const privateSeed = Uint8Array.from(seed);
  const message = digest && Uint8Array.from(digest);
  try {
    const wasm = await loadShrincsWorker();
    try {
      const input = new Uint8Array(wasm.memory.buffer);
      input.set(privateSeed, wasm.seed_address());
      if (message) input.set(message, wasm.digest_address());
      if (reservedKey)
        input.set(hexToBytes(reservedKey), wasm.public_address());
      if (wasm.run_payment(message ? (reservedKey ? 3 : 1) : 0, 2) !== 1)
        throw new Error('SHRINCS owner signing failed');
      const start = message ? wasm.signature_address() : wasm.public_address();
      return new Uint8Array(wasm.memory.buffer).slice(
        start,
        start + (message ? (reservedKey ? 548 : 5777) : 48)
      );
    } finally {
      new Uint8Array(wasm.memory.buffer).fill(0);
    }
  } finally {
    privateSeed.fill(0);
  }
}

export const sentryShrincsOwnerCrypto = Object.freeze({
  derivePublicKey: (seed: Uint8Array) => deriveOrSign(seed),
  async sign(seed: Uint8Array, digest: Uint8Array, context: string) {
    if (context !== ownerContext)
      throw new Error('Incorrect SHRINCS owner context');
    return deriveOrSign(seed, digest);
  },
  async verify(
    publicKey: Uint8Array,
    digest: Uint8Array,
    context: string,
    signature: Uint8Array
  ) {
    if (
      context !== ownerContext ||
      publicKey.length !== 48 ||
      digest.length !== 32 ||
      !(signature[0] === 255
        ? signature.length === 5777
        : signature.length >= 548 && signature.length <= 4619)
    )
      return false;
    const key = Uint8Array.from(publicKey),
      message = Uint8Array.from(digest),
      proof = Uint8Array.from(signature);
    const wasm = await loadShrincsWorker();
    const memory = new Uint8Array(wasm.memory.buffer);
    memory.set(key, wasm.public_address());
    memory.set(message, wasm.digest_address());
    memory.set(proof, wasm.signature_address());
    return wasm.verify_owner(proof.length) === 1;
  },
});

/** Consumes one already committed reservation in this worker job. */
export function sentryOwnerSigningCrypto(reservedKey?: string) {
  if (reservedKey === undefined) return sentryShrincsOwnerCrypto;
  if (!/^[a-f0-9]{96}$/.test(reservedKey))
    throw new Error('Invalid owner slot reservation');
  let available = true;
  return {
    ...sentryShrincsOwnerCrypto,
    async sign(seed: Uint8Array, digest: Uint8Array, context: string) {
      if (!available || context !== ownerContext)
        throw new Error('Invalid owner slot reservation');
      available = false;
      return deriveOrSign(seed, digest, reservedKey);
    },
  };
}
