import { utils as syscoinUtils } from 'syscoinjs-lib';
import { bufferUtils as syscoinBufferUtils } from 'syscointx-js';

import { SYSX_ASSET_GUID } from '../shared/syscoinAssetIds.ts';
import { UTXO_RAW_TX_BATCH_SIZE } from '../wallet/utxoReadRetry.ts';

import { isP2MRScript } from './p2mrPaymentPsbt.ts';
import type { Transaction } from 'bitcoinjs-lib';

export const ALLOCATION_BURN_TO_SYSCOIN_VERSION = 138;
const SYSCOIN_BURN_TO_ALLOCATION_VERSION = 139;
const ALLOCATION_MINT_VERSION = 140;
const ALLOCATION_BURN_TO_ETHEREUM_VERSION = 141;
export const ALLOCATION_SEND_VERSION = 142;
// Syscoin Core applies MoneyRange to each asset output and the total per GUID.
const MAX_SPT_AMOUNT = BigInt('999999999999999999');
const CORE_MAX_SCRIPT_SIZE = 10_000;
const PREVOUT_LOOKUP_BATCH_SIZE = 2;
// DApp approvals have a fixed lifetime and cannot renew it from read progress.
const FIXED_DEADLINE_PREVOUT_WORKERS = 8;
type FundingReadSchedule = 'interactive' | 'fixed-deadline';
const CORE_WITNESS_COMMITMENT_HEADER = Buffer.from('aa21a9ed', 'hex');
const SYSCOIN_ASSET_VERSIONS = new Set([
  ALLOCATION_BURN_TO_SYSCOIN_VERSION,
  SYSCOIN_BURN_TO_ALLOCATION_VERSION,
  ALLOCATION_MINT_VERSION,
  ALLOCATION_BURN_TO_ETHEREUM_VERSION,
  ALLOCATION_SEND_VERSION,
]);

export interface ISyscoinPsbtInputAsset {
  assetGuid: string;
  inputIndex: number;
  previousOutputIndex: number;
  previousTxid: string;
  value: string;
}

interface IExactAssetAllocation {
  assetGuid: string;
  values: Array<{ n: number; value: string }>;
}

export type UtxoFeeReview = Readonly<{
  feeSatoshis: string;
  unsignedHash: string;
}>;

export const utxoQuoteFeeChanged = () =>
  Object.assign(
    new Error('Transaction or network fee changed. Review a new quote.'),
    {
      code: 'UTXO_QUOTE_FEE_CHANGED',
      transactionNotBroadcast: true,
    }
  );

export const assertUtxoBuilderFee = (
  fee: number,
  feeSatoshis: string
): void => {
  const exact = Number(feeSatoshis);
  if (!Number.isSafeInteger(exact) || exact / 1e8 !== fee)
    throw utxoQuoteFeeChanged();
};

export const createUtxoFeeReview = (
  psbt: any,
  feeSatoshis: string
): UtxoFeeReview =>
  Object.freeze({
    feeSatoshis,
    unsignedHash: Buffer.from(
      syscoinUtils.bitcoinjs.crypto.hash256(
        psbt.data.globalMap.unsignedTx.toBuffer()
      )
    ).toString('hex'),
  });

export const assertUtxoFeeReview = (
  psbt: any,
  feeSatoshis: string,
  expected: UtxoFeeReview | undefined
): void => {
  if (
    !expected ||
    expected.feeSatoshis !== feeSatoshis ||
    expected.unsignedHash !==
      createUtxoFeeReview(psbt, feeSatoshis).unsignedHash
  )
    throw utxoQuoteFeeChanged();
};

export type RawTransactionBatchFetcher = (
  txids: readonly string[]
) => Promise<readonly string[] | undefined>;

type RawTransactionFetcher = (txid: string) => Promise<unknown>;
type FundingProgress = (completed: number, total: number) => void;

export const equalBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

const toBigIntValue = (value: unknown, field: string): bigint => {
  const normalized = String(value);
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`Unable to verify ${field}`);
  }
  return BigInt(normalized);
};

