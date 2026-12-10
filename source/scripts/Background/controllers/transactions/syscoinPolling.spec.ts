const fetchBackendAccountCachedMock = jest.fn();

jest.mock('../utils/fetchBackendAccountWrapper', () => ({
  fetchBackendAccountCached: (...args: any[]) =>
    fetchBackendAccountCachedMock(...args),
}));

let vaultState: any;

jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    dispatch: jest.fn(),
    getState: () => ({ vault: vaultState }),
  },
}));

import { getSyscoinNativeTransferAmount } from 'utils/syscoinTransactionUtils';

import SysTransactionController, {
  getBlockbookHistoryHasMore,
} from './syscoin';

const CHAIN_ID = 57;
const URL = 'https://blockbook.test/';

const buildVaultState = (localTxs: any[]) => ({
  activeAccount: { type: 'HDAccount', id: 0 },
  activeNetwork: { chainId: CHAIN_ID },
  accountTransactions: {
    HDAccount: {
      0: {
        syscoin: {
          [CHAIN_ID]: localTxs,
        },
      },
    },
  },
});

const txsResponse = (overrides: any = {}) => ({
  balance: '100000000',
  unconfirmedBalance: '0',
  txs: 1,
  unconfirmedTxs: 0,
  transactions: [
    {
      txid: 'tx1',
      confirmations: 10,
      blockTime: 1700000000,
      value: '100000000',
    },
  ],
  ...overrides,
});
const fullNativeTransaction = (changes: any = {}) => ({
  txid: 'ab'.repeat(32),
  confirmations: 1,
  fees: '226',
  valueIn: '6547561',
  value: '6547335',
  vin: [{ value: '6547561', isOwn: true }],
  vout: [{ value: '6547335', isOwn: true }],
  ...changes,
});

