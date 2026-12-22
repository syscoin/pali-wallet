import { BigNumber } from '@sidhujag/sysweb3-keyring/cjs/ethers-v6';
import { EthereumTransactions } from '@sidhujag/sysweb3-keyring/cjs/transactions/ethereum';
import { sendLocalEvmTransaction } from '@sidhujag/sysweb3-keyring/cjs/transactions/evm-local-signer';
import { submitSignedEvmTransaction } from '@sidhujag/sysweb3-keyring/cjs/transactions/evm-submission';
import { Transaction } from 'ethers/transaction';

import { createTestEvmSubmissionCapture } from '../../../../tests/helpers/evmSubmission';
import { KeyringAccountType } from 'types/network';
import { getWalletNavigationScope } from 'utils/navigationState';

import MainController from './MainController';

jest.mock('..', () => ({
  getController: jest.fn(),
  notificationManager: { cleanup: jest.fn() },
}));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
// MainController construction and live provider creation are forbidden. The
// actual installed EthereumTransactions class above is not mocked.
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(() => {
    throw new Error('REAL_KEYRING_CONSTRUCTION_FORBIDDEN');
  }),
  CustomJsonRpcProvider: jest.fn(() => {
    throw new Error('REAL_PROVIDER_CONSTRUCTION_FORBIDDEN');
  }),
  PsbtUtils: {},
}));
jest.mock(
  '@sidhujag/sysweb3-keyring/cjs/transactions/evm-local-signer',
  () => ({
    ...jest.requireActual(
      '@sidhujag/sysweb3-keyring/cjs/transactions/evm-local-signer'
    ),
    sendLocalEvmTransaction: jest.fn(),
  })
);
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState, dispatch: jest.fn() },
}));

// Precomputed public SDK test vector. Parsing authenticates fixture identity;
// no test generates a signature or possesses usable wallet credentials.
const RAW =
  '0xf865018504a817c800825208942c7536e3605d9c16a7a3d7b1898e529396a65c2301808196a09e45c98f8c125ec111da1ee78c493e4a81c6f395001db83c8d12e15a86bb6699a0395567d28d51d925f906ff930731a589c78138326bcce5687ce2b1697176ae9e';
const SIGNED = Transaction.from(RAW);
const PAYER = SIGNED.from!;
const HASH = SIGNED.hash!;
const CHAIN = Number(SIGNED.chainId);
const NONCE = SIGNED.nonce;
const NONCE_HEX = `0x${NONCE.toString(16)}`;
const SMART = `0x${'55'.repeat(20)}`;
let mockState: any;

