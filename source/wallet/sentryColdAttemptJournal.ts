import { Transaction } from 'bitcoinjs-lib';
import { assertSynchronousEvmFeeGuard } from '../shared/evmFeeGuard.ts';
import type {
  SentryColdSelection,
  SentryColdWithdrawalAttempt,
} from './sentryColdWithdrawal.ts';

const hash = /^(?!0+$)[0-9a-f]{64}$/;
const pairedHex = /^(?:[0-9a-f]{2})+$/;
const MAX_TX_CHARS = 13000;
export const SENTRY_COLD_ATTEMPT_RECORD_LIMIT = 14000;
type Outpoint = Readonly<Pick<SentryColdSelection, 'txid' | 'vout'>>;
type Scope = Readonly<{ genesisHash: string; ownerId: string }>;
type Confirmation = Readonly<{
  blockHash: string;
  height: number;
  txid: string;
  wtxid: string;
}>;
type Row = Readonly<{
  version: 1;
  revision: number;
  ownerId: string;
  attempt: SentryColdWithdrawalAttempt;
  wtxid: string;
  confirmed?: Confirmation;
}>;
export type SentryColdAttemptStore = Readonly<{
  read(key: string): Promise<unknown>;
  /** Must atomically compare and commit; acknowledge only after durable commit.
   * No delete API: chain changes never refund an approval or unlock collateral. */
  compareAndSet(
    key: string,
    before: string | undefined,
    next: string,
    assertCurrent: () => void
  ): Promise<boolean>;
}>;
type Admission = Readonly<{
  /** Serializes against wallet protection/admission state, not remote requests. */
  exclusive<T>(perform: () => Promise<T>): Promise<T>;
  assertCurrent(): void;
  /** Recheck fresh chain, exact unspent prevout, cold proof, and policy for the stored
   * bytes. This does not prompt for another approval or create a new signature. */
  verifyReplay(attempt: SentryColdWithdrawalAttempt): Promise<boolean>;
  broadcast(signedHex: string): Promise<string>;
}>;

function outpointKey(scope: Scope, selected: Outpoint) {
  if (
    !hash.test(scope.genesisHash) ||
    !hash.test(scope.ownerId) ||
    !hash.test(selected.txid) ||
    !Number.isInteger(selected.vout) ||
    selected.vout < 0 ||
    selected.vout > 0xffffffff
  )
    throw new Error('Invalid cold withdrawal journal scope');
  // No proTxHash or account index in the uniqueness key: local accounts
  // cannot get a second approval by relinking this exact chain outpoint.
  return `${scope.genesisHash}:${selected.txid}:${selected.vout}`;
}

function readWitnessIdentifier(attempt: SentryColdWithdrawalAttempt) {
  const a = attempt;
  if (
    !hash.test(a.genesisHash) ||
    !hash.test(a.selection.proTxHash) ||
    !hash.test(a.txid) ||
    typeof a.signedHex !== 'string' ||
    a.signedHex.length > MAX_TX_CHARS ||
    !pairedHex.test(a.signedHex)
  )
    throw new Error('Invalid signed cold withdrawal');
  const tx = Transaction.fromHex(a.signedHex);
  const { ins, outs } = tx;
  if (
    tx.toHex() !== a.signedHex ||
    tx.version !== 2 ||
    tx.locktime !== 0 ||
    ins.length !== 1 ||
    outs.length !== 1 ||
    outs[0].value <= BigInt(0) ||
    ins[0].sequence !== Transaction.DEFAULT_SEQUENCE ||
    ins[0].script.length ||
    Buffer.from(ins[0].hash).reverse().toString('hex') !== a.selection.txid ||
    ins[0].index !== a.selection.vout ||
    tx.getId() !== a.txid
  )
    throw new Error('Signed cold withdrawal does not match its outpoint');
  const [signature, key, leaf, control] = ins[0].witness;
  if (
    ins[0].witness.length !== 4 ||
    signature.length !== 5777 ||
    signature[0] !== 0xff ||
    key.length !== 48 ||
    leaf.length !== 101 ||
    leaf[0] !== 0x54 ||
    control.length !== 33 ||
    control[0] !== 0xc5
  )
    throw new Error('Invalid cold withdrawal witness encoding');
  return Buffer.from(tx.getHash(true)).reverse().toString('hex');
}

function positiveConfirmation(c: Confirmation, row: Row) {
  if (
    !c ||
    !hash.test(c.blockHash) ||
    !Number.isInteger(c.height) ||
    c.height < 0 ||
    c.height >= 0x7fffffff ||
    c.txid !== row.attempt.txid ||
    c.wtxid !== row.wtxid
  )
    throw new Error('Chain evidence does not match the exact cold withdrawal');
  return Object.freeze({
    blockHash: c.blockHash,
    height: c.height,
    txid: c.txid,
    wtxid: c.wtxid,
  });
}

function captureAttempt(scope: Scope, attempt: SentryColdWithdrawalAttempt) {
  // Snapshot exact fields, not a caller-owned object that may change during CAS.
  const selected = attempt.selection;
  const selection = Object.freeze({
    proTxHash: selected.proTxHash,
    txid: selected.txid,
    vout: selected.vout,
  });
  const captured = Object.freeze({
    selection,
    genesisHash: attempt.genesisHash,
    txid: attempt.txid,
    signedHex: attempt.signedHex,
  });
  if (captured.genesisHash !== scope.genesisHash)
    throw new Error('Cold withdrawal is for a different chain');
  const key = outpointKey(scope, selection);
  const wtxid = readWitnessIdentifier(captured);
  return { captured, key, wtxid };
}