describe('SysTransactionController rapid polling', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    vaultState = buildVaultState([]);
  });

  it('regular polling always performs the txsummary history fetch', async () => {
    // Use a unique xpub per test: the activity snapshot map is module-level
    const xpub = 'zpub-regular-poll';
    fetchBackendAccountCachedMock.mockResolvedValueOnce(txsResponse());

    const controller = SysTransactionController();
    const result = await controller.pollingSysTransactions(xpub, URL, false);

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
      URL,
      xpub,
      'details=txsummary&pageSize=30',
      true
    );
    expect(result.map((tx: any) => tx.txid)).toEqual(['tx1']);
  });

  it('retains the exact last-page observation through an unchanged rapid probe', async () => {
    const xpub = 'zpub-full-final-page';
    const response = txsResponse({
      page: 1,
      totalPages: 1,
      txs: 30,
      transactions: Array.from({ length: 30 }, (_, index) => ({
        txid: String(index),
        confirmations: 1,
        blockTime: 1700000000,
      })),
    });
    fetchBackendAccountCachedMock.mockResolvedValueOnce(response);
    const controller = SysTransactionController();
    const rows = await controller.pollingSysTransactions(xpub, URL, false);
    vaultState = buildVaultState(rows);
    fetchBackendAccountCachedMock.mockResolvedValueOnce(response);
    const unchanged = await controller.pollingSysTransactions(xpub, URL, true);
    expect(unchanged).toHaveLength(30);
    expect(getBlockbookHistoryHasMore(unchanged)).toBe(false);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(2);
  });

  it('marks accepted responses once, through normalization and partial history merging', async () => {
    const controller = SysTransactionController();
    const xpub = 'zpub-history-observation';
    const url = `${URL}history-observation/`;
    const injected = 'abcdef1234567890abcdef1234567890:1';
    const response = txsResponse({
      transactions: [
        fullNativeTransaction({ walletHistoryObservation: injected }),
      ],
    });
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(response);

    const [first] = await controller.getInitialUserTransactionsByXpub(
      xpub,
      url
    );
    const [paged] = await controller.fetchTransactionsPageFromBlockbook(
      xpub,
      url,
      2
    );
    expect(first).not.toBe(paged);
    expect(first.walletHistoryObservation).toEqual(expect.any(String));
    expect(first.walletHistoryObservation).not.toBe(injected);
    expect(paged.walletHistoryObservation).toBe(first.walletHistoryObservation);
    expect(response.transactions[0].walletHistoryObservation).toBe(injected);

    const retained = { ...first, txid: 'previously-observed' };
    vaultState = buildVaultState([retained]);
    fetchBackendAccountCachedMock.mockResolvedValueOnce(
      structuredClone(response)
    );
    const refreshed = await controller.pollingSysTransactions(xpub, url);
    expect(
      refreshed.find((row) => row.txid === first.txid)?.walletHistoryObservation
    ).not.toBe(first.walletHistoryObservation);
    expect(refreshed.find((row) => row.txid === retained.txid)).toBe(retained);
    fetchBackendAccountCachedMock.mockResolvedValueOnce(response);
    vaultState = buildVaultState(refreshed);
    expect(await controller.pollingSysTransactions(xpub, url, true)).toEqual(
      refreshed
    );
  });

  it('orders the actual raw dispatch between admitted account observations even when its reply is held', async () => {
    const controller = SysTransactionController();
    const txid = 'ab'.repeat(32);
    const utils = jest.requireMock('syscoinjs-lib').utils;
    let complete!: (value: unknown) => void;
    utils.fetchBackendRawTx = jest.fn(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    try {
      fetchBackendAccountCachedMock
        .mockResolvedValueOnce(txsResponse())
        .mockResolvedValueOnce(txsResponse());
      const [first] = await controller.getInitialUserTransactionsByXpub(
        'test-xpub',
        URL
      );
      const read = { fetch: jest.fn(), signal: new AbortController().signal };
      const raw = controller.fetchTransactionDetailsFromBlockbook(
        txid,
        URL,
        read
      );
      expect(utils.fetchBackendRawTx).toHaveBeenCalledWith(URL, txid, read);
      const [next] = await controller.getInitialUserTransactionsByXpub(
        'test-xpub',
        URL
      );
      complete({ txid, walletDetailObservation: `${'b'.repeat(32)}:99` });
      const body = (await raw) as { walletDetailObservation?: string };
      const [epoch, before] = first.walletHistoryObservation!.split(':');
      expect(body.walletDetailObservation).toBe(
        `${epoch}:${Number(before) + 1}`
      );
      expect(next.walletHistoryObservation).toBe(
        `${epoch}:${Number(before) + 2}`
      );
    } finally {
      delete utils.fetchBackendRawTx;
    }
  });

  it.each(['timeout', 'rate-limit', 'null', 'AbortError'])(
    'restores the native MAX amount after A → B (%s) → A without poisoning backend capability',
    async (failure) => {
      const networkUrl = `${URL}transient-${failure}/`;
      const full = fullNativeTransaction();
      const summary = {
        ...full,
        vin: [],
        vout: [],
        addressValueIn: '6547561',
        addressValueOut: '6547335',
      };
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      let failAccountB = true;
      fetchBackendAccountCachedMock.mockImplementation(
        async (_url: string, account: string, options: string) => {
          if (
            account === 'zpub-account-b' &&
            options.includes('details=txsummary') &&
            failAccountB
          ) {
            failAccountB = false;
            if (failure === 'null') return null;
            throw Object.assign(
              new Error(failure),
              failure === 'rate-limit'
                ? { status: 429 }
                : failure === 'AbortError'
                ? { name: 'AbortError' }
                : {}
            );
          }
          return txsResponse({
            transactions: [
              options.includes('details=txsummary') ? summary : full,
            ],
          });
        }
      );
      try {
        const controller = SysTransactionController();
        const first = await controller.pollingSysTransactions(
          'zpub-account-a',
          networkUrl
        );
        expect(getSyscoinNativeTransferAmount(first[0], full)?.amount).toBe(
          '6547335'
        );
        vaultState = {
          ...buildVaultState([]),
          activeAccount: { type: 'HDAccount', id: 1 },
          accountTransactions: {
            HDAccount: { 1: { syscoin: { [CHAIN_ID]: [] } } },
          },
        };
        const second = controller.pollingSysTransactions(
          'zpub-account-b',
          networkUrl
        );
        if (failure === 'AbortError') {
          await expect(second).rejects.toMatchObject({ name: 'AbortError' });
        } else {
          await second;
        }
        vaultState = buildVaultState(first);
        const restored = await controller.pollingSysTransactions(
          'zpub-account-a',
          networkUrl
        );

        expect(
          fetchBackendAccountCachedMock.mock.calls.map(
            ([, account, options]) => [account, options]
          )
        ).toEqual([
          ['zpub-account-a', 'details=txsummary&pageSize=30'],
          ['zpub-account-b', 'details=txsummary&pageSize=30'],
          ...(failure === 'AbortError'
            ? []
            : [['zpub-account-b', 'details=txs&pageSize=30']]),
          ['zpub-account-a', 'details=txsummary&pageSize=30'],
        ]);
        expect(getSyscoinNativeTransferAmount(restored[0], full)).toEqual({
          amount: '6547335',
          kind: 'self',
          outputTotal: false,
        });
      } finally {
        warn.mockRestore();
        fetchBackendAccountCachedMock.mockReset();
      }
    }
  );

  it('normalizes explicit account ownership in legitimate txs fallback without using global value aliases', async () => {
    const full = fullNativeTransaction({
      value: '6547335',
      vout: [{ value: '1000000' }, { value: '5547335', isOwn: true }],
    });
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce({ txs: 1 })
      .mockResolvedValueOnce(txsResponse({ transactions: [full] }));

    const [row] =
      await SysTransactionController().getInitialUserTransactionsByXpub(
        'zpub-light-external',
        `${URL}owned-light/`
      );

    expect(row.addressValueIn).toBe('6547561');
    expect(row.addressValueOut).toBe('5547335');
    expect(row.value).toBe('6547335');
    expect(getSyscoinNativeTransferAmount(row)).toEqual({
      amount: '1000000',
      direction: 'sent',
      kind: 'external',
    });
  });

  it.each([
    {
      name: 'receipt',
      transaction: {
        vin: [{ value: '6547561' }],
        vout: [{ value: '1000000', isOwn: true }, { value: '5547335' }],
      },
      accountIn: '0',
      accountOut: '1000000',
      expected: { amount: '1000000', direction: 'received', kind: 'received' },
    },
    {
      name: 'exact large atomic strings',
      transaction: {
        vin: [{ value: '9007199254740993', isOwn: true }],
        vout: [{ value: '9007199254740767', isOwn: true }],
      },
      accountIn: '9007199254740993',
      accountOut: '9007199254740767',
      expected: {
        amount: '9007199254740767',
        kind: 'self',
        outputTotal: false,
      },
    },
    {
      name: 'collaborative inputs remain ambiguous',
      transaction: {
        vin: [{ value: '1000000', isOwn: true }, { value: '5547561' }],
        vout: [{ value: '1000000', isOwn: true }, { value: '5547335' }],
      },
      accountIn: '1000000',
      accountOut: '1000000',
      expected: null,
    },
  ])(
    'preserves truthful native amounts for paged fallback: $name',
    async ({ name, transaction, accountIn, accountOut, expected }) => {
      const full = fullNativeTransaction(transaction);
      const networkUrl = `${URL}paged-light-${name}/`;
      fetchBackendAccountCachedMock
        .mockResolvedValueOnce({ txs: 1 })
        .mockResolvedValueOnce(txsResponse({ transactions: [full] }));

      const [row] =
        await SysTransactionController().fetchTransactionsPageFromBlockbook(
          'zpub-paged-light',
          networkUrl,
          2,
          20
        );

      expect(fetchBackendAccountCachedMock).toHaveBeenLastCalledWith(
        networkUrl,
        'zpub-paged-light',
        'details=txs&page=2&pageSize=20',
        true
      );
      expect(row.addressValueIn).toBe(accountIn);
      expect(row.addressValueOut).toBe(accountOut);
      expect(getSyscoinNativeTransferAmount(row)).toEqual(expected);
    }
  );

  it.each([
    { vin: [{ value: '6547561' }], vout: [{ value: '6547335' }] },
    { vin: [{ value: 'bad', isOwn: true }] },
    { vout: [{ value: '-1', isOwn: true }] },
    { fees: '225' },
    { vin: [{ value: Number.MAX_SAFE_INTEGER + 1, isOwn: true }] },
    { vin: [] },
    { addressValueIn: 'existing-authoritative-value' },
    { vin: [{ value: '6547561', isOwn: 'true' }] },
  ])(
    'leaves incomplete, malformed, or unattributed fallback rows unresolved: %p',
    async (changes) => {
      const full = fullNativeTransaction(changes);
      fetchBackendAccountCachedMock
        .mockResolvedValueOnce({ txs: 1 })
        .mockResolvedValueOnce(txsResponse({ transactions: [full] }));

      const [row] =
        await SysTransactionController().getInitialUserTransactionsByXpub(
          'zpub-light-ambiguous',
          `${URL}ambiguous-light-${JSON.stringify(changes)}/`
        );

      expect(row).toEqual({
        ...full,
        walletHistoryObservation: expect.any(String),
      });
      expect(getSyscoinNativeTransferAmount(row)).toBeNull();
    }
  );

  it('remembers the full-history fallback after a successful basic-only response with history', async () => {
    const fallbackUrl = `${URL}txsummary-unsupported/`;
    const xpub = 'zpub-txsummary-fallback';
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce({ txs: 1 })
      .mockResolvedValueOnce(txsResponse());

    const controller = SysTransactionController();
    const result = await controller.pollingSysTransactions(
      xpub,
      fallbackUrl,
      false
    );

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(2);
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      1,
      fallbackUrl,
      xpub,
      'details=txsummary&pageSize=30',
      true
    );
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      2,
      fallbackUrl,
      xpub,
      'details=txs&pageSize=30',
      true
    );
    expect(result.map((tx: any) => tx.txid)).toEqual(['tx1']);

    fetchBackendAccountCachedMock.mockClear();
    fetchBackendAccountCachedMock.mockResolvedValueOnce(txsResponse());

    const secondXpub = 'zpub-txsummary-fallback-cached';
    const secondResult = await controller.pollingSysTransactions(
      secondXpub,
      fallbackUrl,
      false
    );

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
      fallbackUrl,
      secondXpub,
      'details=txs&pageSize=30',
      true
    );
    expect(secondResult.map((tx: any) => tx.txid)).toEqual(['tx1']);
  });

  it('falls back when txsummary returns account data without transactions', async () => {
    const fallbackUrl = `${URL}txsummary-basic-only/`;
    const xpub = 'zpub-txsummary-basic-only';
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce({
        balance: '100000000',
        unconfirmedBalance: '0',
        txs: 1,
        unconfirmedTxs: 0,
      })
      .mockResolvedValueOnce(txsResponse());

    const controller = SysTransactionController();
    const result = await controller.pollingSysTransactions(
      xpub,
      fallbackUrl,
      false
    );

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(2);
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      1,
      fallbackUrl,
      xpub,
      'details=txsummary&pageSize=30',
      true
    );
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      2,
      fallbackUrl,
      xpub,
      'details=txs&pageSize=30',
      true
    );
    expect(result.map((tx: any) => tx.txid)).toEqual(['tx1']);
  });

  it('falls back when txsummary omits unconfirmed-only transactions', async () => {
    const fallbackUrl = `${URL}txsummary-unconfirmed-basic-only/`;
    const xpub = 'zpub-txsummary-unconfirmed-basic-only';
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce({
        balance: '0',
        unconfirmedBalance: '100000000',
        txs: 0,
        unconfirmedTxs: 1,
      })
      .mockResolvedValueOnce(txsResponse());

    const controller = SysTransactionController();
    const result = await controller.pollingSysTransactions(
      xpub,
      fallbackUrl,
      false
    );

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(2);
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      1,
      fallbackUrl,
      xpub,
      'details=txsummary&pageSize=30',
      true
    );
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      2,
      fallbackUrl,
      xpub,
      'details=txs&pageSize=30',
      true
    );
    expect(result.map((tx: any) => tx.txid)).toEqual(['tx1']);
  });

  it('propagates failures once history uses cached txs fallback', async () => {
    const fallbackUrl = `${URL}txsummary-unsupported-reject/`;
    const xpub = 'zpub-txsummary-fallback-reject';
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce({ txs: 1 })
      .mockResolvedValueOnce(txsResponse());

    const controller = SysTransactionController();
    await controller.pollingSysTransactions(xpub, fallbackUrl, false);

    const txsError = new Error('txs unavailable');
    fetchBackendAccountCachedMock.mockClear();
    fetchBackendAccountCachedMock.mockRejectedValueOnce(txsError);

    await expect(
      controller.pollingSysTransactions(
        'zpub-txsummary-fallback-reject-second',
        fallbackUrl,
        false
      )
    ).rejects.toThrow('txs unavailable');
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
      fallbackUrl,
      'zpub-txsummary-fallback-reject-second',
      'details=txs&pageSize=30',
      true
    );
  });

  it.each(['zpub-rapid-unchanged', 'sys1q-address'])(
    'shares the signed balance delta and skips unchanged history for %s',
    async (identifier) => {
      const controller = SysTransactionController();
      const summary = {
        balance: '100000000',
        unconfirmedBalance: '-226',
        txs: 1,
        unconfirmedTxs: 1,
      };
      const pending = { txid: 'pending', confirmations: 0 };
      fetchBackendAccountCachedMock.mockResolvedValueOnce(
        txsResponse({ ...summary, transactions: [pending] })
      );
      const history = await controller.pollingSysTransactions(identifier, URL);
      vaultState = buildVaultState(history);

      fetchBackendAccountCachedMock.mockClear();
      // Real Blockbook omits the pending balance delta from basic responses.
      fetchBackendAccountCachedMock.mockImplementationOnce(
        async (_url, _account, options) =>
          options === 'details=tokenBalances&tokens=used'
            ? summary
            : { balance: summary.balance, txs: 1, unconfirmedTxs: 1 }
      );
      expect(
        await controller.pollingSysTransactions(identifier, URL, true)
      ).toEqual(history);
      expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
      expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
        URL,
        identifier,
        'details=tokenBalances&tokens=used',
        true,
        undefined
      );
    }
  );

  it('rapid polling compares addrTxCount when txsummary deduplicates xpub transactions', async () => {
    const xpub = 'zpub-rapid-xpub-deduped-count';
    const controller = SysTransactionController();

    fetchBackendAccountCachedMock.mockResolvedValueOnce(
      txsResponse({
        txs: 9,
        addrTxCount: 10,
        transactions: [
          {
            txid: 'tx1',
            confirmations: 10,
            blockTime: 1700000000,
            value: '100000000',
          },
        ],
      })
    );
    await controller.pollingSysTransactions(xpub, URL, false);

    const localTxs = [{ txid: 'tx1', confirmations: 10 }];
    vaultState = buildVaultState(localTxs);

    fetchBackendAccountCachedMock.mockClear();
    fetchBackendAccountCachedMock.mockResolvedValueOnce({
      balance: '100000000',
      unconfirmedBalance: '0',
      txs: 10,
      addrTxCount: 10,
      unconfirmedTxs: 0,
    });

    const result = await controller.pollingSysTransactions(xpub, URL, true);

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
      URL,
      xpub,
      'details=tokenBalances&tokens=used',
      true,
      undefined
    );
    expect(result).toEqual(localTxs);
  });

  it('rapid polling performs the history fetch when the summary changed', async () => {
    const xpub = 'zpub-rapid-changed';
    const controller = SysTransactionController();

    fetchBackendAccountCachedMock.mockResolvedValueOnce(txsResponse());
    await controller.pollingSysTransactions(xpub, URL, false);

    fetchBackendAccountCachedMock.mockClear();
    // A new unconfirmed transaction changed the pending balance.
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce({
        balance: '100000000',
        unconfirmedBalance: '-50000000',
        txs: 1,
        unconfirmedTxs: 1,
      })
      .mockResolvedValueOnce(
        txsResponse({
          txs: 1,
          unconfirmedTxs: 1,
          unconfirmedBalance: '-50000000',
          transactions: [
            { txid: 'tx2', confirmations: 0, blockTime: 1700000100 },
            {
              txid: 'tx1',
              confirmations: 10,
              blockTime: 1700000000,
            },
          ],
        })
      );

    const result = await controller.pollingSysTransactions(xpub, URL, true);

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(2);
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      1,
      URL,
      xpub,
      'details=tokenBalances&tokens=used',
      true,
      undefined
    );
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      2,
      URL,
      xpub,
      'details=txsummary&pageSize=30',
      true
    );
    expect(result.some((tx: any) => tx.txid === 'tx2')).toBe(true);
  });

  it('refreshes the transaction placement on confirmation and on return to the mempool', async () => {
    const controller = SysTransactionController();
    const identifier = 'zpub-rapid-placement';
    const txid = 'ab'.repeat(32);
    const pending = { txid, confirmations: 0 };
    const mined = {
      txid,
      confirmations: 1,
      blockHeight: 120,
      blockHash: 'cd'.repeat(32),
    };
    const mempool = {
      txs: 0,
      unconfirmedTxs: 1,
      balance: '1000',
      unconfirmedBalance: '-226',
    };
    const confirmed = {
      txs: 1,
      unconfirmedTxs: 0,
      balance: '774',
      unconfirmedBalance: '0',
    };
    fetchBackendAccountCachedMock.mockResolvedValueOnce({
      ...mempool,
      transactions: [pending],
    });
    vaultState = buildVaultState(
      await controller.pollingSysTransactions(identifier, URL)
    );
    for (const [summary, row] of [
      [confirmed, mined],
      [mempool, pending],
    ] as const) {
      fetchBackendAccountCachedMock.mockClear();
      fetchBackendAccountCachedMock
        .mockResolvedValueOnce(summary)
        .mockResolvedValueOnce({ ...summary, transactions: [row] });
      const rows = await controller.pollingSysTransactions(
        identifier,
        URL,
        true
      );
      expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(2);
      expect(rows).toHaveLength(1);
      expect(rows[0].confirmations).toBe(row.confirmations);
      expect(rows[0].blockHash).toBe(
        row.confirmations ? mined.blockHash : undefined
      );
      vaultState = buildVaultState(rows);
    }
  });

  it('observes a new block placement on the next full refresh when account totals stay equal', async () => {
    const controller = SysTransactionController();
    const identifier = 'zpub-rapid-same-totals-reorg';
    const summary = {
      balance: '100000000',
      unconfirmedBalance: '0',
      txs: 1,
      unconfirmedTxs: 0,
    };
    const prior = {
      txid: 'ab'.repeat(32),
      confirmations: 3,
      blockHash: '11'.repeat(32),
      blockHeight: 120,
    };
    const reorged = {
      ...prior,
      confirmations: 1,
      blockHash: '22'.repeat(32),
      blockHeight: 122,
    };
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce({ ...summary, transactions: [prior] })
      .mockResolvedValueOnce(summary)
      .mockResolvedValueOnce({ ...summary, transactions: [reorged] });
    vaultState = buildVaultState(
      await controller.pollingSysTransactions(identifier, URL)
    );
    const rapid = await controller.pollingSysTransactions(
      identifier,
      URL,
      true
    );
    expect(rapid[0].blockHash).toBe(prior.blockHash);
    const full = await controller.pollingSysTransactions(identifier, URL);
    expect(full).toHaveLength(1);
    expect(full[0]).toMatchObject(reorged);
    expect(
      fetchBackendAccountCachedMock.mock.calls.map((call) => call[2])
    ).toEqual([
      'details=txsummary&pageSize=30',
      'details=tokenBalances&tokens=used',
      'details=txsummary&pageSize=30',
    ]);
  });

  it('rapid polling without a prior snapshot goes straight to the history fetch', async () => {
    const xpub = 'zpub-rapid-no-snapshot';
    fetchBackendAccountCachedMock.mockResolvedValueOnce(txsResponse());

    const controller = SysTransactionController();
    await controller.pollingSysTransactions(xpub, URL, true);

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
      URL,
      xpub,
      'details=txsummary&pageSize=30',
      true
    );
  });

  it('retires the previous snapshot when full history contains rows but lacks account totals', async () => {
    const controller = SysTransactionController();
    const identifier = 'zpub-rapid-incomplete-history';
    const { transactions } = txsResponse();
    fetchBackendAccountCachedMock.mockResolvedValueOnce(txsResponse());
    await controller.pollingSysTransactions(identifier, URL);
    fetchBackendAccountCachedMock.mockResolvedValueOnce({ transactions });
    vaultState = buildVaultState(
      await controller.pollingSysTransactions(identifier, URL)
    );

    fetchBackendAccountCachedMock.mockClear();
    fetchBackendAccountCachedMock.mockResolvedValueOnce(txsResponse());
    expect(
      await controller.pollingSysTransactions(identifier, URL, true)
    ).toHaveLength(1);
    expect(
      fetchBackendAccountCachedMock.mock.calls.map((call) => call[2])
    ).toEqual(['details=txsummary&pageSize=30']);
  });

  it.each([
    {},
    { balance: '-1', unconfirmedBalance: '0', txs: 1, unconfirmedTxs: 0 },
    {
      balance: 100000000,
      unconfirmedBalance: Number.MAX_SAFE_INTEGER + 1,
      txs: 1,
      unconfirmedTxs: 0,
    },
    { balance: '100000000', unconfirmedBalance: '0', txs: 1 },
    {
      balance: '100000000',
      unconfirmedBalance: '0',
      txs: 1,
      addrTxCount: 'bad',
      unconfirmedTxs: 0,
    },
    { ...txsResponse(), addrTxCount: null },
    { ...txsResponse(), addrTxCount: 1, txs: 'bad' },
    { ...txsResponse(), error: 'unavailable' },
  ])(
    'refreshes existing history when the balance summary is incomplete or invalid (%#)',
    async (probe) => {
      const controller = SysTransactionController();
      const identifier = 'zpub-rapid-invalid-probe';
      fetchBackendAccountCachedMock.mockResolvedValueOnce(txsResponse());
      vaultState = buildVaultState(
        await controller.pollingSysTransactions(identifier, URL)
      );

      fetchBackendAccountCachedMock.mockClear();
      fetchBackendAccountCachedMock
        .mockResolvedValueOnce(probe)
        .mockResolvedValueOnce(txsResponse());
      expect(
        await controller.pollingSysTransactions(identifier, URL, true)
      ).toHaveLength(1);
      expect(
        fetchBackendAccountCachedMock.mock.calls.map((call) => call[2])
      ).toEqual([
        'details=tokenBalances&tokens=used',
        'details=txsummary&pageSize=30',
      ]);
    }
  );

  it('coalesces a valid unchanged zero balance and transaction counts', async () => {
    const controller = SysTransactionController();
    const identifier = 'sys1q-zero-activity';
    const summary = {
      balance: '0',
      unconfirmedBalance: '0',
      txs: 0,
      unconfirmedTxs: 0,
    };
    fetchBackendAccountCachedMock.mockResolvedValue(summary);
    await controller.pollingSysTransactions(identifier, URL);
    fetchBackendAccountCachedMock.mockClear();
    expect(
      await controller.pollingSysTransactions(identifier, URL, true)
    ).toEqual([]);
    expect(
      fetchBackendAccountCachedMock.mock.calls.map((call) => call[2])
    ).toEqual(['details=tokenBalances&tokens=used']);
  });

  it('rapid polling falls back to the history fetch when the balance summary fails', async () => {
    const xpub = 'zpub-rapid-probe-fail';
    const controller = SysTransactionController();

    fetchBackendAccountCachedMock.mockResolvedValueOnce(txsResponse());
    await controller.pollingSysTransactions(xpub, URL, false);

    fetchBackendAccountCachedMock.mockClear();
    fetchBackendAccountCachedMock
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(txsResponse());

    const result = await controller.pollingSysTransactions(xpub, URL, true);

    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(2);
    expect(result.map((tx: any) => tx.txid)).toEqual(['tx1']);
  });
});

