import { configureStore } from '@reduxjs/toolkit';

import {
  EVM_TRANSACTION_HISTORY_SOURCE,
  isEvmHistoryIncomplete,
  mergeEvmExplorerTransactions,
} from '../../../../shared/evmHistory';
import MainController from 'scripts/Background/controllers/MainController';
import { CancellablePromises } from 'scripts/Background/controllers/promises/cancellablesPromises';
import vaultReducer, { setActiveAccountProperty } from 'state/vault';
import vaultGlobalReducer from 'state/vaultGlobal';
import { ROLLUX_DEFAULT_NETWORK } from 'utils/constants';

import EvmTransactionsController from './evm';
import TransactionsManager from './index';

let mockStore: any;
let mockWallet: any;
jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => mockStore.getState(),
    dispatch: (action: any) => mockStore.dispatch(action),
  },
}));
jest.mock('scripts/Background', () => ({
  getController: () => ({ wallet: mockWallet }),
  notificationManager: {
    cleanup: jest.fn(),
    notifyTransaction: jest.fn(),
    updatePendingTransactionBadge: jest.fn(),
  },
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringAccountType: {
    HDAccount: 'HDAccount',
    Imported: 'Imported',
    Ledger: 'Ledger',
    Trezor: 'Trezor',
    SmartAccount: 'SmartAccount',
  },
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
}));

const OWNER = `0x${'11'.repeat(20)}`;
const TOKEN = `0x${'22'.repeat(20)}`;
const OTHER = `0x${'33'.repeat(20)}`;
const TOKEN_HASH = `0x${'ab'.repeat(32)}`;
const OLD_HASH = `0x${'cd'.repeat(32)}`;
const network = ROLLUX_DEFAULT_NETWORK.network;
type Mode =
  | 'empty'
  | 'pending'
  | 'pendingEmpty'
  | 'pendingUnsupported'
  | 'pendingMalformed'
  | 'tokens'
  | 'base500-tokenHealthy'
  | 'base500-tokenEmpty'
  | 'base500-tokenNonArray'
  | 'base500-tokenJsonFailure'
  | 'optionalPendingFailure'
  | 'both500'
  | 'bothReject';
let mode: Mode;
let reads: string[];
let provider: any;
let manager: ReturnType<typeof TransactionsManager>;
let originalFetch: typeof fetch;
const tokenRow = {
  hash: TOKEN_HASH,
  from: OTHER,
  to: OWNER,
  contractAddress: TOKEN,
  value: '17',
  tokenDecimal: '0',
  tokenSymbol: 'PROOF',
  blockNumber: '50',
  blockHash: `0x${'ef'.repeat(32)}`,
  confirmations: '51',
  timeStamp: '1700000100',
  nonce: '1',
  input: '0x',
  gas: '21000',
  gasPrice: '1',
};
const oldRow = {
  hash: OLD_HASH,
  from: OWNER,
  to: OTHER,
  value: '1',
  blockNumber: 40,
  blockHash: `0x${'ed'.repeat(32)}`,
  confirmations: 60,
  timestamp: 1700000000,
  nonce: 0,
  chainId: network.chainId,
  input: '0x',
};
const response = (status: number, result: unknown) =>
  ({
    ok: status === 200,
    status,
    statusText: status === 200 ? 'OK' : 'Synthetic failure',
    text: async () => 'Synthetic explorer failure',
    json: async () => ({ status: '1', message: 'OK', result }),
  } as unknown as Response);
const account = () => mockStore.getState().vault.accounts.HDAccount[0];
const rows = () =>
  mockStore.getState().vault.accountTransactions.HDAccount[0].ethereum[
    network.chainId
  ];
const update = () =>
  manager.utils.updateTransactionsFromCurrentAccount(
    account(),
    false,
    network.url,
    mockStore.getState().vault.accountTransactions.HDAccount[0],
    true
  );
const settle = async (promise: Promise<any>) => {
  const [result] = await Promise.allSettled([promise]);
  return result.status === 'fulfilled'
    ? { status: result.status, value: result.value }
    : { status: result.status, error: String(result.reason) };
};

