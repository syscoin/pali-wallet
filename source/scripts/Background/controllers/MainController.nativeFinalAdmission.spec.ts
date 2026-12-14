/** @jest-environment node */
jest.mock('..', () => ({
  getController: jest.fn(),
  notificationManager: { cleanup: jest.fn() },
}));
jest.mock('./providers/patchFetchWithPaliHeaders', () => ({
  patchFetchWithPaliHeaders: jest.fn(),
}));
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => mockState,
    dispatch: jest.fn(),
    subscribe: jest.fn(() => () => undefined),
  },
}));

import { SoftwareKeyring } from '@sidhujag/sysweb3-keyring/cjs/software.js';
import { EthereumTransactions } from '@sidhujag/sysweb3-keyring/cjs/transactions/ethereum';
import { serializePreparedEvmTransaction } from '@sidhujag/sysweb3-keyring/cjs/transactions/evm-envelope.js';
import * as prepared from '@sidhujag/sysweb3-keyring/cjs/transactions/prepared-evm.js';
import { webcrypto } from 'crypto';
import { Transaction } from 'ethers/transaction';
import { Wallet } from 'ethers/wallet';

import { getController } from '..';
import { EVM_NETWORK_DEFINITIONS } from '../../../shared/evmNetworks';
import { EvmSignedRecords } from '../../../wallet/evmSignedRecords';
import { walletPersistenceGate } from 'state/paliStorage';
import { KeyringAccountType } from 'types/network';
import { getWalletNavigationScope } from 'utils/navigationState';
import { blacklistService } from 'utils/security/blacklistService';

import MainController from './MainController';
import SmartAccountController from './smartAccount';

const signer = new Wallet('0x' + '1'.padStart(64, '0'));
const recipient = '0x' + '2'.repeat(40);
const blockHash = '0x' + 'ab'.repeat(32);
let mockState: any;

