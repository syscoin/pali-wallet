jest.mock('../scripts/Background', () => ({
  getController: jest.fn(),
  notificationManager: {},
}));
jest.mock(
  '../scripts/Background/controllers/providers/patchFetchWithPaliHeaders',
  () => ({
    patchFetchWithPaliHeaders: jest.fn(),
  })
);
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: jest.fn() },
}));
jest.mock('utils/evmCallBlacklist', () => ({
  getBlacklistTargetsForEvmCallWithContractType: async () => [],
}));
jest.mock('utils/navigationState', () => ({
  getWalletNavigationScope: () => ({ account: 'owner', network: 'network' }),
}));

// Each host has its own TypeScript target; run the actual mobile modules here.
const { prepareNativeConnectionTransaction } = jest.requireActual(
  '../../apps/mobile/src/connections/transactionRuntime'
);
const { EvmTransferReadRpc } = jest.requireActual(
  '../../apps/mobile/src/custody/evmTransferReadRpc'
);
const { createNativeNetwork } = jest.requireActual(
  '../../apps/mobile/src/custody/networkContext'
);
import { webcrypto } from 'crypto';
import { computeAddress } from 'ethers/transaction';

import { getController } from '../scripts/Background';
import MainController from '../scripts/Background/controllers/MainController';
import store from 'state/store';
import { KeyringAccountType, type INetwork } from 'types/network';

import { NATIVE_EVM_FEE_FUNDING } from './evmFeeApproval';

const originalRandomUUID = Object.getOwnPropertyDescriptor(
  globalThis.crypto,
  'randomUUID'
);
beforeAll(() =>
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => webcrypto.randomUUID(),
  })
);
afterAll(() => {
  if (originalRandomUUID)
    Object.defineProperty(globalThis.crypto, 'randomUUID', originalRandomUUID);
  else delete (globalThis.crypto as Partial<Crypto>).randomUUID;
});

const xpub =
  '0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const FROM = computeAddress(xpub);
const TO = `0x${'22'.repeat(20)}`;
const cases = [
  {
    name: 'reviewed bridge call',
    estimate: 50000,
    fields: {
      data:
        '0x095ea7b3' +
        'cc'.repeat(20).padStart(64, '0') +
        'a'.padStart(64, '0'),
    },
    gas: '60000',
    maxFee: '7',
    submit: true,
  },
  {
    name: 'unfunded native sender',
    estimate: 21000,
    balance: '0',
    fields: {},
    reject: true,
    noEstimate: true,
  },
  {
    name: 'unfunded legacy native sender',
    estimate: 21000,
    balance: '0',
    fields: { type: '0x0' },
    reject: true,
    noEstimate: true,
  },
  {
    name: 'creation and ordered access list',
    estimate: 60001,
    fields: {
      to: null,
      data: '0x60006000',
      accessList: [
        {
          address: TO,
          storageKeys: [`0x${'33'.repeat(32)}`, `0x${'33'.repeat(32)}`],
        },
      ],
    },
    gas: '72002',
    maxFee: '7',
  },
  {
    name: 'custom-chain explicit block overflow',
    chainId: 123,
    estimate: 21001,
    block: 25000,
    fields: { gas: '25001' },
    reject: true,
  },

  {
    name: 'ceil default headroom',
    estimate: 21001,
    fields: {},
    gas: '25202',
    maxFee: '7',
  },
  {
    name: 'sufficient explicit gas',
    estimate: 21001,
    fields: { gas: '30000' },
    gas: '30000',
    maxFee: '7',
  },
  {
    name: 'insufficient explicit gas adjusted for review',
    estimate: 22000,
    fields: { gas: '21000' },
    gas: '26400',
    maxFee: '7',
  },
  {
    name: 'recommendation clamped to block',
    estimate: 22000,
    block: 25000,
    fields: {},
    gas: '25000',
    maxFee: '7',
  },
  {
    name: 'recommendation clamped to protocol',
    estimate: 14000000,
    fields: {},
    gas: '16777216',
    maxFee: '7',
  },
  {
    name: 'valid lower fee cap and zero tip',
    estimate: 21001,
    fields: { type: '0x2', maxFeePerGas: '2', maxPriorityFeePerGas: '0' },
    gas: '25202',
    maxFee: '2',
  },
  {
    name: 'insufficient fee cap adjusted for review',
    estimate: 21001,
    fields: { type: '0x2', maxFeePerGas: '1', maxPriorityFeePerGas: '0' },
    gas: '25202',
    maxFee: '7',
  },
  {
    name: 'insufficient legacy price adjusted for review',
    estimate: 21001,
    fields: { type: '0x0', gasPrice: '1' },
    gas: '25202',
    gasPrice: '4',
  },
  {
    name: 'sufficient explicit legacy price',
    estimate: 21001,
    fields: { type: '0x0', gasPrice: '3' },
    gas: '25202',
    gasPrice: '3',
  },
  {
    name: 'explicit protocol overflow',
    estimate: 14000000,
    fields: { gas: '16777217' },
    reject: true,
  },
  {
    name: 'explicit block overflow',
    estimate: 21001,
    block: 25000,
    fields: { gas: '25001' },
    reject: true,
  },
];

