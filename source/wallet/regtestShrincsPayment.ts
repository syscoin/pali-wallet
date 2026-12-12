import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

import { SHRINCS_PAYMENT_BASE64 } from './regtestShrincsPaymentBytes.ts';

type PaymentWorker = WebAssembly.Exports & {
  digest_address(): number;
  memory: WebAssembly.Memory;
  public_address(): number;
  run_payment(sign: number, domain: number): number;
  seed_address(): number;
  signature_address(): number;
  verify_owner(length: number): number;
  verify_payment(domain: number): number;
  verify_short(length: number, domain: number): number;
};

export async function loadShrincsWorker() {
  const module = Uint8Array.from(atob(SHRINCS_PAYMENT_BASE64), (c) =>
    c.charCodeAt(0)
  );
  const { instance } = await WebAssembly.instantiate(module);
  return instance.exports as PaymentWorker;
}

export async function regtestShrincsPaymentInWorker(
  secretKey: string,
  digest?: string,
  domain?: 'private-zksys',
  reservedSlot?: 0,
  expectedPublicKey?: string
) {
  if (
    !/^[0-9a-f]{96}$/.test(secretKey) ||
    (digest !== undefined && !/^[0-9a-f]{64}$/.test(digest)) ||
    (reservedSlot === undefined) !== (expectedPublicKey === undefined) ||
    (reservedSlot !== undefined &&
      (reservedSlot !== 0 ||
        !digest ||
        domain !== undefined ||
        !/^[0-9a-f]{96}$/.test(expectedPublicKey!)))
  ) {
    throw new Error('Invalid regtest SHRINCS payment input');
  }
  const wasm = await loadShrincsWorker();
  const seed = hexToBytes(secretKey);
  try {
    const input = new Uint8Array(wasm.memory.buffer);
    input.set(seed, wasm.seed_address());
    if (expectedPublicKey)
      input.set(hexToBytes(expectedPublicKey), wasm.public_address());
    if (digest !== undefined)
      input.set(hexToBytes(digest), wasm.digest_address());
    if (
      wasm.run_payment(
        digest === undefined ? 0 : reservedSlot === 0 ? 2 : 1,
        domain === 'private-zksys' ? 1 : 0
      ) !== 1
    ) {
      throw new Error('Regtest SHRINCS payment operation failed');
    }
    // Key generation or signing can grow WASM memory, invalidating the input view.
    const output = new Uint8Array(wasm.memory.buffer);
    const publicKey = bytesToHex(
      output.subarray(wasm.public_address(), wasm.public_address() + 48)
    );
    if (digest === undefined) return { publicKey };
    const start = wasm.signature_address();
    return {
      publicKey,
      signature: bytesToHex(
        output.subarray(start, start + (reservedSlot === 0 ? 548 : 5777))
      ),
    };
  } finally {
    seed.fill(0);
    new Uint8Array(wasm.memory.buffer).fill(0);
  }
}

export async function verifyRegtestShrincsInWorker(
  publicKey: string,
  digest: string,
  signature: string,
  domain?: 'private-zksys'
) {
  if (
    !/^[0-9a-f]{96}$/.test(publicKey) ||
    !/^[0-9a-f]{64}$/.test(digest) ||
    !(
      /^ff[0-9a-f]{11552}$/.test(signature) ||
      ([1096, 1128, 1160].includes(signature.length) &&
        /^[0-9a-f]+$/.test(signature))
    )
  )
    return false;
  const wasm = await loadShrincsWorker();
  const memory = new Uint8Array(wasm.memory.buffer);
  memory.set(hexToBytes(publicKey), wasm.public_address());
  memory.set(hexToBytes(digest), wasm.digest_address());
  memory.set(hexToBytes(signature), wasm.signature_address());
  return signature.length !== 11554
    ? wasm.verify_short(
        signature.length / 2,
        domain === 'private-zksys' ? 1 : 0
      ) === 1
    : wasm.verify_payment(domain === 'private-zksys' ? 1 : 0) === 1;
}
