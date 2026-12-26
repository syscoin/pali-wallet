/** Existing Blockbook account-history semantics shared by wallet hosts.
 * Transport, cancellation, size limits, cache and publication remain host-owned.
 * Account-relative amounts require Blockbook account ownership data, not raw /tx aliases.
 */
export type BlockbookAccountFetch = (
  networkUrl: string,
  identifier: string,
  requestOptions: string,
  parseData: boolean
) => Promise<any>;

export const readHistoryCount = (value: unknown): number | null => {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    !/^\d+$/.test(String(value))
  )
    return null;
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : null;
};

export const isHistoryResponseObject = (data: any) =>
  data !== null &&
  typeof data === 'object' &&
  !Array.isArray(data) &&
  data.error === undefined;

export const isUnsupportedTxSummaryResponse = (
  accountData: any,
  requestOptions: string
) =>
  requestOptions.includes('details=txsummary') &&
  isHistoryResponseObject(accountData) &&
  ['txs', 'unconfirmedTxs'].every(
    (key) =>
      accountData[key] === undefined ||
      readHistoryCount(accountData[key]) !== null
  ) &&
  accountData.transactions === undefined &&
  ((readHistoryCount(accountData.txs) ?? 0) > 0 ||
    (readHistoryCount(accountData.unconfirmedTxs) ?? 0) > 0);

// Blockbook omits empty transaction arrays. Only explicit zero counts can
// distinguish that normal response from a malformed or basic-only payload.
export const validateAccountHistory = (data: any, allowEmptyPage: boolean) => {
  if (
    !isHistoryResponseObject(data) ||
    ['txs', 'unconfirmedTxs'].some(
      (key) => data[key] !== undefined && readHistoryCount(data[key]) === null
    )
  )
    throw new Error('Invalid Blockbook history response');

  const zeroCounts =
    readHistoryCount(data.txs) === 0 &&
    readHistoryCount(data.unconfirmedTxs) === 0;
  const transactions = data.transactions;
  if (Array.isArray(transactions)) {
    if (
      transactions.some(
        (tx: any) => !tx || typeof tx.txid !== 'string' || tx.txid.length === 0
      ) ||
      (!transactions.length && !allowEmptyPage && !zeroCounts)
    )
      throw new Error('Incomplete Blockbook history response');
    return normalizeAccountHistory(data);
  }
  if (
    transactions === undefined &&
    (zeroCounts ||
      (allowEmptyPage &&
        readHistoryCount(data.txs) !== null &&
        readHistoryCount(data.unconfirmedTxs) !== null)) &&
    (!Array.isArray(data.txids) || data.txids.length === 0)
  )
    return { ...data, transactions: [] };
  throw new Error('Incomplete Blockbook history response');
};

