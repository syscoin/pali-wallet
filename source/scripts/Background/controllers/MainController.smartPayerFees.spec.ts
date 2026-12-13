/** @jest-environment node */
jest.mock('..', () => ({ getController: jest.fn(), notificationManager: {} }));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
}));
jest.mock('@sidhujag/sysweb3-keyring/cjs/evm-fees.js', () => ({
  ...jest.requireActual('@sidhujag/sysweb3-keyring/cjs/evm-fees.js'),
  getEvmFeeData: async (provider) => {
    const { baseFeePerGas } = await provider.getBlock();
    return {
      gasPrice: BigInt(3),
      maxFeePerGas: mockSettingsFeePerGas,
      maxPriorityFeePerGas: mockSettingsPriorityFee,
      ...(baseFeePerGas === null ? {} : { baseFeePerGas }),
    };
  },
}));
jest.mock('utils/evmCallBlacklist', () => ({
  getBlacklistTargetsForEvmCallWithContractType: jest.fn(async () => []),
}));
jest.mock('utils/navigationState', () => ({
  getWalletNavigationScope: () => ({
    account: String(mockState.vault.activeAccount.id),
    network: mockState.vault.activeNetwork.url,
  }),
  clearTransactionNavigationState: jest.fn(async () => undefined),
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => mockState,
    dispatch: jest.fn(),
    subscribe: jest.fn(),
  },
}));

import { webcrypto } from 'crypto';
import { Wallet } from 'ethers/wallet';
import { smartAccountAddressFixture } from 'tests/fixtures/smartAccountAddress';

import { getController } from '..';
import { NATIVE_EVM_FEE_FUNDING } from '../../../shared/evmFeeApproval';
import { KeyringAccountType } from 'types/network';

import MainController from './MainController';
import { readSettingsEvmFeeNonce } from './nativeEvmFeeReviews';
import type { SmartAccountControllerFeeReview } from '../../../shared/smartAccountControllerAuthority';

const signer = new Wallet('0x' + '1'.padStart(64, '0'));
const deployment = smartAccountAddressFixture(57, signer.address);
const smart = deployment.account.address;
const profileId = '0x' + '99'.repeat(32);
const receiver = '0x' + '33'.repeat(20);
const block = {
  number: '0x10',
  hash: '0x' + '44'.repeat(32),
  gasLimit: '0x1c9c380',
  baseFeePerGas: '0x1',
};
let mockState: any;
let mockSettingsFeePerGas = BigInt(3);
let mockSettingsPriorityFee = BigInt(1);

