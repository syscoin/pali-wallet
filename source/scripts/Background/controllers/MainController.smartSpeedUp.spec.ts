import { BigNumber } from '@sidhujag/sysweb3-keyring/cjs/ethers-v6';
import { HardwareWalletManager } from '@sidhujag/sysweb3-keyring/cjs/hardware-wallet-manager';
import {
  privateKeyToAccount,
  sendLocalEvmTransaction,
} from '@sidhujag/sysweb3-keyring/cjs/transactions/evm-local-signer';
import { Transaction } from 'ethers/transaction';
import { Wallet } from 'ethers/wallet';

import {
  createOfflineTrezorHost,
  createTestKeyringManager,
} from '../../../../tests/fixtures/extensionKeyring';
import { createTestEvmSubmissionCapture } from '../../../../tests/helpers/evmSubmission';
import { controllerEmitter } from 'scripts/Background/controllers/controllerEmitter';
import vaultReducer from 'state/vault';
import { INetworkType, KeyringAccountType } from 'types/network';
import { getWalletNavigationScope } from 'utils/navigationState';
import {
  handleUpdateTransaction,
  previewSpeedUpTransaction,
  UpdateTxAction,
} from 'utils/transactions';

import MainController from './MainController';

jest.mock('..', () => ({
  getController: jest.fn(),
  notificationManager: { notifyTransaction: jest.fn() },
}));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
jest.mock('scripts/Background/controllers/controllerEmitter', () => ({
  controllerEmitter: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.requireActual(
    '@sidhujag/sysweb3-keyring/cjs/keyring-manager'
  ).KeyringManager,
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
}));
let mockState: any;
const mockPersist = jest.fn();
jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => mockState,
    dispatch: (action: any) => {
      mockState = {
        ...mockState,
        vault: vaultReducer(mockState.vault, action),
      };
    },
  },
  persistCommittedWalletState: (...args: any[]) => mockPersist(...args),
}));
jest.mock(
  '@sidhujag/sysweb3-keyring/cjs/transactions/evm-local-signer',
  () => ({
    ...jest.requireActual(
      '@sidhujag/sysweb3-keyring/cjs/transactions/evm-local-signer'
    ),
    privateKeyToAccount: jest.fn(),
    sendLocalEvmTransaction: jest.fn(),
  })
);
jest.mock('crypto-js', () => ({
  ...jest.requireActual('crypto-js'),
  AES: { ...jest.requireActual('crypto-js').AES, decrypt: jest.fn() },
}));
jest.mock('syscoinjs-lib', () => ({
  utils: { bitcoinjs: {} },
  networks: { bitcoin: {}, syscoin: {} },
}));
jest.mock('@sidhujag/sysweb3-keyring/cjs/ledger', () => ({
  LedgerKeyring: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring/cjs/trezor', () => ({
  TrezorKeyring: jest.fn(),
}));

