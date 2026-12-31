import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { CustomJsonRpcProvider } from '@sidhujag/sysweb3-keyring/cjs/providers.js';
import { BrowserProvider, computeAddress, id } from 'ethers';
import { MessageChannel } from 'node:worker_threads';

import DAppController from '../DAppController';
import { waitForExternalWalletClosure } from '../externalWalletCreation';
import dappReducer, { addDApp, removeDApp } from 'state/dapp';
import spamFilterReducer from 'state/spamFilter';
import vaultReducer, { restoreVaultSnapshot } from 'state/vault';
import vaultGlobalReducer, {
  setActiveSlip44,
  setNetworkStatus,
} from 'state/vaultGlobal';
import { INetworkType, KeyringAccountType } from 'types/network';
import { EVM_TRANSACTION_CONTEXT_CHANGED } from 'utils/evmTransactionContext';
import { blacklistService } from 'utils/security/blacklistService';

import { onMessage } from './index';
import { getMethodConfig } from './method-registry';
import { popupPromise } from './popup-promise';
import {
  getPipelineInstance,
  MAX_REQUESTS_PER_ORIGIN,
  requestCoordinator,
} from './request-pipeline';
import { MethodRoute } from './types';

let mockStore: any;
let mockController: any;
jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => mockStore.getState(),
    dispatch: (action: any) => mockStore.dispatch(action),
    subscribe: (listener: () => void) => mockStore.subscribe(listener),
  },
  dappPermissionPort: {
    assertWritable: () => undefined,
    exclusive: (operation: () => Promise<unknown>) =>
      jest
        .requireActual('utils/asyncMutex')
        .walletPersistenceMutex.runExclusive(operation),
    read: () => ({
      dapps: mockStore.getState().dapp.dapps,
      pendingOrigins: mockStore.getState().dapp.pendingOrigins ?? [],
    }),
    write: jest.fn().mockResolvedValue(undefined),
    publish: (frame: any) =>
      mockStore.dispatch({
        type: 'dapp/rehydrate',
        payload: {
          dapps: { ...frame.dapps },
          pendingOrigins: [...frame.pendingOrigins],
        },
      }),
  },
}));
jest.mock('scripts/Background', () => ({
  getController: () => mockController,
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({ PsbtUtils: {} }));
jest.mock('utils/security/blacklistService', () => ({
  blacklistService: {
    checkAddress: jest.fn().mockResolvedValue({ isBlacklisted: false }),
  },
}));
jest.mock('./popup-promise', () => ({ popupPromise: jest.fn() }));
// Popup rendering is mocked in this suite, so no browser view remains.
jest.mock('../externalWalletCreation', () => ({
  waitForExternalWalletClosure: jest.fn().mockResolvedValue(undefined),
}));

const xpub =
  '0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const ACCOUNT = computeAddress(xpub).toLowerCase();
const READ_HOST = 'https://public-read.invalid';
const CONNECTED_HOST = 'https://connected.invalid';
const OTHER_HOST = 'https://other-connected.invalid';
const removedListeners = new Set<(id: number) => void>();
const updatedListeners = new Set<(...args: any[]) => void>();
let unlocked: boolean;
let sessionGeneration: number;
let transport: jest.Mock;

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const request = (method: string, host = READ_HOST, tabId = 1, params?: any[]) =>
  onMessage({ type: 'METHOD_REQUEST', data: { method, params } }, {
    url: `${host}/page`,
    origin: host,
    documentId: `site-document-${tabId}`,
    tab: { id: tabId },
  } as chrome.runtime.MessageSender);
const closeTab = (tabId: number) => {
  for (const listener of [...removedListeners]) listener(tabId);
};
const flush = () => jest.advanceTimersByTimeAsync(0);

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
  removedListeners.clear();
  updatedListeners.clear();
  Object.assign(chrome, {
    tabs: {
      onRemoved: {
        addListener: (listener: (id: number) => void) =>
          removedListeners.add(listener),
        removeListener: (listener: (id: number) => void) =>
          removedListeners.delete(listener),
      },
      onUpdated: {
        addListener: (listener: (...args: any[]) => void) =>
          updatedListeners.add(listener),
        removeListener: (listener: (...args: any[]) => void) =>
          updatedListeners.delete(listener),
      },
    },
  });
  const vault = vaultReducer(undefined, { type: 'test/init' });
  const vaultGlobal = vaultGlobalReducer(undefined, { type: 'test/init' });
  const type = KeyringAccountType.HDAccount;
  mockStore = configureStore({
    reducer: combineReducers({
      vault: vaultReducer,
      vaultGlobal: vaultGlobalReducer,
      dapp: dappReducer,
      spamFilter: spamFilterReducer,
    }),
    preloadedState: {
      vault: {
        ...vault,
        isBitcoinBased: false,
        activeNetwork: {
          ...vault.activeNetwork,
          kind: INetworkType.Ethereum,
          chainId: 1,
          slip44: 60,
          url: 'https://offline-rpc.invalid',
        },
        activeAccount: { id: 0, type },
        accounts: {
          ...vault.accounts,
          [type]: {
            0: { id: 0, address: ACCOUNT, xpub, xprv: 'encrypted fixture' },
          },
        },
      },
      vaultGlobal: { ...vaultGlobal, networkStatus: 'idle', activeSlip44: 60 },
      dapp: {
        dapps: Object.fromEntries(
          [CONNECTED_HOST, OTHER_HOST].map((host) => [
            host,
            {
              host,
              accountId: 0,
              accountType: type,
              chain: INetworkType.Ethereum,
              chainId: 1,
              date: 1,
            },
          ])
        ),
      },
      spamFilter: spamFilterReducer(undefined, { type: 'test/init' }),
    } as any,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({ serializableCheck: false }),
  });
  unlocked = true;
  sessionGeneration = 1;
  // External services and approval UI are simulated. Requests traverse
  // the real onMessage, registry, admission, middleware and provider handlers.
  transport = jest.fn(async (method) =>
    method === 'eth_chainId' ? '0x1' : '0x2a'
  );
  mockController = {
    wallet: {
      isUnlocked: () => unlocked,
      getWalletSessionGeneration: () => sessionGeneration,
      ethereumTransaction: { web3Provider: { send: transport } },
    },
    dapp: DAppController(
      () => unlocked,
      () => sessionGeneration
    ),
  };
});