const original = (fields: any = {}) => ({
  ...SIGNED.toJSON(),
  hash: HASH,
  from: PAYER,
  nonce: NONCE,
  chainId: CHAIN,
  signature: SIGNED.signature,
  gasPrice: BigNumber.from(SIGNED.gasPrice!),
  gasLimit: BigNumber.from(SIGNED.gasLimit),
  value: BigNumber.from(SIGNED.value),
  blockNumber: null,
  blockHash: null,
  ...fields,
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
};

describe('Pali cancellation through the manifest-pinned installed SDK', () => {
  let wallet: any;
  let sdk: EthereumTransactions;
  let keyring: any;
  let provider: any;
  let readVault: () => any;
  let syntheticCredential: jest.Mock;
  let networkDenied: jest.Mock;
  let hardwareDenied: jest.Mock;
  const run = (previewOnly = false) =>
    wallet.cancelEvmTransaction(
      HASH,
      true,
      NONCE,
      PAYER,
      {
        chainId: CHAIN,
        walletScope: getWalletNavigationScope(),
      },
      previewOnly
        ? { previewOnly: true }
        : { approvedMaximumFee: '999999999999999999999999' }
    );
  beforeEach(() => {
    jest.clearAllMocks();
    mockState = {
      vault: {
        isBitcoinBased: false,
        activeAccount: { type: KeyringAccountType.HDAccount, id: 0 },
        activeNetwork: {
          kind: 'ethereum',
          chainId: CHAIN,
          slip44: 60,
          url: 'https://rpc.syscoin.org',
        },
        accounts: {
          HDAccount: { 0: { address: PAYER, xpub: 'synthetic-public' } },
          SmartAccount: {
            1: { address: SMART, smartAccount: { chainId: CHAIN } },
          },
        },
        accountTransactions: {
          HDAccount: { 0: { ethereum: { [CHAIN]: [original()] } } },
          SmartAccount: {
            1: {
              ethereum: {
                [CHAIN]: [original({ smartAccountExecutionFrom: SMART })],
              },
            },
          },
        },
      },
      vaultGlobal: { activeSlip44: 60 },
    };
    readVault = () => mockState.vault;
    networkDenied = jest.fn(() => {
      throw new Error('NETWORK_FORBIDDEN');
    });
    hardwareDenied = jest.fn(() => {
      throw new Error('HARDWARE_FORBIDDEN');
    });
    jest.spyOn(global, 'fetch').mockImplementation(networkDenied);
    provider = {
      getTransaction: jest.fn().mockResolvedValue(original()),
      getGasPrice: jest.fn().mockResolvedValue(BigNumber.from(1)),
      send: jest.fn(async (method: string) => {
        if (method === 'eth_getTransactionCount') return NONCE_HEX;
        if (method === 'eth_getCode') return '0x';
        if (method === 'eth_getBalance') return '0xffffffffffffffffffffffff';
        return networkDenied();
      }),
      sendTransaction: networkDenied,
      broadcastTransaction: networkDenied,
    };
    // This dependency-injected getter contains no key access. Its non-key
    // placeholder can reach only the denied unsigned signing boundary below.
    syntheticCredential = jest.fn(() => ({
      address: PAYER,
      decryptedPrivateKey: 'not-a-private-key',
    }));
    sdk = new EthereumTransactions(
      () => readVault().activeNetwork,
      syntheticCredential,
      () => ({
        activeAccountType: readVault().activeAccount.type,
        activeAccountId: readVault().activeAccount.id,
        accounts: readVault().accounts,
        activeNetwork: readVault().activeNetwork,
      }),
      { evm: { signEVMTransaction: hardwareDenied } } as any,
      { signEthTransaction: hardwareDenied } as any,
      () => () => undefined,
      createTestEvmSubmissionCapture()
    );
    Object.defineProperty(sdk, 'web3Provider', {
      configurable: true,
      get: () => provider,
    });
    jest
      .mocked(sendLocalEvmTransaction)
      .mockImplementation(
        (
          _provider,
          _key,
          _transaction,
          _beforeBroadcast,
          _beforeSign,
          _validate,
          submission
        ) =>
          // The real SDK rejects these unsigned bytes before persistence or wire
          // entry and supplies its trusted unsent classification. No test key exists.
          submitSignedEvmTransaction(
            '0x',
            networkDenied,
            submission,
            undefined,
            '0x'
          )
      );
    keyring = {
      ethereumTransaction: sdk,
      setVaultStateGetter: jest.fn((getter) => {
        readVault = getter;
      }),
    };
    wallet = Object.create(MainController.prototype);
    wallet.walletSessionGeneration = 5;
    wallet.networkRequestGeneration = 7;
    wallet.isCreatingWallet = false;
    wallet.isResettingWallet = false;
    wallet.recoveryJournalPending = false;
    wallet.getActiveKeyring = jest.fn(() => keyring);
  });

  afterEach(() => {
    expect(networkDenied).not.toHaveBeenCalled();
    expect(hardwareDenied).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it('uses the manifest-pinned package and an unmocked cancellation method', () => {
    const installed = jest.requireActual(
      '@sidhujag/sysweb3-keyring/package.json'
    );
    const { readQualificationSdkPin } = jest.requireActual(
      '../../../../apps/mobile/scripts/qualification-sdk.cjs'
    );
    expect(installed.version).toBe(
      readQualificationSdkPin(process.cwd()).version
    );
    expect(jest.isMockFunction(sdk.cancelSentTransaction)).toBe(false);
  });

  it.each([
    [KeyringAccountType.HDAccount, 0],
    [KeyringAccountType.SmartAccount, 1],
  ] as const)(
    'blocks legacy replacements for a matching %s history entry before SDK access',
    async (type, id) => {
      const selection = { type, id };
      mockState.vault.activeAccount = selection;
      const originalState = JSON.stringify(mockState);
      const expected = {
        transactionNotBroadcast: true,
        message: expect.stringContaining('post-quantum Frame account'),
      };
      for (const preview of [true, false]) {
        await expect(run(preview)).rejects.toMatchObject(expected);
        await expect(
          wallet.speedUpEvmTransaction(HASH, true, CHAIN, PAYER, {
            walletScope: getWalletNavigationScope(),
            ...(preview
              ? { previewOnly: true }
              : { approvedMaximumFee: '999999999999999999999999' }),
          })
        ).rejects.toMatchObject(expected);
      }
      expect(JSON.stringify(mockState)).toBe(originalState);
      expect(wallet.getActiveKeyring).not.toHaveBeenCalled();
      expect(provider.getTransaction).not.toHaveBeenCalled();
      expect(provider.send).not.toHaveBeenCalled();
      expect(provider.getGasPrice).not.toHaveBeenCalled();
      expect(syntheticCredential).not.toHaveBeenCalled();
      expect(sendLocalEvmTransaction).not.toHaveBeenCalled();
    }
  );

  it.each(['resolve', 'reject'])(
    'the installed SDK declines an async validator before its delayed %s',
    async (outcome) => {
      const held = deferred<void>();
      const validation = (async () => {
        await held.promise;
        if (outcome === 'reject')
          throw new Error('Delayed validation rejection');
      })();
      const then = jest.spyOn(validation, 'then');
      try {
        await expect(
          sdk.cancelSentTransaction(HASH, true, NONCE, {
            assertCurrentContext: () => undefined,
            validateOriginal: () => validation,
            approvedMaximumFee: '999999999999999999999999',
          })
        ).rejects.toThrow('Original transaction validator must be synchronous');
        expect(then).toHaveBeenCalled();
        expect(provider.getGasPrice).not.toHaveBeenCalled();
        expect(syntheticCredential).not.toHaveBeenCalled();
        expect(sendLocalEvmTransaction).not.toHaveBeenCalled();
      } finally {
        if (then.mock.calls.length === 0) validation.catch(() => undefined);
        held.resolve();
        await held.promise;
        await Promise.resolve();
      }
    }
  );
});
