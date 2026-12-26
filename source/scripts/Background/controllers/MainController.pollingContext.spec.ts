import { configureStore } from '@reduxjs/toolkit';

import { createExtensionEvmNetworks } from '../../../shared/evmNetworks';
import vaultReducer, { setActiveNetwork, setIsBitcoinBased } from 'state/vault';
import vaultGlobalReducer, {
  setIsPollingUpdate,
  startSwitchNetwork,
  switchNetworkError,
  switchNetworkSuccess,
} from 'state/vaultGlobal';
import { KeyringAccountType } from 'types/network';

import MainController from './MainController';
import { CancellablePromises } from './promises/cancellablesPromises';
import * as walletHttpIdentity from './providers/walletHttpIdentity';

let mockStore: any;
jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => mockStore.getState(),
    dispatch: (action: any) => mockStore.dispatch(action),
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
jest.mock('..', () => ({
  getController: () => ({
    dapp: { handleStateChange: jest.fn().mockResolvedValue(undefined) },
  }),
  notificationManager: { cleanup: jest.fn() },
}));
jest.mock('utils/navigationState', () => ({
  ...jest.requireActual('utils/navigationState'),
  clearNavigationState: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('utils/slhDsa', () => ({
  ...jest.requireActual('utils/slhDsa'),
  cancelSLHDSAWorkerInOffscreen: jest.fn().mockResolvedValue(undefined),
  clearRuntimeSLHDSAStates: jest.fn(),
}));
jest.mock('state/vaultCache', () => ({
  ...jest.requireActual('state/vaultCache'),
  __esModule: true,
  default: {
    emergencySave: jest.fn().mockResolvedValue(undefined),
    clearCache: jest.fn(),
  },
}));

const type = KeyringAccountType.HDAccount;
const networks = createExtensionEvmNetworks();
const firstNetwork = networks[5700];
const nextNetwork = networks[57];
const deferred = () => {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const flushExecutor = () => new Promise((resolve) => setImmediate(resolve));
let controller: any;
let readBalance: jest.Mock;
let finishNetwork: () => void;
let failNetwork: (error: Error) => void;
let unlocked: boolean;

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'warn').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
  unlocked = true;
  const vault = vaultReducer(undefined, { type: 'test/init' });
  const global = vaultGlobalReducer(undefined, { type: 'test/init' });
  mockStore = configureStore({
    reducer: { vault: vaultReducer, vaultGlobal: vaultGlobalReducer },
    preloadedState: {
      vault: {
        ...vault,
        isBitcoinBased: false,
        activeAccount: { type, id: 0 },
        activeNetwork: firstNetwork,
        accounts: {
          ...vault.accounts,
          [type]: {
            0: { address: `0x${'11'.repeat(20)}`, balances: { ethereum: -1 } },
          },
        },
        accountAssets: { [type]: { 0: { ethereum: [], syscoin: [] } } },
        accountTransactions: {
          [type]: { 0: { ethereum: { 5700: [], 57: [] }, syscoin: {} } },
        },
      } as any,
      vaultGlobal: { ...global, activeSlip44: 60 },
    },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({ serializableCheck: false }),
  });
  readBalance = jest.fn();
  controller = Object.create(MainController.prototype);
  Object.assign(controller, {
    assetUpdateRequestId: 0,
    nativeBalanceRevision: 0,
    balanceLoadingRequestId: 0,
    networkRequestGeneration: 0,
    walletSessionGeneration: 0,
    activeRapidPolls: new Map(),
    targetedBalanceVersions: new Map(),
    targetedBalanceEvictions: 0,
    receiptBalanceRefresh: { cancel: jest.fn() },
    cancellablePromises: new CancellablePromises(),
    balancesManager: { utils: { getBalanceUpdatedForAccount: readBalance } },
    getActiveKeyring: () => ({
      isUnlocked: () => unlocked,
      ethereumTransaction: { web3Provider: {} },
    }),
    clearAllTimers: jest.fn(),
    lockAllKeyrings: () => {
      unlocked = false;
    },
    stopAutoLockTimer: jest.fn().mockResolvedValue(undefined),
    // Keep the real public transition/cancellation methods and reducers;
    // defer only external configuration, persistence and keyring lock I/O.
    setActiveNetworkLogic: (
      network: any,
      resolve: () => void,
      reject: (error: Error) => void
    ) => {
      mockStore.dispatch(startSwitchNetwork(network));
      finishNetwork = resolve;
      failNetwork = reject;
    },
    handleNetworkChangeSuccess: async (network: any) => {
      mockStore.dispatch(setActiveNetwork(network));
      mockStore.dispatch(switchNetworkSuccess());
    },
    handleNetworkChangeError: () => mockStore.dispatch(switchNetworkError()),
  });
});
afterEach(() => jest.restoreAllMocks());

const poll = () =>
  controller.getLatestUpdateForCurrentAccount(true, true, false, true);
const isPolling = () => mockStore.getState().vaultGlobal.isPollingUpdate;

describe('Blockbook polling during a spend', () => {
  const spendNetwork = { ...firstNetwork, kind: 'syscoin', slip44: 1 };
  const startRead = (scope: 'wallet' | 'fee', signal?: AbortSignal) => {
    const result = deferred();
    const read = controller.withOwnedUtxoRead(
      { kind: scope, url: spendNetwork.url, address: 'address', xpub: 'xpub' },
      () => undefined,
      () => result.promise,
      signal
    );
    return { result, read };
  };

  beforeEach(() => {
    jest
      .spyOn(walletHttpIdentity, 'withWalletBackend')
      .mockImplementation((_url, operation) => operation());
    mockStore.dispatch(setIsBitcoinBased(true));
    mockStore.dispatch(setActiveNetwork(spendNetwork as any));
    controller.updateUserNativeBalance = jest.fn().mockResolvedValue(undefined);
    controller.updateAssetsFromCurrentAccount = jest.fn();
    controller.updateUserTransactionsState = jest
      .fn()
      .mockResolvedValue(undefined);
  });

  it('yields automatic polls for the same endpoint and resumes after all spend reads finish', async () => {
    const first = startRead('wallet');
    const second = startRead('wallet');
    first.result.resolve('ready');
    await first.read;
    await controller.getLatestUpdateForCurrentAccount(true);
    await controller.getLatestUpdateForCurrentAccount(true, false, true);
    expect(controller.updateUserNativeBalance).not.toHaveBeenCalled();
    expect(controller.updateAssetsFromCurrentAccount).not.toHaveBeenCalled();
    expect(controller.updateUserTransactionsState).not.toHaveBeenCalled();
    expect(isPolling()).toBe(false);

    const failed = expect(second.read).rejects.toThrow('Funding read failed');
    second.result.reject(new Error('Funding read failed'));
    await failed;
    await controller.getLatestUpdateForCurrentAccount(true);
    expect(controller.updateUserNativeBalance).toHaveBeenCalledTimes(1);
    expect(controller.updateAssetsFromCurrentAccount).toHaveBeenCalledTimes(1);
    expect(controller.updateUserTransactionsState).toHaveBeenCalledTimes(1);
  });

  it('keeps manual and other-network refreshes available, and releases immediately on cancel', async () => {
    const approval = new AbortController();
    const spend = startRead('wallet', approval.signal);
    await controller.getLatestUpdateForCurrentAccount(false, true);
    expect(controller.updateUserNativeBalance).toHaveBeenCalledTimes(1);
    mockStore.dispatch(
      setActiveNetwork({ ...spendNetwork, url: nextNetwork.url } as any)
    );
    await controller.getLatestUpdateForCurrentAccount(true);
    expect(controller.updateUserNativeBalance).toHaveBeenCalledTimes(2);
    mockStore.dispatch(setActiveNetwork(spendNetwork as any));
    approval.abort();
    await controller.getLatestUpdateForCurrentAccount(true);
    expect(controller.updateUserNativeBalance).toHaveBeenCalledTimes(3);
    const stopped = expect(spend.read).rejects.toThrow();
    spend.result.resolve('cancelled');
    await stopped;
  });

  it('allows automatic polls alongside an ordinary fee read', async () => {
    const fee = startRead('fee');
    await controller.getLatestUpdateForCurrentAccount(true);
    expect(controller.updateUserNativeBalance).toHaveBeenCalledTimes(1);
    fee.result.resolve('ready');
    await fee.read;
  });
});

it('clears its current early return when no polling owner has been initialized', async () => {
  expect(controller.latestUpdate).toBeUndefined();
  mockStore.dispatch(setIsPollingUpdate(true));
  unlocked = false;
  await controller.getLatestUpdateForCurrentAccount(false, true, false, true);
  expect(isPolling()).toBe(false);
  expect(readBalance).not.toHaveBeenCalled();
});

it.each(['success', 'error'])(
  'releases polling after the current read returns %s',
  async (outcome) => {
    const result = deferred();
    readBalance.mockReturnValue(result.promise);
    const request = poll();
    expect(isPolling()).toBe(true);
    if (outcome === 'success') result.resolve('2');
    else result.reject(new Error('Current read failed'));
    await request;
    expect(isPolling()).toBe(false);
  }
);

it('releases a cancelled poll when the replacement network fails without another refresh', async () => {
  const old = deferred();
  readBalance.mockReturnValue(old.promise);
  const request = poll();
  expect(isPolling()).toBe(true);
  const switching = controller.setActiveNetwork(nextNetwork);
  const failure = expect(switching).rejects.toThrow('Replacement RPC failed');
  failNetwork(new Error('Replacement RPC failed'));
  await failure;
  await request;
  expect(mockStore.getState().vaultGlobal.networkStatus).toBe('error');
  expect(isPolling()).toBe(false);
  old.resolve('99');
  await flushExecutor();
});

it('releases an old poll after the real lock path without a replacement refresh', async () => {
  const old = deferred();
  readBalance.mockReturnValue(old.promise);
  const request = poll();
  expect(isPolling()).toBe(true);
  controller.lock();
  old.resolve('99');
  await request;
  expect(unlocked).toBe(false);
  expect(isPolling()).toBe(false);
});

it('does not clear a newer current poll when an older same-context poll finishes', async () => {
  const old = deferred();
  const current = deferred();
  readBalance
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise);
  const previous = poll();
  const latest = poll();
  old.resolve('1');
  await previous;
  expect(isPolling()).toBe(true);
  current.resolve('2');
  await latest;
  expect(isPolling()).toBe(false);
});

it('preserves a pending new-network poll until its own read settles', async () => {
  const old = deferred();
  const overwritten = deferred();
  const current = deferred();
  readBalance
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(overwritten.promise)
    .mockReturnValueOnce(current.promise);
  const previous = poll();
  const replaced = controller
    .updateUserNativeBalance({
      activeAccount: mockStore.getState().vault.activeAccount,
      activeNetwork: firstNetwork,
      isBitcoinBased: false,
      isPolling: true,
    })
    .catch(() => undefined);
  const switching = controller.setActiveNetwork(nextNetwork);
  finishNetwork();
  await switching;
  await replaced;
  const latest = poll();
  old.resolve('99');
  await previous;
  expect(mockStore.getState().vault.activeNetwork.chainId).toBe(
    nextNetwork.chainId
  );
  expect(isPolling()).toBe(true);
  current.resolve('2');
  await latest;
  expect(isPolling()).toBe(false);
  overwritten.resolve('99');
  await flushExecutor();
});