describe('SysTransactionController validated history responses', () => {
  let fixtureId = 0;
  let controller: ReturnType<typeof SysTransactionController>;
  let networkUrl: string;
  beforeEach(() => {
    fetchBackendAccountCachedMock.mockReset();
    vaultState = buildVaultState([]);
    controller = SysTransactionController();
    networkUrl = `${URL}validated-${++fixtureId}/`;
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    { txs: 0, unconfirmedTxs: 0, transactions: [] },
    { txs: 0, unconfirmedTxs: 0 },
    { txs: '0', unconfirmedTxs: '0' },
  ])(
    'accepts authoritative zero history, including Blockbook omitted arrays: %p',
    async (response) => {
      fetchBackendAccountCachedMock.mockResolvedValue(response);
      expect(
        await controller.pollingSysTransactions('zpub-empty', networkUrl)
      ).toEqual([]);
      expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    null,
    {},
    { txs: 0 },
    { error: 'offline', txs: 0, unconfirmedTxs: 0 },
    { error: 'offline', txs: 1, unconfirmedTxs: 0 },
    { txs: 1, unconfirmedTxs: 0, transactions: [] },
    { txs: 0, unconfirmedTxs: 1, transactions: [] },
    { txs: 0, unconfirmedTxs: 0, transactions: null },
    { txs: 0, unconfirmedTxs: 0, transactions: {} },
    { txs: 0, unconfirmedTxs: 0, transactions: [null] },
    { txs: -1, unconfirmedTxs: 0, transactions: [] },
    { txs: 'invalid', unconfirmedTxs: 0, transactions: [] },
    { txs: 0, unconfirmedTxs: 0, txids: ['missing-history'] },
  ])(
    'rejects invalid history without poisoning later txsummary capability: %p',
    async (response) => {
      fetchBackendAccountCachedMock.mockResolvedValue(response);
      await expect(
        controller.getInitialUserTransactionsByXpub('zpub-invalid', networkUrl)
      ).rejects.toThrow(/Blockbook history response/);
      expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(2);
      fetchBackendAccountCachedMock.mockClear();
      fetchBackendAccountCachedMock.mockResolvedValue(txsResponse());
      const healthy = await controller.getInitialUserTransactionsByXpub(
        'zpub-recovered',
        networkUrl
      );
      expect(healthy.map((tx) => tx.txid)).toEqual(['tx1']);
      expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
        networkUrl,
        'zpub-recovered',
        'details=txsummary&pageSize=30',
        true
      );
    }
  );

  it('keeps the last validated activity snapshot after a malformed response', async () => {
    const xpub = 'zpub-snapshot';
    fetchBackendAccountCachedMock.mockResolvedValue(txsResponse());
    await controller.getInitialUserTransactionsByXpub(xpub, networkUrl);
    fetchBackendAccountCachedMock.mockResolvedValue({ error: 'offline' });
    await expect(
      controller.getInitialUserTransactionsByXpub(xpub, networkUrl)
    ).rejects.toThrow(/Blockbook history response/);
    const local = [{ txid: 'tx1', confirmations: 10 }];
    vaultState = buildVaultState(local);
    fetchBackendAccountCachedMock.mockClear();
    fetchBackendAccountCachedMock.mockResolvedValue({
      balance: '100000000',
      unconfirmedBalance: '0',
      txs: 1,
      unconfirmedTxs: 0,
    });
    expect(
      await controller.pollingSysTransactions(xpub, networkUrl, true)
    ).toEqual(local);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
      networkUrl,
      xpub,
      'details=tokenBalances&tokens=used',
      true,
      undefined
    );
  });

  it('propagates failed history reads and retries txsummary successfully afterward', async () => {
    fetchBackendAccountCachedMock.mockRejectedValue(new Error('offline'));
    await expect(
      controller.getInitialUserTransactionsByXpub('zpub-offline', networkUrl)
    ).rejects.toThrow('offline');
    fetchBackendAccountCachedMock.mockClear();
    fetchBackendAccountCachedMock.mockResolvedValue(txsResponse());
    expect(
      (
        await controller.getInitialUserTransactionsByXpub(
          'zpub-offline',
          networkUrl
        )
      ).map((tx) => tx.txid)
    ).toEqual(['tx1']);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
      networkUrl,
      'zpub-offline',
      'details=txsummary&pageSize=30',
      true
    );
  });

  it('recovers an inconsistent empty txsummary through txs without caching incompatibility', async () => {
    fetchBackendAccountCachedMock
      .mockResolvedValueOnce({ txs: 1, unconfirmedTxs: 0, transactions: [] })
      .mockResolvedValueOnce(txsResponse());
    expect(
      (
        await controller.getInitialUserTransactionsByXpub(
          'zpub-fallback',
          networkUrl
        )
      ).map((tx) => tx.txid)
    ).toEqual(['tx1']);
    expect(fetchBackendAccountCachedMock).toHaveBeenNthCalledWith(
      2,
      networkUrl,
      'zpub-fallback',
      'details=txs&pageSize=30',
      true
    );
    fetchBackendAccountCachedMock.mockClear();
    fetchBackendAccountCachedMock.mockResolvedValue(txsResponse());
    await controller.getInitialUserTransactionsByXpub('zpub-next', networkUrl);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledWith(
      networkUrl,
      'zpub-next',
      'details=txsummary&pageSize=30',
      true
    );
  });

  it('retains empty later-page behavior without treating it as empty first-page history', async () => {
    fetchBackendAccountCachedMock.mockResolvedValue({
      txs: 30,
      unconfirmedTxs: 0,
      transactions: [],
    });
    expect(
      await controller.fetchTransactionsPageFromBlockbook(
        'zpub-page',
        networkUrl,
        2,
        30
      )
    ).toEqual([]);
    expect(fetchBackendAccountCachedMock).toHaveBeenCalledTimes(1);
  });
});