function fixture(
  type: 0 | 2,
  boundary: 'signing' | 'storage',
  accountType = KeyringAccountType.HDAccount
) {
  mockState = {
    vault: {
      isBitcoinBased: false,
      activeAccount: { id: 0, type: accountType },
      activeNetwork: {
        ...EVM_NETWORK_DEFINITIONS.find(
          ({ network }) => network.chainId === 57057
        )!.network,
      },
      accounts: {
        [accountType]: {
          0: {
            address: signer.address,
            xpub: signer.signingKey.publicKey,
            xprv: 'fixture ciphertext',
            isImported: accountType === KeyringAccountType.Imported,
          },
        },
        Ledger: {},
        Trezor: {},
        SmartAccount: {},
      },
      accountTransactions: {
        [accountType]: { 0: { ethereum: { 57057: [] } } },
      },
    },
    vaultGlobal: { activeSlip44: 60 },
  };
  const state = {
    gas: 21000,
    baseFee: 1,
    blockGas: 30000000,
    balance: 1000000,
    height: 16,
    reorg: false,
    pendingNonce: '0x0',
    legacyPendingHash: '',
  };
  const calls: Array<{ method: string; params: unknown[] }> = [];
  const rpc = {
    signal: new AbortController().signal,
    verifyConfiguredChainId: jest.fn(async () => undefined),
    send: jest.fn(async (method: string, params: unknown[]) => {
      calls.push({ method, params });
      if (method === 'eth_getBlockByNumber') {
        const height =
          params[0] === 'latest' ? state.height : Number(params[0]);
        return {
          number: `0x${height.toString(16)}`,
          hash:
            state.reorg && params[0] !== 'latest'
              ? '0x' + 'cd'.repeat(32)
              : height === 16
              ? blockHash
              : '0x' + 'bc'.repeat(32),
          gasLimit: `0x${state.blockGas.toString(16)}`,
          baseFeePerGas: `0x${state.baseFee.toString(16)}`,
        };
      }
      if (method === 'eth_getTransactionCount')
        return params[1] === 'pending' ? state.pendingNonce : '0x0';
      if (method === 'eth_getTransactionByHash')
        return state.legacyPendingHash && params[0] === state.legacyPendingHash
          ? {
              hash: state.legacyPendingHash,
              from: signer.address,
              nonce: '0x0',
              chainId: '0xdee1',
              blockHash: null,
              blockNumber: null,
              transactionIndex: null,
            }
          : null;
      if (method === 'eth_getBalance') return `0x${state.balance.toString(16)}`;
      if (method === 'eth_estimateGas') return `0x${state.gas.toString(16)}`;
      throw new Error(`Unexpected RPC ${method}`);
    }),
    sendTransaction: jest.fn(async (raw: string) => ({
      hash: Transaction.from(raw).hash,
      nonce: 0,
    })),
  };
  let mutate = () => undefined;
  let saved: string | undefined;
  const journal = new EvmSignedRecords({
    async read() {
      return saved;
    },
    async compareAndSet(_id, expected, next, assertCurrent) {
      assertCurrent();
      if (saved !== expected) return false;
      saved = next;
      if (boundary === 'storage') mutate();
      return true;
    },
  });
  const wallet: any = Object.create(MainController.prototype);
  const keyring: any = Object.assign(Object.create(SoftwareKeyring.prototype), {
    sessionPassword: { isCleared: () => false },
    sessionMnemonic: { isCleared: () => false },
    privateRecordSessionRevision: 0,
    getDecryptedMnemonic: () => 'Native final admission fixture',
    isUnlocked: () => true,
  });
  const sdk = new EthereumTransactions(
    () => mockState.vault.activeNetwork,
    () => ({ address: signer.address, decryptedPrivateKey: signer.privateKey }),
    () => ({
      activeAccountType: accountType,
      activeAccountId: 0,
      accounts: mockState.vault.accounts,
      activeNetwork: mockState.vault.activeNetwork,
    }),
    undefined as never,
    undefined as never,
    () => () => undefined,
    (context) => wallet.captureEvmSignedSubmission(keyring, context)
  );
  Object.defineProperty(sdk, 'web3Provider', { get: () => rpc });
  keyring.ethereumTransaction = sdk;
  wallet.walletSessionGeneration = 7;
  wallet.networkRequestGeneration = 11;
  wallet.getActiveKeyring = jest.fn(() => keyring);
  wallet.getRetainedEvmRecords = jest.fn(() => journal);
  wallet.getWalletSetupStatus = jest.fn(() => null);
  wallet.sendAndSaveTransaction = jest.fn(async () => undefined);
  wallet.captureFreshEvmRead = jest.fn(() => ({
    keyring,
    network: mockState.vault.activeNetwork,
    overrides: {},
    assertCurrent: () => undefined,
    run: (work: (provider: typeof rpc) => unknown) => work(rpc),
  }));
  (getController as jest.Mock).mockReturnValue({ wallet });
  jest
    .spyOn(blacklistService, 'checkAddress')
    .mockResolvedValue({ isBlacklisted: false } as any);
  const realSign = prepared.signPreparedEvmEnvelope;
  const signed = jest
    .spyOn(prepared, 'signPreparedEvmEnvelope')
    .mockImplementation((...args) => {
      const result = realSign(...args);
      if (boundary === 'signing') mutate();
      return result;
    });
  const input = {
    from: signer.address,
    to: recipient,
    chainId: 57057,
    nonce: 0,
    value: '1',
    data: '0x',
    gasLimit: '25200',
    ...(type === 0
      ? { gasPrice: '10' }
      : { maxFeePerGas: '10', maxPriorityFeePerGas: '1' }),
  };
  return {
    wallet,
    rpc,
    calls,
    state,
    signed,
    input,
    setMutation(change: () => void) {
      mutate = () => {
        state.height = 17;
        change();
      };
    },
    async send() {
      const scope = getWalletNavigationScope();
      const review = await wallet.reviewNativeEvmFee(
        input,
        type === 0,
        '252000',
        scope
      );
      calls.length = 0;
      rpc.verifyConfiguredChainId.mockClear();
      return wallet.sendAndSaveEthTransaction(
        input,
        type === 0,
        undefined,
        undefined,
        {
          nativeReview: { id: review.id, scope },
        }
      );
    },
    saved: () => saved,
  };
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: webcrypto,
  });
  walletPersistenceGate.blocked = false;
});
afterEach(() => jest.restoreAllMocks());