// Only account-history ownership flags can establish these totals. A raw /tx
// response or transaction-wide value/valueIn aliases cannot supply them.
// Responses without explicit ownership stay unresolved.
export const normalizeAccountHistory = (accountData: any) => {
  if (!Array.isArray(accountData?.transactions)) return accountData;
  return {
    ...accountData,
    transactions: accountData.transactions.map((tx: any) => {
      if (
        tx?.addressValueIn !== undefined ||
        tx?.addressValueOut !== undefined ||
        !Array.isArray(tx?.vin) ||
        !tx.vin.length ||
        !Array.isArray(tx?.vout) ||
        !tx.vout.length ||
        [...tx.vin, ...tx.vout].some(
          (entry) =>
            entry?.isOwn !== undefined && typeof entry.isOwn !== 'boolean'
        ) ||
        ![...tx.vin, ...tx.vout].some((entry) => entry?.isOwn === true)
      )
        return tx;
      const atomic = (value: unknown) => {
        if (
          (typeof value !== 'string' && typeof value !== 'number') ||
          (typeof value === 'number' && !Number.isSafeInteger(value)) ||
          !/^\d+$/.test(String(value))
        )
          throw new Error('Invalid account-history amount');
        return BigInt(String(value));
      };
      try {
        const sum = (entries: any[], ownedOnly = false) =>
          entries.reduce(
            (total, entry) =>
              total +
              (ownedOnly && entry?.isOwn !== true
                ? BigInt(0)
                : atomic(entry?.value)),
            BigInt(0)
          );
        // Coinbase creates outputs instead of spending funded prevouts.
        if (tx.vin.some((entry: any) => entry?.coinbase !== undefined)) {
          const input = tx.vin[0];
          const outputTotal = sum(tx.vout);
          if (
            tx.vin.length !== 1 ||
            typeof input.coinbase !== 'string' ||
            !/^(?:[0-9a-f]{2})+$/i.test(input.coinbase) ||
            input.txid !== undefined ||
            input.vout !== undefined ||
            input.isOwn === true ||
            input.isAddress === true ||
            (input.value !== undefined && atomic(input.value) !== BigInt(0)) ||
            atomic(tx.fees) !== BigInt(0) ||
            (tx.valueIn !== undefined && atomic(tx.valueIn) !== BigInt(0)) ||
            (tx.value !== undefined && atomic(tx.value) !== outputTotal)
          )
            return tx;
          return {
            ...tx,
            addressValueIn: '0',
            addressValueOut: sum(tx.vout, true).toString(),
          };
        }
        if (sum(tx.vin) !== sum(tx.vout) + atomic(tx.fees)) return tx;
        return {
          ...tx,
          addressValueIn: sum(tx.vin, true).toString(),
          addressValueOut: sum(tx.vout, true).toString(),
        };
      } catch {
        return tx;
      }
    }),
  };
};

export type BlockbookHistoryRequest = Readonly<{
  assertCurrent(): void;
  fetch: BlockbookAccountFetch;
}>;

/** Keep one instance for the host lifetime to retain its existing backend capability memo. */
export function createBlockbookAccountHistory(
  fetchAccount: BlockbookAccountFetch,
  onFallback?: (error: unknown) => void,
  observeRows?: (source: object, rows: any[]) => any[]
) {
  const txSummaryUnsupportedBackends = new Set<string>();
  const getHistoryRequestOptions = (
    networkUrl: string,
    _xpubOrAddress: string,
    page?: number,
    pageSize = 30
  ) => {
    const details = txSummaryUnsupportedBackends.has(networkUrl)
      ? 'txs'
      : 'txsummary';
    const pageOption = page !== undefined ? `&page=${page}` : '';

    return `details=${details}${pageOption}&pageSize=${pageSize}`;
  };

  const fetchAccountHistory = async (
    networkUrl: string,
    xpubOrAddress: string,
    requestOptions: string,
    allowEmptyPage = false,
    request?: BlockbookHistoryRequest
  ) => {
    const fetch = request?.fetch ?? fetchAccount;
    const check = () => request?.assertCurrent();
    let accountData: any = null;
    check();
    const accept = (data: any) => {
      const history = validateAccountHistory(data, allowEmptyPage);
      return observeRows && history.transactions.length
        ? { ...history, transactions: observeRows(data, history.transactions) }
        : history;
    };

    try {
      accountData = await fetch(
        networkUrl,
        xpubOrAddress,
        requestOptions,
        true
      );
      check();
      if (!isUnsupportedTxSummaryResponse(accountData, requestOptions)) {
        return accept(accountData);
      }
    } catch (error) {
      check();
      if (
        (error instanceof Error && error.name === 'AbortError') ||
        !requestOptions.includes('details=txsummary')
      ) {
        throw error;
      }

      onFallback?.(error);
    }

    // Only a successful basic-only response proves missing txsummary support.
    // Transient, inconsistent and malformed responses do not change capability.
    check();
    if (isUnsupportedTxSummaryResponse(accountData, requestOptions))
      txSummaryUnsupportedBackends.add(networkUrl);
    const fallbackOptions = requestOptions.replace(
      'details=txsummary',
      'details=txs'
    );
    const fallback = await fetch(
      networkUrl,
      xpubOrAddress,
      fallbackOptions,
      true
    );
    check();
    return accept(fallback);
  };

  return { getHistoryRequestOptions, fetchAccountHistory };
}

