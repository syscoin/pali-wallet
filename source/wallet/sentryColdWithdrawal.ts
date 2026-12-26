import {
  readSentryCollateralOutput,
  stripSentryCollateralWitness,
} from '@sidhujag/sysweb3-sentry';
import {
  sentryP2MRAddress,
  shrincsCollateralOpening,
} from '@sidhujag/sysweb3-sentry/p2mr';
import { address, crypto, Transaction } from 'bitcoinjs-lib';

import {
  abortable,
  boundedStreamResponseText,
  cancelResponseBody,
  checkAborted,
} from '../shared/boundedHttp.ts';
import {
  SENTRY_NETWORKS,
  validateSentryFeeLimit,
} from '../shared/sentryNetworks.ts';

import {
  isSentryCollateralReservation,
  type SentryCollateralReservation,
  type SentryCollateralRegistry,
} from './sentryCollateral.ts';
import type { RunSentryCrypto } from './sentryCryptoJobs.ts';
import type { SentryAuthorityKey, SentryKeySummary } from './sentryKeyVault.ts';
import { readIndexedShrincsStatus } from './shrincsActivation.ts';

type Network = 'mainnet' | 'testnet';
export type ColdReceipt = Readonly<{
  state: 'submitted' | 'confirmed' | 'unknown';
  txid: string;
}>;
export type ColdReview = Readonly<{
  amountSatoshis: string;
  feeSatoshis: string;
  id: string;
  network: Network;
  proTxHash: string;
  recipient: string;
  resubmit: boolean;
  txid: string;
}>;
export type ColdResult = ColdReceipt | ColdReview;
export type ColdScope = Readonly<{
  check(): void;
  fetch: typeof globalThis.fetch;
  lifetime?: AbortSignal;
  network: Network;
  recipient: string;
  registry: Pick<
    SentryCollateralRegistry,
    | 'captureSentryCollateralAdmission'
    | 'readColdWithdrawal'
    | 'finishColdWithdrawal'
    | 'submitColdWithdrawal'
  >;
  runCrypto: RunSentryCrypto;
  settings(): Promise<{
    keys: readonly SentryKeySummary[];
    maxFeeSatoshis: string;
  }>;
  url: string;
  walletIdentity: string;
}>;
export const hasColdKey = (keys: readonly SentryKeySummary[]) =>
  keys.some((k) => k.scheme === 'shrincs-sha256' && k.role === 'collateral');

const hash = /^[a-f0-9]{64}$/;
const changed = () => new Error('Collateral changed. Review it again.');
const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

function walletTransport(scope: ColdScope) {
  const endpoint = new URL(scope.url);
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw changed();
  const base = endpoint.href.replace(/\/$/, '');
  return async (path: string, limit = 128 * 1024, body?: string) => {
    const url = base + '/api/v2/' + path;
    const controller = new AbortController();
    const signal = controller.signal;
    const abort = () => controller.abort();
    scope.check();
    if (scope.lifetime?.aborted) throw changed();
    scope.lifetime?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 12000);
    let response: Response | undefined;
    try {
      response = await abortable(
        scope
          .fetch(url, {
            method: body ? 'POST' : 'GET',
            body,
            signal,
            redirect: 'error',
            credentials: 'omit',
            cache: 'no-store',
            referrerPolicy: 'no-referrer',
          })
          .then((r) => {
            if (signal.aborted) cancelResponseBody(r);
            return r;
          }),
        signal
      );
      scope.check();
      if (
        !response ||
        response.redirected !== false ||
        response.url !== url ||
        !response.ok
      )
        throw changed();
      const text = await boundedStreamResponseText(response, signal, limit);
      scope.check();
      checkAborted(signal);
      return JSON.parse(text);
    } finally {
      if (response) cancelResponseBody(response);
      clearTimeout(timer);
      scope.lifetime?.removeEventListener('abort', abort);
    }
  };
}

function feeFor(rate: unknown, size: number) {
  // Blockbook returns SYS per kilobyte. Round up once at the final satoshi.
  if (
    typeof rate !== 'string' ||
    !/^(?:0|[1-9]\d{0,3})(?:\.\d{1,8})?$/.test(rate)
  )
    throw new Error('Fee estimate unavailable');
  const [sys, fraction = ''] = rate.split('.');
  const perK = BigInt(sys + fraction.padEnd(8, '0'));
  if (!perK) throw new Error('Fee estimate unavailable');
  return (
    ((perK < BigInt(1000) ? BigInt(1000) : perK) * BigInt(size) + BigInt(999)) /
    BigInt(1000)
  );
}