const normalizeAssetAllocations = (
  allocations: any[] | null | undefined
): IExactAssetAllocation[] =>
  (allocations || []).map((allocation: any) => ({
    assetGuid: String(allocation.assetGuid),
    values: (allocation.values || []).map((value: any) => ({
      n: value.n,
      value: toBigIntValue(value.value, 'asset allocation').toString(),
    })),
  }));

const asPushedBytes = (chunk: unknown): Buffer | null =>
  chunk instanceof Uint8Array ? Buffer.from(chunk) : null;

/**
 * Mirror Syscoin Core's GetSyscoinData selection boundary. Core uses the
 * first unspendable output, then treats a >=36-byte aa21a9ed first push as a
 * witness commitment and consumes exactly one following push. Selecting a
 * payload merely because it parses would let a decoy disagree with chainstate.
 * Pali additionally requires a structurally complete script and fails closed
 * on malformed trailing bytes rather than treating a decode failure as EOF.
 */
const getCoreSyscoinPayload = (transaction: any): Buffer => {
  const dataOutput = (transaction?.outs || []).find((output: any) => {
    const script = output?.script;
    return (
      script instanceof Uint8Array &&
      (script.length > CORE_MAX_SCRIPT_SIZE ||
        script[0] === syscoinUtils.bitcoinjs.opcodes.OP_RETURN)
    );
  });
  const script = dataOutput?.script;
  if (!(script instanceof Uint8Array)) {
    throw new Error('Unable to verify Syscoin transaction data');
  }

  const chunks = syscoinUtils.bitcoinjs.script.decompile(script);
  if (!chunks || chunks[0] !== syscoinUtils.bitcoinjs.opcodes.OP_RETURN) {
    throw new Error('Unable to verify Syscoin transaction data');
  }

  const firstPush = asPushedBytes(chunks[1]);
  if (!firstPush) {
    throw new Error('Unable to verify Syscoin transaction data');
  }

  const hasWitnessCommitment =
    firstPush.length >= 36 &&
    firstPush
      .subarray(0, CORE_WITNESS_COMMITMENT_HEADER.length)
      .equals(CORE_WITNESS_COMMITMENT_HEADER);
  const payloadIndex = hasWitnessCommitment ? 2 : 1;
  const payload = asPushedBytes(chunks[payloadIndex]);
  if (!payload || chunks.length !== payloadIndex + 1) {
    throw new Error('Unable to verify Syscoin transaction data');
  }

  return payload;
};

export const isPositiveSptAmount = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[1-9][0-9]{0,17}$/.test(value) &&
  BigInt(value) <= MAX_SPT_AMOUNT;

/** A plain allocation send has one zero-value data output and no memo. */
export function assertPlainAllocationSendData(transaction: Transaction): void {
  const { bitcoinjs } = syscoinUtils;
  const data = transaction.outs.filter(
    ({ script }) => script[0] === bitcoinjs.opcodes.OP_RETURN
  );
  if (
    transaction.version !== ALLOCATION_SEND_VERSION ||
    data.length !== 1 ||
    data[0]!.value !== BigInt(0)
  )
    throw new Error('Invalid ordinary SPT data output');
  const payload = getCoreSyscoinPayload(transaction);
  const decoded = syscoinBufferUtils.deserializeAssetAllocations(payload);
  for (const { values } of normalizeAssetAllocations(decoded)) {
    let total = BigInt(0);
    for (const { value } of values) {
      if (!isPositiveSptAmount(value))
        throw new Error('SPT amount exceeds the protocol range');
      total += BigInt(value);
      if (total > MAX_SPT_AMOUNT)
        throw new Error('SPT amount exceeds the protocol range');
    }
  }
  const canonical = syscoinBufferUtils.serializeAssetAllocations(decoded);
  const script = bitcoinjs.payments.embed({ data: [canonical] }).output;
  if (!script || !equalBytes(data[0]!.script, script))
    throw new Error('Invalid ordinary SPT data output');
}