function fixture(chainId = 57) {
  block.baseFeePerGas = '0x1';
  mockSettingsFeePerGas = BigInt(3);
  mockSettingsPriorityFee = BigInt(1);
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: webcrypto,
  });
  mockState = {
    vault: {
      isBitcoinBased: false,
      activeAccount: { id: 2, type: KeyringAccountType.SmartAccount },
      activeNetwork: {
        chainId,
        kind: 'ethereum',
        url: 'https://rpc.syscoin.org',
        slip44: 60,
      },
      accounts: {
        SmartAccount: {
          2: {
            address: smart,
            isSmartAccount: true,
            balance: '1000000000000000000',
          },
        },
        HDAccount: { 0: { address: signer.address } },
      },
    },
    vaultGlobal: { activeSlip44: 60 },
  };
  const balance = BigInt(1_000_000);
  const provider = {
    signal: new AbortController().signal,
    call: async (request: any): Promise<any> =>
      provider.send('eth_call', [request, 'pending']),
    verifyConfiguredChainId: jest.fn(async () => undefined),
    send: jest.fn(
      async (method: string, params: readonly unknown[] = []): Promise<any> => {
        if (!Array.isArray(params)) throw new Error('Invalid RPC parameters');
        if (method === 'eth_getBlockByNumber') return block;
        if (method === 'eth_getTransactionCount') return '0x0';
        if (method === 'eth_getBalance') return '0x' + balance.toString(16);
        if (method === 'eth_estimateGas') return '0x5208';
        throw new Error(`Unexpected RPC: ${method}`);
      }
    ),
  };
  const snapshot = {
    owner: profileId,
    minimumNonce: 0,
    retained: [],
    readMaximumCost: async () => BigInt(0),
    readAssetDebit: async () => BigInt(0),
    readSmartAccountOperations: jest.fn(async () => []),
  };
  const records: any = {
    captureSession: (session: any) => session,
    captureAutoNonceSnapshot: jest.fn(async (session: any) => {
      session.assertCurrent();
      return snapshot;
    }),
    append: jest.fn(),
    autoNonceAcceptance: { track: () => () => undefined },
  };
  const wallet: any = Object.create(MainController.prototype);
  wallet.walletSessionGeneration = 1;
  wallet.networkRequestGeneration = 1;
  wallet.assertWalletReadyForSigning = jest.fn();
  wallet.assertCurrentWalletSession = jest.fn((generation: number) => {
    if (generation !== wallet.walletSessionGeneration)
      throw new Error('session changed');
  });
  wallet.getWalletSetupStatus = () => undefined;
  wallet.getRetainedEvmRecords = () => records;
  wallet.captureFreshEvmRead = () => {
    const network = mockState.vault.activeNetwork;
    return {
      keyring,
      network,
      overrides: {},
      assertCurrent: () => {
        if (mockState.vault.activeNetwork.url !== network.url)
          throw new Error('network changed');
      },
      run: (run: any) => run(provider),
    };
  };
  wallet.inspectOrdinaryEvmNonce = jest.fn(async (_read, from, options) => {
    options.assertCurrent?.();
    expect(from).toBe(signer.address);
    return {
      nonce: 0,
      state: 'pending',
      balanceState: 'pending',
      nativeReservations: { canonical: BigInt(0), pending: BigInt(0) },
      canonicalBlock: block,
    };
  });
  wallet.sendAndSaveTransaction = jest.fn(async () => undefined);
  const broadcast = jest.fn(async () => undefined);
  const send = jest.fn();
  const keyring = {
    ethereumTransaction: {
      web3Provider: provider,
      sendFormattedTransaction: send,
    },
  };
  wallet.getActiveKeyring = () => keyring;
  jest.mocked(getController).mockReturnValue({
    wallet: { ethereumTransaction: keyring.ethereumTransaction },
  } as any);
  const options = {
    assertBeforeSign: () => undefined,
    assertCurrentContext: () => undefined,
    assertPendingState: jest.fn(async (...args: unknown[]) => {
      void args;
    }),
    assertAssetState: jest.fn(async () => undefined),
    feeFunding: NATIVE_EVM_FEE_FUNDING,
    clearNavigation: false,
    confirmFee: jest.fn(
      async (quote: SmartAccountControllerFeeReview): Promise<string | null> =>
        quote.id
    ),
  };
  return {
    wallet,
    send,
    records,
    provider,
    broadcast,
    options,
  };
}

afterEach(() => jest.restoreAllMocks());

const settingsOperations = [
  { smartAccountGuardianRecovery: true, smartAccountRecoveryAccount: smart },
  {
    smartAccountGuardianRecoveryFinalize: true,
    smartAccountRecoveryAccount: smart,
  },
  {
    smartAccountInfrastructureDeployment: true,
    smartAccountInfrastructureId: 'factory',
    smartAccountInfrastructureRpcUrl: 'https://rpc.syscoin.org',
  },
];
const settingsRequest = () => ({
  chainId: 57,
  to: receiver,
  data: '0x1234',
  value: '0',
});
const settingsPayer = { id: 0, type: KeyringAccountType.HDAccount };

it.each(settingsOperations)(
  'refuses the generic settings operation %j without a native transfer review',
  async (metadata) => {
    const f = fixture();
    await expect(
      f.wallet.sendAndSaveEthTransaction(
        settingsRequest(),
        false,
        settingsPayer,
        metadata,
        f.options
      )
    ).rejects.toMatchObject({ transactionNotBroadcast: true });
    expect(f.provider.send).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.records.append).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
  }
);

