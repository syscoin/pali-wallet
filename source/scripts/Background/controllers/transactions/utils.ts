import {
  CustomJsonRpcProvider,
  wrapTransactionResponse,
} from '@sidhujag/sysweb3-keyring';
import { isError } from 'ethers';
import { getAddress } from 'ethers/address';
import { Network, type TransactionResponse } from 'ethers/providers';
import clone from 'lodash/clone';
import compact from 'lodash/compact';
import isEmpty from 'lodash/isEmpty';

import {
  belongsToEvmHistoryAccount,
  displacedNativePayment,
  EVM_TRANSACTION_HISTORY_SOURCE,
  getEvmHistoryDirection,
  markEvmHistoryOrphaned,
  selectEvmHistoryRepresentatives,
} from '../../../../shared/evmHistory';
import { CHAIN_IDS } from '../../../../shared/evmNetworks';
import { readEvmRpcQuantity } from '../../../../shared/evmTransactionObservation';
import { isTransactionInBlock } from '../../../../shared/transactionBlockStatus';
import store from 'state/store';
import { TransactionsType } from 'state/vault/types';

import { ISysTransaction, IEvmTransactionResponse } from './types';

// Add this type at the top of the file (or near the imports)
type UnifiedTransaction = IEvmTransactionResponse | ISysTransaction;

export const getEvmTransactionTimestamp = async (
  provider: CustomJsonRpcProvider,
  transaction: IEvmTransactionResponse
) => {
  const { timestamp } = await provider.getBlock(
    Number(transaction.blockNumber)
  );

  return {
    ...transaction,
    timestamp,
  } as IEvmTransactionResponse;
};

export const getFormattedEvmTransactionResponse = async (
  provider: CustomJsonRpcProvider,
  transaction: IEvmTransactionResponse
) => {
  const tx = await provider.getTransaction(transaction.hash);

  if (!tx) {
    return await getEvmTransactionTimestamp(provider, transaction);
  }
  return await getEvmTransactionTimestamp(
    provider,
    tx as unknown as IEvmTransactionResponse
  );
};

function isTypeFour(transaction: { type?: unknown }) {
  return transaction.type === 4 || transaction.type === '0x4';
}

const isFrameChain = (id: bigint) =>
  id === BigInt(CHAIN_IDS.ZKSYS_MAINNET) ||
  id === BigInt(CHAIN_IDS.ZKSYS_TANENBAUM_TESTNET);

// The outer Frame has no ECDSA signature or single call target. Ethers
// requires r/s/v, so project only display fields, never a signable object.
function frameHistory(raw: Record<string, unknown>, chainId: bigint) {
  const pending = raw.blockHash === null;
  if (
    raw.type !== '0x6' ||
    raw.frameProfile !== 'eip8141' ||
    readEvmRpcQuantity(raw.chainId) !== chainId ||
    typeof raw.from !== 'string' ||
    raw.to !== null ||
    raw.input !== '0x' ||
    typeof raw.raw !== 'string' ||
    !/^0x06(?:[0-9a-f]{2})+$/i.test(raw.raw) ||
    !Array.isArray(raw.frames) ||
    !raw.frames.length ||
    raw.frames.length > 64 ||
    ['signature', 'r', 's', 'v', 'yParity'].some((field) => field in raw) ||
    (pending && (raw.blockNumber !== null || raw.transactionIndex !== null))
  )
    throw new Error('Invalid Frame transaction');
  return {
    type: 6,
    chainId,
    hash: historyHash(raw.hash),
    from: getAddress(raw.from),
    to: null,
    data: '0x',
    value: readEvmRpcQuantity(raw.value),
    nonce: historyNumber(raw.nonce),
    gasLimit: readEvmRpcQuantity(raw.gas),
    gasPrice:
      pending && raw.gasPrice === undefined
        ? null
        : readEvmRpcQuantity(raw.gasPrice),
    maxFeePerGas: readEvmRpcQuantity(raw.maxFeePerGas),
    maxPriorityFeePerGas: readEvmRpcQuantity(raw.maxPriorityFeePerGas),
    maxTotalFee: readEvmRpcQuantity(raw.maxTotalFee).toString(),
    blockHash: pending ? null : historyHash(raw.blockHash),
    blockNumber: pending ? null : historyNumber(raw.blockNumber),
    index: pending ? null : historyNumber(raw.transactionIndex),
  };
}

