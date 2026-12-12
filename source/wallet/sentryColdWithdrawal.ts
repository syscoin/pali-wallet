import { address, crypto, networks, Transaction } from 'bitcoinjs-lib';
import { readSentryCollateralOutput } from '@sidhujag/sysweb3-sentry';
import { shrincsBoundCollateralOpening } from '@sidhujag/sysweb3-sentry/p2mr';
import { assertSynchronousEvmFeeGuard } from '../shared/evmFeeGuard.ts';
import {
  SENTRY_NETWORKS,
  type SentryNetwork,
} from '../shared/sentryNetworks.ts';
import type { WalletAuthentication } from '../shared/walletAuthentication.ts';
import type { SentryCollateralReservation } from './sentryCollateral.ts';

export const SENTRY_COLD_WITHDRAWAL_SUITE = 'shrincs-sha256-cold-v1';
const CONTEXT = 'SYS_P2MR_SHRINCS_COLD_COLLATERAL_V1';
const hex = /^[0-9a-f]+$/;
const hash = /^(?!0+$)[0-9a-f]{64}$/;
const validIndex = (i: number) =>
  Number.isInteger(i) && i >= 0 && i <= 0xffffffff;
export type SentryColdSelection = Readonly<{
  proTxHash: string;
  txid: string;
  vout: number;
}>;
export type SentryColdMaterial = Readonly<{
  /** Positive capability from the wallet-owned next-block snapshot. */
  suite: string;
  genesisHash: string;
  /** Complete proven unspent prevout, not the registration's current pointer. */
  parentHex: string;
  unspent: true;
  reservation: SentryCollateralReservation;
  /** Cold-key handle, not secret data, from local recovery/funding custody. */
  keyId: string;
  /** Maximum fee from the wallet scope, never the service or review request. */
  maxFeeSatoshis: string;
  publicKey: string;
  bootstrapOwnerRoot: string;
}>;
export type SentryColdWithdrawalAttempt = Readonly<{
  selection: SentryColdSelection;
  genesisHash: string;
  txid: string;
  signedHex: string;
}>;
export type SentryColdWithdrawalRequest = Readonly<{
  selection: SentryColdSelection;
  recipient: string;
  feeSatoshis: string;
}>;
export type SentryColdWithdrawalReview = Readonly<{
  network: SentryNetwork;
  selection: SentryColdSelection;
  recipient: string;
  amountSatoshis: string;
  feeSatoshis: string;
  txid: string;
}>;

export type SentryColdWithdrawalHost<Scope> = Readonly<{
  capture(): Scope;
  assertCurrent(scope: Scope): void;
  network(scope: Scope): SentryNetwork;
  readMaterial(
    scope: Scope,
    selected: SentryColdSelection
  ): Promise<SentryColdMaterial | null>;
  /** Refuse a new review while a previous signed attempt is unresolved. */
  hasPendingAttempt(
    scope: Scope,
    selected: SentryColdSelection
  ): Promise<boolean>;
  authenticate(scope: Scope, credential: WalletAuthentication): Promise<void>;
  /** Serializes against collateral admission and any other withdrawal for this wallet. */
  withAdmission<T>(scope: Scope, operation: () => Promise<T>): Promise<T>;
  signStateless(
    scope: Scope,
    keyId: string,
    digest: string,
    context: typeof CONTEXT
  ): Promise<string>;
  verifyStateless(
    publicKey: string,
    digest: string,
    signature: string,
    context: typeof CONTEXT
  ): Promise<boolean>;
  /** Durable, atomic first-attempt admission for this exact outpoint; false if already pending.
   * Never erase on transport errors. A reconciler may retry only the exact signed bytes.
   * A storage failure must reject before any external submission. */
  recordAttempt(
    scope: Scope,
    candidate: SentryColdWithdrawalAttempt
  ): Promise<boolean>;
  /** Sends only these bytes. An acknowledgment is not proof that the outpoint is spent. */
  broadcast(scope: Scope, signedHex: string): Promise<string>;
}>;

function parseFee(value: string): bigint {
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]{0,7}$/.test(value) ||
    Number(value) > 10_000_000
  )
    throw new Error('Invalid Sentry withdrawal fee');
  return BigInt(value);
}

/**
 * Review/sign only a single authenticated c4 collateral input. No reserve/list mutation
 * or generic coin-selection exception is granted, even on a reported successful send.
 * Not a public capability: host composition must independently qualify Core relay,
 * wallet-owned canonical prevout proof, cold custody and broadcast admission.
 */
