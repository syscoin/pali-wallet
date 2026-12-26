import { getAddress } from 'ethers/address';

import { matchesFrameReceiptFee } from '../wallet/frameReceiptFee.mjs';

import { MAX_FRAME_RECEIPT_LOGS } from './evmHistory.ts';
import {
  findFrameHistoryNetwork,
  isFrameHistoryChain,
  isNevmFrameChainId,
} from './evmNetworks.ts';

export type EvmObservationRequest = Readonly<{
  chainId: string;
  from: string;
  hash: string;
  nonce: string;
  to: string | null;
}>;
export type EvmTransactionObservation = Readonly<
  | {
      block: Readonly<{ hash: string; number: string }>;
      /** Actual outer transaction fee paid by from, not UserOperation actualGasCost. */
      feeUnits?: string;
      outcome: 'confirmed' | 'reverted';
      status: 'mined';
      transactionIndex?: number;
    }
  | { latestNonce: string; status: 'missing' }
>;
export type EvmObservationMethod =
  | 'eth_chainId'
  | 'eth_getTransactionReceipt'
  | 'eth_getTransactionCount'
  | 'eth_getBlockByNumber';

export function getObservedEvmTerminalPhase(
  observation: EvmTransactionObservation,
  nonce: number | string
) {
  return observation.status === 'mined'
    ? observation.outcome
    : BigInt(observation.latestNonce) > BigInt(nonce)
    ? ('nonce-consumed' as const)
    : null;
}
export class EvmObservationError extends Error {
  readonly code: 'INVALID_INPUT' | 'INVALID_RESPONSE' | 'CONTEXT_CHANGED';
  constructor(code: EvmObservationError['code']) {
    super(code);
    this.code = code;
    this.name = 'EvmObservationError';
  }
}
const invalid = (): never => {
  throw new EvmObservationError('INVALID_RESPONSE');
};
const hash = (value: unknown): string =>
  typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value)
    ? value.toLowerCase()
    : invalid();
const quantity = (value: unknown): bigint =>
  typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i.test(value)
    ? BigInt(value)
    : invalid();
export { hash as readEvmRpcHash, quantity as readEvmRpcQuantity };
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();

const hasValue = (value: unknown) => value !== null && value !== undefined;

// Sysgeth emits three zero-valued ECDSA fields for a Frame. Its sender
// is explicit and the projected outer value can span multiple transfers.
export function isFrameHistoryBody(
  raw: Record<string, unknown>,
  chainId: bigint
): raw is Record<string, unknown> & { from: string } {
  try {
    return (
      isFrameHistoryChain(Number(chainId)) &&
      raw.type === '0x6' &&
      raw.frameProfile === 'eip8141' &&
      quantity(raw.chainId) === chainId &&
      typeof raw.from === 'string' &&
      raw.to === null &&
      raw.input === '0x' &&
      typeof raw.raw === 'string' &&
      /^0x06(?:[0-9a-f]{2})+$/i.test(raw.raw) &&
      Array.isArray(raw.frames) &&
      raw.frames.length > 0 &&
      raw.frames.length <= 64 &&
      !('signature' in raw) &&
      !('yParity' in raw) &&
      (isNevmFrameChainId(Number(chainId))
        ? typeof raw.sender === 'string' &&
          getAddress(raw.sender) === getAddress(raw.from) &&
          raw.r === '0x0' &&
          raw.s === '0x0' &&
          raw.v === '0x0'
        : !('r' in raw || 's' in raw || 'v' in raw))
    );
  } catch {
    return false;
  }
}

