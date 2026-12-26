import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { hexlify, isHexString } from 'ethers';

import type { RunSentryCrypto } from './sentryCryptoJobs.ts';

// A login never asks for a payment key, reserves a compact leaf, or changes
// the transaction journal. The owner salt commits to the message key instead.
export function messageSeed(root: Uint8Array, paymentPath: string) {
  return hkdf(
    sha256,
    root,
    'Syscoin/Frame/SHRINCS/MessageKey/v1',
    paymentPath,
    48
  );
}

export async function messagePublicKey(
  root: Uint8Array,
  paymentPath: string,
  run: RunSentryCrypto,
  check: () => void
) {
  check();
  const secret = messageSeed(root, paymentPath);
  try {
    const { publicKey } = await run<{ publicKey: string }>(
      {
        type: 'deriveRegtestShrincsPayment',
        domain: 'private-zksys',
        secretKey: hexlify(secret).slice(2),
      },
      check
    );
    check();
    if (!isHexString('0x' + publicKey, 48) || /^0+$/.test(publicKey))
      throw Error('Invalid message key.');
    return '0x' + publicKey;
  } finally {
    secret.fill(0);
  }
}