function deserialize(raw: unknown, key: string, scope: Scope): Row | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length > SENTRY_COLD_ATTEMPT_RECORD_LIMIT)
    throw new Error('Invalid cold withdrawal journal record');
  const data = JSON.parse(raw) as Row;
  if (
    data?.version !== 1 ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    data.revision >= Number.MAX_SAFE_INTEGER ||
    data.ownerId !== scope.ownerId
  )
    throw new Error('Cold withdrawal journal is bound to another wallet');
  const {
    captured,
    key: expected,
    wtxid,
  } = captureAttempt(scope, data.attempt);
  if (expected !== key || data.wtxid !== wtxid)
    throw new Error('Cold withdrawal journal record changed');
  const row: Row = {
    version: 1,
    revision: data.revision,
    ownerId: scope.ownerId,
    attempt: captured,
    wtxid,
  };
  const proved =
    data.confirmed === undefined
      ? row
      : { ...row, confirmed: positiveConfirmation(data.confirmed, row) };
  if (JSON.stringify(proved) !== raw)
    throw new Error('Cold withdrawal journal record is not canonical');
  return Object.freeze(proved);
}

/** Bound to one wallet/root and chain, independent of selected account and current registration.
 * Does not touch Sentry reservations. All chain observations must use the wallet-owned canonical
 * view. Installation-local storage is not protection against device/database snapshot rollback. */
export function bindSentryColdAttemptJournal(
  store: SentryColdAttemptStore,
  owner: Scope,
  admission: Admission
) {
  const scope = Object.freeze({
    genesisHash: owner.genesisHash,
    ownerId: owner.ownerId,
  });
  const check = () => assertSynchronousEvmFeeGuard(admission.assertCurrent);
  async function observed(key: string) {
    check();
    const raw = await store.read(key);
    check();
    return {
      row: deserialize(raw, key, scope),
      raw: raw as string | undefined,
    };
  }
  return {
    async hasPendingAttempt(selection: Outpoint) {
      // A confirmed attempt remains bound to the old approval after a reorg.
      return !!(await observed(outpointKey(scope, selection))).row;
    },
    async recordAttempt(attempt: SentryColdWithdrawalAttempt) {
      check();
      const { captured, key, wtxid } = captureAttempt(scope, attempt);
      const row: Row = {
        version: 1,
        revision: 0,
        ownerId: scope.ownerId,
        attempt: captured,
        wtxid,
      };
      // Confirming an identical attempt is not a new admission. Only replay can send it again.
      const accepted = await store.compareAndSet(
        key,
        undefined,
        JSON.stringify(row),
        check
      );
      check();
      return accepted === true;
    },
    /** Called only with confirmation of these exact bytes in the current canonical chain. */
    async recordConfirmation(selection: Outpoint, evidence: Confirmation) {
      const key = outpointKey(scope, selection);
      const snapshot = { ...evidence };
      const { row, raw } = await observed(key);
      if (!row) return false;
      const confirmed = positiveConfirmation(snapshot, row);
      if (JSON.stringify(row.confirmed) === JSON.stringify(confirmed))
        return true;
      const updated = await store.compareAndSet(
        key,
        raw,
        JSON.stringify({ ...row, revision: row.revision + 1, confirmed }),
        check
      );
      check();
      return updated;
    },
    /** Requires the host to positively verify the recorded block is no longer canonical.
     * An absent receipt or timeout is not reorg evidence. Never clears the signed attempt. */
    async recordReorg(
      selection: Outpoint,
      verifyOrphan: (confirmation: Confirmation) => Promise<boolean>
    ) {
      const key = outpointKey(scope, selection);
      const { row, raw } = await observed(key);
      if (!row?.confirmed) return false;
      const { confirmed, ...pending } = row;
      if ((await verifyOrphan(confirmed)) !== true) return false;
      check();
      const updated = await store.compareAndSet(
        key,
        raw,
        JSON.stringify({ ...pending, revision: row.revision + 1 }),
        check
      );
      check();
      return updated;
    },
    /** Explicitly resume an existing approval. Never accepts caller-supplied signed bytes. */
    async replay(selection: Outpoint) {
      const key = outpointKey(scope, selection);
      return admission.exclusive(async () => {
        const { row, raw } = await observed(key);
        if (!row) throw new Error('No exact signed cold withdrawal to resume');
        if (row.confirmed)
          return { txid: row.attempt.txid, status: 'confirmed' as const };
        if ((await admission.verifyReplay(row.attempt)) !== true)
          throw new Error('Cold withdrawal is not currently safe to retry');
        const current = await observed(key);
        if (current.raw !== raw)
          throw new Error('Cold withdrawal status changed before retry');
        check();
        try {
          const returned = await admission.broadcast(row.attempt.signedHex);
          return {
            txid: row.attempt.txid,
            status:
              returned === row.attempt.txid
                ? ('submitted' as const)
                : ('submission-unknown' as const),
          };
        } catch {
          return {
            txid: row.attempt.txid,
            status: 'submission-unknown' as const,
          };
        }
      });
    },
  };
}