// A failed Frame envelope can retain logs from successful frames. Accept only
// their ordered projection, after the caller has identified a Frame.
export function hasSurvivingFrameLogs(value: unknown): boolean {
  try {
    const receipt = object(value);
    const { logs, frameReceipts } = receipt;
    if (
      receipt.status !== '0x0' ||
      (hasValue(receipt.type) && receipt.type !== '0x6') ||
      !Array.isArray(logs) ||
      !logs.length ||
      logs.length > MAX_FRAME_RECEIPT_LOGS ||
      !Array.isArray(frameReceipts) ||
      frameReceipts.length > 64
    )
      return false;
    let cursor = 0;
    let failed = false;
    for (const entry of frameReceipts) {
      const frame = object(entry);
      if (
        !Array.isArray(frame.logs) ||
        frame.logs.length > logs.length - cursor
      )
        return false;
      if (frame.status !== '0x1') {
        if (
          (frame.status !== '0x0' && frame.status !== '0x2') ||
          frame.logs.length
        )
          return false;
        failed = true;
        continue;
      }
      for (const item of frame.logs) {
        const nested = object(item);
        const flat = object(logs[cursor++]);
        if (
          flat.removed ||
          nested.removed ||
          flat.transactionHash !== receipt.transactionHash ||
          flat.transactionIndex !== receipt.transactionIndex ||
          flat.blockHash !== receipt.blockHash ||
          flat.blockNumber !== receipt.blockNumber ||
          ![
            'transactionHash',
            'transactionIndex',
            'blockHash',
            'blockNumber',
            'logIndex',
            'address',
            'data',
          ].every(
            (key) => flat[key] !== undefined && flat[key] === nested[key]
          ) ||
          !Array.isArray(flat.topics) ||
          flat.topics.length > 4 ||
          !Array.isArray(nested.topics) ||
          flat.topics.length !== nested.topics.length ||
          !flat.topics.every(
            (topic, i) => topic === (nested.topics as unknown[])[i]
          )
        )
          return false;
      }
    }
    return failed && cursor === logs.length;
  } catch {
    return false;
  }
}

export type ReportedFrameFee = Readonly<{
  asset: 'SYS' | 'TSYS' | 'zkSYS';
  payer: string;
  units: string;
}>;

// Display only, after the caller matches a type-6 body to its canonical block.
// The receipt reports the payer and asset. Guardian separately verifies code.
export function readReportedFrameFee(
  value: unknown,
  tx: {
    from: string;
    gasLimit?: bigint | { toString(): string };
    hash: string;
    index: number;
    maxPriorityFeePerGas?: bigint | { toString(): string };
    maxTotalFee: string;
  },
  chainId: string,
  rpcUrl: string,
  baseFee?: bigint
): ReportedFrameFee | undefined {
  const definition = findFrameHistoryNetwork(chainId, rpcUrl);
  if (!definition || !Number.isSafeInteger(tx.index) || tx.index < 0) return;
  const nevm = isNevmFrameChainId(definition.network.chainId);
  if (!nevm && definition.id !== 'zksys') return;
  try {
    const receipt = object(value);
    if (
      nevm &&
      (typeof receipt.payer !== 'string' ||
        !/^0x[0-9a-f]{40}$/i.test(receipt.payer))
    )
      return;
    const payer = getAddress(receipt.payer as string);
    const sender = getAddress(tx.from);
    const paid = quantity(receipt.frameFeePaid);
    const gas = quantity(receipt.gasUsed);
    if (
      (nevm
        ? receipt.type !== '0x6'
        : hasValue(receipt.type) && quantity(receipt.type) !== BigInt(6)) ||
      hash(receipt.transactionHash) !== hash(tx.hash) ||
      quantity(receipt.transactionIndex) !== BigInt(tx.index) ||
      sender !== getAddress(receipt.from as string) ||
      (!nevm && payer !== sender) ||
      !/^(0|[1-9][0-9]{0,77})$/.test(tx.maxTotalFee) ||
      !matchesFrameReceiptFee({
        paid,
        gas,
        price: quantity(receipt.effectiveGasPrice),
        maxFee: BigInt(tx.maxTotalFee),
        // SysWeb3 wraps the extension's quantities as BigNumber. Mobile
        // supplies bigint directly. Normalize before adding the signed tip.
        maxGas:
          tx.gasLimit === undefined
            ? undefined
            : BigInt(tx.gasLimit.toString()),
        tip:
          tx.maxPriorityFeePerGas === undefined
            ? undefined
            : BigInt(tx.maxPriorityFeePerGas.toString()),
        baseFee,
      })
    )
      return;
    const asset = object(receipt.frameFeeAsset);
    const fields = Object.keys(asset).length;
    const units = paid.toString();
    if (asset.kind === 'nativeSys' && fields === 1)
      return {
        units,
        asset: definition.network.currency === 'tsys' ? 'TSYS' : 'SYS',
        payer,
      };
    if (
      !nevm &&
      asset.kind === 'prepaidZkSys' &&
      fields === 2 &&
      getAddress(asset.tank as string).toLowerCase() ===
        '0xb49943ea232624dd4aa63e18186076c6c99a68ef'
    )
      return { units, asset: 'zkSYS', payer };
  } catch {
    // Historical or incomplete metadata must not hide the payment itself.
    return;
  }
}

