import { getAddress, parseEther, MaxUint256 } from 'ethers';

export type NevmPayment = Readonly<{ amount: string; recipient: string }>;

export function nevmNativeSymbol(chain: number | string | bigint) {
  return Number(chain) === 5700 ? 'tSYS' : 'SYS';
}

export function nevmPaymentRecipient(value: unknown) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) return;
  // Sysgeth prohibits SENDER transfers to precompiles, the SHRINCS proof
  // address and the reserved Frame instruction targets.
  const n = BigInt(value);
  if (
    n <= BigInt(0x11) ||
    (n >= BigInt(0x61) && n <= BigInt(0x68)) ||
    n === BigInt(0x102) ||
    (n >= BigInt(0x81a1) && n <= BigInt(0x81a3))
  )
    return;
  try {
    return getAddress(value);
  } catch {
    return;
  }
}

// The editor and the signer both use this parser. No calldata, custom fee
// fields or amounts rounded through JavaScript numbers enter a SYS payment.
export function parseNevmPayment(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const { recipient, amount } = input as Partial<NevmPayment>;
  if (
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, 'recipient') ||
    !Object.hasOwn(input, 'amount') ||
    typeof amount !== 'string' ||
    !/^(?:0|[1-9][0-9]{0,59})(?:\.[0-9]{1,18})?$/.test(amount)
  )
    return;
  const address = nevmPaymentRecipient(recipient);
  if (!address) return;
  const value = parseEther(amount);
  if (value > BigInt(0) && value <= MaxUint256)
    return { recipient: address, value };
}

export function isNevmPayment(value: unknown): value is NevmPayment {
  return !!parseNevmPayment(value);
}
