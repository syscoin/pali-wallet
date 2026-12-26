jest.mock('..', () => ({ getController: jest.fn() }));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
}));
jest.mock('./storageManager', () => ({
  StorageManager: {
    getInstance: () => ({ ensureInitialized: async () => undefined }),
  },
}));
jest.mock('utils/evmCallBlacklist', () => ({
  getBlacklistTargetsForEvmCallWithContractType: jest
    .fn()
    .mockResolvedValue([]),
}));
jest.mock('utils/navigationState', () => ({
  clearNavigationState: jest.fn().mockResolvedValue(undefined),
  clearTransactionNavigationState: jest.fn().mockResolvedValue(undefined),
  getWalletNavigationScope: jest.fn(() => ({
    account: 'account-a',
    network: 'network-a',
  })),
}));

import { snapshotPreparedEvmTransaction } from '@sidhujag/sysweb3-keyring/cjs/transactions/evm-envelope.js';

import { getController } from '..';
import store from 'state/store';
import { INetworkType, KeyringAccountType } from 'types/network';
import { getBlacklistTargetsForEvmCallWithContractType } from 'utils/evmCallBlacklist';

import MainController from './MainController';
import {
  issueGenericEvmFeeReview,
  consumeGenericEvmFeeReview,
  bindGenericEvmFeeDispatch,
} from './nativeEvmFeeReviews';
import type { GenericEvmFeeAuthority } from './nativeEvmFeeReviews';

