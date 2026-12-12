/** @jest-environment jsdom */
import { EvmAutoNonceAcceptance } from '../../shared/evmAutoNonce';

import '@testing-library/jest-dom';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { randomUUID } from 'crypto';
import React from 'react';

import { SendConfirm } from 'pages/Send/Confirm';
import { getController } from 'scripts/Background';
import { controllerEmitter as realControllerEmitter } from 'scripts/Background/controllers/controllerEmitter';
import MainController from 'scripts/Background/controllers/MainController';
import { handleMasterControllerResponses } from 'scripts/Background/handlers/handleMasterControllerResponses';
import { blacklistService } from 'utils/security/blacklistService';

// The real wallet, controller message handler and emitter run locally; only
// sender authorization, loaded-list contents and SDK submission are faked.
jest.mock('scripts/Background', () => ({
  getController: jest.fn(),
  notificationManager: { notifyTransaction: jest.fn() },
}));
jest.mock('utils/syscoinPsbtValues', () => ({
  getVerifiedSyscoinPsbtValueSummary: () => {
    throw new Error('unexpected UTXO fixture path');
  },
}));
jest.mock(
  'scripts/Background/controllers/providers/patchFetchWithPaliHeaders',
  () => ({ patchFetchWithPaliHeaders: jest.fn() })
);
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
    subscribe: () => () => undefined,
  },
}));
jest.mock('scripts/Background/handlers/internalMessageAuthorization', () => ({
  isTrustedExtensionPageSender: () => true,
}));
jest.mock('scripts/Background/handlers/approvalSubmission', () => ({
  beginApprovalSubmission: () => () => undefined,
  captureDappEvmSubmission: () => undefined,
}));
let mockWallet: any;
let mockListener: any;
const mockOpenWalletTokenReview = jest.fn((request: any) => ({
  ready: Promise.resolve(),
  submit: () =>
    mockEmitter(
      ['wallet', 'sendAndSaveTokenTransaction'],
      [request.type, request.transaction]
    ),
  close: jest.fn(),
}));
jest.mock('./walletTokenReviewPort', () => ({
  openWalletTokenReview: (request: any) => mockOpenWalletTokenReview(request),
}));

const mockSdkSend = jest.fn();
const syntheticRecipient = '0x2222222222222222222222222222222222222222';
const mockNativeReplies: any[] = [];
const originalRandomUuid = Object.getOwnPropertyDescriptor(
  globalThis.crypto,
  'randomUUID'
);