beforeEach(() => {
  jest.clearAllMocks();
  reads = [];
  mode = 'empty';
  const initial = vaultReducer(undefined, { type: 'test/init' });
  const global = vaultGlobalReducer(undefined, { type: 'test/init' });
  mockStore = configureStore({
    reducer: { vault: vaultReducer, vaultGlobal: vaultGlobalReducer },
    preloadedState: {
      vault: {
        ...initial,
        activeNetwork: network,
        isBitcoinBased: false,
        activeAccount: { id: 0, type: 'HDAccount' },
        accounts: {
          ...initial.accounts,
          HDAccount: {
            0: {
              id: 0,
              label: 'Synthetic public account',
              isSmartAccount: false,
              address: OWNER,
              balances: { ethereum: '1' },
              evmTxCountByChainId: { [network.chainId]: 1 },
            },
          },
        },
        accountTransactions: {
          HDAccount: {
            0: { ethereum: { [network.chainId]: [] }, syscoin: {} },
          },
        },
      } as any,
      vaultGlobal: { ...global, activeSlip44: 60 },
    },
    middleware: (defaults) => defaults({ serializableCheck: false }),
  });
  // These public provider read fixtures exercise the real finite-block fallback.
  provider = {
    getTransactionCount: jest.fn().mockResolvedValue(0),
    getBlockNumber: jest.fn().mockResolvedValue(100),
    signal: new AbortController().signal,
    readMany: jest.fn(async (requests: { method: string; params: any[] }[]) =>
      requests.map(({ method, params }) => {
        if (method === 'eth_chainId')
          return {
            status: 'fulfilled',
            value: `0x${network.chainId.toString(16)}`,
          };
        if (method !== 'eth_getBlockByNumber')
          throw new Error('Unexpected provider method');
        const number = params[0] === 'latest' ? 100 : Number(BigInt(params[0]));
        const blockHash = (height: number) =>
          `0x${BigInt(height + 1)
            .toString(16)
            .padStart(64, '0')}`;
        return {
          status: 'fulfilled',
          value: {
            number: `0x${number.toString(16)}`,
            hash: blockHash(number),
            parentHash: blockHash(number - 1),
            timestamp: '0x6553f100',
            transactions: [],
          },
        };
      })
    ),
  };
  manager = TransactionsManager();
  manager.utils.clearCache();
  mockWallet = Object.create(MainController.prototype);
  Object.assign(mockWallet, {
    assertWalletReadyForSigning: () => undefined,
    getActiveKeyring: () => ({
      ethereumTransaction: { web3Provider: provider },
    }),
    transactionUpdateRequestId: 0,
    transactionUpdateCommitId: 0,
    walletSessionGeneration: 0,
    networkRequestGeneration: 0,
    cancellablePromises: new CancellablePromises(),
    transactionsManager: manager,
    reconcileLocalPendingEvmSmartAccountTransactions: jest
      .fn()
      .mockResolvedValue(undefined),
    refreshBalancesAfterHistory: jest.fn(),
  });
  originalFetch = globalThis.fetch;
  // Keep the installed retryableFetch intact; replace only public HTTP replies.
  globalThis.fetch = jest.fn(async (input: any, options: any) => {
    const url = new URL(String(input));
    const action = url.searchParams.get('action')!;
    if (
      url.origin !== new URL(network.apiUrl!).origin ||
      url.pathname !== '/api' ||
      url.searchParams.get('module') !== 'account' ||
      url.searchParams.get('address') !== OWNER ||
      !['txlist', 'tokentx', 'pendingtxlist'].includes(action) ||
      (options?.method && options.method !== 'GET')
    )
      throw new Error('Non-fixture public request denied');
    reads.push(action);
    if (mode === 'bothReject')
      throw new Error('Synthetic explorer transport failure');
    if (
      mode === 'both500' ||
      (mode.startsWith('base500-') && action !== 'tokentx') ||
      (mode === 'optionalPendingFailure' && action === 'pendingtxlist')
    )
      return response(500, []);
    if (mode === 'base500-tokenNonArray')
      return response(200, 'Rate limit exceeded');
    if (mode === 'base500-tokenJsonFailure')
      return {
        ...response(200, []),
        json: async () => {
          throw new SyntaxError('Synthetic malformed token JSON');
        },
      };
    if (action === 'pendingtxlist') {
      switch (mode) {
        case 'pending':
          return response(200, [
            {
              ...tokenRow,
              hash: `0x${'bc'.repeat(32)}`,
              nonce: '2',
              blockNumber: undefined,
              blockHash: undefined,
            },
          ]);
        case 'pendingEmpty':
          return {
            ...response(200, []),
            json: async () => ({
              status: '0',
              message: 'No transactions found',
              result: [],
            }),
          } as Response;
        case 'pendingUnsupported':
          return {
            ...response(200, []),
            json: async () => ({
              status: '0',
              message: 'NOTOK',
              result: [],
            }),
          } as Response;
        case 'pendingMalformed':
          return response(200, [{ hash: 'not a hash' }]);
        case 'empty':
        case 'tokens':
        case 'base500-tokenHealthy':
        case 'base500-tokenEmpty':
        case 'optionalPendingFailure':
          break;
      }
    }
    return response(
      200,
      action === 'tokentx' &&
        ['tokens', 'base500-tokenHealthy', 'optionalPendingFailure'].includes(
          mode
        )
        ? [tokenRow]
        : []
    );
  });
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  manager.utils.clearCache();
  jest.restoreAllMocks();
});

