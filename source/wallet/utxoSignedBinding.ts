import { PsbtUtils } from '@sidhujag/sysweb3-keyring/cjs/utils/psbt.js';
import { getNetworkConfig } from '@sidhujag/sysweb3-network/cjs/networks.js';
import { utils as syscoinUtils } from 'syscoinjs-lib';
import { coinSelect } from 'syscointx-js';

import { p2mrPaymentParameters } from '../shared/p2mrPaymentAddress.ts';
import { SENTRY_NETWORKS } from '../shared/sentryNetworks.ts';
import { supportsSptUtxoChain } from '../shared/sptInventory.ts';
import { assertUtxoSoftwareSpend } from '../shared/utxoSoftwareCustody.ts';
import { inspectUtxoRbf } from '../shared/utxoTransactionOptions.ts';
import {
  isP2MRScript,
  attachVerifiedP2MRParents,
} from '../utils/p2mrPaymentPsbt.ts';
import { assertPsbtWorkBudget } from '../utils/psbtWorkBudget.ts';
import { p2mrPaymentNetwork } from '../utils/syscoinPsbtReview.ts';
import {
  ALLOCATION_BURN_TO_SYSCOIN_VERSION,
  ALLOCATION_SEND_VERSION,
  assertPlainAllocationSendData,
  createUtxoFeeReview,
  getSyscoinPsbtValueSummary,
  getVerifiedSyscoinPsbtValueSummary,
  type RawTransactionBatchFetcher,
  isPositiveSptAmount,
} from '../utils/syscoinPsbtValues.ts';
import { utxoInputOutpoints } from '../utils/utxoAcknowledgedInputs.ts';

import {
  assertPaymentSuccessorQuote,
  type UtxoCompactOutput,
  type utxoCompactSuccessorJournal,
} from './utxoCompactSuccessor.ts';
import type { Psbt, Transaction } from 'bitcoinjs-lib';

export type UtxoSignedScope = Readonly<{
  account: Readonly<{
    address: string;
    id: number;
    type: 'HDAccount' | 'Imported' | 'Ledger' | 'Trezor';
    xpub: string;
  }>;
  network: Readonly<{
    chainId: number;
    currency: string;
    genesisHash: string;
    kind: 'syscoin';
    slip44: number;
    url: string;
  }>;
  profileId: string;
}>;

type PsbtData = Readonly<{ assets: string; psbt: string }>;
type UtxoAmount = Readonly<{ address: string; amountSatoshis: string }>;
type SptAmount = Readonly<{ assetGuid: string; rawAmount: string }>;
export type ReviewedUtxoOutput = UtxoAmount & Readonly<{ asset?: SptAmount }>;
export type UtxoWalletPayment =
  | (UtxoAmount & Readonly<{ kind: 'native' }>)
  | (SptAmount &
      Readonly<{ address: string; changeAddress: string; kind: 'spt' }>);
type UtxoReview = Readonly<{
  feeSatoshis: string;
  outpoints: readonly string[];
  outputs: readonly ReviewedUtxoOutput[];
  recipient: ReviewedUtxoOutput;
}>;
type SubmissionDescriptor = Readonly<{
  rawTransaction: string;
  txid: string;
  url: string;
}>;

export type UtxoSignedBindingRecord = SubmissionDescriptor &
  Readonly<{
    review: UtxoReview;
    scope: UtxoSignedScope;
    virtualSize: number;
  }>;

function snapshotPsbt({ psbt, assets }: PsbtData): PsbtData {
  if (typeof psbt !== 'string' || typeof assets !== 'string')
    throw new Error('Invalid UTXO quote');
  const data = Object.freeze({ psbt, assets });
  assertPsbtWorkBudget(data);
  return data;
}

/** Match the owned SyscoinJS send path under the captured Blockbook base. */
export function utxoSubmissionUrl(base: string): string {
  const url = new URL(base);
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    /[?#]/.test(url.href)
  )
    throw new Error('Invalid UTXO submission endpoint');
  url.pathname = url.pathname.replace(/\/$/, '') + '/api/v2/sendtx/';
  return url.href;
}

function unsignedTransactionHex(psbt: Psbt): string {
  return Buffer.from(psbt.data.globalMap.unsignedTx.toBuffer()).toString('hex');
}