export const getExactAssetAllocations = (
  transaction: any
): IExactAssetAllocation[] => {
  if (!SYSCOIN_ASSET_VERSIONS.has(transaction?.version)) return [];

  try {
    const payload = getCoreSyscoinPayload(transaction);
    const decoded = syscoinBufferUtils.deserializeAssetAllocations(payload);
    const allocations = normalizeAssetAllocations(decoded);
    if (allocations.length === 0) {
      throw new Error('Empty Syscoin asset allocations');
    }

    for (const allocation of allocations) {
      if (
        !/^\d+$/.test(allocation.assetGuid) ||
        allocation.values.length === 0
      ) {
        throw new Error('Invalid Syscoin asset allocation');
      }

      for (const value of allocation.values) {
        if (
          !Number.isSafeInteger(value.n) ||
          value.n < 0 ||
          value.n >= transaction.outs.length
        ) {
          throw new Error('Invalid Syscoin asset output');
        }
      }
    }

    return allocations;
  } catch (_error) {
    throw new Error('Unable to verify Syscoin transaction data');
  }
};

/** The SDK authorizes these exact bytes. Core verifies the NEVM inclusion proof. */
export function assertSysxPayoutData(
  script: Uint8Array,
  version: 138 | 139 | 140
) {
  const payload = getCoreSyscoinPayload({ outs: [{ script }] });
  const mint =
    version === ALLOCATION_MINT_VERSION
      ? syscoinBufferUtils.deserializeMintSyscoin(payload)
      : undefined;
  if (
    mint &&
    (!mint.txpath.length ||
      mint.txpos >= mint.txparentnodes.length ||
      mint.receiptpos >= mint.receiptparentnodes.length)
  )
    throw new Error('Incomplete SYSX mint proof');
  const canonical = Buffer.concat([
    syscoinBufferUtils.serializeAssetAllocations(
      mint?.allocation ??
        syscoinBufferUtils.deserializeAssetAllocations(payload)
    ),
    mint
      ? syscoinBufferUtils.serializeMintSyscoin(mint)
      : Buffer.alloc(version === ALLOCATION_BURN_TO_SYSCOIN_VERSION ? 1 : 0),
  ]);
  const expected = syscoinUtils.bitcoinjs.payments.embed({
    data: [canonical],
  }).output;
  if (!expected || !equalBytes(script, expected))
    throw new Error('Noncanonical SYSX payout data');
}

const getExactBurnDestination = (transaction: any): string | undefined => {
  if (transaction?.version !== ALLOCATION_BURN_TO_ETHEREUM_VERSION)
    return undefined;
  try {
    const payload = getCoreSyscoinPayload(transaction);
    const burn = syscoinBufferUtils.deserializeAllocationBurn(payload);
    if (
      !(burn.ethaddress instanceof Uint8Array) ||
      burn.ethaddress.length !== 20 ||
      !burn.ethaddress.some((byte: number) => byte !== 0)
    )
      throw new Error('Invalid NEVM destination');
    const canonical = Buffer.concat([
      syscoinBufferUtils.serializeAssetAllocations(burn.allocation),
      syscoinBufferUtils.serializeAllocationBurn(burn),
    ]);
    if (!equalBytes(payload, canonical))
      throw new Error('Noncanonical bridge burn data');
    return `0x${Buffer.from(burn.ethaddress).toString('hex')}`;
  } catch {
    throw new Error('Unable to verify Syscoin bridge burn destination');
  }
};

const getRawTransactionHex = (response: any): string | null => {
  if (typeof response === 'string') return response;
  if (typeof response?.hex === 'string') return response.hex;
  if (typeof response?.result === 'string') return response.result;
  if (typeof response?.result?.hex === 'string') return response.result.hex;
  return null;
};

const getInputAssetMetadata = (input: any, inputIndex: number) => {
  const entries = (input?.unknownKeyVals || []).filter(
    (entry: any) => entry?.key?.toString() === 'assetInfo'
  );
  if (entries.length > 1) {
    throw new Error(`Conflicting PSBT input ${inputIndex} asset metadata`);
  }
  if (entries.length === 0) return null;

  try {
    return JSON.parse(entries[0].value.toString());
  } catch (_error) {
    throw new Error(`Invalid PSBT input ${inputIndex} asset metadata`);
  }
};

const sumAssets = (
  assets: Array<{ assetGuid: string; value: string }>
): Map<string, bigint> => {
  const totals = new Map<string, bigint>();
  for (const asset of assets) {
    totals.set(
      asset.assetGuid,
      (totals.get(asset.assetGuid) || BigInt(0)) + BigInt(asset.value)
    );
  }
  return totals;
};

