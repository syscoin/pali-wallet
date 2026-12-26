/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { randomUUID } from 'crypto';
import { Wallet } from 'ethers/wallet';
import React from 'react';

import { EVM_NETWORK_DEFINITIONS } from '../../shared/evmNetworks';
import { createRpcReadCapabilitiesOwner } from '../../shared/rpcReadCapabilities';
import { EvmSignedRecords } from '../../wallet/evmSignedRecords';
import MainController from 'scripts/Background/controllers/MainController';
import { BigNumber } from 'utils/ethersV6Compat';

import { SendConfirm } from './Confirm';

const { EthereumTransactions } = jest.requireActual(
  '@sidhujag/sysweb3-keyring/cjs/transactions/ethereum'
);
const mockEmitter = jest.fn();
let mockEstimateProvider: any;
let mockFreshProviders: any[] = [];
const mockAuth = {
  isUnlocked: true,
  isLoading: false,
  connectionUnavailable: false,
};
const mockScope = { account: 'fee-account', network: 'fee-network' };
const signer = new Wallet('0x' + '1'.padStart(64, '0'));
const networkFor = (chainId: number) =>
  EVM_NETWORK_DEFINITIONS.find(({ network }) => network.chainId === chainId)!
    .network;
const mockState: any = {
  vault: {
    activeNetwork: networkFor(5700),
    isBitcoinBased: false,
    activeAccount: { type: 'HDAccount', id: 0 },
    accounts: {
      HDAccount: {
        0: {
          id: 0,
          address: signer.address,
          xpub: signer.signingKey.publicKey,
          xprv: 'fixture ciphertext',
          balances: { ethereum: '100' },
        },
      },
    },
    accountTransactions: {},
  },
  vaultGlobal: {
    activeSlip44: 60,
    networkStatus: 'connected',
    isSwitchingAccount: false,
  },
  price: { fiat: { asset: 'USD' } },
};
const mockLocation: any = {
  key: 'fee-capability',
  pathname: '/send/confirm',
  state: {
    submissionStarted: false,
    walletScope: mockScope,
    tx: {
      sender: signer.address,
      receivingAddress: '0x2222222222222222222222222222222222222222',
      amount: '1',
      transactionType: 'NATIVE_ETH',
      defaultGasLimit: 21000,
    },
  },
};
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState, subscribe: () => () => undefined },
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn((signal: AbortSignal) => {
    const reader = { ...mockEstimateProvider, signal, destroy: jest.fn() };
    mockFreshProviders.push(reader);
    return reader;
  }),
  EthereumTransactions: jest.requireActual(
    '@sidhujag/sysweb3-keyring/cjs/transactions/ethereum'
  ).EthereumTransactions,
  PsbtUtils: {},
}));
jest.mock('scripts/Background', () => ({
  getController: jest.fn(),
  notificationManager: { cleanup: jest.fn() },
}));
jest.mock('utils/syscoinPsbtValues', () => ({}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('react-router-dom', () => ({ useLocation: () => mockLocation }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('hooks/index', () => ({
  useUtils: () => ({
    alert: { error: jest.fn(), success: jest.fn(), info: jest.fn() },
    navigate: jest.fn(),
    useCopyClipboard: () => [false, jest.fn()],
  }),
  usePrice: () => ({ getFiatAmount: () => null }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockEmitter, ...mockAuth }),
}));
jest.mock('hooks/controllerStatus', () => ({
  getControllerStatus: () => mockAuth,
}));
jest.mock('state/vault/selectors', () => ({
  selectEnsNameToAddress: () => ({}),
  selectValidEnsCache: () => ({}),
}));
jest.mock('components/Icon/Icon', () => ({ LoadingSvg: () => <svg /> }));
jest.mock('components/index', () => ({
  Button: jest.requireActual('components/Button/Button').Button,
  Icon: ({ name }: any) => <span>{name}</span>,
  Tooltip: ({ children }: any) => <>{children}</>,
  IconButton: ({ children, onClick }: any) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  DeviceWaitingBanner: () => null,
}));
jest.mock('components/Loading', () => ({ PqSigningOverlay: () => null }));
jest.mock('components/TransactionDetails', () => ({
  SyscoinTransactionDetailsFromPSBT: () => null,
}));
jest.mock('./components', () => ({ PriorityBar: () => null }));
jest.mock('utils/index', () => ({
  ellipsis: (value: string) => value,
  truncate: (value: string) => value,
  logError: jest.fn(),
  removeScientificNotation: (value: any) =>
    jest
      .requireActual('utils/removeScientificNotation')
      .removeScientificNotation(value),
  omitTransactionObjectData: (value: any) => value,
  INITIAL_FEE: {},
  SYSCOIN_PSBT_VERIFICATION_TIMEOUT_MS: 30000,
}));
jest.mock('utils/navigationState', () => ({
  clearTransactionNavigationState: jest.fn(),
  getTransactionReturnContext: () => undefined,
  getWalletNavigationScope: () => mockScope,
  navigateBack: jest.fn(),
}));
jest.mock('utils/errorHandling', () => ({
  handleTransactionError: () => false,
}));
jest.mock('utils/smartAccount', () => ({
  ...jest.requireActual('utils/smartAccount'),
  getSmartAccountLocalOwnerContexts: () => [],
  prepareSmartAccountFeeQuote: jest.fn(),
  signAndSubmitSmartAccountExecutions: jest.fn(),
}));
jest.mock('utils/validations', () => ({
  getErc20Abi: jest.fn(),
  getErc721Abi: jest.fn(),
  getErc1155Abi: jest.fn(),
}));

const previousGlobals = {
  ResizeObserver: globalThis.ResizeObserver,
  MessageChannel: globalThis.MessageChannel,
  matchMedia: window.matchMedia,
};
let sdk: any;
let provider: any;
let wallet: any;
let capability: ReturnType<typeof deferred> | undefined;
let london: boolean;
const block = () => ({
  number: '0x64',
  hash: '0x' + 'ab'.repeat(32),
  gasLimit: BigNumber.from(30000000),
  ...(london ? { baseFeePerGas: BigNumber.from(1000000000) } : {}),
});
function deferred() {
  let resolve!: (value: any) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { resolve, reject, promise };
}
const confirm = () => screen.getByRole('button', { name: 'buttons.confirm' });
const renderConfirm = async () => {
  await act(async () => {
    render(<SendConfirm />);
  });
};
const advance = (ms = 600) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

const originalRandomUUID = Object.getOwnPropertyDescriptor(
  globalThis.crypto,
  'randomUUID'
);
beforeAll(() => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: randomUUID,
  });
  globalThis.ResizeObserver = class {
    observe() {
      return undefined;
    }
    unobserve() {
      return undefined;
    }
    disconnect() {
      return undefined;
    }
  } as typeof ResizeObserver;
  globalThis.MessageChannel = class {
    port1 = { onmessage: undefined as (() => void) | undefined };
    port2 = {
      postMessage: () => queueMicrotask(() => this.port1.onmessage?.()),
    };
  } as any;
  window.matchMedia = jest.fn(() => ({
    matches: false,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as any;
});
afterAll(() => {
  if (originalRandomUUID)
    Object.defineProperty(globalThis.crypto, 'randomUUID', originalRandomUUID);
  else delete (globalThis.crypto as Partial<Crypto>).randomUUID;
  globalThis.ResizeObserver = previousGlobals.ResizeObserver;
  globalThis.MessageChannel = previousGlobals.MessageChannel;
  window.matchMedia = previousGlobals.matchMedia;
});
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation();
  capability = undefined;
  mockFreshProviders = [];
  london = false;
  mockState.vault.activeNetwork = networkFor(5700);
  mockLocation.key += '-next';
  delete mockLocation.state.tx.cachedGasData;
  window.history.replaceState(null, '', '/');
  provider = {
    signal: new AbortController().signal,
    getGasPrice: jest.fn().mockResolvedValue(BigNumber.from(1000000000)),
    getBlock: jest.fn(async () => block()),
    estimateGas: jest.fn().mockResolvedValue(BigNumber.from(21000)),
    verifyConfiguredChainId: jest.fn().mockResolvedValue(undefined),
    send: jest.fn(async function (
      this: unknown,
      method: string,
      params: unknown[]
    ) {
      if (method === 'eth_getBlockByNumber') {
        expect(['latest', '0x64']).toContain(params[0]);
        expect(params[1]).toBe(false);
        // Only the primary provider's capability probe is delayed or failed.
        // Independent canonical-state reads still receive a coherent header.
        if (this === provider) return capability?.promise ?? block();
        const header = block();
        return {
          ...header,
          gasLimit: '0x' + header.gasLimit.toBigInt().toString(16),
          ...(header.baseFeePerGas
            ? {
                baseFeePerGas:
                  '0x' + header.baseFeePerGas.toBigInt().toString(16),
              }
            : {}),
        };
      }
      if (method === 'eth_maxPriorityFeePerGas') return '0x3b9aca00';
      if (method === 'eth_getTransactionCount' || method === 'eth_getBalance') {
        expect(params[0]).toBe(mockLocation.state.tx.sender);
        expect(['0x64', 'pending']).toContain(params[1]);
        return method === 'eth_getTransactionCount'
          ? '0x0'
          : '0x56bc75e2d63100000';
      }
      throw new Error(`Unexpected RPC ${method}`);
    }),
  };
  mockEstimateProvider = provider;
  const rejectSigning = () => {
    throw new Error('Signing is not allowed in this test');
  };
  sdk = new EthereumTransactions(
    () => mockState.vault.activeNetwork,
    rejectSigning,
    () => ({
      ...mockState.vault,
      activeAccountType: 'HDAccount',
      activeAccountId: 0,
    }),
    undefined,
    undefined,
    rejectSigning,
    null
  );
  Object.defineProperty(sdk, 'web3Provider', { get: () => provider });
  wallet = Object.create(MainController.prototype);
  wallet.rpcReadCapabilities = createRpcReadCapabilitiesOwner();
  const keyring = {
    ethereumTransaction: sdk,
    getPrivateRecordProfileId: async () => '0x' + '55'.repeat(32),
    isUnlocked: () => true,
  };
  const records = new EvmSignedRecords({
    read: async () => undefined,
    compareAndSet: async () => {
      throw Error('A fee review cannot write a signed record');
    },
  });
  wallet.getActiveKeyring = () => keyring;
  wallet.getRetainedEvmRecords = () => records;
  wallet.getWalletSetupStatus = () => undefined;
  wallet.isUnlocked = () => true;
  wallet.walletSessionGeneration = 0;
  wallet.walletStateGeneration = 0;
  mockEmitter.mockImplementation(async (path: string[], args: any[] = []) => {
    let target: any = { wallet };
    for (const key of path.slice(0, -1)) target = target[key];
    return target[path[path.length - 1]](...args);
  });
});
afterEach(() => {
  sdk?._web3Provider?.destroy();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('waits for a slow legacy capability read before interpreting actual SDK legacy fees', async () => {
  capability = deferred();
  const fees = await sdk.getFeeDataWithDynamicMaxPriorityFeePerGas();
  expect(fees.gasPrice.toString()).toBe('1000000000');
  expect(fees.maxFeePerGas.isZero()).toBe(true);
  expect(fees.maxPriorityFeePerGas.isZero()).toBe(true);
  await renderConfirm();
  await advance();
  expect(confirm()).toBeDisabled();
  await act(async () => capability!.resolve(block()));
  await advance();
  expect(screen.queryByText('send.unableToLoad')).toBeNull();
  expect(confirm()).toBeEnabled();
  expect(mockEmitter).toHaveBeenCalledWith([
    'wallet',
    'ethereumTransaction',
    'getRecommendedGasPrice',
  ]);
});

it('keeps a fast legacy capability and its ordinary SDK quote usable', async () => {
  await renderConfirm();
  await advance();
  expect(screen.queryByText('send.unableToLoad')).toBeNull();
  expect(confirm()).toBeEnabled();
  expect(provider.estimateGas).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  'waits for modern capability before using a quote (prefetched: %s)',
  async (prefetched) => {
    london = true;
    // Slow capability reads require distinct cold entries in useEIP1559.
    mockState.vault.activeNetwork = networkFor(prefetched ? 1 : 57057);
    capability = deferred();
    if (prefetched) {
      mockLocation.state.tx.cachedGasData = {
        maxFeePerGas: '0xb2d05e00',
        maxPriorityFeePerGas: '0x3b9aca00',
      };
    }
    await renderConfirm();
    expect(confirm()).toBeDisabled();
    await advance();
    expect(confirm()).toBeDisabled();
    expect(provider.getGasPrice).not.toHaveBeenCalled();
    expect(provider.estimateGas).not.toHaveBeenCalled();
    await act(async () => capability!.resolve(block()));
    await advance();
    expect(screen.queryByText('send.unableToLoad')).toBeNull();
    expect(confirm()).toBeEnabled();
  }
);

it('keeps a fast modern capability and its ordinary SDK quote usable', async () => {
  london = true;
  mockState.vault.activeNetwork = networkFor(5757);
  await renderConfirm();
  await advance();
  expect(screen.queryByText('send.unableToLoad')).toBeNull();
  expect(confirm()).toBeEnabled();
  expect(provider.getGasPrice).toHaveBeenCalledTimes(1);
  expect(provider.estimateGas).toHaveBeenCalledTimes(1);
});

it('retains the existing legacy fallback when the capability RPC fails', async () => {
  mockState.vault.activeNetwork = networkFor(57);
  capability = deferred();
  await renderConfirm();
  await act(async () =>
    capability!.reject(new Error('Synthetic block RPC failure'))
  );
  await advance();
  expect(screen.queryByText('send.unableToLoad')).toBeNull();
  expect(confirm()).toBeEnabled();
  expect(mockEmitter).toHaveBeenCalledWith([
    'wallet',
    'ethereumTransaction',
    'getRecommendedGasPrice',
  ]);
});

it('retains a fee transport error and recovers only after an explicit retry', async () => {
  london = true;
  mockState.vault.activeNetwork = networkFor(5757);
  provider.getGasPrice.mockRejectedValueOnce(
    new Error('Synthetic fee RPC failure')
  );
  await renderConfirm();
  await advance();
  expect(screen.getAllByText('send.unableToLoad').length).toBeGreaterThan(0);
  expect(confirm()).toBeDisabled();
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'reload' })[0]);
  });
  await advance();
  expect(screen.queryByText('send.unableToLoad')).toBeNull();
  expect(confirm()).toBeEnabled();
  expect(mockEmitter).toHaveBeenCalledWith(
    ['wallet', 'getFreshNativeEvmGasLimit'],
    [
      {
        data: '0x',
        from: mockLocation.state.tx.sender,
        to: mockLocation.state.tx.receivingAddress,
        value: BigNumber.from(10).pow(18).toHexString(),
      },
      mockScope,
    ]
  );
  expect(provider.send).toHaveBeenCalledWith('eth_getTransactionCount', [
    mockLocation.state.tx.sender,
    '0x64',
  ]);
  expect(provider.send).toHaveBeenCalledWith('eth_getTransactionCount', [
    mockLocation.state.tx.sender,
    'pending',
  ]);
  expect(mockFreshProviders).toHaveLength(2);
  for (const reader of mockFreshProviders)
    expect(reader.destroy).toHaveBeenCalledTimes(1);
});

it('refuses approval when the independent canonical block read fails', async () => {
  const send = provider.send.getMockImplementation();
  provider.send.mockImplementation(async function (
    this: unknown,
    method: string,
    params: unknown[]
  ) {
    if (this !== provider && method === 'eth_getBlockByNumber')
      throw new Error('Synthetic canonical block failure');
    return send.call(this, method, params);
  });
  await renderConfirm();
  await advance();
  expect(screen.getAllByText('send.unableToLoad').length).toBeGreaterThan(0);
  expect(confirm()).toBeDisabled();
});