/** Optional receipt display fields; present values must fit the native unit domain. */
export function readEvmReceiptFeeUnits(
  value: unknown,
  chainId: string
): string | null {
  const receipt = object(value);
  // Frame prices can round down and prepaid fees use zkSYS. Some RPCs
  // omit the receipt type but retain the Frame-specific fields.
  if (
    receipt.gasUsed === undefined ||
    receipt.effectiveGasPrice === undefined ||
    hasValue(receipt.frameFeePaid) ||
    hasValue(receipt.frameFeeAsset) ||
    hasValue(receipt.frameReceipts)
  )
    return null;
  const type = receipt.type === undefined ? null : quantity(receipt.type);
  if (type === BigInt(6)) return null;
  let fee = quantity(receipt.gasUsed) * quantity(receipt.effectiveGasPrice);
  const blobReceipt = type === BigInt(3);
  if (
    blobReceipt ||
    receipt.blobGasUsed !== undefined ||
    receipt.blobGasPrice !== undefined
  ) {
    // Blob gas is charged independently of execution, including reverted calls.
    if (!blobReceipt) return null;
    try {
      const used = quantity(receipt.blobGasUsed),
        price = quantity(receipt.blobGasPrice);
      if (
        used === BigInt(0) ||
        used % BigInt(131072) !== BigInt(0) ||
        price === BigInt(0)
      )
        return null;
      fee += used * price;
    } catch {
      return null;
    }
  }
  if (chainId === '8453' || chainId === '84532') {
    // Base receipts expose the L1 data charge separately from execution gas.
    // A receipt with an operator charge needs a fork-aware total.
    try {
      if (
        quantity(receipt.operatorFeeScalar ?? '0x0') !== BigInt(0) ||
        quantity(receipt.operatorFeeConstant ?? '0x0') !== BigInt(0)
      )
        return null;
      fee += quantity(receipt.l1Fee);
      if (fee >= BigInt(1) << BigInt(256)) return null;
    } catch {
      return null;
    }
  }
  if (fee >= BigInt(1) << BigInt(256)) invalid();
  return fee.toString();
}

/** Correlate already-fetched raw or ethers-normalized receipt observations. */
const normalizedQuantity = (input: unknown) =>
  typeof input === 'bigint' ||
  (typeof input === 'number' && Number.isSafeInteger(input) && input >= 0)
    ? quantity(`0x${BigInt(input).toString(16)}`)
    : quantity(input);
type ReceiptIdentity = {
  blockHash?: unknown;
  blockNumber?: unknown;
  from: string;
  hash: string;
  to: string | null;
};
export function assertEvmReceiptIdentity(
  expected: ReceiptIdentity,
  value: unknown
) {
  const receipt = object(value);
  try {
    if (
      hash(receipt.transactionHash ?? receipt.hash) !== hash(expected.hash) ||
      getAddress(receipt.from as string) !== getAddress(expected.from) ||
      (receipt.to === null ? null : getAddress(receipt.to as string)) !==
        (expected.to === null ? null : getAddress(expected.to))
    )
      invalid();
  } catch {
    invalid();
  }
}
/** EIP-609 and EIP-658: Ethereum mainnet replaced post-state roots at Byzantium. */
export function readHistoricalEvmReceiptRoot(value: unknown, chainId: string) {
  const receipt = object(value);
  if (
    chainId !== '1' ||
    normalizedQuantity(receipt.blockNumber) >= BigInt(4370000) ||
    (receipt.type !== undefined &&
      normalizedQuantity(receipt.type) !== BigInt(0)) ||
    hasValue(receipt.status)
  )
    invalid();
  return hash(receipt.root);
}

export function assertEvmReceiptPlacement(
  expected: ReceiptIdentity,
  value: unknown,
  header: unknown
) {
  const receipt = object(value),
    block = object(header);
  assertEvmReceiptIdentity(expected, receipt);
  try {
    const number = normalizedQuantity(receipt.blockNumber),
      blockHash = hash(receipt.blockHash);
    if (
      normalizedQuantity(block.number) !== number ||
      hash(block.hash) !== blockHash ||
      (expected.blockNumber !== undefined &&
        normalizedQuantity(expected.blockNumber) !== number) ||
      (expected.blockHash !== undefined &&
        hash(expected.blockHash) !== blockHash)
    )
      invalid();
    return { number, blockHash };
  } catch {
    return invalid();
  }
}

export function assertEvmReceiptCoherence(
  expected: ReceiptIdentity,
  value: unknown,
  header: unknown
) {
  const placement = assertEvmReceiptPlacement(expected, value, header);
  const status = normalizedQuantity(object(value).status);
  if (status !== BigInt(0) && status !== BigInt(1)) invalid();
  return { ...placement, status };
}

