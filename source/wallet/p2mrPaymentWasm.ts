import { PAYMENT_WASM_BASE64 } from './p2mrPaymentWasmBytes.ts';

type PaymentModule = WebAssembly.Exports & {
  memory: WebAssembly.Memory;
  secret_address(): number;
  digest_address(): number;
  randomizer_address(): number;
  signature_address(): number;
  sign_payment(): number;
};

function copyHex(
  memory: Uint8Array,
  offset: number,
  hex: string,
  size: number
) {
  if (
    typeof hex !== 'string' ||
    hex.length !== size * 2 ||
    !/^[0-9a-f]+$/.test(hex)
  )
    throw new Error('Invalid P2MR signing input');
  for (let i = 0; i < size; i++)
    memory[offset + i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
}

/** Each worker owns one private instance. The module fixes the payment context. */
export async function signP2MRPaymentInWorker(
  secret: string,
  digest: string
): Promise<string> {
  const bytes = Uint8Array.from(atob(PAYMENT_WASM_BASE64), (char) =>
    char.charCodeAt(0)
  );
  const { instance } = await WebAssembly.instantiate(bytes);
  const wasm = instance.exports as PaymentModule;
  const memory = new Uint8Array(wasm.memory.buffer);
  try {
    copyHex(memory, wasm.secret_address(), secret, 64);
    copyHex(memory, wasm.digest_address(), digest, 32);
    const offset = wasm.randomizer_address();
    crypto.getRandomValues(memory.subarray(offset, offset + 16));
    if (wasm.sign_payment() !== 1) throw new Error('Invalid P2MR payment key');
    const sig = wasm.signature_address();
    return Array.from(memory.subarray(sig, sig + 7856), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
  } finally {
    memory.fill(0);
  }
}