it('retries incomplete Smart discovery instead of caching empty history', async () => {
  mockStore.dispatch(
    setActiveAccountProperty({ property: 'isSmartAccount', value: true })
  );
  let fail = true;
  const original = provider.readMany.getMockImplementation();
  provider.readMany.mockImplementation(
    async (requests: any[], options: any) => {
      if (requests[0].method === 'eth_getLogs')
        return [
          {
            status: fail ? 'rejected' : 'fulfilled',
            ...(fail ? { reason: Error('offline') } : { value: [] }),
          },
        ];
      if (requests[0].method === 'eth_blockNumber')
        return [{ status: 'fulfilled', value: '0x64' }];
      return original(requests, options);
    }
  );
  expect(isEvmHistoryIncomplete(await update())).toBe(true);
  fail = false;
  expect(isEvmHistoryIncomplete(await update())).toBe(false);
  await update();
  expect(
    provider.readMany.mock.calls.filter(
      ([requests]) => requests[0].method === 'eth_getLogs'
    )
  ).toHaveLength(2);
});

it.each(['rejected', 'null', 'genesis', 'healthy'])(
  'requires a fulfilled valid Smart history head before caching (%s)',
  async (head) => {
    mockStore.dispatch(
      setActiveAccountProperty({ property: 'isSmartAccount', value: true })
    );
    const original = provider.readMany.getMockImplementation();
    let recover = false;
    provider.readMany.mockImplementation(
      async (requests: any[], options: any) => {
        if (requests[0].method === 'eth_blockNumber')
          return [
            !recover && head === 'rejected'
              ? { status: 'rejected', reason: Error('head unavailable') }
              : {
                  status: 'fulfilled',
                  value: recover
                    ? '0x64'
                    : head === 'null'
                    ? null
                    : head === 'genesis'
                    ? '0x0'
                    : '0x64',
                },
          ];
        if (requests[0].method === 'eth_getLogs')
          return [{ status: 'fulfilled', value: [] }];
        return original(requests, options);
      }
    );
    const first = await update();
    const failed = head === 'rejected' || head === 'null';
    expect(isEvmHistoryIncomplete(first)).toBe(failed);
    if (failed) {
      expect(
        mockStore.getState().vault.accounts.HDAccount[0]
          .smartAccountUserOpScanByChainId
      ).toBeUndefined();
      expect(
        provider.readMany.mock.calls.some(
          ([calls]) => calls[0].method === 'eth_getLogs'
        )
      ).toBe(false);
    } else {
      expect(
        mockStore.getState().vault.accounts.HDAccount[0]
          .smartAccountUserOpScanByChainId
      ).toEqual({ [network.chainId]: head === 'genesis' ? 0 : 100 });
    }
    const before = provider.readMany.mock.calls.length;
    recover = true;
    expect(isEvmHistoryIncomplete(await update())).toBe(false);
    expect(provider.readMany.mock.calls.length > before).toBe(failed);
  }
);

it('retires in-flight explorer reads through MainController before accepting any history', async () => {
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  mode = 'tokens';
  const fetch = jest.mocked(globalThis.fetch);
  const original = fetch.getMockImplementation()!;
  const signals: AbortSignal[] = [];
  fetch.mockImplementation(async (input, options) => {
    const reply = await original(input, options);
    signals.push(options!.signal!);
    if (signals.length === 3) entered();
    await held;
    return reply;
  });
  mockStore.dispatch({
    type: 'vault/setActiveAccountProperty',
    payload: {
      property: 'evmTxCountByChainId',
      value: { [network.chainId]: 0 },
    },
  });
  const result = settle(
    mockWallet.updateUserTransactionsState({
      isBitcoinBased: false,
      activeNetwork: network,
      isPolling: true,
    })
  );
  await started;
  expect(signals.every((signal) => !signal.aborted)).toBe(true);
  mockWallet.cancellablePromises.transactionPromise.cancel();
  expect((await result).status).toBe('rejected');
  release();
  await new Promise((resolve) => setImmediate(resolve));
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(reads).toEqual(['txlist', 'pendingtxlist', 'tokentx']);
  expect(rows()).toEqual([]);
  expect(provider.readMany).not.toHaveBeenCalled();
  expect(provider.signal.aborted).toBe(false);
});

it('accepts validated empty base and token feeds', async () => {
  const result = await EvmTransactionsController().fetchTransactionsFromAPI(
    OWNER,
    network.chainId,
    network.apiUrl
  );
  expect(result).toMatchObject({ transactions: [], error: undefined });
  expect(reads).toEqual(['txlist', 'tokentx']);
});