export function createSentryColdWithdrawal<Scope>(
  host: SentryColdWithdrawalHost<Scope>
) {
  return async function prepare(
    req: SentryColdWithdrawalRequest,
    assertReviewCurrent: () => void = () => undefined
  ) {
    const scope = host.capture();
    const network = host.network(scope);
    const chain = SENTRY_NETWORKS[network];
    const check = () => {
      assertSynchronousEvmFeeGuard(() => host.assertCurrent(scope));
      assertSynchronousEvmFeeGuard(assertReviewCurrent);
      if (host.network(scope) !== network)
        throw new Error('Sentry withdrawal network changed');
    };
    const selection = Object.freeze({ ...req.selection });
    if (
      !hash.test(selection.proTxHash) ||
      !hash.test(selection.txid) ||
      !validIndex(selection.vout)
    )
      throw new Error('Invalid Sentry withdrawal outpoint');
    const feeSatoshis = req.feeSatoshis;
    const fee = parseFee(feeSatoshis);
    const recipient = req.recipient;
    if (
      typeof recipient !== 'string' ||
      !recipient.length ||
      recipient.length > 100
    )
      throw new Error('Invalid Sentry withdrawal recipient');
    const recipientScript = address.toOutputScript(recipient, {
      ...networks.bitcoin,
      bech32: chain.encoding.bech32Hrp,
      pubKeyHash: chain.encoding.pubKeyHash,
      scriptHash: chain.encoding.scriptHash,
    });

    async function plan(ownAttemptRecorded = false) {
      check();
      if (
        !ownAttemptRecorded &&
        (await host.hasPendingAttempt(scope, selection))
      )
        throw new Error('An exact withdrawal attempt is already pending');
      check();
      const m = await host.readMaterial(scope, selection);
      check();
      if (
        !m ||
        m.suite !== SENTRY_COLD_WITHDRAWAL_SUITE ||
        m.genesisHash !== chain.genesisHash ||
        m.unspent !== true ||
        m.reservation?.txid !== selection.txid ||
        m.reservation.vout !== selection.vout ||
        m.reservation.proTxHash !== selection.proTxHash ||
        m.reservation.pendingRegistration !== undefined ||
        m.reservation.rolloverFor !== undefined ||
        typeof m.keyId !== 'string' ||
        m.keyId.length === 0 ||
        m.keyId.length > 256 ||
        !hash.test(m.bootstrapOwnerRoot) ||
        !/^[0-9a-f]{96}$/.test(m.publicKey) ||
        typeof m.parentHex !== 'string' ||
        m.parentHex.length > 2_000_000 ||
        m.parentHex.length % 2 !== 0 ||
        !hex.test(m.parentHex)
      )
        throw new Error('Verified cold collateral withdrawal is unavailable');

      if (fee > parseFee(m.maxFeeSatoshis))
        throw new Error('Sentry withdrawal exceeds the wallet maximum fee');
      const { keyId, publicKey, bootstrapOwnerRoot, parentHex } = m;
      const authenticatedOutput = readSentryCollateralOutput(
        parentHex,
        selection
      );
      if (authenticatedOutput.valueSatoshis !== chain.collateralSatoshis)
        throw new Error('Sentry withdrawal parent or amount changed');
      const output = {
        value: BigInt(authenticatedOutput.valueSatoshis),
        script: Buffer.from(authenticatedOutput.scriptHex, 'hex'),
      };

      const opening = shrincsBoundCollateralOpening(
        chain.genesisHash,
        bootstrapOwnerRoot,
        publicKey
      );
      if ('5220' + opening.root !== Buffer.from(output.script).toString('hex'))
        throw new Error(
          'Sentry withdrawal cold authority does not match the collateral'
        );
      if (Buffer.from(recipientScript).equals(Buffer.from(output.script)))
        throw new Error(
          'Sentry withdrawal recipient is the collateral address'
        );

      const tx = new Transaction();
      tx.version = 2;
      tx.addInput(Buffer.from(selection.txid, 'hex').reverse(), selection.vout);
      tx.addOutput(recipientScript, output.value - fee);
      const leaf = Buffer.from(opening.leafScript, 'hex');
      // Fixed c4 collateral leaf is 101 bytes; one-byte CompactSize is canonical.
      if (leaf.length !== 101 || !/^c5[0-9a-f]{64}$/.test(opening.controlBlock))
        throw new Error('Invalid cold collateral leaf');
      const tapleaf = crypto.taggedHash(
        'TapLeaf',
        Buffer.concat([Buffer.from([0xc4, leaf.length]), leaf])
      );
      const digest = Buffer.from(
        tx.hashForWitnessV1(
          0,
          [output.script],
          [output.value],
          Transaction.SIGHASH_DEFAULT,
          tapleaf
        )
      ).toString('hex');
      return { keyId, publicKey, bootstrapOwnerRoot, opening, tx, digest };
    }

    const initial = await plan();
    const review: SentryColdWithdrawalReview = Object.freeze({
      network,
      selection,
      recipient,
      feeSatoshis,
      amountSatoshis: initial.tx.outs[0].value.toString(),
      txid: initial.tx.getId(),
    });
    const samePlan = async (ownAttemptRecorded = false) => {
      const current = await plan(ownAttemptRecorded);
      if (
        current.digest !== initial.digest ||
        current.tx.toHex() !== initial.tx.toHex() ||
        current.keyId !== initial.keyId ||
        current.bootstrapOwnerRoot !== initial.bootstrapOwnerRoot ||
        current.publicKey !== initial.publicKey
      )
        throw new Error('Sentry withdrawal changed after review');
      return current;
    };
    let used = false;
    return {
      review,
      async confirm(
        approved: SentryColdWithdrawalReview,
        acknowledgeNodeStops: boolean,
        credential: WalletAuthentication
      ): Promise<{ txid: string; status: 'submitted' | 'submission-unknown' }> {
        check();
        if (used || approved !== review || acknowledgeNodeStops !== true)
          throw new Error(
            'Confirm the exact Sentry withdrawal and acknowledge that it stops the node'
          );
        used = true;
        await host.authenticate(scope, credential);
        check();
        return host.withAdmission(scope, async () => {
          const candidate = await samePlan();
          const signature = await host.signStateless(
            scope,
            candidate.keyId,
            candidate.digest,
            CONTEXT
          );
          check();
          if (
            !/^ff[0-9a-f]{11552}$/.test(signature) ||
            !(await host.verifyStateless(
              candidate.publicKey,
              candidate.digest,
              signature,
              CONTEXT
            ))
          )
            throw new Error('Invalid stateless cold collateral signature');
          await samePlan();
          check();
          const tx = candidate.tx;
          tx.setWitness(0, [
            Buffer.from(signature, 'hex'),
            Buffer.from(candidate.publicKey, 'hex'),
            Buffer.from(candidate.opening.leafScript, 'hex'),
            Buffer.from(candidate.opening.controlBlock, 'hex'),
          ]);
          const signedHex = tx.toHex();
          if (
            !(await host.recordAttempt(
              scope,
              Object.freeze({
                selection,
                genesisHash: chain.genesisHash,
                txid: review.txid,
                signedHex,
              })
            ))
          )
            throw new Error('An exact withdrawal attempt is already pending');
          // The durable commit can take time. Never dispatch after proof,
          // policy or wallet authority changed while committing the record.
          await samePlan(true);
          check();
          try {
            const returned = await host.broadcast(scope, signedHex);
            return {
              txid: review.txid,
              status:
                returned === review.txid ? 'submitted' : 'submission-unknown',
            };
          } catch {
            return { txid: review.txid, status: 'submission-unknown' };
          }
        });
      },
    };
  };
}

