jest.mock('..', () => ({
  getController: jest.fn(),
  notificationManager: { notifyTransaction: jest.fn() },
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
  default: { getState: () => mockState, dispatch: jest.fn() },
}));
jest.mock('utils/security/blacklistService', () => ({
  blacklistService: { checkAddress: jest.fn() },
}));
jest.mock('utils/navigationState', () => ({
  clearNavigationState: jest.fn(),
  clearTransactionNavigationState: jest.fn(),
  getWalletNavigationScope: () => ({ account: 'account', network: 'network' }),
}));

import { SigningKey } from 'ethers/crypto';
import { computeAddress } from 'ethers/transaction';

import { getController, notificationManager } from '..';
import { EVM_NETWORK_DEFINITIONS } from '../../../shared/evmNetworks';
import store from 'state/store';
import { KeyringAccountType } from 'types/network';
import { EVM_TRANSACTION_CONTEXT_CHANGED } from 'utils/evmTransactionContext';
import { clearTransactionNavigationState } from 'utils/navigationState';
import { blacklistService } from 'utils/security/blacklistService';

import MainController from './MainController';

const PUBLIC_KEY = new SigningKey(`0x${'11'.repeat(32)}`).publicKey;
const ADDRESS = computeAddress(PUBLIC_KEY);
const RECEIVER = `0x${'22'.repeat(20)}`;
const TOKEN = `0x${'33'.repeat(20)}`;
const RESPONSE = { hash: `0x${'44'.repeat(32)}`, nonce: 7 };
const TYPE = KeyringAccountType.HDAccount;
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};
let mockState: any;

