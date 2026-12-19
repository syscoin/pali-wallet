import { hkdf } from '@noble/hashes/hkdf';
import { sha256 as sha256Hash } from '@noble/hashes/sha256';
import { hexlify, isHexString } from 'ethers';

import { guardianRolePath } from './guardianRole.mjs';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';

const zero = BigInt(0);
const slotDomain = 'shrincs-private-v1';

export function frameOwnerKeys(
  root: Uint8Array,
  chain: bigint,
  run: RunSentryCrypto,
  check: () => void
) {
  // Match the existing HD account. Stateless signing must never reserve a
  // compact payment slot or use the Guardian approver or recovery keys.
  function key(rotation: bigint, kind: 'key' | 'salt') {
    check();
    const label =
      chain === BigInt(5757)
        ? guardianRolePath(chain, 'owner', zero, rotation)[kind]
        : 'owner/' + rotation + '/' + kind;
    return hkdf(sha256Hash, root, slotDomain, label, kind === 'key' ? 48 : 32);
  }
  async function opening(rotation: bigint) {
    const secret = key(rotation, 'key');
    try {
      const { publicKey } = await run<{ publicKey: string }>(
        {
          type: 'deriveRegtestShrincsPayment',
          domain: 'private-zksys',
          secretKey: hexlify(secret).slice(2),
        },
        check
      );
      if (!isHexString('0x' + publicKey, 48))
        throw Error('Invalid public key.');
      return {
        publicKey: '0x' + publicKey,
        salt: hexlify(key(rotation, 'salt')),
      };
    } finally {
      secret.fill(0);
    }
  }
  return { opening, key };
}
