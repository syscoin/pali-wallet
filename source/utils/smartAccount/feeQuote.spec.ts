import { BigNumber } from 'utils/ethersV6Compat';

import {
  isSmartAccountFeeQuoteChanged,
  prepareSmartAccountFeeQuote,
} from './execution';

const sender = '0x' + '11'.repeat(20);
const feePayer = { address: '0x' + '44'.repeat(20), id: 2, type: 'HDAccount' };
const executions = [
  { target: '0x' + '22'.repeat(20), data: '0x1234', value: '0x1' },
  { target: '0x' + '33'.repeat(20), data: '0x', value: '0' },
];
const packed = (a: number, b: number) =>
  '0x' + [a, b].map((n) => n.toString(16).padStart(32, '0')).join('');
const prepared = () => ({
  executionContextId: 'read-only-quote',
  gasPayer: { ...feePayer },
  executions: executions.map((execution) => ({ ...execution })),
  userOperation: {
    sender,
    accountGasLimits: packed(700000, 30000),
    preVerificationGas: '130000',
    gasFees: packed(0, 5),
  },
});

describe('trusted smart-account fee quote', () => {
  it.each([
    [2, false],
    [1, false],
    [2, true],
  ] as const)(
    'checks the prepared policy with threshold %s and signer available %s',
    async (threshold, available) => {
      const composite = '0x' + '33'.repeat(20);
      const slh = '0x' + '66'.repeat(20);
      const config = { keyId: 'fixture', pkRoot: 'root', pkSeed: 'seed' };
      const controllerEmitter = jest
        .fn()
        .mockResolvedValueOnce({
          ...prepared(),
          smartAccount: {
            auth: { validator: composite },
            installedModules: [
              {
                type: 'validator',
                id: 'composite',
                address: composite,
                config: { threshold, childValidators: [sender, slh] },
              },
              { type: 'validator', id: 'slh-dsa', address: slh, config },
            ],
          },
        })
        .mockResolvedValueOnce(available);
      const quote = prepareSmartAccountFeeQuote({
        accountAddress: sender,
        controllerEmitter,
        executions,
        requireLocalSlhSigner: true,
      });
      if (threshold === 2 && !available)
        await expect(quote).rejects.toHaveProperty(
          'code',
          'SLH_DSA_LOCAL_SIGNER_MISSING'
        );
      else
        await expect(quote).resolves.toHaveProperty(
          'executionContextId',
          'read-only-quote'
        );
      expect(controllerEmitter.mock.calls.length).toBe(threshold === 2 ? 2 : 1);
      if (threshold === 2)
        expect(controllerEmitter).toHaveBeenLastCalledWith(
          ['wallet', 'hasSLHDSALocalSignerState'],
          [config]
        );
    }
  );
  it.each([undefined, false, true])(
    'recognizes only a typed definite pre-broadcast fee error (%s)',
    (transactionNotBroadcast) => {
      expect(
        isSmartAccountFeeQuoteChanged({
          message: 'PALI_SMART_ACCOUNT_FEE_QUOTE_CHANGED',
          transactionNotBroadcast,
        })
      ).toBe(transactionNotBroadcast === true);
    }
  );
  it('quotes full ordered batch prefund through preparation only', async () => {
    const emitter = jest.fn().mockResolvedValue(prepared());
    await expect(
      prepareSmartAccountFeeQuote({
        accountAddress: sender,
        accountId: 19,
        controllerEmitter: emitter,
        executions,
        feeOverrides: { maxFeePerGas: '5', maxPriorityFeePerGas: '0' },
      })
    ).resolves.toEqual({
      executionContextId: 'read-only-quote',
      feePayer,
      gasUnits: '860000',
      maximumFeeWei: '4300000',
    });
    expect(emitter).toHaveBeenCalledTimes(1);
    expect(emitter.mock.calls[0][0]).toEqual([
      'wallet',
      'prepareSmartAccountExecutions',
    ]);
    expect(emitter.mock.calls[0][1][0]).toEqual(executions);
    expect(emitter.mock.calls[0][1][1]).toBe(19);
  });

  it('requires the worker-issued payer budget when preparing a wallet Send quote', async () => {
    const candidate = prepared();
    const payerBudget = {
      gasTank: false,
      maximumFeeWei: '5500000',
      maximumPrefundFeeWei: '0',
      maximumPrefundWei: '0',
    };
    const controllerEmitter = jest
      .fn()
      .mockResolvedValueOnce({
        ...candidate,
        entryPointFeeQuote: {
          executionContextId: candidate.executionContextId,
          payerBudget,
        },
      })
      .mockResolvedValueOnce(candidate);
    const input = {
      accountAddress: sender,
      controllerEmitter,
      executions,
      includePayerBudget: true as const,
    };
    const quote = await prepareSmartAccountFeeQuote(input);
    expect(quote.payerBudget).toEqual(payerBudget);
    expect(Object.isFrozen(quote.payerBudget)).toBe(true);
    expect(controllerEmitter.mock.calls[0][1][2]).toHaveProperty(
      'includePayerBudget',
      true
    );
    await expect(prepareSmartAccountFeeQuote(input)).rejects.toThrow(
      'Invalid smart account fee quote'
    );
  });

  it('captures wallet-authored precision before awaiting preparation', async () => {
    const transfers = [
      {
        contractAddress: executions[0].target,
        recipient: sender,
        amountUnits: '1',
        decimals: 6,
      },
    ];
    const emitter = jest.fn().mockResolvedValue(prepared());
    const result = prepareSmartAccountFeeQuote({
      accountAddress: sender,
      executions,
      expectedErc20Transfers: transfers,
      controllerEmitter: emitter,
      feeOverrides: { gasPrice: '5' },
    });
    transfers[0].decimals = 18;
    await result;
    const captured = emitter.mock.calls[0][1][2].expectedErc20Transfers;
    expect(captured[0].decimals).toBe(6);
    expect(Object.isFrozen(captured[0])).toBe(true);
  });

  it.each([
    [
      'sender',
      (result: any) => (result.userOperation.sender = executions[0].target),
    ],
    ['target', (result: any) => (result.executions[0].target = sender)],
    ['data', (result: any) => (result.executions[0].data = '0x5678')],
    ['value', (result: any) => (result.executions[0].value = '2')],
    ['order', (result: any) => result.executions.reverse()],
    ['length', (result: any) => result.executions.pop()],
    ['context', (result: any) => delete result.executionContextId],
    ['missing payer', (result: any) => delete result.gasPayer],
    ['payer address', (result: any) => (result.gasPayer.address = 'invalid')],
    ['payer ID', (result: any) => (result.gasPayer.id = -1)],
    ['payer type', (result: any) => (result.gasPayer.type = 'SmartAccount')],
    ['gas', (result: any) => (result.userOperation.accountGasLimits = '0x00')],
    ['fee cap', (result: any) => (result.userOperation.gasFees = packed(0, 6))],
    [
      'negative gas',
      (result: any) => (result.userOperation.preVerificationGas = '-1'),
    ],
    [
      'unsafe gas',
      (result: any) =>
        (result.userOperation.preVerificationGas = '9007199254740992'),
    ],
  ])('rejects changed or malformed %s', async (_, mutate) => {
    const result = prepared();
    mutate(result);
    await expect(
      prepareSmartAccountFeeQuote({
        accountAddress: sender,
        controllerEmitter: jest.fn().mockResolvedValue(result),
        executions,
        feeOverrides: { gasPrice: '5' },
      })
    ).rejects.toThrow();
  });

  it('uses verified gas-tank zero and honors an explicit maximum gas bound', async () => {
    const result = prepared();
    result.userOperation.gasFees = packed(0, 0);
    const params = {
      accountAddress: sender,
      controllerEmitter: jest.fn().mockResolvedValue(result),
      executions,
      feeOverrides: { gasPrice: '5' },
    };
    await expect(prepareSmartAccountFeeQuote(params)).resolves.toEqual({
      executionContextId: 'read-only-quote',
      feePayer,
      gasUnits: '860000',
      maximumFeeWei: '0',
    });
    await expect(
      prepareSmartAccountFeeQuote({
        ...params,
        maximumGasUnits: BigNumber.from(859999).toString(),
      })
    ).rejects.toThrow();
  });

  it('rejects an account/context mismatch before any controller call', async () => {
    const emitter = jest.fn();
    await expect(
      prepareSmartAccountFeeQuote({
        accountAddress: sender,
        executions,
        controllerEmitter: emitter,
        expectedContext: {
          account: {
            address: executions[0].target,
            id: 19,
            type: 'SmartAccount',
          },
          chainId: 57057,
          rpcUrl: 'rpc-a',
          slip44: 57,
        } as any,
      })
    ).rejects.toThrow();
    expect(emitter).not.toHaveBeenCalled();
  });
});