it('preserves a healthy empty token fallback after the base feed fails', async () => {
  mode = 'base500-tokenEmpty';
  await expect(
    EvmTransactionsController().fetchTransactionsFromAPI(
      OWNER,
      network.chainId,
      network.apiUrl
    )
  ).resolves.toEqual({
    transactions: [],
    error: 'Explorer transaction history unavailable',
    hasMore: false,
  });
});

it('preserves received token rows and provenance after the base feed fails', async () => {
  mode = 'base500-tokenHealthy';
  const result = await EvmTransactionsController().fetchTransactionsFromAPI(
    OWNER,
    network.chainId,
    network.apiUrl
  );
  expect(result.error).toBe('Explorer transaction history unavailable');
  expect(result.transactions).toEqual([
    expect.objectContaining({
      hash: TOKEN_HASH,
      tokenRecipient: OWNER,
      to: TOKEN,
      historySource: 'explorer-tokentx',
    }),
  ]);
});

it.each(['both500', 'bothReject'] as const)(
  'rejects failed required feeds instead of claiming an empty success: %s',
  async (failure) => {
    mode = failure;
    const result = await EvmTransactionsController().fetchTransactionsFromAPI(
      OWNER,
      network.chainId,
      network.apiUrl
    );
    expect(result.transactions).toBeNull();
    expect(result.error).toMatch(/Explorer API request failed/);
  }
);

it.each(['base500-tokenNonArray', 'base500-tokenJsonFailure'] as const)(
  'rejects a malformed token fallback after the base feed fails: %s',
  async (failure) => {
    mode = failure;
    const result = await EvmTransactionsController().fetchTransactionsFromAPI(
      OWNER,
      network.chainId,
      network.apiUrl
    );
    expect(result.transactions).toBeNull();
    expect(result.error).toMatch(/Explorer API request failed/);
  }
);

it('retains healthy token history when only the optional pending feed fails', async () => {
  mode = 'optionalPendingFailure';
  const result = await EvmTransactionsController().fetchTransactionsFromAPI(
    OWNER,
    network.chainId,
    network.apiUrl,
    true
  );
  expect(result.error).toBeUndefined();
  expect(result.transactions?.map((row) => row.hash)).toEqual([TOKEN_HASH]);
  expect(reads).toEqual(['txlist', 'pendingtxlist', 'tokentx']);
});

it.each([
  ['older token', true],
  ['older native', true],
  ['cached pending', true],
  ['duplicate pending', false],
  ['same nonce already mined', false],
  ['exactly full', false],
  ['mixed confirmed', true],
] as const)(
  'keeps a displaced first-window credit reachable after polling (%s)',
  async (scenario, overflow) => {
    const native = {
      ...oldRow,
      from: OTHER,
      to: OWNER,
      timeStamp: '1700000000',
    };
    const recent = Array.from({ length: 29 }, (_, index) => ({
      ...native,
      hash: '0x' + (index + 1000).toString(16).padStart(64, '0'),
      nonce: index + 2,
      blockHash: '0x' + (100 - index).toString(16).padStart(64, '0'),
      blockNumber: 100 - index,
      confirmations: index + 1,
      timeStamp: String(1700000200 - index),
    }));
    const duplicate = scenario === 'duplicate pending';
    const cached = scenario === 'cached pending';
    const mixed = scenario === 'mixed confirmed';
    const pending = {
      ...recent[0],
      hash: duplicate
        ? '0x' + recent[0].hash.slice(2).toUpperCase()
        : `0x${'bc'.repeat(32)}`,
      nonce:
        duplicate || scenario === 'same nonce already mined'
          ? recent[0].nonce
          : 31,
      blockNumber: null,
      blockHash: null,
      confirmations: 0,
    };
    const olderNative = scenario === 'older native';
    const credit = olderNative ? OLD_HASH : TOKEN_HASH;
    const feeds: Record<string, unknown[]> = {
      txlist: olderNative ? [native] : recent,
      tokentx: olderNative
        ? recent.map((tx) => ({ ...tokenRow, ...tx }))
        : mixed
        ? [{ ...tokenRow, hash: pending.hash, confirmations: 30 }, tokenRow]
        : [tokenRow],
      pendingtxlist:
        cached || mixed || scenario === 'exactly full' ? [] : [pending],
    };
    if (cached)
      mockStore.dispatch({
        type: 'vault/setAccountTransactions',
        payload: {
          chainId: network.chainId,
          networkType: 'ethereum',
          transactions: [
            {
              ...pending,
              from: OWNER,
              to: OTHER,
              chainId: network.chainId,
              data: '0x',
            },
          ],
        },
      });
    globalThis.fetch = jest.fn(async (endpoint) => {
      const q = new URL(String(endpoint)).searchParams;
      const action = q.get('action')!;
      expect(q.get('address')).toBe(OWNER);
      reads.push([action, q.get('page'), q.get('offset')].join(':'));
      return response(200, q.get('page') === '2' ? [] : feeds[action]);
    });
    await mockWallet.updateUserTransactionsState({
      isBitcoinBased: false,
      activeNetwork: network,
      isPolling: true,
    });
    expect(reads).toEqual(['txlist:1:30', 'pendingtxlist::', 'tokentx:1:30']);
    expect(provider.readMany).not.toHaveBeenCalled();
    expect(provider.getTransactionCount).not.toHaveBeenCalled();
    expect(provider.getBlockNumber).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(30);
    expect(rows().some((tx: any) => tx.hash === credit)).toBe(!overflow);
    if (overflow && !mixed)
      expect(rows()[0]).toMatchObject({ hash: pending.hash, confirmations: 0 });
    if (duplicate)
      expect(rows()[0]).toMatchObject({
        hash: recent[0].hash,
        confirmations: 1,
      });
    expect(
      mockStore.getState().vaultGlobal.transactionHistoryStatus
    ).toMatchObject({
      state: 'ready',
      explorerHasMore: overflow,
    });
    if (!overflow) return;

    // The first Load More restores both complete first windows before page 2.
    mockWallet.evmTransactionsController = EvmTransactionsController();
    const [first, second] = await Promise.all(
      [1, 2].map((page) =>
        mockWallet.getEvmTransactionsPage(
          OWNER,
          network.chainId,
          network.apiUrl,
          page
        )
      )
    );
    expect(reads.slice(3)).toEqual([
      'txlist:1:30',
      'tokentx:1:30',
      'txlist:2:30',
      'tokentx:2:30',
    ]);
    expect(second).toEqual({ transactions: [], hasMore: false });
    const merged = mergeEvmExplorerTransactions(
      rows(),
      [],
      network.chainId,
      false,
      [...first.transactions, ...second.transactions]
    );
    expect(merged).toHaveLength(31);
    expect(merged.find((tx) => tx.hash === credit)).toMatchObject(
      olderNative
        ? { to: OWNER, value: '1' }
        : {
            tokenRecipient: OWNER,
            tokenTransfer: { contractAddress: TOKEN, value: '17' },
          }
    );
  }
);