it.each(settingsOperations)(
  'quotes settings fees without granting signing authority: %j',
  async (metadata) => {
    const f = fixture();
    const input = settingsRequest();
    const quote = await f.wallet.reviewSettingsEvmFee(
      input,
      settingsPayer,
      metadata,
      f.options
    );
    expect(quote).toMatchObject({
      maximumFeeUnits: '75600',
      maximumTotalUnits: '75600',
      transaction: {
        from: signer.address,
        chainId: '57',
        nonce: '0',
        gasLimit: '25200',
        maxFeePerGas: '3',
        maxPriorityFeePerGas: '1',
      },
    });
    expect(f.send).not.toHaveBeenCalled();
    expect(f.records.append).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
    const onBroadcast = jest.fn();
    const options = { ...f.options, genericReviewId: quote.id, onBroadcast };
    await expect(
      f.wallet.sendAndSaveEthTransaction(
        input,
        false,
        settingsPayer,
        metadata,
        options
      )
    ).rejects.toMatchObject({
      transactionNotBroadcast: true,
      message: expect.stringContaining('post-quantum Frame account'),
    });
    expect(onBroadcast).not.toHaveBeenCalled();
    expect(f.options.confirmFee).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.records.append).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
  }
);

it.each([
  { smartAccountExecution: true },
  { smartAccountPrefund: true },
  { smartAccountOperationCancellation: true },
])(
  'refuses Smart payer metadata %j before quoting or signing',
  async (metadata) => {
    const f = fixture();
    await expect(
      f.wallet.sendAndSaveEthTransaction(
        settingsRequest(),
        false,
        settingsPayer,
        metadata,
        f.options
      )
    ).rejects.toMatchObject({
      transactionNotBroadcast: true,
      message: expect.stringContaining('post-quantum Frame account'),
    });
    expect(f.provider.send).not.toHaveBeenCalled();
    expect(f.options.confirmFee).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.records.append).not.toHaveBeenCalled();
  }
);

it.each([
  'calldata',
  'target',
  'nonce',
  'metadata',
  'selected account',
  'payer',
  'network',
  'session',
  'expired',
] as const)(
  'rejects changed settings review %s before signing',
  async (change) => {
    const f = fixture();
    const input = settingsRequest();
    const metadata = { ...settingsOperations[0] };
    const quote = await f.wallet.reviewSettingsEvmFee(
      input,
      settingsPayer,
      metadata,
      f.options
    );
    if (change === 'calldata') input.data = '0x5678';
    if (change === 'target') input.to = smart;
    if (change === 'nonce') (input as any).nonce = '1';
    if (change === 'metadata')
      (metadata as any).smartAccountRecoveryAccount = receiver;
    if (change === 'selected account') mockState.vault.activeAccount.id = 3;
    if (change === 'payer')
      mockState.vault.accounts.HDAccount[0].address = receiver;
    if (change === 'network')
      mockState.vault.activeNetwork = {
        ...mockState.vault.activeNetwork,
        url: 'https://other.invalid',
      };
    if (change === 'session') f.wallet.walletSessionGeneration += 1;
    if (change === 'expired')
      jest
        .spyOn(performance, 'now')
        .mockReturnValue(performance.now() + quote.validForMs + 1);
    await expect(
      f.wallet.sendAndSaveEthTransaction(
        input,
        false,
        settingsPayer,
        metadata,
        { ...f.options, genericReviewId: quote.id }
      )
    ).rejects.toMatchObject({ transactionNotBroadcast: true });
    expect(f.send).not.toHaveBeenCalled();
    expect(f.records.append).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
  }
);

it('does not increase the approved settings priority or total fee when RPC recommendations rise', async () => {
  const f = fixture();
  const metadata = settingsOperations[0];
  const input = settingsRequest();
  const quote = await f.wallet.reviewSettingsEvmFee(
    input,
    settingsPayer,
    metadata,
    f.options
  );
  mockSettingsFeePerGas = BigInt(2000);
  mockSettingsPriorityFee = BigInt(1000);
  await expect(
    f.wallet.sendAndSaveEthTransaction(input, false, settingsPayer, metadata, {
      ...f.options,
      genericReviewId: quote.id,
    })
  ).rejects.toMatchObject({ transactionNotBroadcast: true });
  expect(quote.maximumFeeUnits).toBe('75600');
  expect(f.send).not.toHaveBeenCalled();
  expect(f.broadcast).not.toHaveBeenCalled();
});