type Plan = Awaited<ReturnType<typeof build>>;
async function build(
  scope: ColdScope,
  point: SentryCollateralReservation,
  saved: string | undefined,
  approvedFee?: string
) {
  const { network, recipient, check } = scope;
  if (network !== 'mainnet' && network !== 'testnet') throw changed();
  const chain = SENTRY_NETWORKS[network];
  const receive = address.fromBech32(recipient);
  if (
    receive.version !== 2 ||
    receive.prefix !== chain.encoding.bech32Hrp ||
    receive.data.length !== 32
  )
    throw changed();
  const destination = Buffer.concat([Buffer.from([0x52, 32]), receive.data]);
  const read = walletTransport(scope);
  const tip = async () => {
    const current = await readIndexedShrincsStatus(
      chain.chainId,
      (path) => read(path.slice('/api/v2/'.length)),
      check
    );
    if (current?.p2mr.shrincsOwnerActive !== true)
      throw new Error('PQ Sentry withdrawals are not active on this network');
    return current;
  };
  const first = await tip();
  const { keys, maxFeeSatoshis } = await scope.settings();
  check();
  const raw = await read('tx/' + point.txid, 10 * 1024 * 1024);
  if (
    raw?.txid !== point.txid ||
    typeof raw.hex !== 'string' ||
    !Number.isSafeInteger(raw.blockHeight) ||
    raw.blockHeight < 1 ||
    raw.blockHeight > first.blocks ||
    !hash.test(raw.blockHash) ||
    (await read('block-index/' + raw.blockHeight))?.blockHash !== raw.blockHash
  )
    throw changed();
  const parent = stripSentryCollateralWitness(raw.hex, point);
  const output = readSentryCollateralOutput(parent, point);
  if (
    output.valueSatoshis !== chain.collateralSatoshis ||
    output.scriptHex === toHex(destination)
  )
    throw changed();
  const matches = keys
    .filter(
      (k) =>
        k.role === 'collateral' &&
        k.scheme === 'shrincs-sha256' &&
        k.network === network
    )
    .map((key) => ({
      key,
      opening: shrincsCollateralOpening(
        chain.genesisHash,
        key.publicKey,
        key.bootstrapOwnerRoot
      ),
    }))
    .filter(({ opening }) => output.scriptHex === '5220' + opening.root);
  if (matches.length !== 1 || !matches[0])
    throw new Error('Import the Core collateral backup for this Sentry');
  const { key, opening } = matches[0];
  const collateralAddress = sentryP2MRAddress(
    opening.root,
    chain.encoding.bech32Hrp
  );
  const leaf = Buffer.from(opening.leafScript, 'hex');
  if (
    leaf.length !== (key.bootstrapOwnerRoot ? 101 : 67) ||
    !/^c5[0-9a-f]{64}$/.test(opening.controlBlock)
  )
    throw changed();
  const value = BigInt(output.valueSatoshis);
  const tx = new Transaction();
  tx.version = 2;
  tx.addInput(Buffer.from(point.txid, 'hex').reverse(), point.vout);
  tx.addOutput(destination, value);
  const witness = (sig: Uint8Array) => [
    sig,
    Buffer.from(key.publicKey, 'hex'),
    leaf,
    Buffer.from(opening.controlBlock, 'hex'),
  ];
  tx.setWitness(0, witness(new Uint8Array(5777)));
  const previous = saved ? Transaction.fromHex(saved) : undefined;
  const original = previous?.outs[0];
  const previousSignature = previous?.ins[0]?.witness[0];
  if (
    previous &&
    (!original ||
      !previousSignature ||
      previous.ins.length !== 1 ||
      previous.outs.length !== 1)
  )
    throw changed();
  const fee = original
    ? value - original.value
    : approvedFee
    ? BigInt(approvedFee)
    : feeFor((await read('estimatefee/1'))?.result, tx.virtualSize());
  if (
    fee < BigInt(tx.virtualSize()) ||
    fee >= value ||
    fee > BigInt(validateSentryFeeLimit(maxFeeSatoshis))
  )
    throw new Error('Withdrawal fee exceeds the Sentry fee limit');
  const payout = tx.outs[0];
  if (!payout) throw changed();
  payout.value = value - fee;
  const leafHash = crypto.taggedHash(
    'TapLeaf',
    Buffer.concat([Buffer.from([0xc4, leaf.length]), leaf])
  );
  const digest = toHex(
    tx.hashForWitnessV1(
      0,
      [Buffer.from(output.scriptHex, 'hex')],
      [value],
      Transaction.SIGHASH_DEFAULT,
      leafHash
    )
  );
  const txid = tx.getId();
  const attach = async (signature: string) => {
    if (!/^ff[0-9a-f]{11552}$/.test(signature)) throw changed();
    const verified = await scope.runCrypto<{ verified: boolean }>(
      {
        type: 'verifyColdCollateral',
        publicKey: key.publicKey,
        digest,
        signature,
      },
      check
    );
    check();
    if (verified.verified !== true) throw changed();
    tx.setWitness(0, witness(Buffer.from(signature, 'hex')));
    return tx.toHex();
  };
  if (previousSignature && (await attach(toHex(previousSignature))) !== saved)
    throw changed();
  const utxos = await read('utxo/' + collateralAddress);
  if (!Array.isArray(utxos)) throw changed();
  const rows = utxos.filter(
    (row) => row?.txid === point.txid && row.vout === point.vout
  );
  let receipt: ColdReceipt | undefined;
  if (rows.length === 0 && saved) {
    const known = await read('tx/' + txid, 256 * 1024);
    if (known?.txid !== txid || known.hex !== saved) throw changed();
    const confirmed =
      Number.isSafeInteger(known.blockHeight) &&
      known.blockHeight > 0 &&
      known.blockHeight <= first.blocks &&
      hash.test(known.blockHash) &&
      (await read('block-index/' + known.blockHeight))?.blockHash ===
        known.blockHash;
    receipt = { txid, state: confirmed ? 'confirmed' : 'submitted' };
  } else if (
    rows.length !== 1 ||
    rows[0].height !== raw.blockHeight ||
    rows[0].value !== output.valueSatoshis ||
    rows[0].confirmations !== first.blocks - raw.blockHeight + 1 ||
    (rows[0].assetInfo !== null && rows[0].assetInfo !== undefined)
  )
    throw changed();
  if ((await tip()).bestBlockHash !== first.bestBlockHash) throw changed();
  check();
  return {
    key,
    collateralAddress,
    amount: payout.value.toString(),
    fee: fee.toString(),
    digest,
    attach,
    txid,
    receipt,
  };
}