const verifyAssetConservation = (
  transaction: Transaction,
  inputAssets: ISyscoinPsbtInputAsset[],
  outputAllocations: IExactAssetAllocation[]
) => {
  const transactionVersion = transaction.version;
  const convertsSys = transactionVersion === SYSCOIN_BURN_TO_ALLOCATION_VERSION;
  const versionsThatRequireMatchingAssetTotals = new Set([
    ALLOCATION_BURN_TO_SYSCOIN_VERSION,
    ALLOCATION_BURN_TO_ETHEREUM_VERSION,
    ALLOCATION_SEND_VERSION,
  ]);

  if (
    !convertsSys &&
    !versionsThatRequireMatchingAssetTotals.has(transactionVersion)
  ) {
    if (inputAssets.length)
      throw new Error(
        `Asset-bearing PSBT input ${
          inputAssets[0]!.inputIndex
        } is not allowed in transaction version ${transactionVersion}`
      );
    return;
  }

  const inputTotals = sumAssets(inputAssets);
  if (convertsSys) {
    // A v139 payout can include existing SYSX. Only native SYS on the
    // data output increases the authenticated input balance.
    const converted = transaction.outs.find(
      ({ script }) => script[0] === syscoinUtils.bitcoinjs.opcodes.OP_RETURN
    )?.value;
    if (!converted || converted < BigInt(0))
      throw new Error('Invalid SYS conversion amount');
    inputTotals.set(
      SYSX_ASSET_GUID,
      (inputTotals.get(SYSX_ASSET_GUID) ?? BigInt(0)) + converted
    );
  }
  const outputTotals = sumAssets(
    outputAllocations.flatMap((allocation) =>
      allocation.values.map(({ value }) => ({
        assetGuid: allocation.assetGuid,
        value,
      }))
    )
  );
  const assetGuids = new Set([...inputTotals.keys(), ...outputTotals.keys()]);

  for (const assetGuid of assetGuids) {
    if (
      (inputTotals.get(assetGuid) || BigInt(0)) !==
      (outputTotals.get(assetGuid) || BigInt(0))
    ) {
      throw new Error(
        `PSBT asset ${assetGuid} inputs do not match its serialized allocations`
      );
    }
  }
};

const verifyPreviousTransaction = (
  psbt: any,
  inputIndex: number,
  previousTransaction: any
) => {
  const txInput = psbt.txInputs[inputIndex];
  const input = psbt.data.inputs[inputIndex];
  if (!equalBytes(txInput.hash, previousTransaction.getHash())) {
    throw new Error(`PSBT input ${inputIndex} previous transaction mismatch`);
  }

  const previousOutput = previousTransaction.outs?.[txInput.index];
  if (!previousOutput) {
    throw new Error(`Unable to verify PSBT input ${inputIndex}`);
  }
  if (
    input.witnessUtxo &&
    (toBigIntValue(input.witnessUtxo.value, `PSBT input ${inputIndex}`) !==
      toBigIntValue(previousOutput.value, `PSBT input ${inputIndex}`) ||
      !equalBytes(input.witnessUtxo.script, previousOutput.script))
  ) {
    throw new Error(`Conflicting PSBT input ${inputIndex} UTXO data`);
  }
};

