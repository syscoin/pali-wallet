import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

import type { RunSentryCrypto } from './sentryCryptoJobs.ts';
import type { SentryAuthorityKey } from './sentryKeyVault.ts';
import type { UtxoCompactStore } from './utxoCompactSuccessor.ts';
import { extensionUtxoCompactSuccessorStore } from './utxoCompactSuccessorDb.ts';

type Guard = () => void;

export async function generateSentryShrincsOwnerMaster(
  genesisHash: string,
  runCrypto: RunSentryCrypto,
  assertCurrent: Guard
): Promise<SentryAuthorityKey> {
  assertCurrent();
  if (!/^[0-9a-f]{64}$/.test(genesisHash))
    throw new Error('Invalid Sentry genesis hash');
  const entropy = crypto.getRandomValues(new Uint8Array(32));
  try {
    const master =
      bytesToHex(entropy) + bytesToHex(hexToBytes(genesisHash).reverse());
    const initial = await runCrypto<SentryAuthorityKey>(
      {
        type: 'deriveOwner',
        scheme: 'shrincs-sha256',
        secretKey: master,
      },
      assertCurrent
    );
    initial.secretKey = '';
    assertCurrent();
    if (
      initial.role !== 'owner' ||
      initial.scheme !== 'shrincs-sha256' ||
      !/^[0-9a-f]{96}$/.test(initial.publicKey)
    )
      throw new Error('Invalid generated owner');
    return {
      role: 'owner',
      scheme: 'shrincs-sha256',
      publicKey: initial.publicKey,
      secretKey: master,
      ownerMaster: true,
    };
  } finally {
    entropy.fill(0);
  }
}

const masterRow = (pub: string) => 'sentry-owner-v1.master.' + checked(pub);
const leafRow = (pub: string) => 'sentry-owner-v1.leaf.' + checked(pub);
function checked(pub: string) {
  if (!/^[a-f0-9]{96}$/.test(pub))
    throw new Error('Invalid Sentry owner public key');
  return pub;
}

export function sentryOwnerSlots(store: UtxoCompactStore) {
  const update = async (
    row: string,
    decide: (old: unknown) => string | undefined,
    guard: Guard
  ) => {
    guard();
    const changed = await store.update(row, (old) => {
      guard();
      return decide(old);
    });
    guard();
    return changed;
  };
  // Import/export invalidates every existing child at once. Only a newly
  // generated local successor can record the replacement binding.
  const binding = async (master: string, guard: Guard) => {
    let id: string | undefined;
    await update(
      masterRow(master),
      (old) => {
        if (old === 'initial' || old === 'active') id = master;
        else if (typeof old === 'string' && /^[a-f0-9]{96}$/.test(old))
          id = old;
        return undefined;
      },
      guard
    );
    return id;
  };
  return {
    enroll(master: string, guard: Guard) {
      return update(
        masterRow(master),
        (old) => (old === undefined ? 'initial' : undefined),
        guard
      );
    },
    async retireSigner(signer: string, guard: Guard) {
      // A loose seed can be either an initial owner or a rotated child.
      const generation = bytesToHex(crypto.getRandomValues(new Uint8Array(48)));
      if (
        !(await update(masterRow(signer), () => generation, guard)) ||
        !(await update(leafRow(signer), () => 'used', guard))
      )
        throw new Error('Could not retire compact Sentry owner slots');
      return true;
    },
    async recordSuccessor(master: string, successor: string, guard: Guard) {
      const id = await binding(master, guard);
      if (!id || master === successor) return false;
      return update(
        leafRow(successor),
        (old) => (old === undefined ? id : undefined),
        guard
      );
    },
    async reserve(master: string, signer: string, guard: Guard) {
      if (master === signer)
        return update(
          masterRow(master),
          (old) => (old === 'initial' ? 'active' : undefined),
          guard
        );
      const id = await binding(master, guard);
      if (
        !id ||
        !(await update(
          leafRow(signer),
          (old) => (old === id ? 'used' : undefined),
          guard
        ))
      )
        return false;
      // Order this decision against export, even if it races consumption of the child.
      return (await binding(master, guard)) === id;
    },
  };
}

export type SentryOwnerSlots = ReturnType<typeof sentryOwnerSlots>;
export const extensionSentryOwnerSlots = () =>
  sentryOwnerSlots(extensionUtxoCompactSuccessorStore(globalThis.indexedDB));