export function createColdWithdrawals() {
  let current:
    | {
        confirm: (unlock: ColdUnlock) => Promise<ColdReceipt>;
        review: ColdReview;
      }
    | undefined;
  let generation = 0;
  const cancel = () => {
    current = undefined;
    generation++;
  };
  const prepare = async (
    scope: ColdScope,
    reservation: SentryCollateralReservation
  ): Promise<ColdResult> => {
    cancel();
    const seq = generation;
    const check = () => {
      scope.check();
      if (seq !== generation || scope.lifetime?.aborted) throw changed();
    };
    const { txid, vout, proTxHash } = reservation;
    const point = Object.freeze({ txid, vout, proTxHash });
    if (
      !isSentryCollateralReservation(point) ||
      !proTxHash ||
      reservation.rolloverFor !== undefined ||
      reservation.pendingRegistration !== undefined
    )
      throw changed();
    const { registry, network, walletIdentity } = scope;
    const owner = {
      walletIdentity,
      genesisHash: SENTRY_NETWORKS[network].genesisHash,
    };
    check();
    const admission = await registry.captureSentryCollateralAdmission(owner);
    const saved = await registry.readColdWithdrawal(owner, point);
    const active = { ...scope, check };
    const plan = await build(active, point, saved);
    check();
    const reconcile = async (receipt: ColdReceipt) => {
      if (receipt.state === 'confirmed' && saved) {
        await registry.finishColdWithdrawal(owner, point, saved, check);
        check();
      }
      return receipt;
    };
    if (plan.receipt) return reconcile(plan.receipt);
    const review: ColdReview = Object.freeze({
      id: globalThis.crypto.randomUUID(),
      network,
      recipient: scope.recipient,
      txid: plan.txid,
      proTxHash,
      amountSatoshis: plan.amount,
      feeSatoshis: plan.fee,
      resubmit: !!saved,
    });
    const deadline = performance.now() + 120_000;
    current = {
      review,
      async confirm(unlock) {
        check();
        if (performance.now() >= deadline) throw changed();
        const load = await unlock(check);
        check();
        const refreshed: Plan = await build(
          active,
          point,
          saved,
          review.feeSatoshis
        );
        check();
        if (refreshed.receipt) return reconcile(refreshed.receipt);
        if (
          refreshed.digest !== plan.digest ||
          refreshed.key.id !== plan.key.id ||
          refreshed.txid !== plan.txid ||
          refreshed.collateralAddress !== plan.collateralAddress ||
          performance.now() >= deadline
        )
          throw changed();
        let signed = saved;
        if (!signed) {
          const key = await load(plan.key.id);
          check();
          if (
            key.publicKey !== plan.key.publicKey ||
            key.bootstrapOwnerRoot !== plan.key.bootstrapOwnerRoot ||
            key.role !== 'collateral' ||
            key.scheme !== 'shrincs-sha256'
          )
            throw changed();
          const { signature } = await scope.runCrypto<{ signature: string }>(
            {
              type: 'signColdCollateral',
              key,
              network,
              digest: plan.digest,
              collateralAddress: plan.collateralAddress,
            },
            check
          );
          check();
          signed = await refreshed.attach(signature);
        }
        check();
        const raw = signed;
        let submitted = false;
        await registry.submitColdWithdrawal(
          owner,
          point,
          admission,
          saved,
          raw,
          check,
          async () => {
            // A lost reply is ambiguous. Keep the exact attempt for the next explicit review.
            try {
              const ack = await walletTransport(active)('sendtx/', 16384, raw);
              submitted = ack?.result === plan.txid && !ack.error;
            } catch {
              check();
            }
          }
        );
        check();
        return { txid: plan.txid, state: submitted ? 'submitted' : 'unknown' };
      },
    };
    return review;
  };
  return {
    cancel,
    prepare,
    async confirm(id: string, acknowledged: boolean, unlock: ColdUnlock) {
      const owned = current;
      current = undefined;
      if (!owned || owned.review.id !== id || acknowledged !== true)
        throw changed();
      return owned.confirm(unlock);
    },
  };
}
export type ColdUnlock = (
  check: () => void
) => Promise<(id: string) => Promise<SentryAuthorityKey>>;
