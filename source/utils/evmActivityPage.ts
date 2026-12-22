import {
  belongsToEvmHistoryAccount,
  type EvmExplorerPage,
  EVM_TRANSACTION_HISTORY_SOURCE,
} from '../shared/evmHistory';
import { isTransactionInBlock } from '../shared/transactionBlockStatus';

export const EVM_ACTIVITY_LIMIT = 30;

// Old merges could attach explorer provenance to a locally submitted row.
export const isExplorerOnlyPending = (tx: any): boolean =>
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

export const isTrackedEvmAttempt = (tx: any): boolean =>
  Boolean(tx.isCancel || tx.isSpeedUp || tx.replacesHash || tx.isReplaced) ||
  (!isTransactionInBlock(tx) &&
    !tx.blockHash &&
    !(Number(tx.confirmations) > 0));

// Select after hash and nonce resolution. A matched settlement can sort
// behind a full pending snapshot, but the vault needs it to retire attempts.
export const evmActivityPage = <T>(
  rows: T[],
  reserve: (tx: T) => boolean
): T[] => {
  if (rows.length <= EVM_ACTIVITY_LIMIT) return rows;
  const page = rows.slice(0, EVM_ACTIVITY_LIMIT);
  const priority = new Set<T>();
  for (const row of rows) {
    if (reserve(row)) priority.add(row);
    if (priority.size === EVM_ACTIVITY_LIMIT) break;
  }
  if (!priority.size) return page;
  return [...priority, ...page.filter((tx) => !priority.has(tx))].slice(
    0,
    EVM_ACTIVITY_LIMIT
  );
};

export const evmVaultPage = <T>(rows: T[], inserted?: T): T[] => {
  if (rows.length <= EVM_ACTIVITY_LIMIT) return rows;
  const page = evmActivityPage(
    rows,
    (tx) =>
      tx === inserted ||
      (!isExplorerOnlyPending(tx) &&
        (inserted === undefined || isTrackedEvmAttempt(tx)))
  );
  // The Smart account cursor already passed these outcomes. Keep any
  // outside the ordinary page exactly once, including newly displaced rows.
  const selected = new Set(page);
  for (const row of rows)
    if ((row as any).smartAccountExecutionFrom && !selected.has(row))
      page.push(row);
  return page;
};

// A preserved replacement root can consume a slot after the explorer
// response has already been projected. Both windows must keep credits reachable.
export const projectEvmPage = (
  previous: EvmExplorerPage | undefined,
  observed: readonly any[],
  page: readonly any[],
  address: string
): EvmExplorerPage | undefined => {
  if (!previous || page.length < EVM_ACTIVITY_LIMIT) return previous;
  const visible = new Set(page.map((tx) => String(tx.hash).toLowerCase()));
  const account = address.toLowerCase();
  const displaced = new Set(previous.displaced);
  let hasMore = previous.hasMore;
  for (const tx of observed) {
    if (
      tx.historySource !== EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction &&
      tx.historySource !== EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer
    )
      continue;
    const hash = String(tx.hash).toLowerCase();
    if (visible.has(hash) || !belongsToEvmHistoryAccount(tx, account)) continue;
    hasMore = true;
    if (isTransactionInBlock(tx)) displaced.add(hash);
  }
  return { hasMore, displaced: displaced.size ? [...displaced] : undefined };
};