it('caches validated empty history without repeating the public reads', async () => {
  expect(await update()).toEqual([]);
  expect(reads).toHaveLength(3);
  expect(await update()).toEqual([]);
  expect(reads).toHaveLength(3);
  expect(
    provider.readMany.mock.calls
      .flatMap(([calls]) => calls)
      .filter(
        ({ method, params }) => method === 'eth_getBlockByNumber' && params[1]
      )
  ).toHaveLength(21);
});

it.each(['both500', 'bothReject'] as const)(
  'does not cache a failed initial read and accepts immediate healthy recovery: %s',
  async (failure) => {
    mode = failure;
    const first = await settle(update());
    expect(reads).toHaveLength(3);
    mode = 'tokens';
    const second = await settle(update());
    expect({
      firstStatus: first.status,
      secondHashes:
        second.status === 'fulfilled'
          ? second.value.map((row: any) => row.hash)
          : [],
      finalReads: reads.length,
    }).toEqual({
      firstStatus: 'rejected',
      secondHashes: [TOKEN_HASH],
      finalReads: 6,
    });
    expect(provider.readMany).not.toHaveBeenCalled();
  }
);

it('preserves current MainController rows on failure and adds recovered rows on the next ordinary poll', async () => {
  mockStore.dispatch({
    type: 'vault/setAccountTransactions',
    payload: {
      chainId: network.chainId,
      networkType: 'ethereum',
      transactions: [oldRow],
    },
  });
  expect(rows()).toEqual([oldRow]);
  const refresh = () =>
    mockWallet.updateUserTransactionsState({
      isBitcoinBased: false,
      activeNetwork: network,
      isPolling: true,
    });
  mode = 'both500';
  const first = await settle(refresh());
  const preservedAfterFailure = rows().map((row: any) => row.hash);
  expect(reads).toHaveLength(3);
  mode = 'tokens';
  await refresh();
  expect({
    firstStatus: first.status,
    preservedAfterFailure,
    finalRows: rows().map((row: any) => row.hash),
    finalReads: reads.length,
  }).toEqual({
    firstStatus: 'rejected',
    preservedAfterFailure: [OLD_HASH],
    finalRows: [TOKEN_HASH, OLD_HASH],
    finalReads: 6,
  });
});

