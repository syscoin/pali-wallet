jest.mock('state/store', () => ({
  __esModule: true,
  default: { dispatch: jest.fn(), getState: jest.fn() },
}));
jest.mock('state/vault', () => ({ setAccountPropertyByIdAndType: jest.fn() }));
jest.mock('utils/security/blacklistService', () => ({ blacklistService: {} }));
jest.mock('utils/ethersV6Compat', () => ({
  ...jest.requireActual('utils/ethersV6Compat'),
  Contract: jest.fn(),
}));
jest.mock('utils/smartAccount/gas', () => ({
  ...jest.requireActual('utils/smartAccount/gas'),
  estimateSmartAccountUserOpGas: jest.fn(),
}));
jest.mock('utils/smartAccount/adapter', () => ({
  ...jest.requireActual('utils/smartAccount/adapter'),
  toPaliSmartAccount: jest.fn(
    jest.requireActual('utils/smartAccount/adapter').toPaliSmartAccount
  ),
}));

import { smartAccountAddressFixture } from 'tests/fixtures/smartAccountAddress';
import { createSmartAccountJournalFixture } from 'tests/fixtures/smartAccountJournal';

import store from 'state/store';
import { INetworkType, KeyringAccountType } from 'types/network';
import { Contract, Interface } from 'utils/ethersV6Compat';
import {
  paliEntryPointInterface,
  encodeEcdsaValidatorInitData,
  encodeSmartAccountGasFees,
  estimateSmartAccountUserOpGas,
  toPaliSmartAccount,
} from 'utils/smartAccount';
import * as executionMetadata from 'utils/smartAccount/executionMetadata';

import SmartAccountController from './index';

const OWNER = `0x${'22'.repeat(20)}`;
const identity = smartAccountAddressFixture(1, OWNER);
const ADDRESS = identity.account.address;
const TARGET = `0x${'33'.repeat(20)}`;
const VALIDATOR = `0x${'44'.repeat(20)}`;
const HASH = `0x${'55'.repeat(32)}`;
const calls = [{ data: '0x', target: TARGET, value: '0x0' }];
const payer = { address: OWNER, id: 0, type: KeyringAccountType.HDAccount };
const metadata = {
  ...identity.account.smartAccount,
  auth: {
    data: encodeEcdsaValidatorInitData([OWNER], 1),
    module: 'ecdsa',
    validator: VALIDATOR,
  },
  chainId: 1,
  installedModules: [
    {
      address: VALIDATOR,
      config: { owners: [OWNER], threshold: 1 },
      id: 'ecdsa',
      type: 'validator',
    },
  ],
  isDeployed: true,
};
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
};

