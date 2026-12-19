import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { dataSlice, getAddress, keccak256 } from 'ethers';

import { NEVM_HISTORY_PREFIX } from '../shared/nevmHistoryKey.ts';

import {
  decodeFrameTransaction,
  frameSigningHash,
  frameTransactionId,
} from './eip8141Frame.mjs';
import { frameJournalCipher } from './frameJournalCipher.ts';
import type { NevmHistoryJournal } from './nevmPaymentHistory.ts';

type Attempt = Readonly<{ id: string; raw: string }>;
type Scope = Readonly<{
  chainId: bigint;
  nonce: bigint;
  sender: string;
  signingHash: string;
}>;

// Keep only the last signed site call for this HD owner. An acknowledgement
// can be lost after submission. A fresh approval of the same intent reuses
// the signed bytes, even after the application restarts.
export function frameSiteJournal(
  store: NevmHistoryJournal,
  root: Uint8Array,
  genesis: string,
  scope: Scope,
  current: () => void
) {
  const domain =
    'Pali/Frame/site/v1/' + scope.chainId + '/' + genesis + '/' + scope.sender;
  const slot =
    NEVM_HISTORY_PREFIX + keccak256(hkdf(sha256, root, domain, 'index', 32));
  return async function locked<T>(
    use: (
      prior: (Attempt & { signature?: string }) | undefined,
      save: (attempt: Attempt) => Promise<void>
    ) => Promise<T>
  ): Promise<T> {
    return store.lock(slot, async () => {
      current();
      const cipher = await frameJournalCipher(
        { crypto: store.crypto, current },
        domain,
        hkdf(sha256, root, domain, 'record', 32)
      );
      try {
        current();
        const saved = await store.read(slot);
        current();
        let prior: (Attempt & { signature?: string }) | undefined;
        if (saved !== null) {
          if (typeof saved !== 'string' || saved.length > 131072)
            throw Error('Invalid Frame submission record.');
          const raw = await cipher.openFrame(slot, saved);
          const tx = decodeFrameTransaction(raw);
          if (
            tx.chainId !== scope.chainId ||
            getAddress(tx.sender) !== scope.sender ||
            tx.nonce > scope.nonce ||
            tx.frames[0]?.mode !== 3
          )
            throw Error(
              'Check the previous Frame submission before continuing.'
            );
          if (tx.nonce === scope.nonce) {
            prior = {
              raw,
              id: frameTransactionId(tx),
              // The builder verifies the signature and the resulting full
              // envelope must match the stored transaction byte for byte.
              ...(frameSigningHash(tx) === scope.signingHash && {
                signature: dataSlice(tx.frames[0].data, 64 + 48),
              }),
            };
          }
        }
        return await use(prior, async (attempt) => {
          current();
          if (prior?.signature !== undefined) {
            if (attempt.id !== prior.id || attempt.raw !== prior.raw)
              throw Error('The prior signed Frame changed.');
            return;
          }
          const sealed = await cipher.sealFrame(slot, attempt.raw);
          current();
          await store.write(slot, sealed);
          current();
          const readback = await store.read(slot);
          current();
          if (
            readback !== sealed ||
            (await cipher.openFrame(slot, readback)) !== attempt.raw
          )
            throw Error('The Frame submission could not be saved.');
        });
      } finally {
        cipher.close();
      }
    });
  };
}