export type SentryColdWithdrawalApproval = Readonly<{
  id: string;
  withdrawal: SentryColdWithdrawalReview;
}>;

/** One wallet-private review, usable across an extension RPC serialization boundary or native UI.
 * Instantiate only for a qualified custody host; without one do not offer a Send button. */
export function createSentryColdReviewSession<Scope>(
  host: SentryColdWithdrawalHost<Scope>,
  presentation: Readonly<{ now(): number; createId(): string }>
) {
  const prepareWithdrawal = createSentryColdWithdrawal(host);
  type Entry = {
    readonly id: string;
    readonly expires: number;
    pending?: Awaited<ReturnType<typeof prepareWithdrawal>>;
    confirming: boolean;
  };
  let entry: Entry | undefined;
  let disposed = false;
  const assertReady = (candidate: Entry) => {
    if (
      disposed ||
      entry !== candidate ||
      presentation.now() >= candidate.expires
    )
      throw new Error('Cold withdrawal review is stale');
  };
  return {
    async prepare(
      req: SentryColdWithdrawalRequest
    ): Promise<SentryColdWithdrawalApproval> {
      if (disposed || entry?.confirming)
        throw new Error('Cold withdrawal review is unavailable');
      const fresh: Entry = {
        id: presentation.createId(),
        expires: presentation.now() + 10 * 60_000,
        confirming: false,
      };
      entry = fresh;
      const check = () => assertReady(fresh);
      try {
        fresh.pending = await prepareWithdrawal(req, check);
        check();
        return Object.freeze({
          id: fresh.id,
          withdrawal: fresh.pending.review,
        });
      } catch (error) {
        if (entry === fresh) entry = undefined;
        throw error;
      }
    },
    async confirm(
      req: Readonly<{
        id: string;
        acknowledgeNodeStops: boolean;
        credential: WalletAuthentication;
      }>
    ) {
      const candidate = entry;
      if (
        !candidate?.pending ||
        candidate.confirming ||
        req.id !== candidate.id ||
        req.acknowledgeNodeStops !== true
      )
        throw new Error(
          'Confirm the exact Sentry withdrawal and acknowledge that it stops the node'
        );
      assertReady(candidate);
      candidate.confirming = true;
      try {
        return await candidate.pending.confirm(
          candidate.pending.review,
          true,
          req.credential
        );
      } finally {
        if (entry === candidate) entry = undefined;
      }
    },
    cancel(id: string) {
      if (entry?.id === id) entry = undefined;
    },
    dispose() {
      disposed = true;
      entry = undefined;
    },
  };
}

