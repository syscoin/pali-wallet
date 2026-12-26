import { sha256 } from '@noble/hashes/sha256';
import { sha384 } from '@noble/hashes/sha512';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';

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

type Creator = { id: string; vaultId: string };

export const ownerSlotCreator = (rootPublicIdentity: string, id: string) => ({
  vaultId: bytesToHex(sha256(utf8ToBytes(rootPublicIdentity))),
  id,
});

// A 48-byte local record fits both native journals. Scope the grant, never
// the row: all vaults must still agree when a physical leaf has been used.
function grant(generation: string, { vaultId, id }: Creator) {
  if (!vaultId || !id) throw new Error('Missing Sentry owner identity');
  return bytesToHex(
    sha384(utf8ToBytes(JSON.stringify([generation, vaultId, id])))
  );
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
  const generation = () =>
    bytesToHex(crypto.getRandomValues(new Uint8Array(48)));
  const binding = async (master: string, creator: Creator, guard: Guard) => {
    let id: string | undefined;
    await update(
      masterRow(master),
      (old) => {
        if (typeof old === 'string' && /^[a-f0-9]{96}$/.test(old))
          id = grant(old, creator);
        return undefined;
      },
      guard
    );
    return id;
  };
  const issue = (signer: string, id: string, guard: Guard) =>
    update(
      leafRow(signer),
      (old) => (old === undefined ? id : undefined),
      guard
    );
  return {
    async enroll(master: string, creator: Creator, guard: Guard) {
      const value = generation();
      if (
        !(await update(
          masterRow(master),
          (old) => (old === undefined ? value : undefined),
          guard
        ))
      )
        return false;
      return issue(master, grant(value, creator), guard);
    },
    async retireSigner(signer: string, guard: Guard) {
      // An import/export invalidates every outstanding child. A loose seed
      // can itself be a child, so permanently consume its leaf as well.
      if (
        !(await update(masterRow(signer), generation, guard)) ||
        !(await update(leafRow(signer), () => 'used', guard))
      )
        throw new Error('Could not retire compact Sentry owner slots');
      return true;
    },
    async recordSuccessor(
      master: string,
      successor: string,
      creator: Creator,
      guard: Guard
    ) {
      const id = await binding(master, creator, guard);
      if (!id || master === successor) return false;
      return issue(successor, id, guard);
    },
    async reserve(
      master: string,
      signer: string,
      creator: Creator,
      guard: Guard
    ) {
      const id = await binding(master, creator, guard);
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
      return (await binding(master, creator, guard)) === id;
    },
  };
}

export type SentryOwnerSlots = ReturnType<typeof sentryOwnerSlots>;
export const extensionSentryOwnerSlots = () =>
  sentryOwnerSlots(extensionUtxoCompactSuccessorStore(globalThis.indexedDB));
