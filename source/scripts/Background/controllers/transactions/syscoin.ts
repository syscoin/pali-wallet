import clone from 'lodash/clone';
import * as sys from 'syscoinjs-lib';

import {
  createBlockbookAccountHistory,
  readPaymentWindowHistory,
  isHistoryResponseObject,
  readHistoryCount,
} from '../../../../shared/blockbookAccountHistory';
import { mergeFreshBlockbookHistory } from '../../../../shared/blockbookHistoryMerge';
import {
  UTXO_DETAIL_OBSERVATION,
  UTXO_SUMMARY_OBSERVATION,
} from '../../../../shared/utxoDetailFreshness';
import { assertUtxoDetailPayloadBudget } from '../../../../shared/utxoTransactionDetailCache';
import { fetchBackendAccountCached } from '../utils/fetchBackendAccountWrapper';
import store from 'state/store';
import { TransactionsType } from 'state/vault/types';

import { ISysTransaction, ISysTransactionsController } from './types';
import { treatAndSortTransactions } from './utils';

// Snapshot of the Blockbook account summary captured at the last history fetch.
// Rapid polling compares these fields with the summary used for balances.
interface IAccountActivitySnapshot {
  balance: string;
  hasMore?: boolean;
  txs: number;
  unconfirmedBalance: string;
  unconfirmedTxs: number;
}

// Keep pagination evidence alongside the exact read, outside persisted wallet rows.
const pageContinuation = new WeakMap<ISysTransaction[], boolean>();
export const getBlockbookHistoryHasMore = (rows: unknown) =>
  Array.isArray(rows) ? pageContinuation.get(rows) : undefined;
const withContinuation = (rows: ISysTransaction[], hasMore?: boolean) => {
  if (hasMore !== undefined) pageContinuation.set(rows, hasMore);
  return rows;
};
const historyRows = (data: any, page: number) => {
  const rows = Array.isArray(data?.transactions) ? data.transactions : [];
  const total = readHistoryCount(data?.totalPages);
  const reportedPage = readHistoryCount(data?.page);
  // Blockbook clamps requests beyond the end to its final page.
  const matchesPage =
    data?.page === undefined ||
    reportedPage === page ||
    (reportedPage === total && total !== null && page > total);
  return withContinuation(
    rows,
    total !== null && matchesPage ? page < total : undefined
  );
};

const MAX_SNAPSHOT_ENTRIES = 20;
const accountActivitySnapshots = new Map<string, IAccountActivitySnapshot>();
let observationEpoch: string | undefined;
let observationSequence = 0;
const nextObservation = () => {
  observationEpoch ??= Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (byte) => byte.toString(16).padStart(2, '0')
  ).join('');
  return `${observationEpoch}:${++observationSequence}`;
};
// The account fetcher can deliver one physical response to several callers.
const historyObservations = new WeakMap<object, string>();
const { getHistoryRequestOptions, fetchAccountHistory } =
  createBlockbookAccountHistory(
    fetchBackendAccountCached,
    (error) => {
      console.warn(
        '[SysTransactionController] txsummary history fetch failed, falling back:',
        error
      );
    },
    (source, rows) => {
      let observation = historyObservations.get(source);
      if (!observation) {
        observation = nextObservation();
        historyObservations.set(source, observation);
      }
      return rows.map((row) => ({
        ...row,
        [UTXO_SUMMARY_OBSERVATION]: observation,
      }));
    }
  );

const assertHistoryReadCurrent = (signal?: AbortSignal) => {
  if (signal?.aborted)
    throw Object.assign(new Error('History read cancelled'), {
      name: 'AbortError',
    });
};

const getSnapshotKey = (networkUrl: string, xpubOrAddress: string) =>
  `${networkUrl}::${xpubOrAddress}`;

const snapshotAmount = (value: unknown, pattern: RegExp) => {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  const amount = String(value);
  return pattern.test(amount) ? amount : null;
};

const buildActivitySnapshot = (
  accountData: any
): IAccountActivitySnapshot | null => {
  if (!isHistoryResponseObject(accountData)) return null;
  // XPUB balance summaries can have per-address totals while history reports
  // deduplicated transactions. Use the stable aggregate when it is present.
  const transactionCount = readHistoryCount(accountData.txs);
  if (transactionCount === null) return null;
  const txs =
    accountData.addrTxCount === undefined
      ? transactionCount
      : readHistoryCount(accountData.addrTxCount);
  const unconfirmedTxs = readHistoryCount(accountData.unconfirmedTxs);
  const balance = snapshotAmount(accountData.balance, /^\d+$/);
  const unconfirmedBalance = snapshotAmount(
    accountData.unconfirmedBalance,
    /^-?\d+$/
  );
  if (
    txs === null ||
    unconfirmedTxs === null ||
    balance === null ||
    unconfirmedBalance === null
  )
    return null;
  return { txs, unconfirmedTxs, balance, unconfirmedBalance };
};