/** Requalify persisted exact bytes against the original cold leaf and fresh unspent evidence.
 * Does not mint approval, read signing keys, rebuild outputs, or call the signer. */
export function createSentryColdReplayVerifier<Scope>(
  host: Pick<
    SentryColdWithdrawalHost<Scope>,
    'network' | 'assertCurrent' | 'readMaterial' | 'verifyStateless'
  >
) {
  return async (scope: Scope, candidate: SentryColdWithdrawalAttempt) => {
    const chain = SENTRY_NETWORKS[host.network(scope)];
    const check = () => {
      assertSynchronousEvmFeeGuard(() => host.assertCurrent(scope));
      if (SENTRY_NETWORKS[host.network(scope)] !== chain)
        throw new Error('Cold withdrawal replay network changed');
    };
    const { txid, signedHex, genesisHash } = candidate;
    const selection = Object.freeze({ ...candidate.selection });
    if (
      genesisHash !== chain.genesisHash ||
      !hash.test(txid) ||
      !hash.test(selection.txid) ||
      !hash.test(selection.proTxHash) ||
      !validIndex(selection.vout) ||
      typeof signedHex !== 'string' ||
      signedHex.length > 13000 ||
      signedHex.length % 2 !== 0 ||
      !hex.test(signedHex)
    )
      return false;
    check();
    const material = await host.readMaterial(scope, selection);
    check();
    if (
      material?.suite !== SENTRY_COLD_WITHDRAWAL_SUITE ||
      material.unspent !== true ||
      material.genesisHash !== genesisHash ||
      material.reservation?.txid !== selection.txid ||
      material.reservation.vout !== selection.vout ||
      material.reservation.proTxHash !== selection.proTxHash ||
      material.reservation.pendingRegistration !== undefined ||
      material.reservation.rolloverFor !== undefined ||
      typeof material.parentHex !== 'string' ||
      material.parentHex.length > 2_000_000
    )
      return false;
    const previous = readSentryCollateralOutput(material.parentHex, selection);
    const opening = shrincsBoundCollateralOpening(
      genesisHash,
      material.bootstrapOwnerRoot,
      material.publicKey
    );
    if (
      previous.valueSatoshis !== chain.collateralSatoshis ||
      previous.scriptHex !== '5220' + opening.root
    )
      return false;
    const tx = Transaction.fromHex(signedHex);
    const prevout = tx.ins[0];
    const value = BigInt(previous.valueSatoshis);
    if (
      tx.getId() !== txid ||
      tx.toHex() !== signedHex ||
      tx.version !== 2 ||
      tx.locktime !== 0 ||
      tx.ins.length !== 1 ||
      tx.outs.length !== 1 ||
      prevout.sequence !== Transaction.DEFAULT_SEQUENCE ||
      prevout.script.length ||
      Buffer.from(prevout.hash).reverse().toString('hex') !== selection.txid ||
      prevout.index !== selection.vout ||
      tx.outs[0].value <= BigInt(0) ||
      tx.outs[0].value >= value ||
      value - tx.outs[0].value > parseFee(material.maxFeeSatoshis) ||
      Buffer.from(tx.outs[0].script).toString('hex') === previous.scriptHex ||
      prevout.witness.length !== 4
    )
      return false;
    const [proof, key, leaf, control] = prevout.witness.map((item) =>
      Buffer.from(item)
    );
    if (
      proof.length !== 5777 ||
      proof[0] !== 0xff ||
      key.toString('hex') !== material.publicKey ||
      leaf.toString('hex') !== opening.leafScript ||
      control.toString('hex') !== opening.controlBlock
    )
      return false;
    const tapleaf = crypto.taggedHash(
      'TapLeaf',
      Buffer.concat([Buffer.from([0xc4, 101]), leaf])
    );
    const digest = Buffer.from(
      tx.hashForWitnessV1(
        0,
        [Buffer.from(previous.scriptHex, 'hex')],
        [value],
        Transaction.SIGHASH_DEFAULT,
        tapleaf
      )
    ).toString('hex');
    const verified = await host.verifyStateless(
      material.publicKey,
      digest,
      proof.toString('hex'),
      CONTEXT
    );
    check();
    return verified === true;
  };
}
