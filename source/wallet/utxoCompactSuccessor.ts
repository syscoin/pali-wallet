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
  txid: string;
  vout: number;
  script: string;
}>;

type Observation = 'confirmed' | 'orphaned' | 'unknown';
type Phase = 'pending' | 'reserved' | 'retired';
const hash = /^[0-9a-f]{64}$/;
const key = /^[0-9a-f]{96}$/;
const script = /^5220[0-9a-f]{64}$/;

function identity(output: UtxoCompactOutput) {
  if (!hash.test(output.genesisHash) || !key.test(output.publicKey) ||
      !hash.test(output.txid) || !script.test(output.script) ||
      !Number.isInteger(output.vout) || output.vout < 1 || output.vout > 0xffffffff)
    throw new Error('Invalid compact SYS change output');
  const view = `${output.genesisHash}:${output.txid}:${output.vout}:${output.script}`;
  return {
    // A second outpoint is never a new grant for the same actual signing key.
    key: output.publicKey,
    value: (phase: Phase) => `sys-compact-utxo-v1:${phase}:${view}`,
  };
}

export function utxoCompactSuccessorJournal(store: UtxoCompactStore) {
  return {
    /** From actual local creation only. Recovery and history discovery never call this. */
    async recordLocallyCreated(output: UtxoCompactOutput, assertCurrent: () => void) {
      const { key, value } = identity(output);
      assertCurrent();
      const created = await store.update(key, (old) => {
        assertCurrent();
        return old === undefined ? value('pending') : undefined;
      });
      assertCurrent();
      return created;
    },

    /** No independently persisted confirmation is trusted. This call must use
     * the latest authenticated observation for the exact output being signed. */
    async reserve(output: UtxoCompactOutput, observation: Observation, assertCurrent: () => void) {
      const { key, value } = identity(output);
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
      return updated && observation === 'confirmed' ? 0 as const : undefined;
    },
  };
}