describe.each([
  ['ERC20', 'sendSignedErc20Transaction'],
  ['ERC721', 'sendSignedErc721Transaction'],
  ['ERC1155', 'sendSignedErc1155Transaction'],
] as const)('%s token submission persistence scope', (standard, sdkMethod) => {
  let wallet: any;
  let sdk: jest.Mock;
  const params = {
    receiver: RECEIVER,
    tokenAddress: TOKEN,
    gasLimit: '42000',
    isLegacy: true,
    gasPrice: '3000000000',
    ...(standard === 'ERC20'
      ? { tokenAmountUnits: '9007199254740993' }
      : { tokenAmount: '1' }),
  };
  const authority = {
    assertCurrent: () => undefined,
    nonce: 7,
    signal: new AbortController().signal,
  };
  const send = () =>
    wallet.sendAndSaveTokenTransaction(
      { type: standard, transaction: params },
      authority
    );
  const mutate = (change: string) => {
    if (change === 'account') mockState.vault.activeAccount.id = 1;
    if (change === 'network') mockState.vault.activeNetwork.chainId = 1;
    if (change === 'RPC') mockState.vault.activeNetwork.url = 'rpc-b';
    if (change === 'mode') mockState.vault.isBitcoinBased = true;
    if (change === 'slip44') mockState.vaultGlobal.activeSlip44 = 57;
    if (change === 'session') wallet.walletSessionGeneration += 1;
    if (change === 'setup') wallet.isCreatingWallet = true;
    if (change === 'address')
      mockState.vault.accounts[TYPE][0].address = RECEIVER;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockState = {
      vault: {
        isBitcoinBased: false,
        activeAccount: { id: 0, type: TYPE },
        accounts: {
          [TYPE]: {
            0: {
              address: ADDRESS,
              xpub: PUBLIC_KEY,
              xprv: 'fixture ciphertext',
            },
            1: { address: RECEIVER },
          },
        },
        activeNetwork: {
          ...EVM_NETWORK_DEFINITIONS.find(
            ({ network }) => network.chainId === 57057
          )!.network,
        },
      },
      vaultGlobal: { activeSlip44: 60 },
    };
    sdk = jest.fn(async () => RESPONSE);
    const keyring = {
      isUnlocked: () => true,
      ethereumTransaction: { [sdkMethod]: sdk },
    };
    wallet = Object.create(MainController.prototype);
    wallet.walletSessionGeneration = 7;
    wallet.getActiveKeyring = jest.fn(() => keyring);
    wallet.captureFreshEvmRead = jest.fn(() => ({}));
    wallet.inspectOrdinaryEvmNonce = jest.fn(async () => undefined);
    wallet.saveWalletState = jest.fn(async () => undefined);
    wallet.startRapidTransactionPolling = jest.fn();
    (getController as jest.Mock).mockReturnValue({ wallet });
    jest.mocked(blacklistService.checkAddress).mockResolvedValue({
      isBlacklisted: false,
    } as any);
  });

  afterEach(() => jest.restoreAllMocks());

  if (standard === 'ERC20') {
    it.each([
      {},
      { tokenAmount: '1' },
      { tokenAmountUnits: '1', tokenAmount: '1' },
      { tokenAmountUnits: '1', decimals: 18 },
      { tokenAmountUnits: '0' },
      { tokenAmountUnits: '01' },
    ])(
      'rejects a malformed exact amount request before any work: %j',
      async (amount) => {
        await expect(
          wallet.sendAndSaveTokenTransaction(
            {
              type: standard,
              transaction: {
                receiver: RECEIVER,
                tokenAddress: TOKEN,
                ...amount,
              },
            },
            authority
          )
        ).rejects.toMatchObject({ transactionNotBroadcast: true });
        expect(blacklistService.checkAddress).not.toHaveBeenCalled();
        expect(sdk).not.toHaveBeenCalled();
        expect(store.dispatch).not.toHaveBeenCalled();
      }
    );
  }

  it('saves one unchanged ACK to the captured original account and chain', async () => {
    await expect(send()).resolves.toBe(RESPONSE);
    expect(sdk).toHaveBeenCalledTimes(1);
    expect(sdk).toHaveBeenCalledWith(params, authority);
    expect(store.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          accountId: 0,
          accountType: TYPE,
          chainId: 57057,
          networkType: 'ethereum',
          transaction: expect.objectContaining({
            hash: RESPONSE.hash,
            balanceRefreshTokenAddresses: [TOKEN],
          }),
        }),
      })
    );
    expect(wallet.saveWalletState).toHaveBeenCalledTimes(1);
    expect(wallet.startRapidTransactionPolling).toHaveBeenCalledWith(
      RESPONSE.hash,
      57057,
      false,
      { id: 0, type: TYPE }
    );
  });

  it.each([
    'account',
    'network',
    'RPC',
    'mode',
    'slip44',
    'session',
    'setup',
    'address',
  ])(
    'retains the published ACK without stale writes after a pending %s change',
    async (change) => {
      const entered = deferred<void>();
      const ack = deferred<typeof RESPONSE>();
      sdk.mockImplementationOnce(() => {
        entered.resolve();
        return ack.promise;
      });
      const sending = send();
      await entered.promise;
      mutate(change);
      ack.resolve(RESPONSE);
      await expect(sending).resolves.toBe(RESPONSE);
      expect(sdk).toHaveBeenCalledTimes(1);
      expect(store.dispatch).not.toHaveBeenCalled();
      expect(notificationManager.notifyTransaction).not.toHaveBeenCalled();
      expect(wallet.saveWalletState).not.toHaveBeenCalled();
      expect(wallet.startRapidTransactionPolling).not.toHaveBeenCalled();
      expect(clearTransactionNavigationState).not.toHaveBeenCalled();
    }
  );

  it('admits only the matching synchronous SDK capture once', async () => {
    const keyring = wallet.getActiveKeyring();
    const network = mockState.vault.activeNetwork;
    wallet.getRetainedEvmRecords = () => ({
      captureSession: (s: unknown) => s,
    });
    wallet.captureFreshEvmRead = () => ({ keyring, network });
    const capture = (changes = {}) =>
      wallet.captureEvmSignedSubmission(keyring, {
        operation: standard.toLowerCase(),
        account: { id: 0, type: TYPE, address: ADDRESS },
        network,
        walletNonce: { nonce: authority.nonce, source: 'automatic' },
        ...changes,
      });
    expect(() => capture()).toThrow(/Frame account/);
    sdk.mockImplementationOnce(async () => {
      expect(capture().persistSigned).toEqual(expect.any(Function));
      expect(() => capture()).toThrow(/Frame account/);
      return RESPONSE;
    });
    await expect(send()).resolves.toBe(RESPONSE);
    for (const changes of [
      { operation: 'send' },
      { walletNonce: { nonce: 8, source: 'automatic' } },
      { review: { id: 'generic' } },
    ]) {
      sdk.mockImplementationOnce(async () => capture(changes));
      await expect(send()).rejects.toMatchObject({
        transactionNotBroadcast: true,
      });
    }
    sdk.mockImplementationOnce(async () => {
      await Promise.resolve();
      return capture();
    });
    await expect(send()).rejects.toMatchObject({
      transactionNotBroadcast: true,
    });
  });

  it('will not use an old token approval when a nonlegacy account is selected', async () => {
    mockState.vault.accounts[TYPE][0].paymentProfile = 'shrincs-pending';
    await expect(send()).rejects.toMatchObject({
      transactionNotBroadcast: true,
    });
    expect(sdk).not.toHaveBeenCalled();
  });

  it('rejects a changed approval after blacklist I/O before calling the SDK signer', async () => {
    const entered = deferred<void>();
    const lookup = deferred<any>();
    jest.mocked(blacklistService.checkAddress).mockImplementationOnce(() => {
      entered.resolve();
      return lookup.promise;
    });
    const sending = send();
    const rejection = expect(sending).rejects.toMatchObject({
      message: EVM_TRANSACTION_CONTEXT_CHANGED,
      transactionNotBroadcast: true,
    });
    await entered.promise;
    mutate('account');
    lookup.resolve({ isBlacklisted: false });
    await rejection;
    expect(sdk).not.toHaveBeenCalled();
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it('does not turn a notification failure after ACK into a missing transaction hash', async () => {
    jest
      .mocked(notificationManager.notifyTransaction)
      .mockImplementationOnce(() => {
        throw new Error('Notification fixture failed');
      });
    const errors = jest.spyOn(console, 'error').mockImplementation();
    await expect(send()).resolves.toBe(RESPONSE);
    expect(sdk).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalled();
  });

  it.each(['session', 'network'])(
    'does not clean another screen or start polling after %s changes during persistence',
    async (change) => {
      const entered = deferred<void>();
      const saved = deferred<void>();
      wallet.saveWalletState.mockImplementationOnce(() => {
        entered.resolve();
        return saved.promise;
      });
      const sending = send();
      await entered.promise;
      mutate(change);
      saved.resolve();
      await expect(sending).resolves.toBe(RESPONSE);
      expect(store.dispatch).toHaveBeenCalledTimes(1);
      expect(store.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            accountId: 0,
            accountType: TYPE,
            chainId: 57057,
          }),
        })
      );
      expect(wallet.startRapidTransactionPolling).not.toHaveBeenCalled();
      expect(clearTransactionNavigationState).not.toHaveBeenCalled();
    }
  );
});
