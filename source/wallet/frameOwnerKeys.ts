import { hkdf } from '@noble/hashes/hkdf';
import { sha256 as sha256Hash } from '@noble/hashes/sha256';
import { hexlify, isHexString, sha256 } from 'ethers';

import { messagePublicKey, messageSeed } from './frameCredential.ts';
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
  function paymentPath(rotation: bigint) {
    check();
    return chain === BigInt(5757)
      ? guardianRolePath(chain, 'owner', zero, rotation).key
      : 'owner/' + rotation + '/key';
  }
  function key(rotation: bigint, kind: 'key' | 'message') {
    const path = paymentPath(rotation);
    return kind === 'message'
      ? messageSeed(root, path)
      : hkdf(sha256Hash, root, slotDomain, path, 48);
  }
  const credentials = new Map<bigint, string>();
  async function credential(rotation: bigint) {
    check();
    const known = credentials.get(rotation);
    if (known) return known;
    const publicKey = await messagePublicKey(
      root,
      paymentPath(rotation),
      run,
      check
    );
    credentials.set(rotation, publicKey);
    return publicKey;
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
        salt: sha256(await credential(rotation)),
      };
    } finally {
      secret.fill(0);
    }
  }
  return { opening, key, credential };
}
