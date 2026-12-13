import { Transaction } from 'ethers/transaction';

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
  PsbtUtils: {},
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState, dispatch: jest.fn() },
}));

// Existing public SDK vector. No signing, hardware or RPC is used by this suite.
const RAW =
  '0xf865018504a817c800825208942c7536e3605d9c16a7a3d7b1898e529396a65c2301808196a09e45c98f8c125ec111da1ee78c493e4a81c6f395001db83c8d12e15a86bb6699a0395567d28d51d925f906ff930731a589c78138326bcce5687ce2b1697176ae9e';
const SIGNED = Transaction.from(RAW);
const PAYER = SIGNED.from!;
const HASH = SIGNED.hash!;
const CHAIN = Number(SIGNED.chainId);
const NONCE = SIGNED.nonce;
const SMART = `0x${'55'.repeat(20)}`;
let mockState: any;
const original = (fields: any = {}) => ({
  ...SIGNED.toJSON(),
  hash: HASH,
  from: PAYER,
  nonce: NONCE,
  chainId: CHAIN,
  blockNumber: null,
  blockHash: null,
  ...fields,
});

describe('cancellation reviewed original admission', () => {
  let wallet: any;

  const rows = () =>
    mockState.vault.accountTransactions[mockState.vault.activeAccount.type][
      mockState.vault.activeAccount.id
    ].ethereum[CHAIN];
  const run = (nonce: any = NONCE, signer = PAYER) =>
    wallet.cancelEvmTransaction(
      HASH,
      true,
      nonce,
      signer,
      {
        chainId: CHAIN,
        walletScope: getWalletNavigationScope(),
      },
      { approvedMaximumFee: '504000' }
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
    wallet = Object.create(MainController.prototype);
    wallet.walletSessionGeneration = 5;
    wallet.getActiveKeyring = jest.fn();
  });
  afterEach(() => expect(wallet.getActiveKeyring).not.toHaveBeenCalled());

  it.each([
    ['missing', null],
    ['nonce', { nonce: NONCE + 1 }],
    ['sender', { from: SMART }],
    ['chain', { chainId: CHAIN + 1 }],
    ['confirmed', { blockNumber: 42 }],
    ['replaced', { isReplaced: true }],
    ['replacement status', { status: 'replaced' }],
    ['token placeholder', { historySource: 'explorer-tokentx' }],
  ])(
    'rejects stale or ineligible %s history before SDK access',
    async (_label, fields) => {
      rows().splice(0, 1, ...(fields ? [original(fields)] : []));
      await expect(run()).rejects.toMatchObject({
        transactionNotBroadcast: true,
        message: expect.stringContaining('post-quantum Frame account'),
      });
    }
  );

  it.each([undefined, null, -1, NONCE + 1, 1.5, '1'])(
    'rejects unreviewed nonce %p instead of adopting current history',
    async (nonce) => {
      await expect(
        wallet.cancelEvmTransaction(HASH, true, nonce, PAYER, {
          chainId: CHAIN,
          walletScope: getWalletNavigationScope(),
        })
      ).rejects.toMatchObject({
        transactionNotBroadcast: true,
        message: expect.stringContaining('post-quantum Frame account'),
      });
    }
  );
});
