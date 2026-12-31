import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { dataLength, dataSlice, getAddress, keccak256 } from 'ethers';

import { NEVM_HISTORY_PREFIX } from '../shared/nevmHistoryKey.ts';

import {
  decodeFrameTransaction,
  frameSigningHash,
  frameTransactionId,
} from './eip8141Frame.mjs';
import { rememberFrameAlternative } from './frameBatchStatus.ts';
import { frameJournalCipher } from './frameJournalCipher.ts';
import type { NevmHistoryJournal } from './nevmPaymentHistory.ts';

type Attempt = Readonly<{ id: string; raw: string }>;
type Prior = Attempt & {
  maxFee: bigint;
  signature?: string;
  signatureBytes: number;
  signingHash: string;
};
// One full 128 KiB envelope plus AES-GCM nonce and tag, encoded as hex.
const sealedLimit = 2 + 2 * (128 * 1024 + 12 + 16);
type Scope = Readonly<{
  chainId: bigint;
  nonce: bigint;
  sender: string;
  signingHash?: string;
}>;

// The quote only needs the signed cap and identity. Keep signatures and
// serialized bytes inside the journal until an exact match is established.
export function previousFrameTerms(
  ...args: Parameters<typeof frameSiteJournal>
) {
  return frameSiteJournal(...args)(
    async (previous) =>
      previous && {
        id: previous.id,
        maxFee: previous.maxFee,
        signingHash: previous.signingHash,
        signatureBytes: previous.signatureBytes,
      }
  );
}

// Send, Bridge and site calls share the same owner nonce. An acknowledgement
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
      prior: Prior | undefined,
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
        let prior: Prior | undefined;
        if (saved !== null) {
          if (typeof saved !== 'string' || saved.length > sealedLimit)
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
            const signingHash = frameSigningHash(tx);
            prior = {
              raw,
              maxFee: tx.maxFee,
              signingHash,
              signatureBytes: dataLength(tx.frames[0].data) - 112,
              id: frameTransactionId(tx),
              // The builder verifies the signature and the resulting full
              // envelope must match the stored transaction byte for byte.
              ...(signingHash === scope.signingHash && {
                signature: dataSlice(tx.frames[0].data, 64 + 48),
              }),
            };
          }
        }
        return await use(prior, async (attempt) => {
          current();
          if (!scope.signingHash) throw Error('A reviewed Frame is required.');
          if (prior?.signature !== undefined) {
            if (attempt.id !== prior.id || attempt.raw !== prior.raw)
              throw Error('The prior signed Frame changed.');
            // A previous write may have stopped after saving the signed bytes.
            await rememberFrameAlternative(store, genesis, attempt, scope);
            current();
            return;
          }
          const sealed = await cipher.sealFrame(slot, attempt.raw);
          current();
          if (sealed.length > sealedLimit)
            throw Error('Frame submission exceeds the storage limit.');
          await store.write(slot, sealed);
          current();
          const readback = await store.read(slot);
          current();
          if (
            readback !== sealed ||
            (await cipher.openFrame(slot, readback)) !== attempt.raw
          )
            throw Error('The Frame submission could not be saved.');
          if (prior && prior.id !== attempt.id) {
            await rememberFrameAlternative(store, genesis, attempt, scope);
            current();
          }
        });
      } finally {
        cipher.close();
      }
    });
  };
}