/** Each disjoint watch window reports ownership from its own perspective. */
export async function readPaymentWindowHistory(
  descriptors: readonly string[],
  page: number,
  pageSize: number,
  read: (descriptor: string, cursor: number) => Promise<any>,
  check: () => void
) {
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1
  )
    throw new Error('Invalid HD history page');
  const limit = page * pageSize;
  const rows = new Map<string, any>();
  const complete: ((selected: any[]) => Promise<void>)[] = [];
  const block = (row: any) =>
    row.confirmations ? Number(row.blockHeight ?? 0) : null;
  let hasLater = false;
  for (const descriptor of new Set(descriptors)) {
    const seen = new Set<string>();
    let cursor = 0;
    let more = true;
    let last: any;
    const next = async () => {
      check();
      cursor++;
      const response = validateAccountHistory(
        await read(descriptor, cursor),
        cursor > 1
      );
      check();
      if (
        response.address !== descriptor ||
        response.transactions.length > pageSize ||
        (response.page !== undefined && Number(response.page) !== cursor)
      )
        throw new Error('Invalid HD history window');
      for (const row of response.transactions) {
        if (!/^[0-9a-f]{64}$/.test(row.txid) || seen.has(row.txid))
          throw new Error('HD history changed during pagination');
        seen.add(row.txid);
        const previous = rows.get(row.txid);
        if (!previous) {
          if (cursor <= page) rows.set(row.txid, { ...row });
          else hasLater = true;
          continue;
        }
        for (const field of ['addressValueIn', 'addressValueOut']) {
          previous[field] =
            /^\d{1,78}$/.test(previous[field]) && /^\d{1,78}$/.test(row[field])
              ? (BigInt(previous[field]) + BigInt(row[field])).toString()
              : undefined;
        }
        for (const field of ['vin', 'vout']) {
          if (!Array.isArray(previous[field]) || !Array.isArray(row[field]))
            continue;
          if (previous[field].length !== row[field].length)
            throw new Error('Inconsistent HD transaction');
          previous[field] = previous[field].map((entry: any, i: number) => ({
            ...entry,
            isOwn: entry.isOwn === true || row[field][i].isOwn === true,
          }));
        }
      }
      last = response.transactions[response.transactions.length - 1];
      const count = readHistoryCount(response.totalPages);
      if (!last && count !== null && cursor < count)
        throw new Error('Incomplete HD history block');
      more =
        !!last &&
        (count === null
          ? response.transactions.length === pageSize
          : cursor < count);
    };
    while (more && cursor < page) await next();
    if (more)
      complete.push(async (selected) => {
        // A later page of the same block may still own part of a displayed transfer.
        while (
          more &&
          selected.some(
            (row) => !seen.has(row.txid) && block(row) === block(last)
          )
        ) {
          // Unknown page counts cannot justify an unlimited scan or a partial amount.
          if (cursor - page >= 32)
            throw new Error('Incomplete HD history block');
          await next();
        }
        if (more) hasLater = true;
      });
  }
  // Stable ties keep each window's backend order as later pages extend the same block.
  const ordered = [...rows.values()].sort(
    (a, b) =>
      Number(!b.confirmations) - Number(!a.confirmations) ||
      Number(b.blockHeight ?? 0) - Number(a.blockHeight ?? 0) ||
      Number(b.blockTime ?? 0) - Number(a.blockTime ?? 0)
  );
  const transactions = ordered.slice(limit - pageSize, limit);
  for (const finish of complete) await finish(transactions);
  check();
  return {
    address: descriptors[0],
    page,
    itemsOnPage: pageSize,
    totalPages: page + Number(hasLater || rows.size > limit),
    txs: ordered.filter((row) => !!row.confirmations).length,
    unconfirmedTxs: ordered.filter((row) => !row.confirmations).length,
    transactions,
  };
}