export function withoutSignatures(transaction: Transaction): string {
  const unsigned = transaction.clone();
  unsigned.stripWitnesses();
  for (const input of unsigned.ins) input.script = new Uint8Array();
  return unsigned.toHex();
}

function assertBindingCurrent(assertCurrent: () => void): void {
  const result: unknown = assertCurrent();
  if (result === undefined) return;
  void Promise.resolve(result).catch(() => undefined);
  throw new Error('UTXO binding requires a synchronous owner');
}

const excessiveUtxoFee = () =>
  Object.assign(
    new Error(
      'Transaction fee exceeds the wallet safety limit. Lower the fee and try again.'
    ),
    { code: 'UTXO_FEE_RATE_EXCEEDED' }
  );

export function extractUtxoSignedTransaction(finalized: Psbt) {
  let transaction: Transaction;
  try {
    transaction = finalized.extractTransaction();
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith('Warning: You are paying around ') &&
      error.message.includes('setMaximumFeeRate')
    )
      throw excessiveUtxoFee();
    throw error;
  }
  if (transaction.version !== ALLOCATION_BURN_TO_SYSCOIN_VERSION)
    return { transaction, feeSatoshis: finalized.getFee().toString() };

  // The SDK subtracts the protocol-funded SYS mint from its finalized fee.
  // Apply the same mint validation as the review and enforce the PSBT's limit
  // against the economic fee and the actual signed transaction size.
  const { feeSatoshis } = getSyscoinPsbtValueSummary(finalized);
  const maximumFeeRate = BigInt(finalized['opts'].maximumFeeRate);
  if (BigInt(feeSatoshis) >= maximumFeeRate * BigInt(transaction.virtualSize()))
    throw excessiveUtxoFee();
  return { transaction, feeSatoshis };
}

/** Bind an authenticated quote to the final bytes in either wallet host. */
export function createUtxoTransactionBinding(
  quote: Psbt,
  feeSatoshis: string,
  assertCurrent: () => void
) {
  const check = () => assertBindingCurrent(assertCurrent);
  check();
  if (
    typeof feeSatoshis !== 'string' ||
    !/^(0|[1-9][0-9]{0,19})$/.test(feeSatoshis)
  )
    throw new Error('Invalid authenticated UTXO fee');
  const unsigned = unsignedTransactionHex(quote);
  const review = createUtxoFeeReview(quote, feeSatoshis);
  const outpoints = Object.freeze(utxoInputOutpoints(quote.txInputs));
  const changed = (message: string) =>
    Object.assign(new Error(message), {
      code: 'UTXO_QUOTE_FEE_CHANGED',
      transactionNotBroadcast: true,
    });
  return Object.freeze({
    review,
    outpoints,
    // Ordinary native HD spends have one fixed-width P2MR opening per input.
    // A shorter witness can cross the extraction limit after a slot is spent.
    async assertCompactFee(
      candidates: readonly UtxoCompactOutput[],
      getJournal: () => Promise<
        ReturnType<typeof utxoCompactSuccessorJournal> | undefined
      >
    ) {
      if (!candidates.length) return;
      const fee = BigInt(feeSatoshis);
      const ceiling = BigInt(quote['opts'].maximumFeeRate);
      const exceeds = (compact: number) => {
        // Marker and flag, then item count, length prefixes and four witness items.
        const opening = 1 + 3 + (1 + 48) + (1 + 68) + (1 + 33);
        const witness =
          2 + outpoints.length * (opening + 5777) - compact * (5777 - 548);
        return (
          fee >= ceiling * BigInt(unsigned.length / 2 + Math.ceil(witness / 4))
        );
      };
      // Usual quotes require no extra storage or network reads. Restored
      // accounts can spend the same outpoint without a local one-use grant.
      if (!exceeds(candidates.length)) return;
      if (exceeds(0)) throw excessiveUtxoFee();
      check();
      const journal = await getJournal();
      check();
      // An unavailable wallet salt can become readable again at approval.
      if (!journal) throw excessiveUtxoFee();
      let pending = 0;
      for (const candidate of candidates) {
        if (await journal.isPending(candidate, check)) pending++;
        if (exceeds(pending)) throw excessiveUtxoFee();
      }
    },
    bindSigned(finalized: Psbt) {
      check();
      if (unsignedTransactionHex(finalized) !== unsigned)
        throw changed('Signed PSBT differs from the reviewed transaction');
      const { transaction, feeSatoshis: signedFee } =
        extractUtxoSignedTransaction(finalized);
      if (
        withoutSignatures(transaction) !== unsigned ||
        signedFee !== review.feeSatoshis
      )
        throw changed(
          'Signed transaction differs from the reviewed inputs or fee'
        );
      const result = Object.freeze({
        rawTransaction: transaction.toHex(),
        txid: transaction.getId(),
        virtualSize: transaction.virtualSize(),
        feeSatoshis: review.feeSatoshis,
        outpoints,
      });
      check();
      return result;
    },
  });
}