const mockMessages: any[] = [];
let mockEIP1559 = true;
let mockRefreshedBalance = '100';
let mockPendingNonce: string;
let mockRetainedNonce: boolean;
let mockPendingBalanceWei = '100000000000000000000';
const mockAlertError = jest.fn();
const mockEmitter = jest.fn();
const mockAuth = {
  isUnlocked: true,
  isLoading: false,
  connectionUnavailable: false,
};
const mockScope = {
  account: 'synthetic-account',
  network: 'synthetic-network',
};
const mockLocation: any = {
  key: 'fee-readiness-entry',
  pathname: '/send/confirm',
  state: {
    submissionStarted: false,
    walletScope: mockScope,
    tx: {
      sender: '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf',
      receivingAddress: '0x2222222222222222222222222222222222222222',
      amount: '1',
      transactionType: 'NATIVE_ETH',
      defaultGasLimit: 42000,
    },
    returnContext: { returnRoute: '/send/eth', walletScope: mockScope },
  },
};
const mockState = {
  vault: {
    activeNetwork: {
      kind: 'ethereum',
      chainId: 5700,
      currency: 'TSYS',
      slip44: 60,
      url: 'https://rpc.tanenbaum.io',
    },
    isBitcoinBased: false,
    activeAccount: { type: 'HDAccount', id: 0 },
    accounts: {
      HDAccount: {
        0: {
          id: 0,
          address: '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf',
          xpub: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
          xprv: 'encrypted-test-record',
          paymentProfile: undefined as string | undefined,
          balances: { ethereum: '100' },
        },
      },
    },
    accountTransactions: {},
  },
  vaultGlobal: { activeSlip44: 60 },
  price: { fiat: { asset: 'USD' } },
};
jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('react-router-dom', () => ({ useLocation: () => mockLocation }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('hooks/index', () => ({
  useUtils: () => ({
    alert: { error: mockAlertError, success: jest.fn(), info: jest.fn() },
    navigate: jest.fn(),
    useCopyClipboard: () => [false, jest.fn()],
  }),
  usePrice: () => ({ getFiatAmount: () => null }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockEmitter, ...mockAuth }),
}));
jest.mock('hooks/controllerStatus', () => ({
  getControllerStatus: () => mockAuth,
}));
jest.mock('hooks/useEIP1559', () => ({
  useEIP1559: () => ({
    isEIP1559Compatible: mockEIP1559,
    forceRecheck: jest.fn(),
  }),
}));
jest.mock('state/vault/selectors', () => ({
  selectEnsNameToAddress: () => ({}),
  selectValidEnsCache: () => ({}),
}));
jest.mock('components/Icon/Icon', () => ({ LoadingSvg: () => <svg /> }));
jest.mock('components/index', () => ({
  Button: jest.requireActual('components/Button/Button').Button,
  Icon: ({ name }: any) => <span>{name}</span>,
  Tooltip: ({ children }: any) => <>{children}</>,
  IconButton: ({ children, onClick, 'aria-label': label }: any) => (
    <button type="button" onClick={onClick} aria-label={label}>
      {children}
    </button>
  ),
  DeviceWaitingBanner: () => null,
}));
jest.mock('components/Loading', () => ({ PqSigningOverlay: () => null }));
jest.mock('components/TransactionDetails', () => ({
  SyscoinTransactionDetailsFromPSBT: () => null,
}));
jest.mock('pages/Send/components', () => ({ PriorityBar: () => null }));
jest.mock('utils/index', () => ({
  ellipsis: (value: string) => value,
  truncate: (value: string) => value,
  logError: jest.fn(),
  removeScientificNotation: (value: any) =>
    jest
      .requireActual('utils/removeScientificNotation')
      .removeScientificNotation(value),
  omitTransactionObjectData: (value: any) => value,
  extractErrorMessage: (error: any, fallback: string) =>
    error?.message || fallback,
  INITIAL_FEE: {},
  SYSCOIN_PSBT_VERIFICATION_TIMEOUT_MS: 30000,
}));
jest.mock('utils/navigationState', () => ({
  clearTransactionNavigationState: jest.fn(),
  getTransactionReturnContext: () => mockLocation.state.returnContext,
  getWalletNavigationScope: () => mockScope,
  navigateBack: jest.fn(),
}));
jest.mock('utils/smartAccount', () => ({
  paliEntryPointInterface: jest.requireActual('utils/smartAccount/contracts')
    .paliEntryPointInterface,
  getPaliEntryPointAddress: jest.requireActual('utils/smartAccount/contracts')
    .getPaliEntryPointAddress,
  getSmartAccountLocalOwnerContexts: () => [],
  prepareSmartAccountFeeQuote: jest.fn(),
  signAndSubmitSmartAccountExecutions: jest.fn(),
}));
jest.mock('utils/validations', () => ({
  getErc20Abi: jest.fn(),
  getErc721Abi: jest.fn(),
  getErc1155Abi: jest.fn(),
}));

beforeAll(() => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: randomUUID,
  });
  globalThis.ResizeObserver = class {
    observe() {
      // JSDOM has no layout.
    }
    unobserve() {
      // JSDOM has no layout.
    }
    disconnect() {
      // JSDOM has no layout.
    }
  } as typeof ResizeObserver;
  (globalThis as any).MessageChannel = class {
    port1 = { onmessage: undefined as (() => void) | undefined };
    port2 = {
      postMessage: () => queueMicrotask(() => this.port1.onmessage?.()),
    };
  };
  window.matchMedia = jest.fn().mockImplementation(() => ({
    matches: false,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  }));
});
afterAll(() => {
  if (originalRandomUuid)
    Object.defineProperty(globalThis.crypto, 'randomUUID', originalRandomUuid);
  else delete (globalThis.crypto as any).randomUUID;
});
beforeEach(() => {
  jest.clearAllMocks();
  window.history.replaceState(null, '', '/');
  mockLocation.key += '-next';
  mockEIP1559 = true;
  mockMessages.length = 0;
  mockNativeReplies.length = 0;
  mockPendingBalanceWei = '100000000000000000000';
  (chrome.runtime as any).id = 'synthetic-extension';
  jest.spyOn(chrome.runtime, 'sendMessage').mockImplementation(((
    message: any,
    callback: (value: unknown) => void
  ) => {
    mockMessages.push(message);
    const method = message.data.methods.at(-1);
    if (method === 'getFreshNativeEvmGasLimit') return callback(21000);
    if (method === 'getRecommendedGasPrice') return callback('3000000000');
    if (method === 'refreshActiveAccountBalances')
      return callback({ nativeBalance: mockRefreshedBalance });
    if (['reviewNativeEvmFee', 'discardNativeEvmFeeReview'].includes(method))
      return mockListener(message, { id: 'synthetic-extension' }, callback);
    if (method === 'sendAndSaveEthTransaction')
      return mockListener(
        message,
        { id: 'synthetic-extension' },
        (reply: any) => {
          mockNativeReplies.push(reply);
          callback(reply);
        }
      );
    throw new Error(`Unexpected synthetic controller call: ${method}`);
  }) as any);
  mockPendingNonce = '0x7';
  mockRetainedNonce = false;
  mockWallet = Object.create(MainController.prototype);
  mockWallet.walletSessionGeneration = 7;
  const keyring = {
    isUnlocked: () => true,
    ethereumTransaction: {
      sendFormattedTransaction: mockSdkSend,
      getGasOverrides: () => ({}),
      web3Provider: { signal: new AbortController().signal },
    },
  };
  mockWallet.getActiveKeyring = jest.fn(() => keyring);
  mockWallet.getRetainedEvmRecords = () => ({
    autoNonceAcceptance: new EvmAutoNonceAcceptance(),
    captureAutoNonceSnapshot: async () => ({
      owner: 'synthetic',
      minimumNonce: 0,
      retained: mockRetainedNonce
        ? [
            {
              chainId: String(mockState.vault.activeNetwork.chainId),
              from: mockState.vault.accounts.HDAccount[0].address,
              hash: `0x${'aa'.repeat(32)}`,
              nonce: 7,
              phase: 'signed',
            },
          ]
        : [],
      readMaximumCost: jest.fn(),
      readAssetDebit: jest.fn(),
    }),
  });
  mockWallet.withReceiptReadProvider = jest.fn(async (signal, _, read) =>
    read({
      signal,
      verifyConfiguredChainId: async () => undefined,
      send: async (method: string) => {
        if (method === 'eth_getBlockByNumber')
          return {
            number: '0x20',
            hash: '0x' + 'a'.repeat(64),
            gasLimit: '0x1c9c380',
            baseFeePerGas: '0x1',
          };
        if (method === 'eth_getBalance') return mockPendingBalanceWei;
        if (method === 'eth_getTransactionCount') return mockPendingNonce;
        if (method === 'eth_estimateGas') return '0x5208';
        if (method === 'eth_getTransactionByHash') return null;
        throw new Error(`Unexpected native read ${method}`);
      },
    })
  );
  mockWallet.sendAndSaveTransaction = jest.fn(async () => undefined);
  mockWallet.sendAndSaveEthTransaction =
    mockWallet.sendAndSaveEthTransaction.bind(mockWallet);
  mockWallet.reviewNativeEvmFee = jest.fn(
    mockWallet.reviewNativeEvmFee.bind(mockWallet)
  );
  mockWallet.discardNativeEvmFeeReview =
    mockWallet.discardNativeEvmFeeReview.bind(mockWallet);
  (getController as jest.Mock).mockReturnValue({ wallet: mockWallet });
  mockSdkSend
    .mockReset()
    .mockResolvedValue({ hash: `0x${'44'.repeat(32)}`, nonce: 7 });
  // Load only disposable fixture addresses into the real in-memory service;
  // mark it fresh so its normal check cannot initiate a list fetch.
  const list = blacklistService as any;
  list.addressBlacklist = new Map([
    [
      '0x5555555555555555555555555555555555555555',
      'unrelated synthetic list entry',
    ],
  ]);
  list.urlBlacklist = new Map();
  list.lastFetch = Date.now();
  list.isFetching = false;
  jest
    .spyOn(list.axiosInstance, 'get')
    .mockRejectedValue(new Error('unexpected blacklist network'));
  jest.spyOn(blacklistService, 'checkAddress');
  jest
    .spyOn(chrome.runtime.onMessage, 'addListener')
    .mockImplementation((listener: any) => {
      mockListener = listener;
    });
  jest
    .spyOn(chrome.runtime.onMessage, 'removeListener')
    .mockImplementation(() => undefined);
  handleMasterControllerResponses({ wallet: mockWallet } as any);
  expect(mockListener).toBeDefined();
  mockRefreshedBalance = '100';
  mockScope.network = 'synthetic-network';
  mockState.vault.accounts.HDAccount[0].balances.ethereum = '100';
  mockLocation.state.tx.amount = '1';
  mockLocation.state.tx.isMax = false;
  delete mockLocation.state.tx.cachedGasData;
});
afterEach(() => {
  expect((blacklistService as any).axiosInstance.get).not.toHaveBeenCalled();
  jest.restoreAllMocks();
  expect(
    mockEmitter.mock.calls.every(([path]) =>
      [
        'getFeeDataWithDynamicMaxPriorityFeePerGas',
        'getFreshNativeEvmGasLimit',
        'reviewNativeEvmFee',
        'discardNativeEvmFeeReview',
        'refreshActiveAccountBalances',
        'sendAndSaveEthTransaction',
        'sendAndSaveTokenTransaction',
        'getRecommendedGasPrice',
      ].includes(path.at(-1))
    )
  ).toBe(true);
});

