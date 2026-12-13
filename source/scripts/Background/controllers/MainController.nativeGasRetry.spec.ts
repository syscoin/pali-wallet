import { RpcResponseIntegrityError } from '@sidhujag/sysweb3-keyring/cjs/providers';
import { EthereumTransactions } from '@sidhujag/sysweb3-keyring/cjs/transactions/ethereum';
import { Wallet } from 'ethers/wallet';

import { EVM_NETWORK_DEFINITIONS } from '../../../shared/evmNetworks';
import { createRpcReadCapabilitiesOwner } from '../../../shared/rpcReadCapabilities';
import { BigNumber } from 'utils/ethersV6Compat';
import { getWalletNavigationScope } from 'utils/navigationState';

import MainController from './MainController';

jest.mock('..', () => ({
  getController: jest.fn(),
  notificationManager: { cleanup: jest.fn() },
}));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  EthereumTransactions: jest.requireActual(
    '@sidhujag/sysweb3-keyring/cjs/transactions/ethereum'
  ).EthereumTransactions,
  KeyringManager: jest.fn(() => {
    throw new Error('Keyring construction forbidden');
  }),
  CustomJsonRpcProvider: jest.fn((signal: AbortSignal) => {
    const provider = {
      signal,
      destroy: jest.fn(),
      estimateGas: jest.fn(
        (tx: any) =>
          new Promise((resolve, reject) => {
            const aborted = () =>
              reject(new DOMException('Aborted', 'AbortError'));
            signal.addEventListener('abort', aborted, { once: true });
            if (signal.aborted) aborted();
            else Promise.resolve(mockEstimate(tx)).then(resolve, reject);
          })
      ),
    };
    mockFreshProviders.push(provider);
    return provider;
  }),
  PsbtUtils: {},
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => mockState,
    subscribe: (listener: () => void) => {
      mockListeners.add(listener);
      return () => mockListeners.delete(listener);
    },
    dispatch: jest.fn(() => {
      throw new Error('State mutation forbidden');
    }),
  },
}));
let mockState: any;
let mockEstimate: jest.Mock;
let mockFreshProviders: any[];
const mockListeners = new Set<() => void>();
const signer = new Wallet('0x' + '1'.padStart(64, '0'));
const ADDRESS = signer.address;
const TO = '0x2222222222222222222222222222222222222222';
const tx = { from: ADDRESS, to: TO, value: '0x1', data: '0x' };
const deferred = () => {
  let resolve!: (value: any) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
let wallet: any, keyring: any, sdk: EthereumTransactions, originalProvider: any;
let unlocked: boolean;
let readSecrets: jest.Mock;
const run = (input = tx, scope = getWalletNavigationScope()) =>
  wallet.getFreshNativeEvmGasLimit(input, scope);

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation();
  jest.spyOn(global, 'fetch').mockImplementation(async () => {
    throw new Error('Network forbidden');
  });
  mockState = {
    vault: {
      isBitcoinBased: false,
      activeNetwork: {
        ...EVM_NETWORK_DEFINITIONS.find(
          ({ network }) => network.chainId === 5700
        )!.network,
      },
      activeAccount: { type: 'HDAccount', id: 0 },
      accounts: {
        HDAccount: {
          0: {
            address: ADDRESS,
            xpub: signer.signingKey.publicKey,
            xprv: 'fixture ciphertext',
          },
        },
      },
    },
    vaultGlobal: {
      activeSlip44: 60,
      networkStatus: 'connected',
      isSwitchingAccount: false,
    },
  };
  mockEstimate = jest.fn().mockResolvedValue(BigNumber.from(21000));
  mockFreshProviders = [];
  unlocked = true;
  readSecrets = jest.fn(() => {
    throw new Error('Signing forbidden');
  });
  originalProvider = {
    signal: new AbortController().signal,
    estimateGas: jest.fn(() => {
      throw new Error('Shared provider must stay untouched');
    }),
  };
  sdk = new EthereumTransactions(
    () => mockState.vault.activeNetwork,
    readSecrets,
    readSecrets as any,
    undefined as never,
    undefined as never,
    () => () => undefined,
    null
  );
  Object.defineProperty(sdk, 'web3Provider', { get: () => originalProvider });
  sdk.setGasOverrides({ minGasLimit: '35000' });
  keyring = { ethereumTransaction: sdk, isUnlocked: () => unlocked };
  wallet = Object.create(MainController.prototype);
  wallet.rpcReadCapabilities = createRpcReadCapabilitiesOwner();
  wallet.getActiveKeyring = () => keyring;
  wallet.getWalletSetupStatus = () => undefined;
  wallet.isUnlocked = () => unlocked;
  wallet.walletSessionGeneration = 11;
  wallet.walletStateGeneration = 19;
  wallet.isResettingWallet = false;
});
afterEach(() => {
  expect(mockListeners.size).toBe(0);
  expect(readSecrets).not.toHaveBeenCalled();
  expect(originalProvider.estimateGas).not.toHaveBeenCalled();
  for (const provider of mockFreshProviders)
    expect(provider.destroy).toHaveBeenCalledTimes(1);
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('uses the same SDK floor and exact tx through a fresh read-only provider', async () => {
  await expect(run()).resolves.toEqual(BigNumber.from(35000));
  expect(mockFreshProviders).toHaveLength(1);
  expect(mockEstimate).toHaveBeenCalledWith(tx);
  expect(sdk.web3Provider).toBe(originalProvider);
});
it('captures a type2 fee review through the controller after allocating its nonce', async () => {
  jest.useRealTimers();
  const provider = {
    signal: new AbortController().signal,
    verifyConfiguredChainId: jest.fn().mockResolvedValue(undefined),
    send: jest.fn().mockResolvedValue({
      number: '0x1',
      hash: '0x' + 'ab'.repeat(32),
      gasLimit: '0x100000',
      baseFeePerGas: '0x1',
    }),
  };
  wallet.captureFreshEvmRead = jest.fn(() => ({
    network: mockState.vault.activeNetwork,
    overrides: {},
    assertCurrent: () => undefined,
    run: (work: (read: typeof provider) => Promise<unknown>) => work(provider),
  }));
  wallet.inspectOrdinaryEvmNonce = jest.fn().mockResolvedValue({
    nonce: 3,
    canonicalBlock: { number: '0x1', hash: '0x' + 'ab'.repeat(32) },
  });
  const result = await wallet.captureNativeEvmFeeReview(
    {
      ...tx,
      gasLimit: '25200',
      maxFeePerGas: '10',
      maxPriorityFeePerGas: '1',
    },
    false,
    '252000',
    getWalletNavigationScope()
  );
  expect(result.review.transaction).toEqual({
    from: ADDRESS,
    to: TO,
    chainId: '5700',
    value: '1',
    data: '0x',
    gasLimit: '25200',
    type: 2,
    accessList: [],
    maxFeePerGas: '10',
    maxPriorityFeePerGas: '1',
    nonce: '3',
  });
  expect(wallet.inspectOrdinaryEvmNonce).toHaveBeenCalledTimes(1);
  expect(wallet.inspectOrdinaryEvmNonce.mock.calls[0][2]).toEqual({
    reviewed: undefined,
    quotePhase: {
      provider: expect.objectContaining({
        withReadPhase: expect.any(Function),
      }),
      block: {
        number: '1',
        hash: '0x' + 'ab'.repeat(32),
        gasLimit: BigInt(0x100000),
        baseFee: BigInt(1),
      },
    },
  });
  expect(provider.verifyConfiguredChainId).toHaveBeenCalledTimes(2);
  expect(
    provider.send.mock.calls.map(([method, params]) => [method, params])
  ).toEqual([
    ['eth_getBlockByNumber', ['latest', false]],
    ['eth_getBlockByNumber', ['0x1', false]],
  ]);
});
it('uses the same SDK20 percent buffer above the configured floor', async () => {
  mockEstimate.mockResolvedValue(BigNumber.from(50000));
  await expect(run()).resolves.toEqual(BigNumber.from(60000));
});
it('refuses a failed estimate without issuing a synthetic fallback quote', async () => {
  mockEstimate.mockRejectedValue(new Error('Ordinary estimate unavailable'));
  await expect(run()).rejects.toThrow('Ordinary estimate unavailable');
  expect(mockEstimate).toHaveBeenCalledTimes(1);
  mockEstimate
    .mockClear()
    .mockRejectedValue(new RpcResponseIntegrityError('Bad correlation', false));
  await expect(run()).rejects.toHaveProperty(
    'code',
    'SYSWEB3_RPC_RESPONSE_INVALID'
  );
  expect(mockEstimate).toHaveBeenCalledTimes(1);
});
it.each(['0x1', '0x100', '0x10000'])(
  'retains exact refined MAX estimate value %s',
  async (value) => {
    await run({ ...tx, value });
    expect(mockEstimate).toHaveBeenLastCalledWith({ ...tx, value });
  }
);
it.each([
  'account',
  'network',
  'slip44',
  'session',
  'state',
  'keyring',
  'provider',
  'locked',
  'reset',
  'overrides',
])('rejects stale %s before publishing the quote', async (change) => {
  const pending = deferred();
  mockEstimate.mockReturnValue(pending.promise);
  const result = run();
  const rejection = expect(result).rejects.toBeDefined();
  await flush();
  if (change === 'account')
    mockState.vault.activeAccount = { type: 'HDAccount', id: 1 };
  if (change === 'network')
    mockState.vault.activeNetwork.url = 'https://other.invalid';
  if (change === 'slip44') mockState.vaultGlobal.activeSlip44 = 1;
  if (change === 'session') wallet.walletSessionGeneration++;
  if (change === 'state') wallet.walletStateGeneration++;
  if (change === 'keyring') keyring = { ...keyring };
  if (change === 'provider')
    originalProvider = {
      ...originalProvider,
      signal: new AbortController().signal,
    };
  if (change === 'locked') unlocked = false;
  if (change === 'reset') wallet.isResettingWallet = true;
  if (change === 'overrides') sdk.setGasOverrides({ minGasLimit: '45000' });
  for (const notify of mockListeners) notify();
  pending.resolve(BigNumber.from(21000));
  await rejection;
});
it('aborts on the existing provider lifecycle and disposes without a quote', async () => {
  const lifetime = new AbortController();
  originalProvider.signal = lifetime.signal;
  mockEstimate.mockReturnValue(new Promise(() => undefined));
  const result = run();
  const rejection = expect(result).rejects.toBeDefined();
  await flush();
  lifetime.abort();
  await rejection;
});
it('keeps the10second boundary and never automatically starts another SDK invocation', async () => {
  mockEstimate.mockReturnValue(new Promise(() => undefined));
  const result = run();
  const rejection = expect(result).rejects.toBeDefined();
  await flush();
  await jest.advanceTimersByTimeAsync(9999);
  expect(mockFreshProviders).toHaveLength(1);
  expect(mockFreshProviders[0].signal.aborted).toBe(false);
  await jest.advanceTimersByTimeAsync(1);
  await rejection;
  expect(mockFreshProviders[0].signal.aborted).toBe(true);
  expect(mockEstimate).toHaveBeenCalledTimes(1);
});
it.each([
  [{ ...tx, from: TO }, undefined],
  [{ ...tx, data: '0x1234' }, undefined],
  [tx, { account: 'old', network: 'old' }],
])(
  'rejects inadmissible retry before constructing a reader',
  async (input, scope) => {
    await expect(run(input as typeof tx, scope as any)).rejects.toBeDefined();
    expect(mockFreshProviders).toHaveLength(0);
  }
);

it('preserves no-override success25200 and rejects a failed estimate', async () => {
  sdk.setGasOverrides({});
  await expect(run()).resolves.toEqual(BigNumber.from(25200));
  mockEstimate.mockRejectedValue(new Error('Ordinary estimate unavailable'));
  await expect(run()).rejects.toThrow('Ordinary estimate unavailable');
});

it.each(['account', 'network'])(
  'keeps %s A-to-B-to-A invalidation sticky',
  async (change) => {
    const pending = deferred();
    mockEstimate.mockReturnValue(pending.promise);
    const result = run();
    const rejected = expect(result).rejects.toBeDefined();
    await flush();
    const beforeAccount = mockState.vault.activeAccount;
    const beforeNetwork = mockState.vault.activeNetwork;
    if (change === 'account')
      mockState.vault.activeAccount = { type: 'HDAccount', id: 1 };
    else
      mockState.vault.activeNetwork = {
        ...beforeNetwork,
        url: 'https://other.invalid',
      };
    for (const notify of mockListeners) notify();
    expect(mockFreshProviders[0].signal.aborted).toBe(true);
    mockState.vault.activeAccount = beforeAccount;
    mockState.vault.activeNetwork = beforeNetwork;
    for (const notify of mockListeners) notify();
    pending.resolve(BigNumber.from(21000));
    await rejected;
  }
);

it('fails closed without the installed SDK gas-policy accessor', async () => {
  Object.defineProperty(sdk, 'getGasOverrides', { value: undefined });
  await expect(run()).rejects.toThrow('SDK gas policy is unavailable');
  expect(mockFreshProviders).toHaveLength(0);
});
it('fails closed when an incompatible accessor returns a pending policy', async () => {
  Object.defineProperty(sdk, 'getGasOverrides', {
    value: () => Promise.resolve({}),
  });
  await expect(run()).rejects.toThrow('SDK gas policy is unavailable');
  expect(mockFreshProviders).toHaveLength(0);
});

it.each(['resolve', 'reject'])(
  'consumes and refuses a %s thenable with its original receiver',
  async (outcome) => {
    let receiverMatched = false;
    const policy = {
      then(
        resolve: (value: unknown) => void,
        reject: (reason: unknown) => void
      ) {
        receiverMatched = this === policy;
        if (outcome === 'resolve') resolve({});
        else reject(new Error('Async policy failed'));
      },
    };
    Object.defineProperty(sdk, 'getGasOverrides', {
      value: function (this: EthereumTransactions) {
        expect(this).toBe(sdk);
        return policy;
      },
    });
    await expect(run()).rejects.toThrow('SDK gas policy is unavailable');
    await flush();
    expect(receiverMatched).toBe(true);
    expect(mockFreshProviders).toHaveLength(0);
  }
);

it('consumes a rejected async policy without an unhandled rejection', async () => {
  const unhandled = jest.fn();
  process.on('unhandledRejection', unhandled);
  try {
    Object.defineProperty(sdk, 'getGasOverrides', {
      value: async function (this: EthereumTransactions) {
        expect(this).toBe(sdk);
        throw new Error('Async policy failed');
      },
    });
    await expect(run()).rejects.toThrow('SDK gas policy is unavailable');
    await jest.advanceTimersByTimeAsync(0);
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
    expect(mockFreshProviders).toHaveLength(0);
  } finally {
    process.removeListener('unhandledRejection', unhandled);
  }
});