describe('smart-account execution approval context', () => {
  let state: any;
  let generation: number;
  let transaction: any;
  let controller: any;
  let send: jest.Mock;
  let provider: any;
  let pendingBaseFee: number | null;
  const expectedContext = {
    account: { address: ADDRESS, id: 7, type: KeyringAccountType.SmartAccount },
    chainId: 1,
    rpcUrl: 'rpc-a',
    sessionGeneration: 9,
    slip44: 60,
  };
  const mutate = (axis: string) => {
    if (axis === 'account') state.vault.activeAccount.id = 8;
    if (axis === 'address')
      state.vault.accounts.SmartAccount[7].address = TARGET;
    if (axis === 'chain') state.vault.activeNetwork.chainId = 2;
    if (axis === 'RPC') state.vault.activeNetwork.url = 'rpc-b';
    if (axis === 'slip44') state.vaultGlobal.activeSlip44 = 57;
    if (axis === 'session') generation++;
    if (axis === 'provider') transaction.web3Provider = {};
    if (axis === 'transaction') transaction = { web3Provider: provider };
  };
  const prepare = () =>
    controller.prepareSmartAccountExecutions(calls, 7, { expectedContext });
  it.each([async () => undefined, () => true, false])(
    'rejects non-synchronous required guards in the local signing facade',
    async (guard) => {
      const prepared = await prepare();
      await expect(
        controller.signActionHashWithLocalEcdsaOwners(
          metadata,
          prepared.actionHash,
          prepared.executionContextId,
          guard
        )
      ).rejects.toThrow(/guard (must be synchronous|is not a function)/);
      expect(send).not.toHaveBeenCalled();
    }
  );

  beforeEach(() => {
    pendingBaseFee = null;
    jest
      .mocked(toPaliSmartAccount)
      .mockImplementation(
        jest.requireActual('utils/smartAccount/adapter').toPaliSmartAccount
      );
    generation = 9;
    state = {
      vault: {
        accounts: {
          SmartAccount: {
            7: {
              ...identity.account,
              id: 7,
              isSmartAccount: true,
              smartAccount: metadata,
            },
            8: {
              address: TARGET,
              id: 8,
              isSmartAccount: true,
              smartAccount: metadata,
            },
          },
        },
        activeAccount: { id: 7, type: KeyringAccountType.SmartAccount },
        activeNetwork: {
          chainId: 1,
          kind: INetworkType.Ethereum,
          url: 'rpc-a',
        },
        isBitcoinBased: false,
      },
      vaultGlobal: { activeSlip44: 60 },
    };
    (store.getState as jest.Mock).mockImplementation(() => state);
    (Contract as unknown as jest.Mock).mockImplementation((_address, abi) => ({
      balanceOf: jest.fn().mockResolvedValue(0),
      getNonce: jest.fn().mockResolvedValue('0'),
      interface: Interface.from(abi),
    }));
    (estimateSmartAccountUserOpGas as jest.Mock).mockResolvedValue({
      callGasLimit: 100000,
      preVerificationGas: 50000,
      totalGasUnits: 300000,
      verificationGasLimit: 150000,
    });
    provider = {
      verifyConfiguredChainId: jest.fn(async () => {
        if ((await provider.send('eth_chainId', [])) !== '0x1')
          throw new Error('wrong chain');
      }),
      send: jest.fn(async (method, params) => {
        if (method === 'eth_chainId') return '0x1';
        if (method === 'eth_getTransactionCount') return '0x0';
        if (method === 'eth_simulateV1') {
          expect(params[0]).toEqual({
            blockStateCalls: [{ calls: [] }],
            validation: true,
            returnFullTransactions: true,
            traceTransfers: false,
          });
          expect(params[1]).toBe('latest');
          return [{ calls: [], transactions: [] }];
        }
        if (method === 'eth_getBlockByNumber')
          return {
            baseFeePerGas:
              pendingBaseFee === null
                ? null
                : '0x' + pendingBaseFee.toString(16),
            hash: HASH,
            number: '0x10',
            gasLimit: '0x100000',
          };
        if (method === 'eth_getBalance') return '0xde0b6b3a7640000';
        if (method === 'eth_call') {
          if (
            params[0].data.startsWith(
              paliEntryPointInterface.getFunction('balanceOf')!.selector
            )
          )
            return paliEntryPointInterface.encodeFunctionResult('balanceOf', [
              0,
            ]);
          const [, key] = paliEntryPointInterface.decodeFunctionData(
            'getNonce',
            params[0].data
          );
          return paliEntryPointInterface.encodeFunctionResult('getNonce', [
            BigInt(key) << BigInt(64),
          ]);
        }
        if (method === 'eth_estimateGas')
          return (
            '0x' + BigInt(await provider.estimateGas(params[0])).toString(16)
          );
        if (method === 'eth_getCode') return '0x01';
        throw new Error('Unexpected RPC ' + method);
      }),
      estimateGas: jest.fn().mockResolvedValue('200000'),
      getFeeData: jest.fn().mockResolvedValue({
        maxFeePerGas: 1000000000,
        maxPriorityFeePerGas: 1,
      }),
    };
    transaction = { web3Provider: provider };
    send = jest.fn(async (_tx, _legacy, _payer, _meta, options) => {
      options.assertCurrentContext();
      return { hash: HASH };
    });
    controller = new SmartAccountController({
      ...createSmartAccountJournalFixture(),
      getEthereumTransaction: () => transaction,
      getWalletSessionGeneration: () => generation,
      sendAndSaveEthTransaction: send,
    } as any);
    controller.assertSmartAccountExecutionTargetsAllowed = jest.fn();
    controller.getWalletGasPayerCandidates = jest.fn(() => []);
    controller.getWalletGasPayerAccount = jest.fn().mockResolvedValue(payer);
  });

  it('quotes the payer budget without performing the removed outer send', async () => {
    const prepared = await controller.prepareSmartAccountExecutions(calls, 7, {
      includePayerBudget: true,
    });
    const { payerBudget } = prepared.entryPointFeeQuote;
    expect(payerBudget).toMatchObject({
      gasTank: false,
      maximumFeeWei: '420000000000000',
      maximumPrefundWei: '0',
      maximumPrefundFeeWei: '0',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('binds the payer budget to the reviewed quote and wallet document', async () => {
    const prepared = await controller.prepareSmartAccountExecutions(calls, 7, {
      includePayerBudget: true,
    });
    const quote = prepared.entryPointFeeQuote;
    expect(() =>
      controller.approveSmartAccountExecutionFeeQuote(
        prepared.executionContextId,
        {
          ...quote,
          payerBudget: { ...quote.payerBudget, maximumFeeWei: '999999999' },
        }
      )
    ).toThrow('Smart account fee quote changed');
    expect(send).not.toHaveBeenCalled();
  });

  it('uses the reviewed payer fee rate for both first-use funding and handleOps', async () => {
    state.vault.accounts.SmartAccount[7].smartAccount =
      identity.account.smartAccount;
    controller.assertInfrastructureSupported = jest.fn();
    const respond = provider.send.getMockImplementation();
    provider.send.mockImplementation((method, params) => {
      if (params[0]?.toLowerCase?.() === ADDRESS.toLowerCase()) {
        if (method === 'eth_getCode') return Promise.resolve('0x');
        if (method === 'eth_getBalance') return Promise.resolve('0x1');
      }
      return respond(method, params);
    });
    const prepared = await controller.prepareSmartAccountExecutions(calls, 7, {
      includePayerBudget: true,
    });
    expect(prepared.userOperation.initCode).toBe(identity.deploymentInitCode);
    expect(prepared.entryPointFeeQuote.payerBudget).toEqual({
      gasTank: false,
      maximumFeeWei: '420000000000000',
      maximumPrefundFeeWei: '25200000000000',
      maximumPrefundWei: '299999999999999',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('uses freshly observed deployment and caches hydrated metadata under the exact context', async () => {
    state.vault.accounts.SmartAccount[7].smartAccount = {
      ...metadata,
      isDeployed: false,
    };
    const hydrate = jest
      .spyOn(executionMetadata, 'readSmartAccountValidatorMetadata')
      .mockResolvedValue(metadata as any);
    controller.assertInfrastructureSupported = jest.fn(() => {
      throw Error('Unrelated infrastructure unavailable');
    });
    try {
      const first = await prepare();
      expect(first.userOperation.initCode).toBe('0x');
      expect(hydrate).toHaveBeenCalledTimes(1);
      expect(
        provider.send.mock.calls.filter(
          ([method, params]) =>
            method === 'eth_getCode' && params[0] === ADDRESS
        )
      ).toHaveLength(1);
      const cachedTimestamp = controller.hydratedMetadataCache.get(
        `execution:1:${ADDRESS.toLowerCase()}`
      ).timestamp;
      await prepare();
      expect(hydrate).toHaveBeenCalledTimes(1);
      expect(
        controller.hydratedMetadataCache.get(
          `execution:1:${ADDRESS.toLowerCase()}`
        ).timestamp
      ).toBe(cachedTimestamp);
      expect(controller.assertInfrastructureSupported).not.toHaveBeenCalled();
      expect(() =>
        controller.reuseSmartAccountExecutions(calls, 7, {
          executionContextId: first.executionContextId,
          expectedContext,
        })
      ).not.toThrow();
      generation++;
      await controller.prepareSmartAccountExecutions(calls, 7);
      expect(hydrate).toHaveBeenCalledTimes(2);
    } finally {
      hydrate.mockRestore();
    }
  });

  it('empty live account code retains full infrastructure checks despite deployed metadata', async () => {
    const sendBefore = provider.send.getMockImplementation();
    provider.send.mockImplementation((method, params) =>
      method === 'eth_getCode' ? '0x' : sendBefore(method, params)
    );
    controller.assertInfrastructureSupported = jest.fn(() => {
      throw Error('Missing infrastructure');
    });
    await expect(prepare()).rejects.toThrow('Missing infrastructure');
    expect(controller.assertInfrastructureSupported).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not cache a hydrated deployment when the owned phase changes', async () => {
    state.vault.accounts.SmartAccount[7].smartAccount = {
      ...metadata,
      isDeployed: false,
    };
    const hydrate = jest
      .spyOn(executionMetadata, 'readSmartAccountValidatorMetadata')
      .mockImplementation(async () => {
        generation++;
        return metadata as any;
      });
    try {
      await expect(prepare()).rejects.toThrow(
        'PALI_TRANSACTION_CONTEXT_CHANGED'
      );
      expect(controller.hydratedMetadataCache.size).toBe(0);
      expect(controller.executionContexts.size).toBe(0);
    } finally {
      hydrate.mockRestore();
    }
  });

  it('reuses the exact retained candidate without repeating preparation reads', async () => {
    const prepared = await prepare();
    const reads = provider.send.mock.calls.length;
    const estimates = provider.estimateGas.mock.calls.length;
    const reused = controller.reuseSmartAccountExecutions(
      [
        {
          target: TARGET.toUpperCase().replace('0X', '0x'),
          value: '0',
          data: '0x',
        },
      ],
      7,
      { executionContextId: prepared.executionContextId, expectedContext }
    );
    expect(reused).toEqual(prepared);
    expect(reused.userOperation).toBe(prepared.userOperation);
    expect(provider.send).toHaveBeenCalledTimes(reads);
    expect(provider.estimateGas).toHaveBeenCalledTimes(estimates);
  });

  it('binds retained reuse to wallet-authored token precision', async () => {
    const prepared = await prepare();
    const transfers = [
      {
        contractAddress: TARGET,
        recipient: OWNER,
        amountUnits: '1',
        decimals: 6,
      },
    ];
    const context = controller.executionContexts.get(
      prepared.executionContextId
    );
    context.prepared.expectedErc20Transfers = transfers;
    context.executionIntent = JSON.stringify({
      ...JSON.parse(context.executionIntent),
      expectedErc20Transfers: transfers,
    });
    const options = {
      executionContextId: prepared.executionContextId,
      expectedContext,
      expectedErc20Transfers: transfers,
    };
    expect(
      controller.reuseSmartAccountExecutions(calls, 7, options)
        .expectedErc20Transfers
    ).toEqual(transfers);
    expect(() =>
      controller.reuseSmartAccountExecutions(calls, 7, {
        ...options,
        expectedErc20Transfers: undefined,
      })
    ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
    expect(() =>
      controller.reuseSmartAccountExecutions(calls, 7, {
        ...options,
        expectedErc20Transfers: [{ ...transfers[0], decimals: 18 }],
      })
    ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    [[{ target: OWNER, value: '0', data: '0x' }]],
    [[{ target: TARGET, value: '1', data: '0x' }]],
    [[{ target: TARGET, value: '0', data: '0x1234' }]],
    [[]],
    [[...calls, ...calls]],
  ])('rejects a changed retained execution intent %j', async (executions) => {
    const prepared = await prepare();
    expect(() =>
      controller.reuseSmartAccountExecutions(executions, 7, {
        executionContextId: prepared.executionContextId,
        expectedContext,
      })
    ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { maxFeePerGas: '2000000001', maxPriorityFeePerGas: '1' },
    { maxFeePerGas: '2000000000', maxPriorityFeePerGas: '2' },
    { gasPrice: '2000000000' },
  ])(
    'rejects changed or removed retained fee overrides %j',
    async (changedFees) => {
      const feeOverrides = {
        maxFeePerGas: '2000000000',
        maxPriorityFeePerGas: '1',
      };
      const prepared = await controller.prepareSmartAccountExecutions(
        calls,
        7,
        {
          expectedContext,
          feeOverrides,
        }
      );
      expect(() =>
        controller.reuseSmartAccountExecutions(calls, 7, {
          executionContextId: prepared.executionContextId,
          expectedContext,
          feeOverrides: changedFees,
        })
      ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
      expect(send).not.toHaveBeenCalled();
    }
  );

  it.each([
    'account',
    'address',
    'chain',
    'RPC',
    'slip44',
    'session',
    'provider',
    'transaction',
  ])(
    'rejects retained preparation after its %s owner changes',
    async (axis) => {
      const prepared = await prepare();
      mutate(axis);
      expect(() =>
        controller.reuseSmartAccountExecutions(calls, 7, {
          executionContextId: prepared.executionContextId,
        })
      ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
      expect(send).not.toHaveBeenCalled();
    }
  );

  it('rejects another account and an expired retained preparation', async () => {
    const prepared = await prepare();
    const options = { executionContextId: prepared.executionContextId };
    expect(() =>
      controller.reuseSmartAccountExecutions(calls, 8, options)
    ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
    const now = jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.now() + 15 * 60 * 1000);
    try {
      expect(() =>
        controller.reuseSmartAccountExecutions(calls, 7, options)
      ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
    } finally {
      now.mockRestore();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('freshly checks the network before signing a reused candidate', async () => {
    const prepared = await prepare();
    controller.reuseSmartAccountExecutions(calls, 7, {
      executionContextId: prepared.executionContextId,
      expectedContext,
    });
    const originalSend = provider.send.getMockImplementation();
    provider.send.mockImplementation((method, params) =>
      method === 'eth_chainId'
        ? Promise.resolve('0x2')
        : originalSend(method, params)
    );
    await expect(
      controller.assertSmartAccountPreparedNonce(prepared.executionContextId)
    ).rejects.toThrow('wrong chain');
    expect(send).not.toHaveBeenCalled();
  });

  it('rechecks native value and prefund before extension authenticator entry', async () => {
    let balance = BigInt('1000000000000000000');
    const originalSend = provider.send.getMockImplementation();
    provider.send.mockImplementation(async (method, params) => {
      if (method === 'eth_getBalance') return '0x' + balance.toString(16);
      if (
        method === 'eth_call' &&
        params[0].data.startsWith(
          paliEntryPointInterface.getFunction('balanceOf')!.selector
        )
      )
        return paliEntryPointInterface.encodeFunctionResult('balanceOf', [0]);
      return originalSend(method, params);
    });
    const prepared = await controller.prepareSmartAccountExecutions(
      [{ target: TARGET, value: '123', data: '0x' }],
      7,
      { expectedContext }
    );
    balance = BigInt(122);
    await expect(
      controller.assertSmartAccountPreparedNonce(prepared.executionContextId)
    ).rejects.toThrow('Insufficient funds');
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['account', 'address', 'chain', 'RPC', 'slip44', 'session'])(
    'rejects an approval with stale %s before preparing',
    async (axis) => {
      mutate(axis);
      await expect(prepare()).rejects.toMatchObject({
        message: 'PALI_TRANSACTION_CONTEXT_CHANGED',
        transactionNotBroadcast: true,
      });
      expect(
        controller.assertSmartAccountExecutionTargetsAllowed
      ).not.toHaveBeenCalled();
    }
  );

  it.each([
    'account',
    'address',
    'chain',
    'RPC',
    'slip44',
    'session',
    'provider',
    'transaction',
  ])(
    'rejects %s changing while preparation awaits its target checks',
    async (axis) => {
      const gate = deferred<void>();
      controller.assertSmartAccountExecutionTargetsAllowed.mockReturnValue(
        gate.promise
      );
      const preparing = prepare();
      const rejected = expect(preparing).rejects.toMatchObject({
        transactionNotBroadcast: true,
      });
      mutate(axis);
      gate.resolve();
      await rejected;
      expect(provider.getFeeData).not.toHaveBeenCalled();
    }
  );

  it('preserves the original approval session rather than refreshing it at preparation', async () => {
    generation += 2; // Account A -> B -> A, or lock/unlock with A restored.
    await expect(prepare()).rejects.toMatchObject({
      transactionNotBroadcast: true,
    });
  });

  it.each(['account', 'RPC', 'session'])(
    'does not persist hydrated metadata after %s changes during the read',
    async (axis) => {
      const gate = deferred<any>();
      controller.getSmartAccountById = jest.fn(() => ({
        account: state.vault.accounts.SmartAccount[7],
        metadata,
      }));
      controller.hydrateSmartAccountMetadata = jest.fn(() => gate.promise);
      controller.persistSmartAccountMetadata = jest.fn();
      const operation = controller.hydrateSmartAccount(7, expectedContext);
      const rejected = expect(operation).rejects.toThrow();
      mutate(axis);
      gate.resolve(metadata);
      await rejected;
      expect(controller.persistSmartAccountMetadata).not.toHaveBeenCalled();
    }
  );

  it('keeps registration, deployment prefunding and submission outside the preparation controller', async () => {
    const prepared = await prepare();
    controller.approveSmartAccountExecutionFeeQuote(
      prepared.executionContextId,
      prepared.entryPointFeeQuote
    );
    expect(controller).not.toHaveProperty('registerSmartAccountOnChain');
    expect(controller).not.toHaveProperty(
      'ensureSmartAccountDeploymentPrefund'
    );
    expect(controller).not.toHaveProperty('submitSmartAccountExecution');
    expect(send).not.toHaveBeenCalled();
  });

  it('derives batch outcome identity from the issued operation context', async () => {
    const prepared = await prepare();
    const captured = controller.getPreparedCallsIdentity(
      prepared.executionContextId
    );
    expect(captured).toMatchObject({
      chainId: 1,
      sender: ADDRESS.toLowerCase(),
      userOpHash: prepared.actionHash.toLowerCase(),
    });
    expect(Object.isFrozen(captured)).toBe(true);
    expect(() => controller.getPreparedCallsIdentity('unknown')).toThrow();
    generation++;
    expect(() =>
      controller.getPreparedCallsIdentity(prepared.executionContextId)
    ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
  });

  it('binds the background signing token to its exact locally derived digest', async () => {
    const prepared = await prepare();
    expect(() =>
      controller.assertSmartAccountExecutionContext(
        prepared.executionContextId,
        prepared.actionHash
      )
    ).not.toThrow();
    expect(() =>
      controller.assertSmartAccountExecutionContext(
        prepared.executionContextId,
        HASH
      )
    ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
  });

  it('expires a preparation without producing a reusable signing authority', async () => {
    const prepared = await prepare();
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 16 * 60 * 1000);
    try {
      expect(() =>
        controller.assertSmartAccountExecutionContext(
          prepared.executionContextId,
          prepared.actionHash
        )
      ).toThrow('PALI_TRANSACTION_CONTEXT_CHANGED');
    } finally {
      clock.mockRestore();
    }
  });

  it('preserves an explicit legacy price below a higher provider recommendation in the prepared UserOp', async () => {
    const prepared = await controller.prepareSmartAccountExecutions(calls, 7, {
      expectedContext,
      feeOverrides: { gasPrice: '13' },
    });
    expect(prepared).toMatchObject({
      gasPrice: '13',
      maxFeePerGas: undefined,
      maxPriorityFeePerGas: undefined,
    });
    expect(prepared.userOperation.gasFees).toBe(
      encodeSmartAccountGasFees({
        maxFeePerGas: '13',
        maxPriorityFeePerGas: '13',
      })
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps an explicit zero legacy price instead of treating it as an absent override', async () => {
    pendingBaseFee = 0;
    provider.getFeeData.mockResolvedValue({
      gasPrice: 1000,
      lastBaseFeePerGas: 0,
      maxFeePerGas: 2000,
      maxPriorityFeePerGas: 1,
    });
    const prepared = await controller.prepareSmartAccountExecutions(calls, 7, {
      expectedContext,
      feeOverrides: { gasPrice: '0' },
    });
    expect(prepared.gasPrice).toBe('0');
    expect(prepared.userOperation.gasFees).toBe(
      encodeSmartAccountGasFees({
        maxFeePerGas: '0',
        maxPriorityFeePerGas: '0',
      })
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects an explicit legacy price below a known protocol base fee without substituting the recommendation', async () => {
    pendingBaseFee = 20;
    provider.getFeeData.mockResolvedValue({
      gasPrice: 1000,
      lastBaseFeePerGas: 20,
    });
    await expect(
      controller.prepareSmartAccountExecutions(calls, 7, {
        expectedContext,
        feeOverrides: { gasPrice: '13' },
      })
    ).rejects.toMatchObject({
      message: expect.stringContaining('current base fee'),
      transactionNotBroadcast: true,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    { gasPrice: '13', maxFeePerGas: '13' },
    { gasPrice: '13', maxPriorityFeePerGas: '0' },
    { gasPrice: '-1' },
    { gasPrice: 'not-a-price' },
    { gasPrice: (BigInt(1) << BigInt(128)).toString() },
  ])(
    'rejects an invalid or mixed legacy override before preparing: %j',
    async (feeOverrides) => {
      await expect(
        controller.prepareSmartAccountExecutions(calls, 7, {
          expectedContext,
          feeOverrides,
        })
      ).rejects.toMatchObject({ transactionNotBroadcast: true });
      expect(
        controller.assertSmartAccountExecutionTargetsAllowed
      ).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    }
  );

  it('freezes the explicit override before asynchronous preparation reads', async () => {
    const gate = deferred<void>();
    controller.assertSmartAccountExecutionTargetsAllowed.mockReturnValue(
      gate.promise
    );
    const feeOverrides = { gasPrice: '13' };
    const preparing = controller.prepareSmartAccountExecutions(calls, 7, {
      expectedContext,
      feeOverrides,
    });
    feeOverrides.gasPrice = '99';
    gate.resolve();
    expect((await preparing).gasPrice).toBe('13');
  });
});