const MAX_SPT_GUID = BigInt('18446744073709551615');

export const isPositiveSptGuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[1-9][0-9]{0,19}$/.test(value) &&
  BigInt(value) <= MAX_SPT_GUID;

function assertSptFunding(
  network: UtxoSignedScope['network'],
  inputValuesSatoshis: readonly string[]
): void {
  const registered = Object.values(SENTRY_NETWORKS).find(
    ({ chainId, genesisHash }) =>
      chainId === network.chainId && genesisHash === network.genesisHash
  );
  if (!registered) throw new Error('Unable to identify SPT collateral rules');
  // Internal Sentry registrations can use more than the external key-hash scripts.
  if (inputValuesSatoshis.includes(registered.collateralSatoshis))
    throw Object.assign(
      new Error(
        'This asset transfer would spend a possible Sentry collateral output'
      ),
      {
        code: 'UTXO_POSSIBLE_SENTRY_COLLATERAL',
        transactionNotBroadcast: true,
      }
    );
}

function reviewSptPayment(
  psbt: Psbt,
  summary: Awaited<ReturnType<typeof getVerifiedSyscoinPsbtValueSummary>>,
  payment: Extract<UtxoWalletPayment, { kind: 'spt' }>,
  toScript: (address: string) => Buffer
): readonly ReviewedUtxoOutput[] {
  const invalid = () =>
    new Error('PSBT does not match the ordinary SPT review');
  const recipient = toScript(payment.address);
  const change = toScript(payment.changeAddress);
  if (
    recipient.equals(change) ||
    summary.inputAssets.some(({ assetGuid }) => assetGuid !== payment.assetGuid)
  )
    throw invalid();
  const [allocation] = summary.assetAllocations;
  if (
    summary.assetAllocations.length !== 1 ||
    allocation?.assetGuid !== payment.assetGuid
  )
    throw invalid();
  const amounts = new Map<number, string>();
  for (const { n, value } of allocation.values) {
    if (amounts.has(n)) throw invalid();
    amounts.set(n, value);
  }
  assertPlainAllocationSendData(
    syscoinUtils.bitcoinjs.Transaction.fromHex(unsignedTransactionHex(psbt))
  );

  let paid: ReviewedUtxoOutput | undefined;
  const changeOutputs: ReviewedUtxoOutput[] = [];
  for (const [index, output] of psbt.txOutputs.entries()) {
    const rawAmount = amounts.get(index);
    const script = Buffer.from(output.script);
    if (script[0] === syscoinUtils.bitcoinjs.opcodes.OP_RETURN) {
      if (rawAmount !== undefined) throw invalid();
      continue;
    }
    if (!output.address) throw invalid();
    const amountSatoshis = summary.outputValuesSatoshis[index]!;
    const asset =
      rawAmount === undefined
        ? undefined
        : Object.freeze({ assetGuid: payment.assetGuid, rawAmount });
    const projected = Object.freeze({
      address: output.address,
      amountSatoshis,
      ...(asset ? { asset } : {}),
    });
    if (script.equals(recipient)) {
      // This builder uses the shared destination-script dust policy for the
      // recipient carrier. A native payment must have its own review.
      if (
        paid ||
        rawAmount !== payment.rawAmount ||
        amountSatoshis !==
          coinSelect.utils.dustThreshold({ scriptPubKey: script }).toString()
      )
        throw invalid();
      paid = projected;
    } else {
      if (!script.equals(change)) throw invalid();
      changeOutputs.push(projected);
    }
  }
  if (!paid) throw invalid();
  return Object.freeze([paid, ...changeOutputs]);
}

