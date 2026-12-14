import { SHRINCS_PAYMENT_BASE64 } from './regtestShrincsPaymentBytes.ts';

// Node and native keep the inline worker. Extension builds package the same bytes once.
export async function instantiateShrincs() {
  const { instance } = await WebAssembly.instantiate(
    Uint8Array.from(atob(SHRINCS_PAYMENT_BASE64), (c) => c.charCodeAt(0))
  );
  return instance;
}
