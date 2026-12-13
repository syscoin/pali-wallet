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
jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: { toPali: jest.fn((psbt) => psbt) },
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState, dispatch: jest.fn() },
}));

let mockState: any;
const PAYER = `0x${'11'.repeat(20)}`;
const SMART = `0x${'22'.repeat(20)}`;
const HASH = `0x${'33'.repeat(32)}`;
const CHAIN = 5700;

describe('cancellation controller account and network admission', () => {
  let wallet: any;

  const expected = () => ({
    chainId: CHAIN,
    walletScope: getWalletNavigationScope(),
  });
  const run = (context: any = expected(), signer = PAYER) =>
    wallet.cancelEvmTransaction(HASH, true, 7, signer, context, {
      approvedMaximumFee: '504000',
    });

  beforeEach(() => {
    jest.clearAllMocks();
    mockState = {
      vault: {
        isBitcoinBased: false,
        activeAccount: { type: KeyringAccountType.HDAccount, id: 0 },
        accounts: {
          HDAccount: { 0: { address: PAYER, xpub: 'payer public fixture' } },
          Imported: { 3: { address: `0x${'44'.repeat(20)}` } },
          SmartAccount: {
            1: { address: SMART, smartAccount: { chainId: CHAIN } },
          },
        },
        activeNetwork: {
          kind: 'ethereum',
          chainId: CHAIN,
          slip44: 60,
          url: 'https://rpc.tanenbaum.io',
        },
      },
      vaultGlobal: { activeSlip44: 60 },
    };
    wallet = Object.create(MainController.prototype);
    wallet.walletSessionGeneration = 5;
    wallet.getActiveKeyring = jest.fn();
  });

  afterEach(() => expect(wallet.getActiveKeyring).not.toHaveBeenCalled());

  it('rejects direct callers without the required context', async () => {
    await expect(
      wallet.cancelEvmTransaction(HASH, true, 7, PAYER)
    ).rejects.toMatchObject({ transactionNotBroadcast: true });
  });

  it.each([
    ['account', () => (mockState.vault.activeAccount.id = 2)],
    ['address', () => (mockState.vault.accounts.HDAccount[0].address = SMART)],
    ['xpub', () => (mockState.vault.accounts.HDAccount[0].xpub += '-changed')],
    ['chain', () => (mockState.vault.activeNetwork.chainId += 1)],
    ['RPC', () => (mockState.vault.activeNetwork.url += '/changed')],
    [
      'API endpoint',
      () => (mockState.vault.activeNetwork.apiUrl = 'https://api.invalid'),
    ],
    ['network kind', () => (mockState.vault.activeNetwork.kind = 'syscoin')],
    ['slip44', () => (mockState.vaultGlobal.activeSlip44 += 1)],
  ])(
    'rejects stale %s scope before SDK or signer access',
    async (_name, mutate: () => void) => {
      const context = expected();
      mutate();
      await expect(run(context)).rejects.toMatchObject({
        transactionNotBroadcast: true,
      });
    }
  );

  it.each([
    { chainId: CHAIN + 1, walletScope: {} },
    { chainId: CHAIN, walletScope: undefined },
    { chainId: CHAIN, walletScope: { account: 'old', network: 'old' } },
  ])('rejects mismatched or incomplete context %j', async (context) => {
    await expect(run(context)).rejects.toMatchObject({
      transactionNotBroadcast: true,
    });
  });

  it('rejects an EOA signer mismatch under an otherwise current scope', async () => {
    await expect(
      wallet.cancelEvmTransaction(HASH, true, 7, SMART, expected())
    ).rejects.toMatchObject({ transactionNotBroadcast: true });
  });

  it.each([undefined, null, '', ' '])(
    'rejects absent signer identity %p',
    async (signer) => {
      await expect(
        wallet.cancelEvmTransaction(HASH, true, 7, signer, expected())
      ).rejects.toMatchObject({ transactionNotBroadcast: true });
    }
  );

  it('rejects UTXO scope before SDK access', async () => {
    mockState.vault.isBitcoinBased = true;
    await expect(run()).rejects.toMatchObject({
      transactionNotBroadcast: true,
    });
  });
});