it.each([false, true])(
  'expires explorer pending rows after a successful snapshot while preserving local and mined history (mixed=%s)',
  async (mixed) => {
    const refresh = () =>
      mockWallet.updateUserTransactionsState({
        isBitcoinBased: false,
        activeNetwork: network,
        isPolling: true,
        bypassCompletedCache: true,
      });
    mode = 'pending';
    await refresh();
    expect(rows()).toHaveLength(1);
    const [pending] = rows();
    expect(pending.historySource).toBe(
      EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending
    );
    const legacyLocal = {
      ...pending,
      hash: `0x${'aa'.repeat(32)}`,
      from: OWNER,
      to: OTHER,
      nonce: 4,
      data: '0x',
      gasLimit: '21000',
    };
    const mined = {
      ...oldRow,
      historySource: EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending,
    };
    if (mixed)
      mockStore.dispatch({
        type: 'vault/setAccountTransactions',
        payload: {
          chainId: network.chainId,
          networkType: 'ethereum',
          transactions: [legacyLocal, mined, pending],
        },
      });

    for (const failed of ['pendingUnsupported', 'pendingMalformed'] as const) {
      mode = failed;
      await refresh();
      expect(rows().some(({ hash }: any) => hash === pending.hash)).toBe(true);
    }
    reads.length = 0;
    mode = 'pendingEmpty';
    await refresh();
    expect(
      rows()
        .map(({ hash }: any) => hash)
        .sort()
    ).toEqual(mixed ? [legacyLocal.hash, mined.hash].sort() : []);
    expect(
      mockStore.getState().vaultGlobal.transactionHistoryStatus.state
    ).toBe('ready');
    expect(reads).toEqual(['txlist', 'pendingtxlist', 'tokentx']);
  }
);

function pendingSnapshot() {
  const insert = (transaction: unknown) =>
    mockStore.dispatch({
      type: 'vault/setSingleTransactionToState',
      payload: {
        chainId: network.chainId,
        networkType: 'ethereum',
        transaction,
      },
    });
  const pending = Array.from({ length: 30 }, (_, i) => ({
    from: OTHER,
    to: OWNER,
    hash: '0x' + (i + 1).toString(16).padStart(64, '0'),
    nonce: String(i + 1),
    input: '0x',
    value: '1',
    gas: '21000',
    gasPrice: '1',
  }));
  const feeds: Record<string, unknown[]> = {
    txlist: [],
    tokentx: [],
    pendingtxlist: pending,
  };
  globalThis.fetch = jest.fn(async (input) => {
    const q = new URL(String(input)).searchParams;
    reads.push([q.get('action'), q.get('page'), q.get('offset')].join(':'));
    return response(200, q.get('page') === '2' ? [] : feeds[q.get('action')!]);
  });
  const refresh = async (more = false) => {
    reads.length = 0;
    await mockWallet.updateUserTransactionsState({
      isBitcoinBased: false,
      activeNetwork: network,
      isPolling: true,
      bypassCompletedCache: true,
    });
    expect(reads).toEqual(['txlist:1:30', 'pendingtxlist::', 'tokentx:1:30']);
    expect(provider.readMany).not.toHaveBeenCalled();
    expect(provider.getTransactionCount).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(30);
    expect(new Set(rows().map((row: any) => row.hash)).size).toBe(30);
    expect(
      mockStore.getState().vaultGlobal.transactionHistoryStatus.explorerHasMore
    ).toBe(more);
  };
  return { insert, feeds, pending, refresh };
}

it.each(['local first', 'pending first', 'mined first', 'provider only'])(
  'retains only a locally acknowledged pending echo (%s)',
  async (order) => {
    const { pending, feeds, refresh } = pendingSnapshot();
    const spare = pending.pop()!;
    const echo = {
      ...spare,
      hash: OLD_HASH,
      from: OWNER,
      to: TOKEN,
      nonce: '0',
      input: '0x1234',
    };
    const indexed = {
      ...oldRow,
      to: TOKEN,
      input: echo.input,
      timeStamp: '1700000100',
    };
    const local = {
      ...oldRow,
      to: TOKEN,
      input: echo.input,
      data: echo.input,
      gasLimit: '21000',
      balanceRefreshTokenAddresses: [TOKEN],
      blockHash: null,
      blockNumber: null,
      confirmations: 0,
    };
    const acknowledge = async () => {
      reads.length = 0;
      await mockWallet.sendAndSaveTransaction(
        local,
        order === 'local first' ? undefined : { id: 0, type: 'HDAccount' },
        { clearNavigation: false, persist: false, skipRapidPolling: true }
      );
      expect(reads).toHaveLength(0);
    };
    const matching = () => rows().filter((row: any) => row.hash === OLD_HASH);
    if (order === 'mined first') {
      feeds.txlist = [indexed];
      await refresh();
      const mined = matching();
      expect(mined[0]).toMatchObject({ blockNumber: 40, confirmations: 60 });
      await acknowledge();
      expect(matching()).toEqual(mined);
      return;
    }
    pending.unshift(echo);
    if (order === 'local first') await acknowledge();
    await refresh();
    if (order === 'provider only') {
      await mockWallet.updateTrackedEvmTransactionCopies(
        OLD_HASH,
        network.chainId,
        local
      );
      pending.shift();
      pending.push(spare);
      await refresh();
      expect(matching()).toEqual([]);
      return;
    }
    if (order === 'pending first') await acknowledge();
    const saved = matching();
    pending.shift();
    await refresh();
    for (const page of [saved, matching()]) {
      expect(page).toHaveLength(1);
      expect(page[0]).toMatchObject({
        data: echo.input,
        gasLimit: local.gasLimit,
        balanceRefreshTokenAddresses: [TOKEN],
      });
    }
    feeds.txlist = [indexed];
    await refresh();
    expect(mockWallet.refreshBalancesAfterHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        hash: OLD_HASH,
        balanceRefreshTokenAddresses: [TOKEN],
      })
    );
  }
);