it('requires another settings review when the fresh gas estimate exceeds the approved limit', async () => {
  const f = fixture();
  const input = settingsRequest();
  const metadata = settingsOperations[0];
  const quote = await f.wallet.reviewSettingsEvmFee(
    input,
    settingsPayer,
    metadata,
    f.options
  );
  const read = f.provider.send.getMockImplementation()!;
  f.provider.send.mockImplementation(async (method, values) =>
    method === 'eth_estimateGas' ? '0x100000' : read(method, values)
  );
  await expect(
    f.wallet.sendAndSaveEthTransaction(input, false, settingsPayer, metadata, {
      ...f.options,
      genericReviewId: quote.id,
    })
  ).rejects.toMatchObject({ transactionNotBroadcast: true });
  expect(f.send).not.toHaveBeenCalled();
  expect(f.records.append).not.toHaveBeenCalled();
  expect(f.broadcast).not.toHaveBeenCalled();
});

it('requires another settings review when the fresh payer nonce advances', async () => {
  const f = fixture();
  const input = settingsRequest();
  const metadata = settingsOperations[0];
  const quote = await f.wallet.reviewSettingsEvmFee(
    input,
    settingsPayer,
    metadata,
    f.options
  );
  const inspect = f.wallet.inspectOrdinaryEvmNonce.getMockImplementation();
  f.wallet.inspectOrdinaryEvmNonce.mockImplementation(async (...args) => ({
    ...(await inspect(...args)),
    nonce: 1,
  }));
  await expect(
    f.wallet.sendAndSaveEthTransaction(input, false, settingsPayer, metadata, {
      ...f.options,
      genericReviewId: quote.id,
    })
  ).rejects.toMatchObject({ transactionNotBroadcast: true });
  expect(f.send).not.toHaveBeenCalled();
  expect(f.records.append).not.toHaveBeenCalled();
  expect(f.broadcast).not.toHaveBeenCalled();
});

it('cannot auto-approve a settings operation by adding smart-payer metadata', async () => {
  const f = fixture();
  await expect(
    f.wallet.sendAndSaveEthTransaction(
      settingsRequest(),
      false,
      settingsPayer,
      { ...settingsOperations[0], smartAccountExecution: true },
      { ...f.options, genericReviewId: 'not-an-issued-review' }
    )
  ).rejects.toMatchObject({ transactionNotBroadcast: true });
  expect(f.provider.send).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.broadcast).not.toHaveBeenCalled();
});

it('reads the quoted infrastructure nonce only for its exact contract and live unused review', async () => {
  const f = fixture();
  const input = settingsRequest();
  const metadata = settingsOperations[2];
  const quote = await f.wallet.reviewSettingsEvmFee(
    input,
    settingsPayer,
    metadata,
    f.options
  );
  expect(readSettingsEvmFeeNonce(f.wallet, quote.id, 'factory')).toBe(0);
  f.provider.send.mockClear();
  expect(() =>
    readSettingsEvmFeeNonce(f.wallet, quote.id, 'accountImplementation')
  ).toThrow('Infrastructure fee review changed');
  expect(f.provider.send).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
  jest
    .spyOn(performance, 'now')
    .mockReturnValue(performance.now() + quote.validForMs + 1);
  expect(() => readSettingsEvmFeeNonce(f.wallet, quote.id, 'factory')).toThrow(
    'EVM fee approval expired or unavailable'
  );
});

it('cannot use a guardian fee review as an infrastructure nonce authority', async () => {
  const f = fixture();
  const quote = await f.wallet.reviewSettingsEvmFee(
    settingsRequest(),
    settingsPayer,
    settingsOperations[0],
    f.options
  );
  expect(() => readSettingsEvmFeeNonce(f.wallet, quote.id, 'factory')).toThrow(
    'Infrastructure fee review changed'
  );
  expect(f.send).not.toHaveBeenCalled();
  expect(f.records.append).not.toHaveBeenCalled();
  expect(f.broadcast).not.toHaveBeenCalled();
});