it('merges verified descendant-only SYS activity and sums the two perspectives on the original payment once', async () => {
  const xpub = 'p2mrw1:test';
  const change = 'verified-change';
  vaultState = {
    ...buildVaultState([]),
    activeNetwork: { url: URL },
    accounts: {
      HDAccount: {
        0: {
          xpub,
          paymentProfile: 'p2mr-hd-v1',
          paymentKeyDerivation: 'slip27-shrincs-v1',
        },
      },
    },
  };
  const original = {
    txid: '12'.repeat(32),
    confirmations: 1,
    blockHeight: 2,
    addressValueIn: '100',
    addressValueOut: '0',
  };
  const spend = {
    ...original,
    txid: '34'.repeat(32),
    blockHeight: 3,
    addressValueIn: '50',
  };
  fetchBackendAccountCachedMock.mockImplementation(async (_url, identifier) =>
    txsResponse({
      address: identifier,
      page: 1,
      totalPages: 1,
      transactions:
        identifier === xpub
          ? [original]
          : [
              { ...original, addressValueIn: '0', addressValueOut: '50' },
              spend,
            ],
    })
  );
  const controller = SysTransactionController(async () => [change, change]);
  const result = await controller.getInitialUserTransactionsByXpub(xpub, URL);
  expect(
    result.map((row) => [row.txid, row.addressValueIn, row.addressValueOut])
  ).toEqual([
    [spend.txid, '50', '0'],
    [original.txid, '100', '50'],
  ]);
  expect(
    fetchBackendAccountCachedMock.mock.calls.filter(
      ([, address]) => address === change
    )
  ).toHaveLength(1);
});