/** One ordinary canonical-receipt observation, shared by both host transports. */
export async function observeEvmTransaction(
  expected: EvmObservationRequest,
  read: (
    method: EvmObservationMethod,
    params: readonly unknown[]
  ) => Promise<unknown>,
  assertCurrent: () => void
): Promise<EvmTransactionObservation> {
  assertCurrent();
  const fields = ['chainId', 'hash', 'from', 'to', 'nonce'];
  if (
    !expected ||
    typeof expected !== 'object' ||
    Array.isArray(expected) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(expected))
  )
    throw new EvmObservationError('INVALID_INPUT');
  const keys = Reflect.ownKeys(expected);
  if (
    keys.length !== fields.length ||
    keys.some((key) => typeof key !== 'string' || !fields.includes(key))
  )
    throw new EvmObservationError('INVALID_INPUT');
  const input: Record<string, any> = Object.create(null);
  for (const key of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(expected, key);
    if (!descriptor?.enumerable || !('value' in descriptor))
      throw new EvmObservationError('INVALID_INPUT');
    input[key] = descriptor.value;
  }
  Object.freeze(input);
  if (
    !/^[1-9][0-9]{0,77}$/.test(input.chainId) ||
    !/^(0|[1-9][0-9]{0,77})$/.test(input.nonce)
  )
    throw new EvmObservationError('INVALID_INPUT');
  const chain = BigInt(input.chainId),
    nonce = BigInt(input.nonce),
    wantedHash = hash(input.hash);
  let from: string, to: string | null;
  try {
    from = getAddress(input.from);
    to = input.to === null ? null : getAddress(input.to);
  } catch {
    throw new EvmObservationError('INVALID_INPUT');
  }
  const call = async (
    method: EvmObservationMethod,
    params: readonly unknown[]
  ) => {
    assertCurrent();
    const result = await read(method, params);
    assertCurrent();
    return result;
  };
  const checkChain = async () => {
    if (quantity(await call('eth_chainId', [])) !== chain)
      throw new EvmObservationError('CONTEXT_CHANGED');
  };
  await checkChain();
  const value = await call('eth_getTransactionReceipt', [wantedHash]);
  if (value === null) {
    const latestNonce = quantity(
      await call('eth_getTransactionCount', [from, 'latest'])
    );
    await checkChain();
    return Object.freeze({
      status: 'missing',
      latestNonce: latestNonce.toString(),
    });
  }
  const receipt = object(value);
  assertEvmReceiptIdentity({ hash: wantedHash, from, to }, receipt);
  const status = quantity(receipt.status),
    number = quantity(receipt.blockNumber),
    blockHash = hash(receipt.blockHash);
  if (status !== BigInt(0) && status !== BigInt(1)) invalid();
  const block = object(
    await call('eth_getBlockByNumber', [`0x${number.toString(16)}`, false])
  );
  quantity(block.gasLimit);
  if (block.baseFeePerGas !== undefined && block.baseFeePerGas !== null)
    quantity(block.baseFeePerGas);
  if (quantity(block.number) !== number || hash(block.hash) !== blockHash)
    throw new EvmObservationError('CONTEXT_CHANGED');
  // An ordinary receipt remains displayable when the provider omits its
  // transaction index or the block's transaction list. Changing other saved
  // transactions requires their competing hash to be located in that block.
  const rawIndex = receipt.transactionIndex;
  let transactionIndex: number | undefined;
  if (
    typeof rawIndex === 'string' &&
    /^0x(?:0|[1-9a-f][0-9a-f]{0,13})$/i.test(rawIndex) &&
    Array.isArray(block.transactions)
  ) {
    const index = Number(BigInt(rawIndex));
    if (Number.isSafeInteger(index) && index < block.transactions.length) {
      const transactionHash = block.transactions[index];
      if (
        typeof transactionHash === 'string' &&
        transactionHash.toLowerCase() === wantedHash
      )
        transactionIndex = index;
    }
  }
  await checkChain();
  // Reading a receipt does not prove another hash with this nonce succeeded.
  void nonce;
  let feeUnits: string | undefined;
  try {
    feeUnits = readEvmReceiptFeeUnits(receipt, input.chainId) ?? undefined;
  } catch {
    /* Optional display metadata cannot invalidate the canonical outcome. */
  }
  return Object.freeze({
    status: 'mined',
    outcome: status === BigInt(1) ? 'confirmed' : 'reverted',
    block: Object.freeze({ number: number.toString(), hash: blockHash }),
    ...(feeUnits === undefined ? {} : { feeUnits }),
    ...(transactionIndex === undefined ? {} : { transactionIndex }),
  });
}
