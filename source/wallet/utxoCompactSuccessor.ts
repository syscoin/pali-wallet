import { readPaymentSuccessor } from '@sidhujag/sysweb3-keyring/cjs/payment-successor.js';

import type { Transaction } from 'bitcoinjs-lib';

/** Local single-use grants. Neither wallet export nor sync may contain them. */
export type UtxoCompactStore = Readonly<{
  update(
    key: string,
    decide: (current: unknown) => string | undefined
  ): Promise<boolean>;
}>;

export type UtxoCompactOutput = Readonly<{
  genesisHash: string;
  publicKey: string;
  script: string;
  txid: string;
  vout: number;
}>;

type Observation = 'confirmed' | 'orphaned' | 'unknown';
type Phase = 'pending' | 'reserved' | 'retired';
const hash = /^[0-9a-f]{64}$/;
const publicKeyPattern = /^[0-9a-f]{96}$/;
const script = /^5220[0-9a-f]{64}$/;

function identity(output: UtxoCompactOutput, instance?: string) {
  if (
    !hash.test(output.genesisHash) ||
    !publicKeyPattern.test(output.publicKey) ||
    !hash.test(output.txid) ||
    !script.test(output.script) ||
    !Number.isInteger(output.vout) ||
    output.vout < 0 ||
    output.vout > 0xffffffff
  )
    throw new Error('Invalid compact SYS change output');
  if (instance !== undefined && !/^[a-zA-Z0-9:_.-]{1,160}$/.test(instance))
    throw new Error('Invalid local wallet identity');
  const view = `${instance === undefined ? '' : instance + '/'}${
    output.genesisHash
  }:${output.txid}:${output.vout}:${output.script}`;
  return {
    // A second outpoint is never a new grant for the same actual signing key.
    key: output.publicKey,
    value: (phase: Phase) => `sys-compact-utxo-v1:${phase}:${view}`,
  };
}

export function utxoCompactSuccessorJournal(
  store: UtxoCompactStore,
  instance?: string
) {
  return {
    /** From actual local creation only. Recovery and history discovery never call this. */
    async recordLocallyCreated(
      output: UtxoCompactOutput,
      assertCurrent: () => void
    ) {
      const { key, value } = identity(output, instance);
      assertCurrent();
      const created = await store.update(key, (old) => {
        assertCurrent();
        return old === undefined ? value('pending') : undefined;
      });
      assertCurrent();
      return created;
    },

    // Fee preflight can rule out compact signing but never authorizes it.
    async isPending(output: UtxoCompactOutput, assertCurrent: () => void) {
      const { key, value } = identity(output, instance);
      assertCurrent();
      let pending = false;
      await store.update(key, (old) => {
        assertCurrent();
        pending = old === value('pending');
        return undefined;
      });
      assertCurrent();
      return pending;
    },

    /** No independently persisted confirmation is trusted. This call must use
     * the latest authenticated observation for the exact output being signed. */
    async reserve(
      output: UtxoCompactOutput,
      observation: Observation,
      assertCurrent: () => void
    ) {
      const { key, value } = identity(output, instance);
      assertCurrent();
      if (observation === 'unknown') return undefined;
      const updated = await store.update(key, (old) => {
        assertCurrent();
        if (old !== value('pending')) return undefined;
        return value(observation === 'confirmed' ? 'reserved' : 'retired');
      });
      // A commit followed by lock, cancellation, crash or orphaning never
      // returns the leaf to the wallet; only the exact original bytes retry.
      assertCurrent();
      return updated && observation === 'confirmed' ? (0 as const) : undefined;
    },
  };
}

type CompactJournal = ReturnType<typeof utxoCompactSuccessorJournal>;

/** Only an ordinary local Send quote receives the callback that captures a fresh derived key. */
export function capturePaymentSuccessorPreview(
  genesisHash: string,
  check: () => void
) {
  let preview: UtxoCompactOutput | undefined;
  return {
    retainPaymentSuccessorPreview(output: UtxoCompactOutput) {
      check();
      if (preview || output.genesisHash !== genesisHash)
        throw new Error('Invalid wallet change preview');
      identity(output);
      preview = Object.freeze({ ...output });
    },
    forTransaction(tx: Transaction) {
      check();
      if (preview) assertPaymentSuccessorQuote(tx, preview);
      return preview;
    },
  };
}

export function assertPaymentSuccessorQuote(
  tx: Transaction,
  output: UtxoCompactOutput
) {
  identity(output);
  if (
    tx.outs.length !== 3 ||
    output.vout !== 1 ||
    Buffer.from(tx.outs[1]!.script).toString('hex') !== output.script ||
    !readPaymentSuccessor(tx, output, output.genesisHash)
  )
    throw new Error('The wallet change does not match the reviewed payment.');
}

export function bindPaymentSuccessorReservation(
  journal: CompactJournal | undefined,
  observe: (output: UtxoCompactOutput) => Promise<Observation>
) {
  return async (
    output: UtxoCompactOutput,
    _digest: string,
    check: () => void
  ) => {
    check();
    try {
      if (!journal) return undefined;
      const state = await observe(output);
      check();
      return await journal.reserve(output, state, check);
    } catch {
      check();
      return undefined;
    }
  };
}

export async function recordSignedPaymentSuccessor(
  journal: CompactJournal | undefined,
  output: UtxoCompactOutput | undefined,
  txid: string,
  check: () => void
) {
  check();
  if (!output) return;
  if (output.txid !== txid)
    throw new Error('Signed payment differs from its change preview.');
  try {
    await journal?.recordLocallyCreated(output, check);
  } catch {
    check();
  }
}