/** Retain the verified quote for trusted custody. The host owns consent and durable commit. */
export async function prepareUtxoSignedBinding(
  { profileId, account, network }: UtxoSignedScope,
  quote: PsbtData,
  payment: UtxoWalletPayment,
  ports: Readonly<{
    assertCurrent: () => void;
    assertP2MRPaymentActive?: (genesisHash: string) => Promise<void>;
    fetchPreviousTransaction: (txid: string) => Promise<unknown>;
    fetchPreviousTransactions?: RawTransactionBatchFetcher;
    onFundingProgress?: (completed: number, total: number) => void;
    ownsPaymentScript?: (script: Uint8Array, change?: boolean) => boolean;
    successor?: UtxoCompactOutput;
  }>
) {
  const { assertCurrent, fetchPreviousTransaction, onFundingProgress } = ports;
  const check = () => assertBindingCurrent(assertCurrent);
  check();
  const intent: UtxoWalletPayment = Object.freeze({ ...payment });
  const scope = Object.freeze({
    profileId,
    account: Object.freeze({
      id: account.id,
      type: account.type,
      address: account.address,
      xpub: account.xpub,
    }),
    network: Object.freeze({
      kind: network.kind,
      chainId: network.chainId,
      slip44: network.slip44,
      currency: network.currency,
      url: network.url,
      genesisHash: network.genesisHash,
    }),
  });
  if (
    !/^0x[0-9a-f]{64}$/.test(scope.profileId) ||
    !Number.isSafeInteger(scope.account.id) ||
    scope.account.id < 0 ||
    (scope.account.type !== 'HDAccount' &&
      scope.account.type !== 'Imported' &&
      scope.account.type !== 'Ledger' &&
      scope.account.type !== 'Trezor') ||
    !scope.account.address ||
    !scope.account.xpub ||
    scope.network.kind !== 'syscoin' ||
    !Number.isSafeInteger(scope.network.chainId) ||
    scope.network.chainId < 0 ||
    !Number.isSafeInteger(scope.network.slip44) ||
    scope.network.slip44 < 0 ||
    !scope.network.currency ||
    !/^[0-9a-f]{64}$/.test(scope.network.genesisHash) ||
    (intent.kind === 'native'
      ? !/^[1-9][0-9]{0,19}$/.test(intent.amountSatoshis)
      : intent.kind !== 'spt' ||
        !supportsSptUtxoChain(scope.network.chainId) ||
        !isPositiveSptGuid(intent.assetGuid) ||
        !isPositiveSptAmount(intent.rawAmount))
  )
    throw new Error('Invalid ordinary UTXO review scope or amount');

  const url = utxoSubmissionUrl(scope.network.url);
  const psbt = snapshotPsbt(quote);
  const parsed: Psbt = PsbtUtils.fromPali(psbt, scope.network);
  const { networks } = getNetworkConfig(
    scope.network.slip44,
    scope.network.currency
  );
  const addressNetwork =
    scope.network.slip44 === 1 ? networks.testnet : networks.mainnet;
  const toScript = (address: string) =>
    Buffer.from(
      syscoinUtils.bitcoinjs.address.toOutputScript(address, addressNetwork)
    );
  const { successor } = ports;
  if (successor) {
    if (
      intent.kind !== 'native' ||
      successor.genesisHash !== scope.network.genesisHash
    )
      throw new Error(
        'Wallet change network or payment type differs from the review.'
      );
    assertPaymentSuccessorQuote(
      syscoinUtils.bitcoinjs.Transaction.fromBuffer(
        parsed.data.globalMap.unsignedTx.toBuffer()
      ),
      successor
    );
  }
  const outputs = successor ? parsed.txOutputs.slice(0, 2) : parsed.txOutputs;
  const recipient = outputs[0];
  if (intent.kind === 'native') {
    // The existing single-recipient native builder retains the explicit output first.
    if (
      parsed.version !== 2 ||
      !recipient ||
      !Buffer.from(recipient.script).equals(toScript(intent.address)) ||
      recipient.value.toString() !== intent.amountSatoshis ||
      outputs.some((output) => !output.address)
    )
      throw new Error('PSBT does not match the ordinary UTXO review');
  } else if (parsed.version !== ALLOCATION_SEND_VERSION) {
    throw new Error('PSBT does not match the ordinary SPT review');
  }

  let parents: readonly Transaction[] | undefined;
  const summary = await getVerifiedSyscoinPsbtValueSummary(
    parsed,
    async (txid) => {
      check();
      try {
        return await fetchPreviousTransaction(txid);
      } finally {
        check();
      }
    },
    (completed, total) => {
      check();
      onFundingProgress?.(completed, total);
    },
    'interactive',
    undefined,
    (verified) => {
      parents = verified;
    },
    ports.fetchPreviousTransactions
  );
  check();
  const paymentChain = p2mrPaymentNetwork(scope.network);
  const inputs = summary.inputScripts;
  const outputScripts = outputs.map(({ script }) => script);
  const usesPaymentInput = inputs.some(isP2MRScript);
  const usesPayment = usesPaymentInput || outputScripts.some(isP2MRScript);
  const scripts = [...inputs, ...outputScripts];
  assertUtxoSoftwareSpend(
    scope.network,
    paymentChain ? scripts.filter((script) => !isP2MRScript(script)) : scripts
  );
  if (usesPayment) {
    if (
      intent.kind !== 'native' ||
      !paymentChain ||
      p2mrPaymentParameters(paymentChain).genesisHash !==
        scope.network.genesisHash ||
      !ports.assertP2MRPaymentActive
    )
      throw new Error(
        'P2MR payment requires active PQ preparation on the selected network.'
      );
    if (usesPaymentInput) {
      const selectedScript = toScript(scope.account.address);
      const hd =
        scope.account.xpub.startsWith('p2mrw1:') &&
        (scope.account.type === 'HDAccount' ||
          scope.account.type === 'Imported');
      if (
        hd
          ? inputs.some((script) => !ports.ownsPaymentScript?.(script)) ||
            (!successor &&
              outputs
                .slice(1)
                .some(
                  (output) => !ports.ownsPaymentScript?.(output.script, true)
                ))
          : scope.account.type !== 'Imported' ||
            scope.account.xpub !== scope.account.address ||
            inputs.some((script) => !Buffer.from(script).equals(selectedScript))
      )
        throw new Error(
          'P2MR inputs must belong to the selected payment account.'
        );
    }
    await ports.assertP2MRPaymentActive(scope.network.genesisHash);
    check();
    if (usesPaymentInput) attachVerifiedP2MRParents(parsed, parents);
  }
  if (
    intent.kind === 'native' &&
    (summary.inputAssets.length || summary.assetAllocations.length)
  )
    throw new Error('Asset-assisted UTXO send requires a separate review');
  if (intent.kind === 'spt')
    assertSptFunding(scope.network, summary.inputValuesSatoshis);
  const reviewedOutputs =
    intent.kind === 'spt'
      ? reviewSptPayment(parsed, summary, intent, toScript)
      : Object.freeze(
          outputs.map((output, index) =>
            Object.freeze({
              address: output.address!,
              amountSatoshis: summary.outputValuesSatoshis[index]!,
            })
          )
        );
  const transactionBinding = createUtxoTransactionBinding(
    parsed,
    summary.feeSatoshis,
    check
  );

  const review: UtxoReview = Object.freeze({
    recipient: reviewedOutputs[0]!,
    outputs: reviewedOutputs,
    outpoints: transactionBinding.outpoints,
    feeSatoshis: summary.feeSatoshis,
  });

  return Object.freeze({
    psbt: usesPaymentInput ? snapshotPsbt(PsbtUtils.toPali(parsed)) : psbt,
    review,
    usesP2MRPayment: usesPayment,
    signsP2MRInputs: usesPaymentInput,
    assertCompactFee: transactionBinding.assertCompactFee,
    rbf: inspectUtxoRbf(parsed.txInputs),
    // Only the trusted host's finalized SDK signing result can enter this seam.
    bindSigned(signed: PsbtData) {
      check();
      const finalized: Psbt = PsbtUtils.fromPali(
        snapshotPsbt(signed),
        scope.network
      );
      const transaction = transactionBinding.bindSigned(finalized);
      const record: UtxoSignedBindingRecord = Object.freeze({
        scope,
        review,
        rawTransaction: transaction.rawTransaction,
        txid: transaction.txid,
        virtualSize: transaction.virtualSize,
        url,
      });
      check();
      return Object.freeze({
        record,
        rawTransaction: record.rawTransaction,
        assertCurrent: check,
        bindPrepared({
          url: target,
          rawTransaction,
          txid,
        }: SubmissionDescriptor) {
          check();
          if (
            target !== record.url ||
            rawTransaction !== record.rawTransaction ||
            txid !== record.txid
          )
            throw new Error(
              'Submission differs from the reviewed signed transaction'
            );
          return record;
        },
      });
    },
  });
}