const aes = jest.requireMock('crypto-js').AES;
// Public deterministic fixtures; signing and broadcast remain mocked below.
const testWallet = new Wallet(`0x${'01'.repeat(32)}`);
const PAYER = testWallet.address.toLowerCase();
const SMART = `0x${'22'.repeat(20)}`;
const TARGET = `0x${'33'.repeat(20)}`;
const REPLACEMENT = `0x${'55'.repeat(32)}`;
const CHAIN = 5700;
const APPROVED_MAXIMUM_FEE = '100000000';
const owner = { type: KeyringAccountType.SmartAccount, id: 7 };
const signedOriginal = (
  legacy = false,
  type = legacy ? 0 : 2,
  gasLimit = 21000
) => {
  const unsigned = Transaction.from({
    type,
    chainId: CHAIN,
    nonce: 8,
    to: TARGET,
    value: BigInt(7),
    data: '0x1234',
    gasLimit: BigInt(gasLimit),
    ...(type !== 2
      ? { gasPrice: BigInt(100), ...(type === 1 ? { accessList: [] } : {}) }
      : {
          maxFeePerGas: BigInt(100),
          maxPriorityFeePerGas: BigInt(10),
          accessList: [],
        }),
  });
  unsigned.signature = testWallet.signingKey.sign(unsigned.unsignedHash);
  return signedResponse(unsigned.serialized);
};
const signedResponse = (raw: string) => {
  const signed = Transaction.from(raw);
  return {
    hash: signed.hash!,
    from: signed.from!.toLowerCase(),
    to: signed.to!,
    nonce: signed.nonce,
    chainId: Number(signed.chainId),
    type: signed.type,
    accessList: signed.accessList,
    signature: signed.signature!,
    r: signed.signature!.r,
    s: signed.signature!.s,
    v: signed.signature!.networkV?.toString() ?? signed.signature!.v,
    blockNumber: null,
    value: BigNumber.from(signed.value),
    data: signed.data,
    gasLimit: BigNumber.from(signed.gasLimit),
    gasPrice: BigNumber.from(signed.gasPrice ?? BigInt(100)),
    maxFeePerGas:
      signed.maxFeePerGas === null
        ? undefined
        : BigNumber.from(signed.maxFeePerGas),
    maxPriorityFeePerGas:
      signed.maxPriorityFeePerGas === null
        ? undefined
        : BigNumber.from(signed.maxPriorityFeePerGas),
  };
};
let original = signedOriginal();
let ORIGINAL = original.hash;
const rawOriginal = (fields: any = {}) => ({ ...original, ...fields });
describe('SmartAccount speedup utility to actual keyring handoff', () => {
  let wallet: any;
  let keyring: any;
  let hardware: HardwareWalletManager;
  let provider: any;
  let currentProvider: any;
  let replaceGetter: jest.SpyInstance;
  let alert: { error: jest.Mock; success: jest.Mock; warning: jest.Mock };
  let response: any;

  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const transactions = () =>
    mockState.vault.accountTransactions.SmartAccount[7].ethereum[CHAIN];
  const setSignedOriginal = (
    legacy = false,
    type?: number,
    gasLimit?: number
  ) => {
    original = signedOriginal(legacy, type, gasLimit);
    ORIGINAL = original.hash;
    Object.assign(transactions()[0], rawOriginal());
    provider.getTransaction.mockResolvedValue(rawOriginal());
    response = { ...rawOriginal(), hash: REPLACEMENT };
    provider.sendTransaction.mockResolvedValue(response);
  };
  const run = (
    legacy = false,
    signer = PAYER,
    approvedMaximumFee: string | null = APPROVED_MAXIMUM_FEE,
    walletScope = getWalletNavigationScope()
  ) =>
    handleUpdateTransaction({
      t: (key, options) => (options ? `${key}: ${options.hash}` : key),
      updateData: {
        alert,
        chainId: CHAIN,
        isLegacy: legacy,
        txHash: ORIGINAL,
        updateType: UpdateTxAction.SpeedUp,
        signerAddress: signer,
        approvedMaximumFee: approvedMaximumFee ?? undefined,
        walletScope,
      },
    });

  beforeEach(() => {
    jest.clearAllMocks();

    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    original = signedOriginal();
    ORIGINAL = original.hash;
    response = { ...rawOriginal(), hash: REPLACEMENT };
    const initial: any = vaultReducer(undefined, { type: 'test/init' });
    mockState = {
      vault: {
        ...initial,
        isBitcoinBased: false,
        activeAccount: owner,
        activeNetwork: {
          chainId: CHAIN,
          kind: INetworkType.Ethereum,
          slip44: 60,
          currency: 'tsys',
          url: 'https://rpc.tanenbaum.io',
        },
        accounts: {
          ...initial.accounts,
          HDAccount: {
            3: { id: 3, address: PAYER, xprv: 'synthetic-payer-ciphertext' },
          },
          SmartAccount: {
            7: { id: 7, address: SMART, smartAccount: { chainId: CHAIN } },
          },
        },
        accountTransactions: {
          ...initial.accountTransactions,
          SmartAccount: {
            7: {
              syscoin: {},
              ethereum: {
                [CHAIN]: [
                  {
                    ...rawOriginal(),
                    value: '7',
                    input: '0x1234',
                    smartAccountExecutionFrom: SMART,
                  },
                ],
              },
            },
          },
        },
      },
      vaultGlobal: { activeSlip44: 60 },
    };
    provider = {
      getTransaction: jest.fn().mockResolvedValue(rawOriginal()),
      getBalance: jest.fn().mockResolvedValue(BigNumber.from('1000000000')),
      getBlock: jest
        .fn()
        .mockResolvedValue({ gasLimit: BigNumber.from(30_000_000) }),
      verifyConfiguredChainId: jest.fn().mockResolvedValue(undefined),
      send: jest.fn(async (method: string) => {
        if (method === 'eth_getBlockByNumber')
          return {
            number: '0x64',
            hash: `0x${'71'.repeat(32)}`,
            gasLimit: '0x1c9c380',
          };
        if (method === 'eth_getTransactionCount') return '0x8';
        if (method === 'eth_getBalance') return '0x3b9aca00';
        throw new Error(`Unexpected review read: ${method}`);
      }),
      sendTransaction: jest.fn().mockResolvedValue(response),
    };
    currentProvider = provider;
    hardware = new HardwareWalletManager();
    const testCapture = createTestEvmSubmissionCapture();
    keyring = createTestKeyringManager(undefined, {
      hardwareManager: hardware,
      trezorHost: createOfflineTrezorHost(),
      captureEvmSubmission: testCapture,
    });
    keyring.setVaultStateGetter(() => mockState.vault);
    replaceGetter = jest.spyOn(keyring, 'setVaultStateGetter');
    keyring.sessionPassword = { isCleared: () => false };
    keyring.withSecureData = (read: (password: string) => unknown) =>
      read('synthetic-session-password');
    aes.decrypt.mockReturnValue({ toString: () => 'mocked-private-key' });
    jest.mocked(privateKeyToAccount).mockReturnValue({ address: PAYER } as any);
    Object.defineProperty(keyring.ethereumTransaction, 'web3Provider', {
      configurable: true,
      get: () => currentProvider,
    });
    wallet = Object.create(MainController.prototype);
    wallet.walletSessionGeneration = 5;
    wallet.isResettingWallet = false;
    wallet.getActiveKeyring = jest.fn(() => keyring);
    wallet.getRetainedEvmRecords = () => ({
      captureAutoNonceSnapshot: async () => ({
        owner: 'speed-up-review-fixture',
        minimumNonce: 0,
        retained: [],
      }),
      readPendingCancellation: async () => null,
    });
    wallet.startRapidTransactionPolling = jest.fn();
    mockPersist.mockImplementation(async (_include, _skip, current) => {
      if (!current()) throw new Error('PALI_TRANSACTION_CONTEXT_CHANGED');
    });
    jest
      .mocked(controllerEmitter)
      .mockImplementation(async (route: string[], args: any[]) => {
        let target: any = { wallet };
        for (const name of route.slice(0, -1)) target = target[name];
        return target[route[route.length - 1]](...args);
      });
    jest
      .mocked(sendLocalEvmTransaction)
      .mockImplementation(
        async (capturedProvider, _key, _tx, beforeBroadcast, beforeSign) => {
          await Promise.resolve();
          beforeSign?.();
          beforeBroadcast?.();
          return capturedProvider.sendTransaction('mocked-signed-transaction');
        }
      );
    alert = { error: jest.fn(), warning: jest.fn(), success: jest.fn() };
  });
  afterEach(async () => {
    try {
      await hardware?.destroy();
    } finally {
      jest.restoreAllMocks();
      if (originalCrypto)
        Object.defineProperty(globalThis, 'crypto', originalCrypto);
    }
  });

  function selectOrdinaryPayer() {
    mockState.vault.activeAccount = {
      type: KeyringAccountType.HDAccount,
      id: 3,
    };
    mockState.vault.accountTransactions.HDAccount = {
      ...mockState.vault.accountTransactions.HDAccount,
      3: {
        syscoin: {},
        ethereum: {
          [CHAIN]: [{ ...rawOriginal(), value: '7', input: '0x1234' }],
        },
      },
    };
  }

  it.each([
    { kind: 'EOA', type: 0 },
    { kind: 'EOA', type: 1 },
    { kind: 'EOA', type: 2 },
    { kind: 'Smart', type: 0 },
    { kind: 'Smart', type: 2 },
  ])(
    'refuses preview and submission for $kind type $type before keyring access',
    async ({ kind, type }) => {
      const legacy = type === 0;
      setSignedOriginal(legacy, type);
      if (kind === 'EOA') selectOrdinaryPayer();
      const before = JSON.stringify(mockState.vault.accountTransactions);
      await expect(
        previewSpeedUpTransaction(ORIGINAL, legacy, CHAIN, PAYER)
      ).rejects.toMatchObject({
        transactionNotBroadcast: true,
        message: expect.stringContaining('post-quantum Frame account'),
      });
      await run(legacy);
      expect(alert.error).toHaveBeenCalled();
      expect(alert.success).not.toHaveBeenCalled();
      expect(wallet.getActiveKeyring).not.toHaveBeenCalled();
      expect(provider.getTransaction).not.toHaveBeenCalled();
      expect(provider.sendTransaction).not.toHaveBeenCalled();
      expect(aes.decrypt).not.toHaveBeenCalled();
      expect(sendLocalEvmTransaction).not.toHaveBeenCalled();
      expect(mockPersist).not.toHaveBeenCalled();
      expect(replaceGetter).not.toHaveBeenCalled();
      expect(JSON.stringify(mockState.vault.accountTransactions)).toBe(before);
    }
  );

  it('rejects a stale ordinary account scope before requesting the original transaction', async () => {
    selectOrdinaryPayer();
    const scope = getWalletNavigationScope();
    mockState.vault.activeNetwork.url = 'https://other-rpc.synthetic.invalid';
    await expect(
      wallet.speedUpEvmTransaction(ORIGINAL, false, CHAIN, PAYER, {
        previewOnly: true,
        walletScope: scope,
      })
    ).rejects.toMatchObject({ transactionNotBroadcast: true });
    expect(provider.getTransaction).not.toHaveBeenCalled();
    expect(aes.decrypt).not.toHaveBeenCalled();
    expect(provider.sendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    [KeyringAccountType.HDAccount, null],
    [KeyringAccountType.HDAccount, '3023999'],
    [KeyringAccountType.Ledger, null],
    [KeyringAccountType.Ledger, '3023999'],
    [KeyringAccountType.Trezor, null],
    [KeyringAccountType.Trezor, '3023999'],
  ])(
    'rejects %s missing or insufficient fee approval %p before credentials/devices',
    async (signerType, cap) => {
      mockState.vault.accounts.HDAccount =
        signerType === KeyringAccountType.HDAccount
          ? { 3: { id: 3, address: PAYER, xprv: 'synthetic-payer-ciphertext' } }
          : {};
      if (signerType !== KeyringAccountType.HDAccount)
        mockState.vault.accounts[signerType] = { 4: { id: 4, address: PAYER } };
      const ledgerSign = jest.fn();
      const trezorSign = jest.fn();
      keyring.ledgerSigner.evm = { signEVMTransaction: ledgerSign };
      keyring.trezorSigner.signEthTransaction = trezorSign;
      await run(false, PAYER, cap);
      expect(alert.error).toHaveBeenCalled();
      expect(aes.decrypt).not.toHaveBeenCalled();
      expect(privateKeyToAccount).not.toHaveBeenCalled();
      expect(sendLocalEvmTransaction).not.toHaveBeenCalled();
      expect(ledgerSign).not.toHaveBeenCalled();
      expect(trezorSign).not.toHaveBeenCalled();
      expect(provider.sendTransaction).not.toHaveBeenCalled();
      expect(mockPersist).not.toHaveBeenCalled();
    }
  );

  it.each([KeyringAccountType.Ledger, KeyringAccountType.Trezor])(
    'refuses %s fee preview without invoking the device or broadcast',
    async (signerType) => {
      mockState.vault.accounts.HDAccount = {};
      mockState.vault.accounts[signerType] = { 4: { id: 4, address: PAYER } };
      const ledgerSign = jest.fn();
      const trezorSign = jest.fn();
      keyring.ledgerSigner.evm = { signEVMTransaction: ledgerSign };
      keyring.trezorSigner.signEthTransaction = trezorSign;
      await expect(
        previewSpeedUpTransaction(ORIGINAL, false, CHAIN, PAYER)
      ).rejects.toMatchObject({
        transactionNotBroadcast: true,
        message: expect.stringContaining('post-quantum Frame account'),
      });
      expect(aes.decrypt).not.toHaveBeenCalled();
      expect(privateKeyToAccount).not.toHaveBeenCalled();
      expect(sendLocalEvmTransaction).not.toHaveBeenCalled();
      expect(ledgerSign).not.toHaveBeenCalled();
      expect(trezorSign).not.toHaveBeenCalled();
      expect(provider.sendTransaction).not.toHaveBeenCalled();
      expect(mockPersist).not.toHaveBeenCalled();
    }
  );
});