export const resolvePreviousTransactions = async (
  psbt: any,
  fetchRawTransaction: RawTransactionFetcher,
  maxRawBytes?: number,
  onFundingProgress?: FundingProgress,
  schedule: FundingReadSchedule = 'interactive',
  reviewedParents?: ReadonlyMap<string, Transaction>,
  fetchPreviousTransactions?: RawTransactionBatchFetcher
): Promise<Transaction[]> => {
  const previousTransactions = new Array(psbt.txInputs.length);
  const remoteInputIndexesByTxid = new Map<string, number[]>();

  psbt.txInputs.forEach((txInput: any, inputIndex: number) => {
    const input = psbt.data.inputs[inputIndex];
    if (input.nonWitnessUtxo) {
      const previousTransaction = syscoinUtils.bitcoinjs.Transaction.fromBuffer(
        input.nonWitnessUtxo
      );
      verifyPreviousTransaction(psbt, inputIndex, previousTransaction);
      previousTransactions[inputIndex] = previousTransaction;
      return;
    }

    const previousTxid = Buffer.from(txInput.hash).reverse().toString('hex');
    if (reviewedParents) {
      const parent = reviewedParents.get(previousTxid);
      if (!parent)
        throw new Error(`Missing reviewed parent for PSBT input ${inputIndex}`);
      verifyPreviousTransaction(psbt, inputIndex, parent);
      previousTransactions[inputIndex] = parent;
      return;
    }
    const inputIndexes = remoteInputIndexesByTxid.get(previousTxid);
    if (inputIndexes) {
      inputIndexes.push(inputIndex);
    } else {
      remoteInputIndexesByTxid.set(previousTxid, [inputIndex]);
    }
  });

  const lookups = Array.from(remoteInputIndexesByTxid.entries());
  const verifyBody = (inputIndexes: number[], response: unknown) => {
    const rawTransactionHex = getRawTransactionHex(response);
    if (
      !rawTransactionHex ||
      (maxRawBytes !== undefined &&
        rawTransactionHex.length > 2 * maxRawBytes) ||
      rawTransactionHex.length % 2 !== 0 ||
      !/^[0-9a-fA-F]+$/.test(rawTransactionHex)
    ) {
      throw new Error(`Unable to verify PSBT input ${inputIndexes[0]} prevout`);
    }
    const previousTransaction =
      syscoinUtils.bitcoinjs.Transaction.fromHex(rawTransactionHex);

    for (const inputIndex of inputIndexes) {
      verifyPreviousTransaction(psbt, inputIndex, previousTransaction);
      previousTransactions[inputIndex] = previousTransaction;
    }
  };

  const verifyParent = async ([txid, indexes]: [string, number[]]) =>
    verifyBody(indexes, await fetchRawTransaction(txid));
  const total = lookups.length;
  if (total === 0) return previousTransactions;
  onFundingProgress?.(0, total);
  let completed = 0;
  if (total > 1 && fetchPreviousTransactions) {
    while (completed < total) {
      const page = lookups.slice(completed, completed + UTXO_RAW_TX_BATCH_SIZE);
      const bodies = await fetchPreviousTransactions(
        page.map(([txid]) => txid)
      );
      if (bodies === undefined) break;
      if (bodies.length !== page.length)
        throw new Error('Incomplete Blockbook parent transaction batch');
      page.forEach(([, indexes], i) => verifyBody(indexes, bodies[i]));
      completed += page.length;
      onFundingProgress?.(completed, total);
    }
  }
  if (completed === total) return previousTransactions;

  // On servers without batching, probe one parent before opening more reads.
  await verifyParent(lookups[completed++]!);
  onFundingProgress?.(completed, total);
  if (schedule === 'fixed-deadline' && completed < total) {
    let next = completed;
    let failed = false;
    const worker = async () => {
      while (!failed && next < lookups.length) {
        try {
          await verifyParent(lookups[next++]!);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    await Promise.all(
      Array.from(
        {
          length: Math.min(total - completed, FIXED_DEADLINE_PREVOUT_WORKERS),
        },
        worker
      )
    );
    return previousTransactions;
  }
  for (
    let start = completed;
    start < lookups.length;
    start += PREVOUT_LOOKUP_BATCH_SIZE
  ) {
    const batch = lookups.slice(start, start + PREVOUT_LOOKUP_BATCH_SIZE);
    await Promise.all(batch.map(verifyParent));
    onFundingProgress?.(start + batch.length, lookups.length);
  }

  return previousTransactions;
};

const getVerifiedInputAssets = (
  psbt: any,
  previousTransactions: any[],
  transaction: Transaction,
  outputAllocations: IExactAssetAllocation[]
): ISyscoinPsbtInputAsset[] => {
  const inputAssets = previousTransactions.flatMap(
    (previousTransaction, inputIndex) => {
      const previousOutputIndex = psbt.txInputs[inputIndex].index;
      const previousTxid = previousTransaction.getId();
      const assets = getExactAssetAllocations(previousTransaction).flatMap(
        (allocation) =>
          allocation.values
            .filter(({ n }) => n === previousOutputIndex)
            .map(({ value }) => ({
              assetGuid: allocation.assetGuid,
              inputIndex,
              previousOutputIndex,
              previousTxid,
              value,
            }))
      );

      return assets;
    }
  );

  verifyAssetConservation(transaction, inputAssets, outputAllocations);

  for (let inputIndex = 0; inputIndex < psbt.data.inputs.length; inputIndex++) {
    const metadata = getInputAssetMetadata(
      psbt.data.inputs[inputIndex],
      inputIndex
    );
    const actualAssets = inputAssets.filter(
      (asset) => asset.inputIndex === inputIndex
    );

    if (actualAssets.length === 0) {
      if (metadata) {
        throw new Error(`Conflicting PSBT input ${inputIndex} asset metadata`);
      }
      continue;
    }
    if (!metadata) {
      throw new Error(`PSBT input ${inputIndex} omits its asset metadata`);
    }
    if (
      actualAssets.length !== 1 ||
      String(metadata.assetGuid) !== actualAssets[0]!.assetGuid ||
      toBigIntValue(metadata.value, `PSBT input ${inputIndex} asset`) !==
        BigInt(actualAssets[0]!.value)
    ) {
      throw new Error(`Conflicting PSBT input ${inputIndex} asset metadata`);
    }
  }

  return inputAssets;
};

export const getSyscoinPsbtValueSummary = (
  psbt: any,
  previousTransactions?: any[]
): {
  assetAllocations: Array<{
    assetGuid: string;
    values: Array<{ n: number; value: string }>;
  }>;
  burnDestination?: string;
  feeSatoshis: string;
  outputValuesSatoshis: string[];
} => {
  if (
    !psbt?.data?.inputs ||
    !Array.isArray(psbt.txInputs) ||
    !Array.isArray(psbt.txOutputs) ||
    psbt.data.inputs.length === 0 ||
    psbt.txOutputs.length === 0 ||
    psbt.data.inputs.length !== psbt.txInputs.length
  ) {
    throw new Error('Unable to verify PSBT inputs and outputs');
  }

  let totalInput = BigInt(0);
  for (let index = 0; index < psbt.data.inputs.length; index++) {
    const input = psbt.data.inputs[index];
    let inputScript: Uint8Array | undefined;
    let inputValue: unknown;

    if (input.nonWitnessUtxo || previousTransactions?.[index]) {
      const previousTransaction =
        previousTransactions?.[index] ||
        syscoinUtils.bitcoinjs.Transaction.fromBuffer(input.nonWitnessUtxo);
      if (
        !equalBytes(psbt.txInputs[index].hash, previousTransaction.getHash())
      ) {
        throw new Error(`PSBT input ${index} previous transaction mismatch`);
      }
      const previousOutput =
        previousTransaction.outs?.[psbt.txInputs[index].index];
      if (!previousOutput) {
        throw new Error(`Unable to verify PSBT input ${index}`);
      }

      if (
        input.witnessUtxo &&
        (toBigIntValue(input.witnessUtxo.value, `PSBT input ${index}`) !==
          toBigIntValue(previousOutput.value, `PSBT input ${index}`) ||
          !equalBytes(input.witnessUtxo.script, previousOutput.script))
      ) {
        throw new Error(`Conflicting PSBT input ${index} UTXO data`);
      }
      inputScript = previousOutput.script;
      inputValue = previousOutput.value;
    } else if (input.witnessUtxo?.value !== undefined) {
      inputScript = input.witnessUtxo.script;
      inputValue = input.witnessUtxo.value;
    }

    if (inputValue === undefined) {
      throw new Error(`Unable to verify PSBT input ${index}`);
    }
    const supportsDefaultSighash =
      inputScript instanceof Uint8Array &&
      (isP2MRScript(inputScript) ||
        (inputScript.length === 34 &&
          inputScript[0] === syscoinUtils.bitcoinjs.opcodes.OP_1 &&
          inputScript[1] === 32));
    const baseSighashType =
      input.sighashType === undefined
        ? undefined
        : input.sighashType &
          ~syscoinUtils.bitcoinjs.Transaction.SIGHASH_ANYONECANPAY;
    if (
      input.sighashType !== undefined &&
      baseSighashType !== syscoinUtils.bitcoinjs.Transaction.SIGHASH_ALL &&
      !(
        supportsDefaultSighash &&
        input.sighashType === syscoinUtils.bitcoinjs.Transaction.SIGHASH_DEFAULT
      )
    ) {
      throw new Error(`PSBT input ${index} does not bind every output`);
    }
    totalInput += toBigIntValue(inputValue, `PSBT input ${index}`);
  }

  const outputValuesSatoshis = psbt.txOutputs.map(
    (output: any, index: number) =>
      toBigIntValue(output.value, `PSBT output ${index}`).toString()
  );
  const totalOutput = outputValuesSatoshis.reduce(
    (total: bigint, value: string) => total + BigInt(value),
    BigInt(0)
  );

  if (typeof psbt.extractTransaction !== 'function') {
    throw new Error('Unable to verify PSBT asset allocations');
  }
  const transaction = psbt.extractTransaction(true, true);
  const assetAllocations = getExactAssetAllocations(transaction);
  const burnDestination = getExactBurnDestination(transaction);

  let effectiveInput = totalInput;
  if (transaction.version === ALLOCATION_BURN_TO_SYSCOIN_VERSION) {
    const mintedSys = toBigIntValue(
      transaction.outs?.[0]?.value,
      'SYSX to SYS mint output'
    );
    const burnOutputIndex = transaction.outs?.findIndex(
      (output: any) =>
        output?.script?.[0] === syscoinUtils.bitcoinjs.opcodes.OP_RETURN
    );
    const matchingBurns = assetAllocations.flatMap((allocation) =>
      allocation.assetGuid === SYSX_ASSET_GUID
        ? allocation.values.filter(
            ({ n, value }) =>
              Number.isInteger(n) &&
              n === burnOutputIndex &&
              burnOutputIndex > 0 &&
              BigInt(value) === mintedSys
          )
        : []
    );

    if (
      mintedSys <= BigInt(0) ||
      transaction.outs?.length !== outputValuesSatoshis.length ||
      mintedSys.toString() !== outputValuesSatoshis[0] ||
      matchingBurns.length !== 1
    ) {
      throw new Error(
        'SYSX burn amount does not match the native SYS mint output'
      );
    }

    effectiveInput += mintedSys;
  }

  if (effectiveInput < totalOutput) {
    throw new Error('PSBT outputs exceed its effective inputs');
  }

  return {
    assetAllocations,
    ...(burnDestination ? { burnDestination } : {}),
    feeSatoshis: (effectiveInput - totalOutput).toString(),
    outputValuesSatoshis,
  };
};

export const getVerifiedSyscoinPsbtValueSummary = async (
  psbt: any,
  fetchRawTransaction: RawTransactionFetcher,
  onFundingProgress?: FundingProgress,
  schedule: FundingReadSchedule = 'interactive',
  reviewedParents?: ReadonlyMap<string, Transaction>,
  onVerifiedParents?: (parents: readonly Transaction[]) => void,
  fetchPreviousTransactions?: RawTransactionBatchFetcher
): Promise<
  ReturnType<typeof getSyscoinPsbtValueSummary> & {
    inputAssets: ISyscoinPsbtInputAsset[];
    inputScripts: Uint8Array[];
    inputValuesSatoshis: string[];
  }
> => {
  const previousTransactions = await resolvePreviousTransactions(
    psbt,
    fetchRawTransaction,
    undefined,
    onFundingProgress,
    schedule,
    reviewedParents,
    fetchPreviousTransactions
  );
  const summary = getSyscoinPsbtValueSummary(psbt, previousTransactions);
  const transaction = psbt.extractTransaction(true, true);
  const inputAssets = getVerifiedInputAssets(
    psbt,
    previousTransactions,
    transaction,
    summary.assetAllocations
  );

  const inputOutputs = previousTransactions.map(
    (previous, index) => previous.outs[psbt.txInputs[index].index]!
  );
  onVerifiedParents?.(previousTransactions);
  return {
    ...summary,
    inputAssets,
    inputScripts: inputOutputs.map(({ script }) => script),
    inputValuesSatoshis: inputOutputs.map(({ value }) => value.toString()),
  };
};