describe.each([0, 2] as const)('native type %s final fee admission', (type) => {
  it('retains an acknowledged hash without copying it to a replacement wallet', async () => {
    const f = fixture(type, 'storage');
    f.rpc.sendTransaction.mockImplementationOnce(async (raw) => {
      f.wallet.walletSessionGeneration += 1;
      return { hash: Transaction.from(raw).hash, nonce: 0 };
    });
    const result = await f.send();
    expect(f.rpc.sendTransaction).toHaveBeenCalledTimes(1);
    expect(result.hash).toBe(
      Transaction.from(f.rpc.sendTransaction.mock.calls[0][0]).hash
    );
    expect(f.wallet.sendAndSaveTransaction).not.toHaveBeenCalled();
  });

  it.each(['signing', 'storage'] as const)(
    'keeps unchanged exact bytes after %s',
    async (boundary) => {
      const f = fixture(type, boundary);
      await expect(f.send()).resolves.toHaveProperty('hash');
      expect(f.signed).toHaveBeenCalledTimes(1);
      expect(f.rpc.sendTransaction).toHaveBeenCalledTimes(1);
      const transaction = Transaction.from(
        f.rpc.sendTransaction.mock.calls[0][0]
      );
      expect(transaction.gasLimit).toBe(BigInt(25200));
      expect(transaction.gasPrice ?? transaction.maxFeePerGas).toBe(BigInt(10));
      expect(f.saved()).toBeDefined();
      expect(
        f.calls.filter(({ method }) => method === 'eth_estimateGas')
      ).toHaveLength(2);
      expect(f.rpc.verifyConfiguredChainId).toHaveBeenCalledTimes(5);
      expect(f.calls).toHaveLength(14);
    }
  );

  it.each([
    ['estimate', 'signing'],
    ['estimate', 'storage'],
    ['base fee', 'signing'],
    ['base fee', 'storage'],
    ['block gas', 'signing'],
    ['block gas', 'storage'],
    ['balance', 'signing'],
    ['balance', 'storage'],
  ] as const)('rejects %s growth/loss after %s', async (change, boundary) => {
    const f = fixture(type, boundary);
    f.setMutation(() => {
      if (change === 'estimate') f.state.gas = 25201;
      if (change === 'base fee') f.state.baseFee = 11;
      if (change === 'block gas') f.state.blockGas = 25199;
      if (change === 'balance') f.state.balance = 252000;
    });
    const failure = await f.send().catch((error: unknown) => error);
    expect(failure).toMatchObject({ transactionNotBroadcast: true });
    expect((failure as Error).message).toMatch(
      change === 'estimate'
        ? /gas limit is no longer sufficient/
        : change === 'base fee'
        ? /below the current base fee/
        : change === 'block gas'
        ? /gas limit exceeds the network limit/
        : /Insufficient funds/
    );
    expect(f.signed).toHaveBeenCalledTimes(1);
    expect(f.saved()).toBeDefined();
    expect(f.rpc.sendTransaction).not.toHaveBeenCalled();
    expect(f.rpc.send).toHaveBeenCalledWith('eth_getBlockByNumber', [
      'latest',
      false,
    ]);
  });

  it.each([
    'network request',
    'session',
    'account',
    'endpoint',
    'pending nonce',
    'legacy pending',
  ] as const)(
    'declines a changed %s after journal persistence',
    async (change) => {
      const f = fixture(type, 'storage');
      delete (f.input as { nonce?: number }).nonce;
      const hash = '0x' + 'ab'.repeat(32);
      f.setMutation(() => {
        if (change === 'network request')
          f.wallet.networkRequestGeneration += 2;
        if (change === 'session') f.wallet.walletSessionGeneration++;
        if (change === 'account') mockState.vault.activeAccount.id = 1;
        if (change === 'endpoint')
          mockState.vault.activeNetwork.url = 'https://changed.invalid';
        if (change === 'pending nonce') f.state.pendingNonce = '0x1';
        if (change === 'legacy pending') {
          f.state.legacyPendingHash = hash;
          mockState.vault.accountTransactions.HDAccount[0].ethereum[57057] = [
            { hash, from: signer.address, nonce: 0 },
          ];
        }
      });
      await expect(f.send()).rejects.toMatchObject({
        transactionNotBroadcast: true,
      });
      expect(f.signed).toHaveBeenCalledTimes(1);
      expect(f.saved()).toBeDefined();
      expect(f.rpc.sendTransaction).not.toHaveBeenCalled();
      if (change === 'legacy pending')
        expect(f.rpc.send).toHaveBeenCalledWith('eth_getTransactionByHash', [
          hash,
        ]);
    }
  );

  it('accepts a new canonical head after persistence', async () => {
    const f = fixture(type, 'storage');
    f.setMutation(() => undefined);
    await expect(f.send()).resolves.toHaveProperty('hash');
    expect(f.rpc.send).toHaveBeenCalledWith('eth_getBlockByNumber', [
      '0x11',
      false,
    ]);
    expect(f.rpc.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('rejects a replaced final canonical head after persistence', async () => {
    const f = fixture(type, 'storage');
    f.setMutation(() => {
      f.state.reorg = true;
    });
    await expect(f.send()).rejects.toThrow('Canonical balance changed');
    expect(f.rpc.send).toHaveBeenCalledWith('eth_getBlockByNumber', [
      '0x11',
      false,
    ]);
    expect(f.rpc.sendTransaction).not.toHaveBeenCalled();
  });

  it('checks an imported payer with an automatically allocated nonce', async () => {
    const f = fixture(type, 'storage', KeyringAccountType.Imported);
    delete (f.input as { nonce?: number }).nonce;
    f.setMutation(() => {
      f.state.gas = 25201;
    });
    await expect(f.send()).rejects.toThrow('gas limit is no longer sufficient');
    expect(f.signed).toHaveBeenCalledTimes(1);
    expect(f.rpc.sendTransaction).not.toHaveBeenCalled();
  });

  it('retains the original review deadline after storage', async () => {
    let now = 1000;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    const f = fixture(type, 'storage');
    f.setMutation(() => {
      now += 90001;
    });
    await expect(f.send()).rejects.toThrow('EVM fee approval expired');
    expect(f.signed).toHaveBeenCalledTimes(1);
    expect(f.saved()).toBeDefined();
    expect(f.rpc.sendTransaction).not.toHaveBeenCalled();
  });

  it.each(['estimate', 'base fee', 'block gas'] as const)(
    'rejects a changed %s before signer entry',
    async (change) => {
      const f = fixture(type, 'signing');
      if (change === 'estimate') f.state.gas = 25201;
      if (change === 'base fee') f.state.baseFee = 11;
      if (change === 'block gas') f.state.blockGas = 25199;
      await expect(f.send()).rejects.toMatchObject({
        transactionNotBroadcast: true,
      });
      expect(f.signed).not.toHaveBeenCalled();
      expect(f.saved()).toBeUndefined();
      expect(f.rpc.sendTransaction).not.toHaveBeenCalled();
    }
  );
});

describe.each([KeyringAccountType.Ledger, KeyringAccountType.Trezor])(
  '%s native hardware review',
  (account) => {
    function device(chainId: number, type: 0 | 2 = 2) {
      const f = fixture(type, 'signing', account);
      const { wallet } = f;
      mockState.vault.activeNetwork = {
        ...EVM_NETWORK_DEFINITIONS.find(
          ({ network }) => network.chainId === chainId
        )!.network,
      };
      mockState.vault.accounts[account][0] = {
        address: signer.address,
        isLedgerWallet: account === KeyringAccountType.Ledger,
        isTrezorWallet: account === KeyringAccountType.Trezor,
      };
      const sdk = wallet.ethereumTransaction;
      const sign = jest.fn((tx: Transaction) => {
        const { r, s, v } = signer.signingKey.sign(tx.unsignedHash);
        return { r: r.slice(2), s: s.slice(2), v: v.toString(16) };
      });
      sdk.ledgerSigner = {
        evm: {
          signEVMTransaction: async ({ rawTx }: any) =>
            sign(Transaction.from('0x' + rawTx)),
        },
      };
      sdk.trezorSigner = {
        signEthTransaction: async ({ tx }: any) => ({
          success: true,
          payload: sign(Transaction.from({ ...tx, type })),
        }),
      };
      wallet.smartAccount = Object.assign(
        Object.create(SmartAccountController.prototype),
        {
          deps: {
            getWalletSessionGeneration: () => wallet.walletSessionGeneration,
          },
        }
      );

      const scope = getWalletNavigationScope();
      const input = { ...f.input, chainId, nonce: undefined };
      const quote = (patch = {}) =>
        wallet.reviewWalletEvmFee({ ...input, ...patch }, scope);
      const submit = (review: any, patch = {}) =>
        wallet.sendAndSaveEthTransaction(
          { ...review.transaction, ...patch },
          type === 0,
          undefined,
          undefined,
          {
            hardwareScope: scope,
            genericReviewId: review.id,
            submission: { kind: 'transaction' },
          }
        );
      return { ...f, sign, quote, submit };
    }
    it.each([1, 57, 5700])(
      'submits only the reviewed bytes on %s',
      async (chain) => {
        const f = device(chain, chain === 57 ? 0 : 2);
        const quote = await f.quote(
          chain === 5700 ? { maxPriorityFeePerGas: '0' } : {}
        );
        expect(quote.maximumFeeUnits).toBe('252000');
        const result = await f.submit(quote);
        const raw = Transaction.from(f.rpc.sendTransaction.mock.calls[0]![0]);
        expect(raw.hash).toBe(result.hash);
        expect(raw.from).toBe(signer.address);
        expect(raw.to).toBe(recipient);
        expect(raw.value).toBe(BigInt(1));
        expect(raw.chainId).toBe(BigInt(chain));
        if (chain === 5700) expect(raw.maxPriorityFeePerGas).toBe(BigInt(0));
        expect(f.signed).not.toHaveBeenCalled();
        expect(raw.unsignedSerialized).toBe(
          serializePreparedEvmTransaction(quote.transaction)
        );
        expect(f.sign.mock.calls[0]![0].unsignedHash).toBe(raw.unsignedHash);
        await expect(f.submit(quote)).rejects.toMatchObject({
          transactionNotBroadcast: true,
        });
        expect(f.sign).toHaveBeenCalledTimes(1);
        expect(f.rpc.sendTransaction).toHaveBeenCalledTimes(1);
      }
    );

    it.each([5757, 57057])(
      'keeps zkSYS %s outside hardware authorization',
      async (chain) => {
        const f = device(chain);
        await expect(f.quote()).rejects.toMatchObject({
          transactionNotBroadcast: true,
        });
        expect(f.rpc.send).not.toHaveBeenCalled();
        expect(f.sign).not.toHaveBeenCalled();
      }
    );
    it('requires a current native transfer and the unchanged reviewed envelope', async () => {
      const f = device(57);
      for (const change of [
        { data: '0x1234' },
        { to: null },
        { value: '0' },
        { maxFeePerGas: '0', maxPriorityFeePerGas: '0' },
        { accessList: [{ address: recipient, storageKeys: [] }] },
      ]) {
        await expect(f.quote(change)).rejects.toThrow();
      }
      for (const change of [
        { data: '0x1234' },
        { to: signer.address },
        { value: '2' },
        { from: recipient },
        { nonce: '1' },
        { gasLimit: '25201' },
        { maxFeePerGas: '11' },
        { chainId: '1' },
      ]) {
        await expect(f.submit(await f.quote(), change)).rejects.toMatchObject({
          transactionNotBroadcast: true,
        });
      }
      const stale = await f.quote();
      mockState.vault.accounts[account][0].paymentProfile = 'shrincs-pending';
      await expect(f.submit(stale)).rejects.toMatchObject({
        transactionNotBroadcast: true,
      });
      expect(f.sign).not.toHaveBeenCalled();
      expect(f.rpc.sendTransaction).not.toHaveBeenCalled();
    });
    it.each(['decline', 'account', 'network', 'signature'])(
      'does not broadcast after device %s change',
      async (reason) => {
        const f = device(57);
        const quote = await f.quote();
        const sign = f.sign.getMockImplementation()!;
        f.sign.mockImplementationOnce((tx) => {
          if (reason === 'decline') throw new Error('Cancelled');
          if (reason === 'account') mockState.vault.activeAccount.id = 1;
          if (reason === 'network') mockState.vault.activeNetwork.chainId = 1;
          if (reason === 'signature') tx.value += BigInt(1);
          return sign(tx);
        });
        await expect(f.submit(quote)).rejects.toMatchObject({
          transactionNotBroadcast: true,
        });
        expect(f.sign).toHaveBeenCalledTimes(1);
        expect(f.rpc.sendTransaction).not.toHaveBeenCalled();
      }
    );
  }
);