function prepare() {
  mockEmitter.mockImplementation((...args: any[]) =>
    (realControllerEmitter as any)(...args)
  );
  render(<SendConfirm />);
}
const edit = () => screen.getByRole('button', { name: 'send.editFee' });
const quoteRequests = () =>
  mockEmitter.mock.calls.filter(
    ([path]) => path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas'
  );
const ready = async (
  max: boolean,
  { balance = '100', legacy = false } = {}
) => {
  mockEIP1559 = !legacy;
  mockRefreshedBalance = balance;
  mockState.vault.accounts.HDAccount[0].balances.ethereum = balance;
  mockLocation.state.tx.amount = max ? balance : '1';
  mockLocation.state.tx.isMax = max;
  mockLocation.state.tx.cachedGasData = {
    maxFeePerGas: '0xb2d05e00',
    maxPriorityFeePerGas: '0x00',
  };
  prepare();
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeEnabled()
  );
  if (!legacy) expect(edit()).toBeEnabled();
  expect(quoteRequests()).toHaveLength(0);
};

// Synthetic account, token, list and SDK response; all chrome messages are
// intercepted locally. No signer, provider, external RPC or broadcast runs.
async function readyNative(blacklisted: boolean) {
  if (blacklisted)
    (blacklistService as any).addressBlacklist.set(
      syntheticRecipient,
      'synthetic list entry'
    );
  mockLocation.state.tx.transactionType = 'NATIVE_ETH';
  await ready(false);
}