it.each([true, false])(
  'keeps an older local send through a full pending snapshot until its nonce is mined (tagged=%s)',
  async (tagged) => {
    const send = {
      ...oldRow,
      data: '0x',
      gasLimit: '21000',
      blockHash: null,
      blockNumber: null,
      confirmations: 0,
      ...(tagged
        ? { historySource: EVM_TRANSACTION_HISTORY_SOURCE.LocalSigned }
        : {}),
    };
    const { insert, feeds, pending, refresh } = pendingSnapshot();
    insert(send);
    await refresh();
    expect(rows().find((row: any) => row.hash === send.hash)).toMatchObject(
      send
    );
    pending.shift();
    await refresh();
    // All pending sends now fit. Keep the existing newest-first order.
    expect(rows()[29]).toMatchObject(send);
    const second = {
      ...send,
      hash: '0x' + '99'.repeat(32),
      nonce: 1,
      timestamp: send.timestamp + 1,
    };
    reads.length = 0;
    insert(second);
    expect(reads).toHaveLength(0);
    const inserted = rows();
    await refresh();
    for (const page of [inserted, rows()]) {
      expect(page).toHaveLength(30);
      expect(page).toEqual(
        expect.arrayContaining([
          expect.objectContaining(send),
          expect.objectContaining(second),
        ])
      );
    }
    pending.shift();
    feeds.txlist = [{ ...oldRow, hash: TOKEN_HASH, timeStamp: '1700000010' }];
    await refresh();
    expect(rows().some((row: any) => row.hash === send.hash)).toBe(false);
    expect(rows().some((row: any) => row.hash === TOKEN_HASH)).toBe(true);
    expect(rows().find((row: any) => row.hash === second.hash)).toMatchObject(
      second
    );
  }
);