/** Optional authorization entries are display metadata, never signing input. */
function formatHistoryTransaction(
  provider: CustomJsonRpcProvider,
  transaction: unknown,
  chainId: bigint,
  omitAuthorization = true
) {
  const raw = transaction as { authorizationList?: unknown; type?: unknown };
  if (
    isFrameChain(chainId) &&
    (Number(raw.type) === 6 || 'frameProfile' in raw)
  )
    return frameHistory(raw, chainId);
  const input =
    omitAuthorization && isTypeFour(raw)
      ? { ...raw, authorizationList: undefined }
      : raw;
  return Reflect.apply(
    Reflect.get(provider, '_wrapTransactionResponse'),
    provider,
    [input, Network.from(chainId)]
  ) as TransactionResponse;
}

export async function getHistoryTransaction(
  provider: CustomJsonRpcProvider,
  hash: string,
  chainId: bigint,
  assertCurrent: () => void
) {
  let raw;
  try {
    if (!isFrameChain(chainId)) return await provider.getTransaction(hash);
    // Inspect the type before ethers parses the signature, without a second read.
    raw = await provider.send('eth_getTransactionByHash', [hash]);
    assertCurrent();
    if (raw === null) return null;
    if (historyHash(raw.hash) !== historyHash(hash))
      throw new Error('History transaction changed');
    return wrapTransactionResponse(
      formatHistoryTransaction(provider, raw, chainId, false)
    );
  } catch (error) {
    if (
      !isError(error, 'BAD_DATA') ||
      !error.message.includes('value.authorizationList')
    )
      throw error;
    assertCurrent();
    raw ??= await provider.send('eth_getTransactionByHash', [hash]);
    assertCurrent();
    if (
      !raw ||
      !isTypeFour(raw) ||
      raw.hash?.toLowerCase() !== hash.toLowerCase()
    )
      throw error;
    return formatHistoryTransaction(provider, raw, chainId);
  }
}

const HISTORY_READ_TIMEOUT_MS = 20000;
// Keep immutable bodies across the manager's one-minute display-result expiry.
// Every reuse still verifies the cached anchor against the current chain.
const HISTORY_CACHE_TTL_MS = 5 * 60000;
const HISTORY_CACHE_BLOCKS = 64;
const HISTORY_CACHE_BYTES = 8 * 1024 * 1024;

type HistoryBlock = {
  hash: string;
  number: number;
  parentHash: string;
  timestamp: number;
  transactions: IEvmTransactionResponse[];
};
type HistoryScanCache = {
  blocks: Map<number, HistoryBlock>;
  scope: string;
  updatedAt: number;
};
const historyScans = new WeakMap<CustomJsonRpcProvider, HistoryScanCache>();
const historyScope = () => {
  const { activeAccount, accounts, activeNetwork } = store.getState().vault;
  return JSON.stringify([
    activeNetwork?.chainId,
    activeNetwork?.url,
    activeAccount?.type,
    activeAccount?.id,
    accounts?.[activeAccount?.type]?.[
      activeAccount?.id
    ]?.address?.toLowerCase(),
  ]);
};
/** A fresh canonical anchor authenticates the scan's retained, parent-linked window. */
export const getAnchoredHistoryBlocks = async (
  provider: CustomJsonRpcProvider,
  heights: Set<number>,
  readHeader: (height: number) => Promise<any>,
  check: () => void
) => {
  const cached = historyScans.get(provider);
  if (
    !cached ||
    cached.scope !== historyScope() ||
    Date.now() - cached.updatedAt >= HISTORY_CACHE_TTL_MS ||
    [...heights].filter((height) => cached.blocks.has(height)).length < 2
  )
    return;
  const height = Math.max(...cached.blocks.keys());
  const anchor = await readHeader(height);
  check();
  if (
    cached.scope === historyScope() &&
    Number(anchor?.number) === height &&
    typeof anchor?.hash === 'string' &&
    anchor.hash.toLowerCase() === cached.blocks.get(height)?.hash
  )
    return cached.blocks;
};
const historyNumber = (value: unknown): number => {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value))
    throw new Error('Invalid history block quantity');
  const result = Number(BigInt(value));
  if (!Number.isSafeInteger(result))
    throw new Error('Invalid history block quantity');
  return result;
};
const historyHash = (value: unknown): string => {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value))
    throw new Error('Invalid history block hash');
  return value.toLowerCase();
};
const historyHeader = (value: any) => ({
  number: historyNumber(value?.number),
  hash: historyHash(value?.hash),
  parentHash: historyHash(value?.parentHash),
});