it('shows the real native pre-send blacklist refusal without unknown status', async () => {
  await readyNative(true);
  const issued = mockWallet.reviewNativeEvmFee.mock.results.length;
  const firstReviewId = (
    await mockWallet.reviewNativeEvmFee.mock.results.at(-1).value
  ).id;
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }))
  );
  await waitFor(() =>
    expect(
      mockMessages.filter(
        (m) => m.data.methods.at(-1) === 'sendAndSaveEthTransaction'
      )
    ).toHaveLength(1)
  );
  await waitFor(() =>
    expect(mockAlertError).toHaveBeenCalledWith(
      expect.stringContaining('Transaction blocked: synthetic list entry')
    )
  );
  expect(mockAlertError).not.toHaveBeenCalledWith(
    'transactions.replay.unknown'
  );
  const message = mockMessages.find(
    (m) => m.data.methods.at(-1) === 'sendAndSaveEthTransaction'
  );
  expect(message.data.params[0].to).toBe(syntheticRecipient);
  expect(blacklistService.checkAddress).toHaveBeenCalledWith(
    syntheticRecipient
  );
  expect(mockNativeReplies).toHaveLength(1);
  expect(mockNativeReplies[0]).toEqual({
    success: false,
    error: {
      message: expect.stringContaining(
        'Transaction blocked: synthetic list entry'
      ),
      transactionNotBroadcast: true,
    },
  });
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(screen.queryByText('send.unableToLoad')).not.toBeInTheDocument();
  expect(mockWallet.reviewNativeEvmFee).toHaveBeenCalledTimes(issued);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  expect(mockNativeReplies).toHaveLength(1);
  expect(mockSdkSend).not.toHaveBeenCalled();
  expect(mockWallet.withReceiptReadProvider).toHaveBeenCalledTimes(1);
  expect(mockWallet.sendAndSaveTransaction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'send.refreshFeeQuote' }));
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeEnabled()
  );
  expect(mockWallet.reviewNativeEvmFee).toHaveBeenCalledTimes(issued + 1);
  expect(
    (await mockWallet.reviewNativeEvmFee.mock.results.at(-1).value).id
  ).not.toBe(firstReviewId);
  expect(mockNativeReplies).toHaveLength(1);
  expect(mockSdkSend).not.toHaveBeenCalled();
});
it('accepts an unlisted native recipient through the same controller path', async () => {
  await readyNative(false);
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }))
  );
  await waitFor(() => expect(mockSdkSend).toHaveBeenCalledTimes(1));
  expect(blacklistService.checkAddress).toHaveBeenCalledWith(
    syntheticRecipient
  );
  expect(mockSdkSend.mock.calls[0][0]).toMatchObject({
    to: syntheticRecipient,
    nonce: '7',
    gasLimit: '21000',
    maxFeePerGas: '3000000000',
    maxPriorityFeePerGas: '0',
  });
  expect(mockSdkSend.mock.calls[0][2]).toMatchObject({
    walletNonce: { nonce: 7, source: 'automatic' },
  });
  expect(mockWallet.withReceiptReadProvider).toHaveBeenCalledTimes(2);
  await waitFor(() =>
    expect(mockWallet.sendAndSaveTransaction).toHaveBeenCalledTimes(1)
  );
  expect(mockAlertError).not.toHaveBeenCalledWith(
    'transactions.replay.unknown'
  );
});
it('refuses to sign if the selected legacy record becomes a PQ account after review', async () => {
  await readyNative(false);
  const account = mockState.vault.accounts.HDAccount[0];
  account.paymentProfile = 'shrincs';
  try {
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }))
    );
    await waitFor(() => expect(mockNativeReplies).toHaveLength(1));
    expect(mockNativeReplies[0]).toMatchObject({ success: false });
    expect(mockSdkSend).not.toHaveBeenCalled();
  } finally {
    account.paymentProfile = undefined;
  }
});