it.each(cases)('shares initial quote policy for $name', async (fixture) => {
  const chainId = fixture.chainId ?? 1,
    blockLimit = fixture.block ?? 30000000;
  const balance =
    'balance' in fixture ? fixture.balance : '1000000000000000000000000000000';
  const registration = createNativeNetwork({
    id: 'fee-fixture',
    name: 'Fee fixture',
    kind: 'evm',
    chainId: String(chainId),
    slip44: 60,
    rpcUrl: 'https://ethereum-rpc.publicnode.com',
    symbol: 'ETH',
    decimals: 18,
    testnet: false,
  });
  const network = {
    chainId,
    url: registration.rpcUrl,
    kind: 'ethereum',
    slip44: 60,
  } as INetwork;
  (store.getState as jest.Mock).mockReturnValue({
    vault: {
      isBitcoinBased: false,
      activeNetwork: network,
      activeAccount: { type: KeyringAccountType.HDAccount, id: 0 },
      accounts: {
        HDAccount: { 0: { address: FROM, xpub, xprv: 'encrypted fixture' } },
      },
    },
    vaultGlobal: { activeSlip44: 60 },
  });
  const header = {
    number: '0x10',
    hash: `0x${'aa'.repeat(32)}`,
    gasLimit: String(blockLimit),
    baseFeePerGas: '2',
  };
  const extensionEstimates: unknown[] = [],
    nativeEstimates: unknown[] = [];
  const provider = {
    signal: new AbortController().signal,
    verifyConfiguredChainId: jest.fn(async () => undefined),
    getGasPrice: async () => BigInt(4),
    async send(method: string, params: readonly unknown[]) {
      if (method === 'eth_getBlockByNumber')
        return {
          ...header,
          gasLimit: `0x${blockLimit.toString(16)}`,
          baseFeePerGas: '0x2',
        };
      if (method === 'eth_getBalance') return balance;
      if (method === 'eth_maxPriorityFeePerGas') return '2';
      if (method === 'eth_gasPrice') return '4';
      if (method === 'eth_estimateGas') {
        extensionEstimates.push(params[0]);
        return `0x${fixture.estimate.toString(16)}`;
      }
      throw new Error(`Unexpected extension RPC ${method}`);
    },
  };
  const wallet: any = Object.create(MainController.prototype);
  wallet.smartAccount = { assertExpectedExecutionContext: jest.fn() };
  wallet.assertWalletReadyForSigning = jest.fn();
  const hash = '0x' + '77'.repeat(32);
  const send = jest.fn(async () => ({ hash }));
  const keyring = {
    ethereumTransaction: {
      web3Provider: provider,
      sendFormattedTransaction: send,
    },
  };
  wallet.getActiveKeyring = () => keyring;
  wallet.sendAndSaveTransaction = jest.fn();
  jest.mocked(getController).mockReturnValue({ wallet } as any);
  wallet.captureFreshEvmRead = () => ({
    keyring,
    assertCurrent: jest.fn(),
    overrides: {},
    run: (operation: (rpc: typeof provider) => unknown) => operation(provider),
  });
  wallet.inspectOrdinaryEvmNonce = async () => ({
    nonce: 9,
    canonicalBlock: { number: header.number, hash: header.hash },
    balanceState: 'pending',
    nativeReservations: { canonical: BigInt(0), pending: BigInt(0) },
  });
  const read = new EvmTransferReadRpc(registration, {
    monotonicMilliseconds: () => 1,
    fetch: async (_url, init) => {
      const payload = JSON.parse(String(init.body));
      const respond = (request: {
        id: number;
        method: string;
        params: unknown[];
      }) => {
        let result: unknown;
        if (request.method === 'eth_chainId')
          result = `0x${chainId.toString(16)}`;
        else if (request.method === 'eth_getBlockByNumber')
          result = {
            ...header,
            number: request.params[0] === '0x10' ? '0x10' : header.number,
            gasLimit: `0x${blockLimit.toString(16)}`,
            baseFeePerGas: '0x2',
          };
        else if (request.method === 'eth_getTransactionCount') result = '0x9';
        else if (request.method === 'eth_getBalance')
          result = `0x${BigInt(balance).toString(16)}`;
        else if (request.method === 'eth_gasPrice') result = '0x4';
        else if (request.method === 'eth_maxPriorityFeePerGas') result = '0x2';
        else if (request.method === 'eth_estimateGas') {
          nativeEstimates.push(request.params[0]);
          result = `0x${fixture.estimate.toString(16)}`;
        } else throw new Error(`Unexpected native RPC ${request.method}`);
        return { jsonrpc: '2.0', id: request.id, result };
      };
      const response = Array.isArray(payload)
        ? payload.map(respond)
        : respond(payload);
      return {
        ok: true,
        status: 200,
        redirected: false,
        url: '',
        headers: {
          get: (name: string) =>
            name === 'content-type' ? 'application/json' : null,
        },
        text: async () => JSON.stringify(response),
      } as Response;
    },
  });
  const input = {
    from: FROM,
    to: TO,
    data: '0x',
    value: '0x0',
    ...fixture.fields,
  };
  const expectedContext = {
    account: { id: 0, type: KeyringAccountType.HDAccount, address: FROM },
    chainId,
    rpcUrl: network.url,
    slip44: 60,
    sessionGeneration: 1,
  };
  const dappNonceApproval = { nonce: 9, source: 'automatic' };
  const authorizeDapp = jest.fn(),
    dappApprovalOwner = {};
  const extension = wallet.reviewDappEvmFee(
    input,
    expectedContext,
    undefined,
    authorizeDapp,
    dappApprovalOwner
  );
  const native = prepareNativeConnectionTransaction(input, {
    gasPolicy: { kind: 'estimate' },
    funding: NATIVE_EVM_FEE_FUNDING,
    network: registration,
    rpc: read,
    signal: new AbortController().signal,
    assertCurrent: jest.fn(),
    now: () => 1,
    planner: async (sample) => ({
      kind: 'ready',
      nonce: sample.nonceOverride ?? 9,
      balanceState: 'pending',
      nativeReservations: { canonical: BigInt(0), pending: BigInt(0) },
    }),
    async sign() {
      throw new Error('No signing in quote test');
    },
    async submit() {
      throw new Error('No submission in quote test');
    },
  });
  if ('reject' in fixture) {
    await Promise.all([
      expect(extension).rejects.toThrow(),
      expect(native).rejects.toThrow(),
    ]);
    if ('noEstimate' in fixture) {
      expect(extensionEstimates).toHaveLength(0);
      expect(nativeEstimates).toHaveLength(0);
    }
    return;
  }
  const [ext, mobile] = await Promise.all([extension, native]);
  expect(ext.transaction.gasLimit).toBe(fixture.gas);
  expect(mobile.transaction.gasLimit).toBe(fixture.gas);
  if ('gasPrice' in fixture) {
    expect(ext.transaction.gasPrice).toBe(fixture.gasPrice);
    expect(mobile.transaction.type === 0 && mobile.transaction.gasPrice).toBe(
      fixture.gasPrice
    );
  } else {
    expect(ext.transaction.maxFeePerGas).toBe(fixture.maxFee);
    expect(
      mobile.transaction.type === 2 && mobile.transaction.maxFeePerGas
    ).toBe(fixture.maxFee);
    expect(
      mobile.transaction.type === 2 && mobile.transaction.maxPriorityFeePerGas
    ).toBe(ext.transaction.maxPriorityFeePerGas);
  }
  expect(nativeEstimates).toEqual(extensionEstimates);
  if (input.to === null) expect(nativeEstimates[0]).not.toHaveProperty('to');
  expect(nativeEstimates[0]).not.toHaveProperty('gas');
  expect(nativeEstimates[0]).not.toHaveProperty('gasLimit');
  expect(mobile.feeComparison).toEqual(ext.feeComparison);
  if (mobile.transaction.type === 0) {
    expect(nativeEstimates[0]).toHaveProperty(
      'gasPrice',
      `0x${BigInt(mobile.transaction.gasPrice).toString(16)}`
    );
    expect(nativeEstimates[0]).not.toHaveProperty('maxFeePerGas');
  } else {
    expect(nativeEstimates[0]).toHaveProperty(
      'maxFeePerGas',
      `0x${BigInt(mobile.transaction.maxFeePerGas).toString(16)}`
    );
    expect(nativeEstimates[0]).toHaveProperty(
      'maxPriorityFeePerGas',
      `0x${BigInt(mobile.transaction.maxPriorityFeePerGas).toString(16)}`
    );
    expect(nativeEstimates[0]).not.toHaveProperty('gasPrice');
  }
  if ('submit' in fixture) {
    const submit = (owner: object) =>
      wallet.sendAndSaveEthTransaction(
        ext.transaction,
        false,
        undefined,
        undefined,
        {
          genericReviewId: ext.id,
          dappApprovalOwner: owner,
          expectedContext,
          authorizeDapp,
          dappNonceApproval,
          submission: { kind: 'transaction' },
        }
      );
    await expect(submit({})).rejects.toMatchObject({
      transactionNotBroadcast: true,
    });
    expect(send).not.toHaveBeenCalled();
    await expect(submit(dappApprovalOwner)).resolves.toEqual({ hash });
    expect(send).toHaveBeenCalledWith(
      ext.transaction,
      false,
      expect.objectContaining({
        mode: 'reviewed-generic',
        reviewId: ext.id,
        walletNonce: dappNonceApproval,
      })
    );
    await expect(submit(dappApprovalOwner)).rejects.toMatchObject({
      transactionNotBroadcast: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(extensionEstimates).toEqual([
      nativeEstimates[0],
      nativeEstimates[0],
    ]);
  }
});