/** Bounded display scan; only complete, canonically checked block windows are reused. */
export const findUserTxsInProviderByBlocksRange = async (
  provider: CustomJsonRpcProvider,
  numBlocks: number,
  isCurrentRead: () => boolean = () => true,
  signal?: AbortSignal
): Promise<IEvmTransactionResponse[]> => {
  if (store.getState().vault.isBitcoinBased) return [];
  if (!Number.isSafeInteger(numBlocks) || numBlocks < 0 || numBlocks > 1000)
    throw new Error('Invalid history block range');
  const { accounts, activeAccount, activeNetwork } = store.getState().vault;
  const address = accounts[activeAccount.type]?.[activeAccount.id]?.address;
  if (!address) return [];
  const scope = historyScope();
  const chainId = BigInt(activeNetwork.chainId);
  const deadline = new AbortController();
  const abort = () => deadline.abort(provider.signal.reason);
  provider.signal?.addEventListener('abort', abort, { once: true });
  const cancel = () => deadline.abort(signal?.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(
    () => deadline.abort(new Error('History refresh timed out')),
    HISTORY_READ_TIMEOUT_MS
  );
  const check = () => {
    if (deadline.signal.aborted) throw deadline.signal.reason;
    if (
      provider.signal?.aborted ||
      !isCurrentRead() ||
      historyScope() !== scope
    )
      throw new Error('History context changed');
  };
  const request = async (calls: { method: string; params: unknown[] }[]) => {
    check();
    const results = await provider.readMany(calls, { signal: deadline.signal });
    check();
    return results.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  };
  const readMany = (params: unknown[][]): Promise<any[]> =>
    request(
      params.map((values) => ({
        method: 'eth_getBlockByNumber',
        params: values,
      }))
    );
  const verifyChain = async () => {
    const [actual] = await request([{ method: 'eth_chainId', params: [] }]);
    if (typeof actual !== 'string' || BigInt(actual) !== chainId)
      throw new Error('History network changed');
  };
  try {
    check();
    await verifyChain();
    check();
    const [rawTip] = await readMany([['latest', false]]);
    const tip = historyHeader(rawTip);
    const start = Math.max(0, tip.number - numBlocks);
    const cached = historyScans.get(provider);
    let blocks = new Map<number, HistoryBlock>();
    if (
      cached?.scope === scope &&
      cached.blocks.size > 0 &&
      Date.now() - cached.updatedAt < HISTORY_CACHE_TTL_MS
    ) {
      const oldTip = Math.max(...cached.blocks.keys());
      if (oldTip <= tip.number) {
        const observed =
          oldTip === tip.number
            ? tip
            : historyHeader(
                (await readMany([[`0x${oldTip.toString(16)}`, false]]))[0]
              );
        if (observed.hash === cached.blocks.get(oldTip)?.hash)
          blocks = new Map(cached.blocks);
      }
    }
    const missing: number[] = [];
    for (let number = start; number <= tip.number; number++) {
      if (!blocks.has(number)) missing.push(number);
    }
    for (let offset = 0; offset < missing.length; offset += 5) {
      const chunk = missing.slice(offset, offset + 5);
      const values = await readMany(
        chunk.map((number) => [`0x${number.toString(16)}`, true])
      );
      values.forEach((raw, index) => {
        const header = historyHeader(raw);
        if (
          header.number !== chunk[index] ||
          !Array.isArray(raw.transactions) ||
          raw.transactions.some(
            (tx: unknown) => !tx || typeof tx !== 'object' || Array.isArray(tx)
          )
        )
          throw new Error('Invalid history block');
        blocks.set(header.number, {
          ...header,
          timestamp: historyNumber(raw.timestamp),
          transactions: raw.transactions,
        });
      });
    }
    const window: HistoryBlock[] = [];
    for (let number = start; number <= tip.number; number++) {
      const block = blocks.get(number)!;
      if (
        !block ||
        (window.length && block.parentHash !== window[window.length - 1].hash)
      )
        throw new Error('History block chain changed');
      window.push(block);
    }
    const finalTip = historyHeader(
      (await readMany([[`0x${tip.number.toString(16)}`, false]]))[0]
    );
    if (finalTip.hash !== tip.hash || blocks.get(tip.number)?.hash !== tip.hash)
      throw new Error('History block chain changed');
    await verifyChain();
    check();
    const retained = new Map<number, HistoryBlock>();
    let retainedBytes = 0;
    for (const block of window.slice(-HISTORY_CACHE_BLOCKS).reverse()) {
      retainedBytes += JSON.stringify(block).length * 2;
      if (retainedBytes > HISTORY_CACHE_BYTES) break;
      retained.set(block.number, block);
    }
    const transactions = window.flatMap((block) =>
      block.transactions
        .filter((tx) => tx && belongsToEvmHistoryAccount(tx, address))
        .map((tx) => {
          const normalized = formatHistoryTransaction(provider, tx, chainId);
          if (
            (normalized.chainId && normalized.chainId !== chainId) ||
            ('signature' in normalized &&
              normalized.signature.legacyChainId &&
              normalized.signature.legacyChainId !== chainId)
          )
            throw new Error('History transaction network changed');
          if (
            !('signature' in normalized) &&
            (normalized.blockHash !== block.hash ||
              normalized.blockNumber !== block.number)
          )
            throw new Error('Frame transaction placement changed');
          return {
            ...tx,
            chainId: Number(chainId),
            confirmations: tx.blockNumber
              ? Math.max(0, tip.number - historyNumber(tx.blockNumber))
              : 0,
            timestamp: block.timestamp,
            nonce: normalized.nonce,
            type: normalized.type,
          };
        })
    );
    historyScans.set(provider, {
      scope,
      updatedAt: Date.now(),
      blocks: retained,
    });
    const { accountTransactions } = store.getState().vault;
    const existing =
      accountTransactions?.[activeAccount.type]?.[activeAccount.id]?.ethereum?.[
        Number(chainId)
      ] || [];
    const observedHashes = new Set(
      transactions.map((tx) => String(tx.hash).toLowerCase())
    );
    const orphaned = existing
      .filter((tx: any) => {
        const canonical = blocks.get(Number(tx.blockNumber));
        return (
          canonical &&
          Number(tx.blockNumber) >= start &&
          Number(tx.blockNumber) <= tip.number &&
          typeof tx.blockHash === 'string' &&
          canonical.hash !== tx.blockHash.toLowerCase() &&
          !observedHashes.has(String(tx.hash).toLowerCase())
        );
      })
      .map((tx: any) => markEvmHistoryOrphaned(tx));
    return [...transactions, ...orphaned] as IEvmTransactionResponse[];
  } catch (error) {
    historyScans.delete(provider);
    throw error;
  } finally {
    clearTimeout(timer);
    provider.signal?.removeEventListener('abort', abort);
    signal?.removeEventListener('abort', cancel);
  }
};

// Optimized function that deduplicates, sorts, and limits in one go
export const treatAndSortTransactions = (
  transactions: UnifiedTransaction[],
  limit = 30
): UnifiedTransaction[] => selectEvmHistoryRepresentatives(transactions, limit);

const retiredExplorerRows = new WeakMap<
  readonly unknown[],
  ReadonlySet<string>
>();

// Old merges could attach explorer provenance to a locally submitted row.
const isExplorerOnlyPending = (tx: any): boolean =>
  tx.historySource === EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending &&
  !isTransactionInBlock(tx) &&
  !tx.blockHash &&
  !(Number(tx.confirmations) > 0) &&
  tx.data === undefined &&
  tx.gasLimit === undefined &&
  !tx.smartAccountExecutionFrom &&
  !tx.balanceRefreshTokenAddresses &&
  !tx.balanceRefreshNativeAddresses &&
  !tx.isSpeedUp &&
  !tx.isCancel &&
  !tx.isReplaced &&
  !tx.replacesHash;

const evmHash = (tx: any): string => String(tx.hash || '').toLowerCase();

const rowKey = (tx: any) =>
  isExplorerOnlyPending(tx)
    ? evmHash(tx)
    : tx.nativeTransfers?.length
    ? `${tx.chainId}:${evmHash(tx)}:${tx.blockHash}`
    : '';

export const didRetireAllExplorerRows = (
  transactions: readonly unknown[],
  previous: readonly unknown[]
): boolean => {
  const expired = retiredExplorerRows.get(transactions);
  return (
    !!expired &&
    previous.length > 0 &&
    previous.every((tx) => expired.has(rowKey(tx)))
  );
};

export const validateAndManageUserTransactions = (
  providerTxs: IEvmTransactionResponse[],
  pendingHashes?: ReadonlySet<string>
): UnifiedTransaction[] => {
  if (isEmpty(providerTxs) && pendingHashes === undefined) return [];

  const {
    accounts,
    activeAccount,
    activeNetwork,
    accountTransactions: vaultAccountTransactions,
  } = store.getState().vault;

  // Safety check: if activeNetwork is undefined, return empty array
  if (!activeNetwork) {
    console.warn(
      'validateAndManageUserTransactions: activeNetwork is undefined'
    );
    return [];
  }

  // Safety check: validate account access path
  if (
    !accounts[activeAccount.type] ||
    !accounts[activeAccount.type]?.[activeAccount.id]
  ) {
    console.warn(
      'validateAndManageUserTransactions: account not found',
      activeAccount
    );
    return [];
  }

  const account = accounts[activeAccount.type]?.[activeAccount.id];
  if (!account) {
    console.warn(
      'validateAndManageUserTransactions: account became undefined after check'
    );
    return [];
  }
  const userAddress = account.address.toLowerCase();

  const filteredTxs = providerTxs.filter((tx) =>
    belongsToEvmHistoryAccount(tx, userAddress)
  );
  const refreshed = new Set(filteredTxs.map(evmHash));

  // Always use Ethereum for EVM
  const transactionType = TransactionsType.Ethereum;

  const accountTransactions =
    vaultAccountTransactions[activeAccount.type]?.[activeAccount.id]?.[
      transactionType
    ]?.[activeNetwork.chainId];

  const updatedTxs = accountTransactions
    ? (compact(clone(accountTransactions)) as UnifiedTransaction[])
    : [];
  const expired = new Set<string>();
  const kept = updatedTxs.filter((tx) => {
    const id = rowKey(tx);
    if (
      id &&
      (isExplorerOnlyPending(tx)
        ? pendingHashes && !pendingHashes.has(id)
        : providerTxs.some((fresh) =>
            displacedNativePayment(tx, fresh, userAddress)
          ))
    ) {
      expired.add(id);
      return false;
    }
    return true;
  });

  if (!expired.size && isEmpty(providerTxs)) return [];
  const retainedSources = new Map(
    kept
      .filter((tx) => !isExplorerOnlyPending(tx))
      .map((tx) => [evmHash(tx), (tx as IEvmTransactionResponse).historySource])
  );
  const limit = 30;
  const rows = [...kept, ...filteredTxs];
  const sorted = treatAndSortTransactions(
    rows,
    retainedSources.size ? rows.length : limit
  );
  let page = sorted.length > limit ? sorted.slice(0, limit) : sorted;
  // A fresh snapshot can displace a local send. Reserve its slot only
  // after hash and nonce resolution, so a mined winner still replaces it.
  if (sorted[limit]?.confirmations === 0) {
    const local = sorted.filter(
      (tx) =>
        tx.confirmations === 0 &&
        retainedSources.has(evmHash(tx)) &&
        !isTransactionInBlock(tx)
    );
    if (local.length)
      page = local
        .concat(page.filter((tx) => !local.includes(tx)))
        .slice(0, limit);
  }
  const result = page.map((tx) => {
    const evm = tx as IEvmTransactionResponse;
    // An updated Frame can switch from a native credit to a token debit
    // within the same inclusion. Derive the sign from the selected effects.
    const row = refreshed.has(evmHash(evm))
      ? { ...evm, direction: getEvmHistoryDirection(evm, userAddress) }
      : tx;
    if (
      evm.historySource === EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending &&
      retainedSources.has(evmHash(evm))
    )
      return { ...row, historySource: retainedSources.get(evmHash(evm)) };
    return row;
  });
  if (expired.size) retiredExplorerRows.set(result, expired);
  return result;
};