it('shows Activity guidance when a retained transaction blocks the initial review', async () => {
  mockRetainedNonce = true;
  mockLocation.state.tx.transactionType = 'NATIVE_ETH';
  mockLocation.state.tx.cachedGasData = {
    maxFeePerGas: '0xb2d05e00',
    maxPriorityFeePerGas: '0x00',
  };
  prepare();
  expect(
    await screen.findByText('send.savedNonceConflict')
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(mockSdkSend).not.toHaveBeenCalled();
});

it('requires another review if the automatic nonce changes before clicking Confirm', async () => {
  await readyNative(false);
  mockPendingNonce = '0x8';
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }))
  );
  await waitFor(() => expect(mockNativeReplies).toHaveLength(1));
  expect(mockNativeReplies[0]).toMatchObject({
    success: false,
    error: {
      message: expect.stringContaining('Review this transfer again'),
      transactionNotBroadcast: true,
    },
  });
  expect(mockSdkSend).not.toHaveBeenCalled();
});

it.each([
  ['101000000000000000000', true],
  ['99999999999999999999', false],
])(
  'submits the exact software MAX review only if the pending balance %s can cover it',
  async (pendingBalance, affordable) => {
    mockLocation.state.tx.transactionType = 'NATIVE_ETH';
    await ready(true);
    const reviewId = (
      await mockWallet.reviewNativeEvmFee.mock.results.at(-1).value
    ).id;
    const reviewedValue = '99999937000000000000';
    mockPendingBalanceWei = pendingBalance;
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }))
    );
    await waitFor(() => expect(mockNativeReplies).toHaveLength(1));
    expect(mockMessages.map(({ data }) => data.methods.at(-1))).not.toContain(
      'refreshActiveAccountBalances'
    );
    const { data } = mockMessages.find(
      (message) => message.data.methods.at(-1) === 'sendAndSaveEthTransaction'
    );
    expect(data.params[0].value).toBe(reviewedValue);
    expect(data.params[4]).toEqual({
      nativeReview: { id: reviewId, scope: mockScope },
    });
    expect(mockWallet.withReceiptReadProvider).toHaveBeenCalledTimes(2);
    if (affordable) {
      expect(mockSdkSend).toHaveBeenCalledTimes(1);
      expect(mockSdkSend.mock.calls[0][0].value).toBe(reviewedValue);
      expect(mockWallet.sendAndSaveTransaction).toHaveBeenCalledTimes(1);
    } else {
      expect(mockNativeReplies[0]).toEqual({
        success: false,
        error: {
          message: expect.stringContaining('Insufficient funds'),
          transactionNotBroadcast: true,
        },
      });
      expect(mockSdkSend).not.toHaveBeenCalled();
      expect(mockWallet.sendAndSaveTransaction).not.toHaveBeenCalled();
    }
  }
);
it('reports an unknown outcome for an ambiguous native SDK response', async () => {
  mockSdkSend.mockRejectedValueOnce(new Error('synthetic SDK failure'));
  await readyNative(false);
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }))
  );
  await waitFor(() =>
    expect(mockAlertError).toHaveBeenCalledWith('transactions.replay.unknown')
  );
  expect(mockSdkSend).toHaveBeenCalledTimes(1);
  expect(mockWallet.sendAndSaveTransaction).not.toHaveBeenCalled();
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
});