afterEach(() => {
  expect(getPipelineInstance()?.getQueueLength()).toBe(0);
  expect(getPipelineInstance()?.isCurrentlyProcessing()).toBe(false);
  expect(removedListeners.size).toBe(0);
  expect(updatedListeners.size).toBe(0);
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('returns an idle public read through the actual provider transport', async () => {
  await expect(request('eth_blockNumber')).resolves.toBe('0x2a');
  expect(transport).toHaveBeenCalledWith('eth_blockNumber', [], {
    signal: expect.any(AbortSignal),
  });
  expect(popupPromise).not.toHaveBeenCalled();
});

it.each([false, true])(
  'refuses a stale session after a %s-rejected public transport read',
  async (rejected) => {
    const reply = deferred<string>(),
      started = deferred<void>();
    transport.mockImplementationOnce(() => {
      started.resolve();
      return reply.promise;
    });
    const read = request('eth_blockNumber');
    await started.promise;
    sessionGeneration++;
    if (rejected) reply.reject(new Error('private RPC failure'));
    else reply.resolve('0x2a');
    await expect(read).resolves.toMatchObject({
      error: { code: 4100, message: EVM_TRANSACTION_CONTEXT_CHANGED },
    });
    expect(popupPromise).not.toHaveBeenCalled();
    await expect(request('eth_blockNumber')).resolves.toBe('0x2a');
  }
);

it.each([false, true])(
  'does not let a stalled first public read hold connected account requests, read tab closed=%s',
  async (closed) => {
    const reply = deferred<string>();
    const started = deferred<void>();
    transport.mockImplementationOnce(() => {
      started.resolve();
      return reply.promise;
    });
    const read = request('eth_blockNumber');
    await started.promise;
    if (closed) closeTab(1);
    const accounts = request('eth_requestAccounts', CONNECTED_HOST, 2);
    try {
      await flush();
      expect(getPipelineInstance()?.getQueueLength()).toBe(0);
      await expect(accounts).resolves.toEqual([ACCOUNT]);
      expect(popupPromise).not.toHaveBeenCalled();
    } finally {
      reply.resolve('0x2a');
      await Promise.all([read, accounts]);
    }
  }
);

it('lets public reads finish while an authentication popup remains pending', async () => {
  unlocked = false;
  const login = deferred<null>();
  jest.mocked(popupPromise).mockReturnValueOnce(login.promise);
  const accounts = request('eth_requestAccounts', CONNECTED_HOST, 2);
  try {
    await jest.advanceTimersByTimeAsync(100);
    expect(popupPromise).toHaveBeenCalledTimes(1);
    expect(jest.mocked(popupPromise).mock.calls[0][0].route).toBe(
      MethodRoute.Login
    );
    await expect(request('eth_blockNumber')).resolves.toBe('0x2a');
    expect(popupPromise).toHaveBeenCalledTimes(1);
  } finally {
    unlocked = true;
    login.resolve(null);
    await expect(accounts).resolves.toEqual([ACCOUNT]);
  }
});

it('keeps authentication requests serialized and cancels the queued document without another popup', async () => {
  unlocked = false;
  const login = deferred<null>();
  jest.mocked(popupPromise).mockReturnValueOnce(login.promise);
  const first = request('eth_requestAccounts', CONNECTED_HOST, 2);
  await jest.advanceTimersByTimeAsync(100);
  const second = request('eth_requestAccounts', OTHER_HOST, 3);
  try {
    await flush();
    expect(getPipelineInstance()?.getQueueLength()).toBe(1);
    expect(popupPromise).toHaveBeenCalledTimes(1);
    closeTab(3);
    await expect(second).resolves.toMatchObject({ error: { code: 4001 } });
    expect(popupPromise).toHaveBeenCalledTimes(1);
  } finally {
    unlocked = true;
    login.resolve(null);
    await Promise.all([first, second]);
  }
});

it('keeps per-origin admission limits on simultaneous public reads', async () => {
  const reply = deferred<string>();
  transport.mockImplementation((method) =>
    method === 'eth_chainId' ? Promise.resolve('0x1') : reply.promise
  );
  const reads = Array.from({ length: MAX_REQUESTS_PER_ORIGIN }, () =>
    request('eth_blockNumber')
  );
  try {
    await flush();
    expect(
      transport.mock.calls.filter(([method]) => method === 'eth_blockNumber')
    ).toHaveLength(MAX_REQUESTS_PER_ORIGIN);
    await expect(request('eth_blockNumber')).resolves.toMatchObject({
      error: { code: -32005 },
    });
  } finally {
    reply.resolve('0x2a');
    await Promise.all(reads);
  }
  await expect(request('eth_blockNumber')).resolves.toBe('0x2a');
});

function selectNetwork(chainId: number, url: string, paymentProfile?: string) {
  const { vault, dapp } = mockStore.getState();
  const accounts = vault.accounts.HDAccount;
  mockStore.dispatch(
    restoreVaultSnapshot({
      ...vault,
      activeNetwork: { ...vault.activeNetwork, chainId, url },
      accounts: {
        ...vault.accounts,
        HDAccount: { 0: { ...accounts[0], paymentProfile } },
      },
    })
  );
  mockStore.dispatch(addDApp({ ...dapp.dapps[CONNECTED_HOST], chainId }));
}

it.each([
  ['personal_sign', 1, 'https://ethereum-rpc.publicnode.com'],
  ['eth_sendTransaction', 57, 'https://rpc.syscoin.org'],
] as const)(
  'allows network and signer selection from UTXO before reviewing %s',
  async (method, chainId, url) => {
    selectNetwork(chainId, url);
    const { vault } = mockStore.getState();
    mockStore.dispatch(setActiveSlip44(57));
    mockStore.dispatch(
      restoreVaultSnapshot({
        ...vault,
        isBitcoinBased: true,
        activeNetwork: { kind: INetworkType.Syscoin, chainId: 57, slip44: 57 },
        accounts: { HDAccount: { 0: { id: 0, address: 'sys1qfixture' } } },
      })
    );

    jest
      .mocked(popupPromise)
      .mockImplementationOnce(async () => {
        mockStore.dispatch(setActiveSlip44(60));
        // The EVM vault opens on a different account without a signing key.
        mockStore.dispatch(
          restoreVaultSnapshot({
            ...vault,
            activeAccount: { ...vault.activeAccount, id: 1 },
            accounts: {
              ...vault.accounts,
              HDAccount: {
                ...vault.accounts.HDAccount,
                1: { id: 1, address: '0x' + '11'.repeat(20) },
              },
            },
          })
        );
        return null;
      })
      .mockImplementationOnce(async () => {
        mockStore.dispatch(restoreVaultSnapshot(vault));
        return null;
      })
      .mockResolvedValueOnce(null);

    const params =
      method === 'personal_sign'
        ? ['0x74657374', ACCOUNT]
        : [{ from: ACCOUNT, to: '0x' + '22'.repeat(20), value: '0x1' }];
    const result = request(method, CONNECTED_HOST, 2, params);
    await jest.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toBeNull();
    expect(
      jest.mocked(popupPromise).mock.calls.map(([ui]) => ui.route)
    ).toEqual([
      MethodRoute.SwitchNetwork,
      MethodRoute.ChangeActiveConnectedAccount,
      getMethodConfig(method)!.popupRoute,
    ]);
  }
);

it.each([
  [1, 'https://ethereum-rpc.publicnode.com'],
  [57, 'https://rpc.syscoin.org'],
  [5700, 'https://rpc.tanenbaum.io'],
] as const)(
  'opens a separate review for a message and a transaction on %s',
  async (chainId, url) => {
    selectNetwork(chainId, url);
    for (const [method, params] of [
      ['personal_sign', ['0x74657374', ACCOUNT]],
      [
        'eth_sendTransaction',
        [
          {
            from: ACCOUNT,
            to: '0x' + '22'.repeat(20),
            data:
              '0xa9059cbb' +
              '33'.repeat(20).padStart(64, '0') +
              '1'.padStart(64, '0'),
            value: '0x0',
          },
        ],
      ],
    ] as const) {
      jest.mocked(popupPromise).mockResolvedValueOnce(null);
      const result = request(method, CONNECTED_HOST, 2, [...params]);
      await jest.advanceTimersByTimeAsync(100);
      await expect(result).resolves.toBeNull();
      expect(popupPromise).toHaveBeenLastCalledWith(
        expect.objectContaining({
          eventName: method === 'eth_sendTransaction' ? 'txSend' : method,
          host: CONNECTED_HOST,
        })
      );
    }
    expect(popupPromise).toHaveBeenCalledTimes(2);
    await expect(
      request('eth_sendRawTransaction', CONNECTED_HOST, 2, ['0xab'])
    ).resolves.toBe('0x2a');
    expect(transport).toHaveBeenCalledWith('eth_sendRawTransaction', ['0xab']);
  }
);

it.each([
  [5757, 'https://rpc-zk.syscoin.org', undefined],
  [57057, 'https://rpc-zk.tanenbaum.io', undefined],
  [5757, 'https://custom-zk.invalid', undefined],
  [1, 'https://ethereum-rpc.publicnode.com', 'shrincs-pending'],
] as const)(
  'keeps the ECDSA approval closed for a Frame network or PQ key on %s',
  async (chainId, url, profile) => {
    selectNetwork(chainId, url, profile);
    const hosts =
      chainId === 1 ? [CONNECTED_HOST] : [CONNECTED_HOST, READ_HOST];
    const freeze = {
      to: '0x' + '33'.repeat(20),
      data: id('freeze(uint256)').slice(0, 10) + '0'.repeat(64),
    };
    for (const [method, params] of [
      [
        'eth_sendTransaction',
        [{ from: ACCOUNT, to: '0x' + '22'.repeat(20), value: '0x1' }],
      ],
      ['eth_sendTransaction', [{ from: ACCOUNT, ...freeze }]],
      ['personal_sign', ['0x74657374', ACCOUNT]],
      ['eth_signTypedData', [ACCOUNT, []]],
      ['eth_signTypedData_v3', [ACCOUNT, '{}']],
      ['eth_signTypedData_v4', [ACCOUNT, '{}']],
      [
        'wallet_sendCalls',
        [
          {
            version: '2.0.0',
            atomicRequired: true,
            from: ACCOUNT,
            chainId: '0x' + chainId.toString(16),
            calls: [{ to: '0x' + '22'.repeat(20), value: '0x1' }, freeze],
          },
        ],
      ],
    ] as const) {
      for (const host of hosts)
        await expect(
          request(method, host, 2, [...params])
        ).resolves.toMatchObject({ error: { code: 4200 } });
    }
    if (chainId !== 1) {
      for (const host of hosts)
        await expect(
          request('eth_sendRawTransaction', host, 2, ['0xab'])
        ).resolves.toMatchObject({ error: { code: 4200 } });
      for (const method of [
        'wallet_requestGuardian',
        'wallet_requestSpendingKey',
        'wallet_prepareSmartAccount',
        'eth_sign',
        'eth_signTransaction',
      ])
        await expect(
          request(method, CONNECTED_HOST, 2, [])
        ).resolves.toMatchObject({ error: { code: -32601 } });
      expect(transport).not.toHaveBeenCalled();
      transport.mockImplementation(async (method) =>
        method === 'eth_chainId' ? '0x' + chainId.toString(16) : '0x2a'
      );
      await expect(request('eth_blockNumber')).resolves.toBe('0x2a');
      await expect(
        request('eth_getBalance', READ_HOST, 1, [ACCOUNT, 'latest'])
      ).resolves.toBe('0x2a');
    }
    expect(popupPromise).not.toHaveBeenCalled();
  }
);

it('rejects a queued relay before asking to connect on zkSYS', async () => {
  selectNetwork(1, 'https://ethereum-rpc.publicnode.com');
  mockStore.dispatch(setNetworkStatus('switching'));
  const result = request('eth_sendRawTransaction', READ_HOST, 1, ['0xab']);
  selectNetwork(5757, 'https://rpc-zk.syscoin.org');
  mockStore.dispatch(setNetworkStatus('idle'));
  await jest.advanceTimersByTimeAsync(100);
  await expect(result).resolves.toMatchObject({ error: { code: 4200 } });
  expect(popupPromise).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it('rechecks zkSYS policy when a pending approval reaches its popup slot', async () => {
  selectNetwork(1, 'https://ethereum-rpc.publicnode.com');
  jest.mocked(waitForExternalWalletClosure).mockImplementationOnce(async () => {
    const { vault } = mockStore.getState();
    mockStore.dispatch(
      restoreVaultSnapshot({
        ...vault,
        activeNetwork: {
          ...vault.activeNetwork,
          chainId: 5757,
          url: 'https://rpc-zk.syscoin.org',
        },
      })
    );
  });
  await expect(
    request('personal_sign', CONNECTED_HOST, 2, ['0x74657374', ACCOUNT])
  ).resolves.toMatchObject({ error: { code: 4200 } });
  expect(popupPromise).not.toHaveBeenCalled();
});

it.each([CONNECTED_HOST, READ_HOST])(
  'rejects disabled batch signing before any popup for %s',
  async (host) => {
    selectNetwork(1, 'https://ethereum-rpc.publicnode.com');
    await expect(
      request('wallet_sendCalls', host, 1, [
        {
          version: '2.0.0',
          from: ACCOUNT,
          chainId: '0x1',
          calls: [{ to: '0x' + '22'.repeat(20), value: '0x1' }],
        },
      ])
    ).resolves.toMatchObject({ error: { code: 4200 } });
    expect(popupPromise).not.toHaveBeenCalled();
  }
);

it('rechecks the signer after an asynchronous blacklist lookup', async () => {
  selectNetwork(1, 'https://ethereum-rpc.publicnode.com');
  jest
    .mocked(blacklistService.checkAddress)
    .mockImplementationOnce(async () => {
      selectNetwork(5757, 'https://rpc-zk.syscoin.org');
      return { isBlacklisted: false, severity: 'low' };
    });
  await expect(
    request('eth_sendTransaction', CONNECTED_HOST, 2, [
      { from: ACCOUNT, to: '0x' + '22'.repeat(20), value: '0x1' },
    ])
  ).resolves.toMatchObject({ error: { code: 4200 } });
  expect(blacklistService.checkAddress).toHaveBeenCalled();
  expect(popupPromise).not.toHaveBeenCalled();
});

it('refuses a custom RPC before opening a signing popup', async () => {
  await expect(
    request('personal_sign', CONNECTED_HOST, 2, ['0x74657374', ACCOUNT])
  ).resolves.toMatchObject({ error: { code: 4200 } });
  expect(popupPromise).not.toHaveBeenCalled();
  expect(getPipelineInstance()?.getQueueLength()).toBe(0);
});

const requestEncryptionKey = (host: string, tabId: number) =>
  request('eth_getEncryptionPublicKey', host, tabId, [ACCOUNT]);

it('still serializes two popup approvals from different connected origins', async () => {
  const firstReply = deferred<null>();
  const secondReply = deferred<null>();
  jest
    .mocked(popupPromise)
    .mockReturnValueOnce(firstReply.promise)
    .mockReturnValueOnce(secondReply.promise);
  const first = requestEncryptionKey(CONNECTED_HOST, 2);
  await jest.advanceTimersByTimeAsync(100);
  const second = requestEncryptionKey(OTHER_HOST, 3);
  try {
    await flush();
    expect(popupPromise).toHaveBeenCalledTimes(1);
    expect(getPipelineInstance()?.getQueueLength()).toBe(1);
    firstReply.resolve(null);
    await jest.advanceTimersByTimeAsync(100);
    await expect(first).resolves.toBeNull();
    expect(popupPromise).toHaveBeenCalledTimes(2);
    expect(getPipelineInstance()?.getQueueLength()).toBe(0);
  } finally {
    firstReply.resolve(null);
    await jest.advanceTimersByTimeAsync(100);
    secondReply.resolve(null);
    await Promise.all([first, second]);
  }
});

it.each(['pipeline queue', 'popup delay'])(
  'retires an original connected request after grant removal and restoration during the %s',
  async (waiting) => {
    const blocking = deferred<null>();
    const windowCheck = deferred<void>();
    let first: Promise<unknown> | undefined;
    if (waiting === 'popup delay') {
      jest
        .mocked(waitForExternalWalletClosure)
        .mockReturnValueOnce(windowCheck.promise);
    }
    if (waiting === 'pipeline queue') {
      jest.mocked(popupPromise).mockReturnValueOnce(blocking.promise);
      first = requestEncryptionKey(OTHER_HOST, 3);
      await jest.advanceTimersByTimeAsync(100);
      expect(popupPromise).toHaveBeenCalledTimes(1);
    }
    jest.mocked(popupPromise).mockResolvedValueOnce('stale approval');
    const result = requestEncryptionKey(CONNECTED_HOST, 2);
    await flush();
    if (first) expect(getPipelineInstance()?.getQueueLength()).toBe(1);
    else expect(requestCoordinator.isActive()).toBe(true);
    const grant = mockStore.getState().dapp.dapps[CONNECTED_HOST];
    mockStore.dispatch(removeDApp(CONNECTED_HOST));
    mockStore.dispatch(addDApp(grant));
    blocking.resolve(null);
    windowCheck.resolve();
    await jest.advanceTimersByTimeAsync(100);
    await first;
    expect(await result).toMatchObject({ error: { code: 4001 } });
    expect(popupPromise).toHaveBeenCalledTimes(first ? 1 : 0);
  }
);

it.each(['while queued', 'after dequeue'])(
  'preserves original grant retirement across popup coordinator restart %s',
  async (when) => {
    const blocking = deferred<null>();
    const first = requestCoordinator.coordinatePopupRequest(
      {
        methodConfig: getMethodConfig('wallet_watchAsset')!,
        originalRequest: {
          host: OTHER_HOST,
          method: 'wallet_watchAsset',
          sender: {},
          type: 'METHOD_REQUEST',
        },
      },
      () => blocking.promise,
      MethodRoute.WatchAsset
    );
    await jest.advanceTimersByTimeAsync(100);
    const result = requestEncryptionKey(CONNECTED_HOST, 2);
    await flush();
    expect(getPipelineInstance()?.isCurrentlyProcessing()).toBe(true);
    if (when === 'after dequeue') {
      blocking.resolve(null);
      await first;
    }
    const grant = mockStore.getState().dapp.dapps[CONNECTED_HOST];
    mockStore.dispatch(removeDApp(CONNECTED_HOST));
    mockStore.dispatch(addDApp(grant));
    if (when === 'after dequeue') await jest.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toMatchObject({ error: { code: 4001 } });
    blocking.resolve(null);
    await first;
    expect(popupPromise).not.toHaveBeenCalled();
  }
);

it.each([false, true])(
  'batches actual message-delivered public reads, identical=%s',
  async (identical) => {
    jest.useRealTimers();
    const wire: any[] = [];
    const provider = new CustomJsonRpcProvider(
      new AbortController().signal,
      'https://offline-rpc.invalid',
      1,
      {
        fetch: async (_url, init) => {
          const body = JSON.parse(init.body as string);
          wire.push(body);
          const rows = Array.isArray(body) ? body : [body];
          const results = rows.map((row: any) => ({
            jsonrpc: '2.0',
            id: row.id,
            result: row.method === 'eth_chainId' ? '0x1' : '0x2a',
          }));
          return Response.json(Array.isArray(body) ? results : results[0]);
        },
      }
    );
    mockController.wallet.ethereumTransaction.web3Provider = provider;
    const channel = new MessageChannel();
    const reads: Promise<unknown>[] = [];
    try {
      await new Promise<void>((resolve) => {
        channel.port1.on('message', (index: number) => {
          reads.push(
            request('eth_getBalance', READ_HOST, 1, [
              `0x${(identical ? 1 : index + 1).toString(16).padStart(40, '0')}`,
              'latest',
            ])
          );
          if (reads.length === 4) resolve();
        });
        for (let index = 0; index < 4; index++)
          channel.port2.postMessage(index);
      });
      expect(await Promise.all(reads)).toEqual([
        '0x2a',
        '0x2a',
        '0x2a',
        '0x2a',
      ]);
      expect(
        wire.filter((body) =>
          (Array.isArray(body) ? body : [body]).some(
            (row) => row.method !== 'eth_chainId'
          )
        )
      ).toHaveLength(1);
      const dataWire = wire.find((body) =>
        (Array.isArray(body) ? body : [body]).some(
          (row) => row.method !== 'eth_chainId'
        )
      );
      expect(Array.isArray(dataWire) ? dataWire.length : 1).toBe(
        identical ? 1 : 4
      );
      expect(popupPromise).not.toHaveBeenCalled();
    } finally {
      channel.port1.close();
      channel.port2.close();
      provider.destroy();
      jest.useFakeTimers();
    }
  }
);

it('joins identical message events while the original RPC reply remains held', async () => {
  jest.useRealTimers();
  const started = deferred<void>();
  const reply = deferred<void>();
  const wire: any[] = [];
  const provider = new CustomJsonRpcProvider(
    new AbortController().signal,
    'https://offline-rpc.invalid',
    1,
    {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body as string);
        wire.push(body);
        const rows = Array.isArray(body) ? body : [body];
        if (rows.some((row: any) => row.method !== 'eth_chainId')) {
          started.resolve();
          await reply.promise;
        }
        const results = rows.map((row: any) => ({
          jsonrpc: '2.0',
          id: row.id,
          result: row.method === 'eth_chainId' ? '0x1' : '0x2a',
        }));
        return Response.json(Array.isArray(body) ? results : results[0]);
      },
    }
  );
  mockController.wallet.ethereumTransaction.web3Provider = provider;
  const channel = new MessageChannel();
  const reads: Promise<unknown>[] = [];
  const events = deferred<void>();
  channel.port1.on('message', () => {
    reads.push(request('eth_getBalance', READ_HOST, 1, [ACCOUNT, 'latest']));
    if (reads.length === 4) events.resolve();
  });
  try {
    channel.port2.postMessage(0);
    await started.promise;
    for (let index = 1; index < 4; index++) channel.port2.postMessage(index);
    await events.promise;
    await new Promise((resolve) => setTimeout(resolve, 8));
    expect(
      wire.filter((body) =>
        (Array.isArray(body) ? body : [body]).some(
          (row) => row.method !== 'eth_chainId'
        )
      )
    ).toHaveLength(1);
    const dataWire = wire.find((body) =>
      (Array.isArray(body) ? body : [body]).some(
        (row) => row.method !== 'eth_chainId'
      )
    );
    expect(Array.isArray(dataWire) ? dataWire.length : 1).toBe(1);
    reply.resolve();
    expect(await Promise.all(reads)).toEqual(['0x2a', '0x2a', '0x2a', '0x2a']);
    expect(
      wire.filter((body) =>
        (Array.isArray(body) ? body : [body]).some(
          (row) => row.method !== 'eth_chainId'
        )
      )
    ).toHaveLength(1);
  } finally {
    reply.resolve();
    channel.port1.close();
    channel.port2.close();
    provider.destroy();
    jest.useFakeTimers();
  }
});

it('expires endpoint identity before accepting a wrong-chain public result', async () => {
  let chain = '0x1';
  transport.mockImplementation(async (method) =>
    method === 'eth_chainId' ? chain : '0x11'
  );
  expect(
    await request('eth_getBalance', READ_HOST, 1, [ACCOUNT, 'latest'])
  ).toBe('0x11');
  expect(
    transport.mock.calls.filter(([method]) => method === 'eth_chainId')
  ).toHaveLength(1);
  expect(
    await request('eth_getBalance', READ_HOST, 1, [ACCOUNT, 'latest'])
  ).toBe('0x11');
  expect(
    transport.mock.calls.filter(([method]) => method === 'eth_chainId')
  ).toHaveLength(1);
  chain = '0x2';
  await jest.advanceTimersByTimeAsync(30001);
  expect(
    await request('eth_getBalance', READ_HOST, 1, [ACCOUNT, 'latest'])
  ).toMatchObject({ error: { code: 4901 } });
  expect(
    transport.mock.calls.filter(([method]) => method === 'eth_getBalance')
  ).toHaveLength(2);
});

it('rechecks an expired lease before publishing a held result', async () => {
  let chain = '0x1';
  const held = deferred<string>();
  const started = deferred<void>();
  transport.mockImplementation(async (method) => {
    if (method === 'eth_chainId') return chain;
    started.resolve();
    return held.promise;
  });
  const pending = request('eth_getBalance', READ_HOST, 1, [ACCOUNT, 'latest']);
  await started.promise;
  chain = '0x2';
  await jest.advanceTimersByTimeAsync(30001);
  held.resolve('0x22');
  expect(await pending).toMatchObject({ error: { code: 4901 } });
});

it('retains RPC revert bytes through the full runtime pipeline', async () => {
  const data = '0x12345678' + '00'.repeat(32);
  transport.mockImplementation(async (method) => {
    if (method === 'eth_chainId') return '0x1';
    throw Object.assign(new Error('execution reverted'), { code: 3, data });
  });
  expect(
    await request('eth_call', READ_HOST, 1, [
      { to: ACCOUNT, data: '0x12345678' },
    ])
  ).toEqual({ error: { code: 3, message: 'execution reverted', data } });
});

it('routes priority fees through the full public pipeline and BrowserProvider', async () => {
  transport.mockImplementation(async (method) => {
    if (method === 'eth_chainId') return '0x1';
    if (method === 'eth_gasPrice') return '0xb2d05e00';
    if (method === 'eth_maxPriorityFeePerGas') return '0x77359400';
    if (method === 'eth_getBlockByNumber')
      return {
        number: '0x1',
        hash: '0x' + 'aa'.repeat(32),
        parentHash: '0x' + 'bb'.repeat(32),
        timestamp: '0x1',
        nonce: '0x0000000000000000',
        difficulty: '0x0',
        gasLimit: '0x1c9c380',
        gasUsed: '0x0',
        miner: ACCOUNT,
        extraData: '0x',
        transactions: [],
        baseFeePerGas: '0x3b9aca00',
      };
    throw Error('Unexpected fee method');
  });
  expect(await request('eth_maxPriorityFeePerGas')).toBe('0x77359400');
  jest.useRealTimers();
  const provider = new BrowserProvider({
    request: async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x1';
      const result = await request(method, READ_HOST, 1, params as any[]);
      if (result?.error) throw result.error;
      return result;
    },
  });
  try {
    const fees = await provider.getFeeData();
    expect(fees.maxPriorityFeePerGas).toBe(BigInt(2000000000));
    expect(fees.maxFeePerGas).toBe(BigInt(4000000000));
  } finally {
    provider.destroy();
    jest.useFakeTimers();
  }
});

it('invalidates warm identity when a fresh control verification fails', async () => {
  let probes = 0;
  transport.mockImplementation(async (method) => {
    if (method === 'eth_chainId') {
      if (++probes === 2)
        throw Object.assign(new Error('temporarily unavailable'), {
          code: -32005,
        });
      return '0x1';
    }
    return '0x2a';
  });
  await request('eth_blockNumber');
  expect(await request('eth_newBlockFilter')).toMatchObject({
    error: { code: -32005 },
  });
  await request('eth_blockNumber');
  expect(probes).toBe(3);
  expect(
    transport.mock.calls.filter(([method]) => method === 'eth_newBlockFilter')
  ).toHaveLength(0);
});

it('releases all closed-document control slots before obsolete responses settle', async () => {
  const held = deferred<string>();
  const signals: AbortSignal[] = [];
  transport.mockImplementation(async (method, _params, options) => {
    if (method === 'eth_chainId') return '0x1';
    if (method === 'eth_newBlockFilter') {
      signals.push(options.signal);
      return held.promise;
    }
    return '0x2a';
  });
  const pending = Array.from({ length: MAX_REQUESTS_PER_ORIGIN }, () =>
    request('eth_newBlockFilter')
  );
  await flush();
  expect(signals).toHaveLength(MAX_REQUESTS_PER_ORIGIN);
  closeTab(1);
  for (const result of await Promise.all(pending))
    expect(result).toMatchObject({ error: { code: 4001 } });
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(await request('eth_blockNumber', READ_HOST, 2)).toBe('0x2a');
  held.resolve('old-filter');
});