it.each([
  'cancel',
  'speed-up',
  'other winner',
  'mixed credit',
  'all confirmed',
  'original beats cancel',
  'original beats speed-up',
  'intermediate cancel',
  'intermediate speed-up',
])(
  'settles a local replacement behind a full pending snapshot (%s)',
  async (scenario) => {
    const cancel = scenario.endsWith('cancel');
    const other = scenario === 'other winner';
    const { insert, feeds, refresh } = pendingSnapshot();
    const root = {
      ...oldRow,
      type: 2,
      nonce: 8,
      blockNumber: null,
      blockHash: null,
      confirmations: 0,
      historySource: EVM_TRANSACTION_HISTORY_SOURCE.LocalSigned,
      isReplaced: true,
      status: 'replaced',
    };
    const child = {
      ...root,
      hash: TOKEN_HASH,
      isReplaced: false,
      status: 'pending',
      to: cancel ? OWNER : OTHER,
      value: cancel ? '0' : '1',
      isCancel: cancel,
      isSpeedUp: !cancel,
      replacesHash: root.hash,
      replacementRootHash: root.hash,
    };
    insert(root);
    insert(child);
    const intermediate = scenario.startsWith('intermediate');
    if (intermediate || scenario.startsWith('original')) {
      let latest = child;
      if (intermediate) {
        // Refresh each pending attempt before replacing it, so its indexed
        // marker is already set when the earlier receipt arrives.
        for (const byte of cancel ? ['fe'] : ['fe', 'ff']) {
          await refresh();
          const tracked = rows().find((row: any) => row.hash === latest.hash);
          expect(tracked).toMatchObject({ replacementIndexed: true });
          insert({ ...tracked, isReplaced: true, status: 'replaced' });
          latest = {
            ...child,
            hash: '0x' + byte.repeat(32),
            isSpeedUp: true,
            replacesHash: latest.hash,
          };
          insert(latest);
        }
      }
      const mined = intermediate ? child : root;
      const direct = {
        ...oldRow,
        hash: mined.hash,
        nonce: mined.nonce,
        to: mined.to,
        value: mined.value,
        blockNumber: 41,
        confirmations: 1,
        isError: '0',
        status: 'success',
      };
      mockWallet.activeRapidPolls = new Map();
      mockWallet.getEvmTransactionFromProvider = jest
        .fn()
        .mockResolvedValue(direct);
      mockWallet.refreshBalancesAfterReceipt = jest.fn();
      jest.useFakeTimers();
      try {
        mockWallet.startRapidTransactionPolling(
          mined.hash,
          network.chainId,
          false
        );
        await jest.advanceTimersByTimeAsync(4000);
      } finally {
        jest.useRealTimers();
      }
      expect(mockWallet.activeRapidPolls.size).toBe(0);
      const receipt = {
        hash: mined.hash,
        blockNumber: 41,
        blockHash: direct.blockHash,
        status: 'success',
      };
      expect(rows().find((row: any) => row.hash === mined.hash)).toMatchObject(
        receipt
      );
      await refresh();
      expect(rows().some((row: any) => row.hash === latest.hash)).toBe(false);
      const local = rows().filter((row: any) => row.from === OWNER);
      const winner = local.find((row: any) => row.hash === mined.hash);
      expect(winner).toMatchObject({ ...receipt, isReplaced: false });
      expect(local).toHaveLength(intermediate ? 2 : 1);
      if (intermediate) {
        expect(winner).toMatchObject({
          replacesHash: root.hash,
          ...(cancel ? { isCancel: true } : { isSpeedUp: true }),
        });
        expect(local.find((row: any) => row.hash === root.hash)).toMatchObject({
          isReplaced: true,
        });
        expect(rows()).toContainEqual(
          expect.objectContaining({ from: OTHER, nonce: mined.nonce })
        );
        // An additional poll before indexing must not revive any losing send.
        await refresh();
        expect(rows().some((row: any) => row.from === OWNER)).toBe(false);
      }
      // Once reconciled, this is an ordinary indexed send behind the 30 pending rows.
      feeds.txlist = [{ ...direct, timeStamp: '1700000100' }];
      await refresh(true);
      expect(rows().some((row: any) => row.from === OWNER)).toBe(false);
      mockWallet.evmTransactionsController = EvmTransactionsController();
      reads.length = 0;
      const more = await mockWallet.getEvmTransactionsPage(
        OWNER,
        network.chainId,
        network.apiUrl,
        1
      );
      expect(reads).toEqual(['txlist:1:30', 'tokentx:1:30']);
      expect(more.transactions).toMatchObject([
        {
          hash: mined.hash,
          blockNumber: 41,
          blockHash: direct.blockHash,
        },
      ]);
      feeds.txlist = [];
      await refresh();
      expect(rows().some((row: any) => row.from === OWNER)).toBe(false);
      expect(mockWallet.getEvmTransactionFromProvider).toHaveBeenCalledTimes(1);
      return;
    }
    const winner = {
      ...oldRow,
      hash: other ? '0x' + 'fe'.repeat(32) : child.hash,
      from: OWNER,
      to: child.to,
      value: child.value,
      ...(other ? { type: '2' } : {}),
      nonce: '8',
      timeStamp: '1700000100',
      confirmations: '1',
      blockNumber: '41',
      isError: '0',
    };
    const full = scenario === 'all confirmed';
    const mixed = scenario === 'mixed credit';
    const credit = { ...tokenRow, hash: '0x' + 'cdab'.repeat(16) };
    feeds.txlist = [winner];
    if (mixed || full) {
      feeds.tokentx = [credit];
      const otherRows = feeds.pendingtxlist.slice(0, 28);
      feeds.pendingtxlist = mixed ? otherRows : [];
      if (full)
        feeds.txlist.push(
          ...otherRows.map((row: any) => ({
            ...oldRow,
            ...row,
            confirmations: '2',
            timeStamp: '1700000001',
          }))
        );
    }
    for (let i = 0; i < 2; i++) {
      await refresh(full);
      const page = rows();
      if (mixed)
        expect(page.some((r: any) => r.hash === credit.hash)).toBe(true);
      if (full) {
        mockWallet.evmTransactionsController = EvmTransactionsController();
        const more = await mockWallet.getEvmTransactionsPage(
          OWNER,
          network.chainId,
          network.apiUrl,
          1
        );
        const loaded = mergeEvmExplorerTransactions(
          page,
          [],
          network.chainId,
          false,
          more.transactions
        );
        expect(loaded.some((r: any) => r.hash === credit.hash)).toBe(true);
      }
      const observed = page.find((row: any) => row.hash === winner.hash);
      expect(observed).toMatchObject({ blockNumber: 41, confirmations: 1 });
      if (other)
        expect(page.some((row: any) => row.hash === child.hash)).toBe(false);
      else
        expect(observed).toMatchObject({
          ...(cancel ? { isCancel: true } : { isSpeedUp: true }),
          replacesHash: root.hash,
        });
      expect(page.filter((row: any) => row.from === OWNER)).toHaveLength(2);
    }
  }
);