const snapshotsEqual = (
  a: IAccountActivitySnapshot,
  b: IAccountActivitySnapshot
) =>
  a.txs === b.txs &&
  a.unconfirmedTxs === b.unconfirmedTxs &&
  a.balance === b.balance &&
  a.unconfirmedBalance === b.unconfirmedBalance;

const storeActivitySnapshot = (
  key: string,
  snapshot: IAccountActivitySnapshot
) => {
  // Simple insertion-order eviction to keep the map bounded
  if (
    !accountActivitySnapshots.has(key) &&
    accountActivitySnapshots.size >= MAX_SNAPSHOT_ENTRIES
  ) {
    const oldestKey = accountActivitySnapshots.keys().next().value;
    if (oldestKey !== undefined) {
      accountActivitySnapshots.delete(oldestKey);
    }
  }
  accountActivitySnapshots.set(key, snapshot);
};

const SysTransactionController = (
  readSuccessorAddresses?: (
    signal: AbortSignal | undefined,
    check: () => void
  ) => Promise<readonly string[]>
): ISysTransactionsController => {
  const fetchTransactionDetailsFromBlockbook: ISysTransactionsController['fetchTransactionDetailsFromBlockbook'] =
    async (txid, networkUrl, read) => {
      if (!txid || !networkUrl) return null;

      const observation = nextObservation();
      const transaction = await sys.utils.fetchBackendRawTx(
        networkUrl,
        txid,
        read
      );

      if (
        !transaction ||
        typeof transaction !== 'object' ||
        Array.isArray(transaction)
      )
        return null;
      assertUtxoDetailPayloadBudget(transaction);
      return { ...transaction, [UTXO_DETAIL_OBSERVATION]: observation };
    };

  const readAccountPage = async (
    identifier: string,
    networkUrl: string,
    page: number,
    pageSize: number,
    signal?: AbortSignal
  ) => {
    const { activeAccount, accounts, activeNetwork } = store.getState().vault;
    const account = accounts?.[activeAccount.type]?.[activeAccount.id];
    const hd =
      account?.xpub === identifier && account.paymentProfile === 'p2mr-hd-v1';
    const pages = hd ? account.paymentWatchPages ?? [] : [];
    const check = () => {
      assertHistoryReadCurrent(signal);
      if (hd) {
        const current = store.getState().vault;
        if (
          current.activeNetwork.url !== activeNetwork.url ||
          networkUrl !== activeNetwork.url ||
          current.activeAccount.type !== activeAccount.type ||
          current.activeAccount.id !== activeAccount.id ||
          current.accounts[activeAccount.type]?.[activeAccount.id]?.xpub !==
            identifier
        )
          throw new Error('HD history account changed');
      }
    };
    check();
    const addresses =
      hd && account.paymentKeyDerivation === 'slip27-shrincs-v1'
        ? (await readSuccessorAddresses?.(signal, check)) ?? []
        : [];
    check();
    const sources = [...new Set([identifier, ...pages, ...addresses])];
    const fetch = (descriptor: string, cursor: number) =>
      fetchAccountHistory(
        networkUrl,
        descriptor,
        getHistoryRequestOptions(
          networkUrl,
          descriptor,
          cursor === 1 && sources.length === 1 ? undefined : cursor,
          pageSize
        ),
        cursor > 1,
        {
          assertCurrent: check,
          fetch: (url, target, options, parseData) =>
            signal
              ? fetchBackendAccountCached(
                  url,
                  target,
                  options,
                  parseData,
                  signal
                )
              : fetchBackendAccountCached(url, target, options, parseData),
        }
      );
    return sources.length > 1
      ? readPaymentWindowHistory(sources, page, pageSize, fetch, check)
      : fetch(identifier, page);
  };

  const getInitialUserTransactionsByXpub = async (
    xpubOrAddress: string,
    networkUrl: string,
    signal?: AbortSignal
  ): Promise<ISysTransaction[]> => {
    const accountData = await readAccountPage(
      xpubOrAddress,
      networkUrl,
      1,
      30,
      signal
    );
    assertHistoryReadCurrent(signal);

    const rows = historyRows(accountData, 1);
    const snapshotKey = getSnapshotKey(networkUrl, xpubOrAddress);
    const snapshot = buildActivitySnapshot(accountData);
    if (snapshot) {
      storeActivitySnapshot(snapshotKey, {
        ...snapshot,
        hasMore: getBlockbookHistoryHasMore(rows),
      });
    } else {
      accountActivitySnapshots.delete(snapshotKey);
    }
    return rows;
  };

  const pollingSysTransactions = async (
    xpubOrAddress: string,
    networkUrl: string,
    isRapidPolling = false,
    signal?: AbortSignal
  ): Promise<ISysTransaction[]> => {
    const { activeAccount, activeNetwork, accountTransactions } =
      store.getState().vault;

    // Ensure syscoinUserTransactions is always an array
    const syscoinUserTransactions = clone(
      accountTransactions[activeAccount.type]?.[activeAccount.id]?.[
        TransactionsType.Syscoin
      ]?.[activeNetwork.chainId] || []
    ) as ISysTransaction[];

    // Use the balance controller's exact request so both reads coalesce in
    // either order. Blockbook omits the pending balance delta at basic detail.
    if (isRapidPolling && !xpubOrAddress.startsWith('p2mrw1:')) {
      const snapshotKey = getSnapshotKey(networkUrl, xpubOrAddress);
      const previousSnapshot = accountActivitySnapshots.get(snapshotKey);

      if (previousSnapshot) {
        try {
          const balanceSummary = await fetchBackendAccountCached(
            networkUrl,
            xpubOrAddress,
            'details=tokenBalances&tokens=used',
            true,
            signal
          );
          assertHistoryReadCurrent(signal);
          const currentSnapshot = buildActivitySnapshot(balanceSummary);

          if (
            currentSnapshot &&
            snapshotsEqual(previousSnapshot, currentSnapshot)
          ) {
            // Nothing changed on the backend - keep current local state
            return withContinuation(
              syscoinUserTransactions,
              previousSnapshot.hasMore
            );
          }
        } catch (error) {
          assertHistoryReadCurrent(signal);
          // Probe failed - fall through to the history fetch below
          console.warn(
            '[SysTransactionController] Rapid poll balance summary failed, falling back to history fetch:',
            error
          );
        }
      }
    }

    const getSysTxs = await getInitialUserTransactionsByXpub(
      xpubOrAddress,
      networkUrl,
      signal
    );

    // Ensure both values are arrays before spreading
    const validGetSysTxs = Array.isArray(getSysTxs) ? getSysTxs : [];
    const validSyscoinUserTransactions = Array.isArray(syscoinUserTransactions)
      ? syscoinUserTransactions
      : [];

    // If backend explicitly returns an empty array and we have no unconfirmed transactions,
    // trust the backend - don't merge with potentially stale local state
    if (
      validGetSysTxs.length === 0 &&
      validSyscoinUserTransactions.length > 0
    ) {
      // Check if all local transactions are confirmed (not pending)
      const hasUnconfirmedLocal = validSyscoinUserTransactions.some(
        (tx) => !tx.confirmations || tx.confirmations === 0
      );

      // If no unconfirmed transactions, trust the backend's empty response
      if (!hasUnconfirmedLocal) {
        return withContinuation([], getBlockbookHistoryHasMore(getSysTxs));
      }
    }

    const mergedArrays = mergeFreshBlockbookHistory(
      validGetSysTxs,
      validSyscoinUserTransactions
    );

    // Use the optimized function that deduplicates, sorts, and limits in one go
    return withContinuation(
      treatAndSortTransactions(mergedArrays, 30) as ISysTransaction[],
      getBlockbookHistoryHasMore(getSysTxs)
    );
  };

  const fetchTransactionsPageFromBlockbook = async (
    xpubOrAddress: string,
    networkUrl: string,
    page: number,
    pageSize: number = 30
  ): Promise<ISysTransaction[]> => {
    const accountData = await readAccountPage(
      xpubOrAddress,
      networkUrl,
      page,
      pageSize
    );
    return historyRows(accountData, page);
  };

  return {
    fetchTransactionDetailsFromBlockbook,
    getInitialUserTransactionsByXpub,
    pollingSysTransactions,
    fetchTransactionsPageFromBlockbook,
  };
};

export default SysTransactionController;