describe('infrastructure transaction broadcast boundary', () => {
  let wallet: any;
  let currentState: any;
  let send: jest.Mock;
  const internalApproval = { assertCurrentContext: () => undefined };
  const account = { id: 0, type: KeyringAccountType.HDAccount };
  const response = {
    hash: `0x${'12'.repeat(32)}`,
    nonce: 7,
    chainId: 1,
    wait: jest.fn(),
  };
  const metadata = {
    smartAccountInfrastructureDeployment: true,
    smartAccountInfrastructureId: 'factory',
  };
  const admitDispatch = (
    input: unknown,
    nonce: { nonce: number; source: 'automatic' | 'manual' },
    authority: GenericEvmFeeAuthority = { kind: 'wallet' }
  ) => {
    const transaction = snapshotPreparedEvmTransaction(input);
    const vault = currentState.vault;
    wallet.walletSessionGeneration ??= 1;
    const context = {
      account: { ...vault.activeAccount, address: transaction.from },
      chainId: vault.activeNetwork.chainId,
      rpcUrl: vault.activeNetwork.url,
      slip44: currentState.vaultGlobal?.activeSlip44 ?? 60,
      sessionGeneration: wallet.walletSessionGeneration,
    };
    const now = Math.floor(performance.now());
    const maximumFee = (
      BigInt(transaction.gasLimit) *
      BigInt(
        transaction.type === 0 ? transaction.gasPrice : transaction.maxFeePerGas
      )
    ).toString();
    const id = issueGenericEvmFeeReview(
      wallet,
      {
        transaction,
        feeComparison: { recommendationOnly: true },
        maximumFeeUnits: maximumFee,
        maximumTotalUnits: (
          BigInt(maximumFee) + BigInt(transaction.value)
        ).toString(),
        coveredFeeUnits: '0',
        expiresAtMonotonicMilliseconds: now + 90_000,
        async submit() {
          throw new Error('Direct dispatch fixture only');
        },
      },
      context,
      nonce,
      () => undefined,
      now,
      authority,
      () => 'consumed-review'
    ).id;
    consumeGenericEvmFeeReview(
      wallet,
      id,
      context,
      () => undefined,
      now,
      authority
    );
    bindGenericEvmFeeDispatch(wallet, id, context, async () => undefined, null);
    return id;
  };

  const reviewedInfrastructure = (
    data = '0x',
    options: Record<string, unknown> = {}
  ) => {
    const transaction = snapshotPreparedEvmTransaction({
      type: 2,
      chainId: '1',
      from: currentState.vault.accounts[account.type][account.id].address,
      to: `0x${'22'.repeat(20)}`,
      nonce: '7',
      value: '0',
      gasLimit: '21000',
      maxFeePerGas: '2',
      maxPriorityFeePerGas: '1',
      accessList: [],
      data,
    });
    const dappNonceApproval = { nonce: 7, source: 'automatic' as const };
    const genericDispatchId = admitDispatch(transaction, dappNonceApproval, {
      kind: 'settings',
      intent: 'deploy:factory',
      metadata,
    });
    return {
      transaction,
      approval: {
        ...internalApproval,
        genericDispatchId,
        dappNonceApproval,
        ...options,
      },
    };
  };

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation();
    (getBlacklistTargetsForEvmCallWithContractType as jest.Mock)
      .mockReset()
      .mockResolvedValue([]);
    currentState = {
      vault: {
        activeNetwork: {
          chainId: 1,
          kind: INetworkType.Ethereum,
          url: 'https://ethereum-rpc.publicnode.com',
        },
        activeAccount: account,
        accounts: {
          HDAccount: {
            0: { id: 0, address: '0x1111111111111111111111111111111111111111' },
          },
        },
      },
    };
    jest.spyOn(store, 'getState').mockImplementation(() => currentState);
    send = jest.fn().mockResolvedValue(response);
    const ethereumTransaction = {
      web3Provider: {},
      sendFormattedTransaction: send,
    };
    (getController as jest.Mock).mockReturnValue({
      wallet: { ethereumTransaction },
    });
    wallet = Object.create(MainController.prototype);
    wallet.getActiveKeyring = jest.fn(() => ({
      setVaultStateGetter: jest.fn(),
      ethereumTransaction,
    }));
    wallet.sendAndSaveTransaction = jest.fn().mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  afterEach(() => {
    expect(wallet.getActiveKeyring).not.toHaveBeenCalled();
    expect(
      getBlacklistTargetsForEvmCallWithContractType
    ).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(wallet.sendAndSaveTransaction).not.toHaveBeenCalled();
  });

  const refused = {
    transactionNotBroadcast: true,
    message: expect.stringContaining('post-quantum Frame account'),
  };

  it.each([
    undefined,
    { expectedContext: { sessionGeneration: 1 } },
    {
      hardwareScope: { account: 'a', network: 'b' },
      genericDispatchId: 'consumed-review',
    },
    { assertCurrentContext: () => undefined },
    {
      nativeReview: { id: 'review', scope: {} },
      genericDispatchId: 'consumed-review',
    },
  ])('refuses generic approval %j before any RPC', async (approval) => {
    await expect(
      wallet.sendAndSaveEthTransaction(
        { value: '0x1' },
        false,
        undefined,
        undefined,
        approval
      )
    ).rejects.toMatchObject(refused);
  });

  it.each([
    [account, undefined],
    [undefined, metadata],
    [account, metadata],
  ])(
    'never converts a settings fee approval to a wallet transfer (payer=%j, metadata=%j)',
    async (payer, meta) => {
      const { transaction, approval } = reviewedInfrastructure();
      const before = JSON.stringify(transaction);
      await expect(
        wallet.sendAndSaveEthTransaction(
          transaction,
          false,
          payer,
          meta,
          approval
        )
      ).rejects.toMatchObject(refused);
      await expect(
        wallet.sendAndSaveEthTransaction(transaction, false, payer, meta, {
          nativeReview: {
            id: approval.genericDispatchId,
            scope: { account: 'account-a', network: 'network-a' },
          },
        })
      ).rejects.toMatchObject(refused);
      expect(JSON.stringify(transaction)).toBe(before);
    }
  );

  it('does not dispatch a deployment even with a consumed settings fee review', () => {
    const { approval } = reviewedInfrastructure();
    expect(() =>
      wallet.deploySmartAccountInfrastructure({
        feeReviewId: approval.genericDispatchId,
      })
    ).toThrow('post-quantum Frame account');
  });
});
