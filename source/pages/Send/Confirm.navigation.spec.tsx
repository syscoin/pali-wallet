/** @jest-environment jsdom */
import '@testing-library/jest-dom';

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { smartAccountAddressFixture } from 'tests/fixtures/smartAccountAddress';

import { INetworkType } from 'types/network';
import { TransactionType } from 'types/transactions';
import { BigNumber, Interface } from 'utils/ethersV6Compat';
import {
  prepareSmartAccountFeeQuote,
  signAndSubmitSmartAccountExecutions,
} from 'utils/smartAccount';
import { SmartAccountPayerPendingError } from 'utils/smartAccount/executionSimulationError';

import { SendConfirm } from './Confirm';

const mockOpenWalletTokenReview = jest.fn((request: any) => ({
  ready: Promise.resolve(),
  submit: () =>
    mockControllerEmitter(
      ['wallet', 'sendAndSaveTokenTransaction'],
      [request.type, request.transaction]
    ),
  close: jest.fn(),
}));
jest.mock('./walletTokenReviewPort', () => ({
  openWalletTokenReview: (request: any) => mockOpenWalletTokenReview(request),
}));

const mockControllerEmitter = jest.fn();
const mockClearNavigationState = jest.fn();
const mockSaveNavigationState = jest.fn();
const mockNavigate = jest.fn();
const mockNavigateBack = jest.fn();
let mockAuth: {
  connectionUnavailable: boolean;
  isLoading: boolean;
  isUnlocked: boolean;
};
let mockPublishedAuth: typeof mockAuth | undefined;
const mockAlert = { error: jest.fn(), success: jest.fn(), info: jest.fn() };
const mockHandleTransactionError = jest.fn();
const mockLogError = jest.fn();
const mockCopy = jest.fn();
let mockLocation: any;
let mockEntry = 0;
let mockConfirmClick: () => void;
let mockEip1559Compatible = false;
let mockAllowFeeEditing = false;
let mockAllowLegacyFeeEditing = false;
let mockEditedLegacyGasPrice = 0.123456789;
let mockNavigationScope = {
  account: 'synthetic-account',
  network: 'synthetic-network',
};

const mockState: any = {
  vault: {
    activeNetwork: { chainId: 57, currency: 'SYS' },
    isBitcoinBased: true,
    activeAccount: { type: 'HDAccount', id: 0 },
    accounts: {
      HDAccount: {
        0: {
          id: 0,
          address: 'synthetic-sender',
          balances: { syscoin: '100' },
        },
      },
    },
    accountTransactions: {},
  },
  price: { fiat: { asset: 'USD' } },
};

jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('react-router-dom', () => ({
  useLocation: () => mockLocation,
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('hooks/index', () => ({
  useUtils: () => ({
    alert: mockAlert,
    navigate: mockNavigate,
    useCopyClipboard: () => [false, mockCopy],
  }),
  usePrice: () => ({ getFiatAmount: () => null }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({
    controllerEmitter: mockControllerEmitter,
    ...mockAuth,
  }),
}));
jest.mock('hooks/controllerStatus', () => ({
  getControllerStatus: () => mockPublishedAuth || mockAuth,
}));
jest.mock('hooks/useEIP1559', () => ({
  useEIP1559: () => ({
    isEIP1559Compatible: mockEip1559Compatible,
    forceRecheck: jest.fn(),
  }),
}));
jest.mock('state/vault/selectors', () => ({
  selectEnsNameToAddress: () => ({}),
  selectValidEnsCache: () => ({}),
}));
jest.mock('components/index', () => ({
  ConfirmationModal: ({
    show,
    children,
    title,
    buttonText,
    onClose,
    onClick,
  }: any) =>
    show ? (
      <section role="dialog" aria-label={title}>
        {children}
        <button onClick={onClose}>Close fee</button>
        <button onClick={onClick}>{buttonText}</button>
      </section>
    ) : null,
  Button: ({ children, onClick, disabled, variant }: any) => {
    if (children === 'buttons.confirm') mockConfirmClick = onClick;
    return (
      <button onClick={onClick} disabled={disabled} data-variant={variant}>
        {children}
      </button>
    );
  },
  Icon: () => null,
  Tooltip: ({ children }: any) => <>{children}</>,
  IconButton: ({ children, onClick }: any) => (
    <button onClick={onClick}>{children}</button>
  ),
  DeviceWaitingBanner: jest.requireActual('components/DeviceWaitingBanner')
    .DeviceWaitingBanner,
}));
jest.mock('components/Loading', () => ({
  PqSigningOverlay: ({ show, title }: { show: boolean; title: string }) =>
    show ? <div>{title}</div> : null,
}));
jest.mock('components/TransactionDetails', () => ({
  SyscoinTransactionDetailsFromPSBT: () => null,
}));
jest.mock('./EditPriority', () => ({
  EditPriorityModal: ({ fee, setCustomFee }: any) =>
    mockAllowLegacyFeeEditing ? (
      <button
        onClick={() =>
          setCustomFee({
            isCustom: true,
            gasLimit: fee.gasLimit,
            gasPrice: mockEditedLegacyGasPrice,
            maxFeePerGas: 0,
            maxPriorityFeePerGas: 0,
          })
        }
      >
        choose-legacy-price
      </button>
    ) : mockAllowFeeEditing ? (
      <button
        onClick={() =>
          setCustomFee({
            isCustom: true,
            gasLimit: fee.gasLimit,
            gasPrice: 0,
            maxFeePerGas: fee.maxFeePerGas,
            maxPriorityFeePerGas: 0,
          })
        }
      >
        choose-zero-tip
      </button>
    ) : null,
}));
jest.mock('utils/index', () => ({
  clearNavigationState: () => mockClearNavigationState(),
  saveNavigationState: (...args: any[]) => mockSaveNavigationState(...args),
  ellipsis: (value: string) => value,
  truncate: (value: string) => value,
  logError: (...args: any[]) => mockLogError(...args),
  removeScientificNotation: (value: string | number) =>
    jest
      .requireActual('utils/removeScientificNotation')
      .removeScientificNotation(value),
  omitTransactionObjectData: (value: any) => value,
  INITIAL_FEE: {},
  SYSCOIN_PSBT_VERIFICATION_TIMEOUT_MS: 30000,
}));
jest.mock('utils/navigationState', () => {
  const actual = jest.requireActual('utils/navigationState');
  return {
    clearTransactionNavigationState: (...args: any[]) =>
      mockClearNavigationState(...args),
    getTransactionReturnContext: actual.getTransactionReturnContext,
    getWalletNavigationScope: () => mockNavigationScope,
    navigateBack: (...args: any[]) => mockNavigateBack(...args),
  };
});
jest.mock('utils/errorHandling', () => ({
  handleTransactionError: (...args: any[]) =>
    mockHandleTransactionError(...args),
}));
jest.mock('utils/smartAccount', () => ({
  getSmartAccountLocalOwnerContexts: () => [],
  prepareSmartAccountFeeQuote: jest.fn(),
  signAndSubmitSmartAccountExecutions: jest.fn(),
}));
jest.mock('utils/validations', () => ({
  getErc20Abi: async () => ['function transfer(address,uint256)'],
  getErc721Abi: async () => [
    'function safeTransferFrom(address,address,uint256)',
  ],
  getErc1155Abi: async () => [
    'function safeTransferFrom(address,address,uint256,uint256,bytes)',
  ],
}));

const payerBudget = {
  gasTank: false,
  maximumFeeWei: '21000000000000',
  maximumPrefundWei: '0',
  maximumPrefundFeeWei: '0',
};
const feePayer = {
  address: '0x4444444444444444444444444444444444444444',
  id: 2,
  type: 'HDAccount',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockHandleTransactionError.mockReturnValue(false);
  (prepareSmartAccountFeeQuote as jest.Mock).mockImplementation(
    async ({ feeOverrides, nativeMaximum }: any) => {
      const maximumFee = BigNumber.from(
        feeOverrides?.gasPrice ?? feeOverrides?.maxFeePerGas ?? '1000000000'
      ).mul(650000);
      return {
        feePayer,
        payerBudget,
        gasUnits: '650000',
        maximumFeeWei: maximumFee.toString(),
        ...(nativeMaximum && {
          nativeAmountWei: BigNumber.from('100000000000000000000')
            .sub(maximumFee)
            .sub('1000000000000')
            .toString(),
        }),
      };
    }
  );
  mockPublishedAuth = undefined;
  mockEip1559Compatible = false;
  mockAllowFeeEditing = false;
  mockAllowLegacyFeeEditing = false;
  mockEditedLegacyGasPrice = 0.123456789;
  window.history.replaceState(null, '', '/');
  mockAuth = {
    connectionUnavailable: false,
    isLoading: false,
    isUnlocked: true,
  };
  mockNavigateBack.mockImplementation((navigate: any, location: any) => {
    const context = location.state?.returnContext;
    navigate(context?.returnRoute || '/home');
  });
  mockState.vault.isBitcoinBased = true;
  mockState.vault.activeNetwork = { chainId: 57, currency: 'SYS' };
  mockState.vault.accounts = {
    HDAccount: {
      0: {
        id: 0,
        address: 'synthetic-sender',
        balances: { syscoin: '100' },
      },
    },
  };
  mockNavigationScope = {
    account: 'synthetic-account',
    network: 'synthetic-network',
  };
  mockLocation = {
    key: `entry-${++mockEntry}`,
    pathname: '/send/confirm',
    state: {
      submissionStarted: false,
      walletScope: mockNavigationScope,
      tx: {
        sender: 'synthetic-sender',
        receivingAddress: 'synthetic-recipient',
        amount: '1',
        fee: 0.00001,
        psbt: 'synthetic-psbt',
      },
      returnContext: {
        returnRoute: '/send/sys',
        walletScope: mockNavigationScope,
        state: { formValues: { amount: '1' } },
      },
    },
  };
  mockClearNavigationState.mockResolvedValue(undefined);
  (signAndSubmitSmartAccountExecutions as jest.Mock).mockResolvedValue({
    hash: 'synthetic-sa-hash',
  });
  mockControllerEmitter.mockImplementation(async ([, method]: string[]) => {
    if (method === 'refreshActiveAccountBalances')
      return { nativeBalance: '100' };
    if (method === 'signSendAndSaveTransaction')
      return { txid: 'synthetic-txid' };
    return undefined;
  });
});

const wrongNetworkSmartAddress = '0x3333333333333333333333333333333333333333';
const currentNetworkSmart = smartAccountAddressFixture(5700).account;
const currentNetworkSmartAddress = currentNetworkSmart.address;
const prepareEvmRecipientConfirmation = (receiver: string) => {
  mockState.vault.isBitcoinBased = false;
  mockState.vault.activeNetwork = {
    kind: INetworkType.Ethereum,
    chainId: 5700,
    currency: 'TSYS',
    url: 'https://rpc.example',
  };
  const sender = '0x1111111111111111111111111111111111111111';
  mockState.vault.accounts.HDAccount[0] = {
    id: 0,
    address: sender,
    balances: { ethereum: '100' },
  };
  mockState.vault.accounts.SmartAccount = {
    0: {
      id: 0,
      address: wrongNetworkSmartAddress,
      isSmartAccount: true,
      smartAccount: { chainId: 57042 },
    },
    1: {
      ...currentNetworkSmart,
      id: 1,
      isSmartAccount: true,
    },
  };
  mockLocation.state.tx = {
    sender,
    receivingAddress: receiver,
    amount: '1',
    transactionType: TransactionType.NATIVE_ETH,
    defaultGasLimit: 21000,
  };
  mockLocation.state.returnContext.returnRoute = '/send/eth';
  mockControllerEmitter.mockImplementation(
    async (path: string[], args: any[] = []) => {
      const method = path.at(-1);
      if (method === 'refreshActiveAccountBalances')
        return { nativeBalance: '100' };
      if (method === 'getRecommendedGasPrice') return '1000000000';
      if (method === 'getFreshNativeEvmGasLimit') return '21000';
      if (method === 'reviewNativeEvmFee')
        return {
          id: 'fixture-review',
          maximumFee: args[2],
          validForMs: 90000,
        };
      if (method === 'discardNativeEvmFeeReview') return undefined;
      if (method === 'sendAndSaveEthTransaction')
        return { hash: 'synthetic-evm-hash' };
      return undefined;
    }
  );
};

const prepareZeroTipNativeConfirmation = (cached = false) => {
  prepareEvmRecipientConfirmation('0x2222222222222222222222222222222222222222');
  mockEip1559Compatible = true;
  const fees = {
    maxFeePerGas: BigNumber.from('2000000000'),
    maxPriorityFeePerGas: BigNumber.from(0),
  };
  if (cached)
    mockLocation.state.tx.cachedGasData = {
      maxFeePerGas: fees.maxFeePerGas.toHexString(),
      maxPriorityFeePerGas: '0x0',
    };
  const prior = mockControllerEmitter.getMockImplementation()!;
  mockControllerEmitter.mockImplementation(
    (path: string[], args: any[] = []) => {
      if (path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas')
        return fees;
      return prior(path, args);
    }
  );
  return fees;
};

const prepareSmartAccountConfirmation = (isMax = false) => {
  prepareEvmRecipientConfirmation('0x2222222222222222222222222222222222222222');
  const sender = mockState.vault.accounts.HDAccount[0];
  sender.isSmartAccount = true;
  sender.smartAccount = { chainId: 5700, isDeployed: true };
  mockLocation.state.tx.isMax = isMax;
  const prior = mockControllerEmitter.getMockImplementation()!;
  mockControllerEmitter.mockImplementation((path: string[], args: any[]) => {
    if (path.at(-1) === 'getSmartAccountNativeGasStatus')
      return { gasUnitsReserve: '650000' };
    if (path.at(-1) === 'checkAddressBlacklist')
      return { isBlacklisted: false };
    return prior(path, args);
  });
};

it.each(
  [
    TransactionType.ERC20,
    TransactionType.ERC721,
    TransactionType.ERC1155,
  ].flatMap((type) => [false, true].map((handled) => ({ type, handled })))
)(
  'preserves $type rejection handling and clears loading when handled=$handled',
  async ({ type, handled }) => {
    prepareEvmRecipientConfirmation(
      '0x2222222222222222222222222222222222222222'
    );
    mockLocation.state.tx.transactionType = type;
    if (type === TransactionType.ERC20)
      mockLocation.state.tx.tokenAmountUnits = '1000000000000000000';
    mockLocation.state.tx.token = {
      contractAddress: '0x5555555555555555555555555555555555555555',
      tokenId: '1',
      decimals: 18,
      symbol: 'TEST',
      isNft: type !== TransactionType.ERC20,
    };
    const error = Object.assign(new Error('Synthetic token rejection'), {
      transactionNotBroadcast: true,
    });
    const prior = mockControllerEmitter.getMockImplementation()!;
    mockControllerEmitter.mockImplementation((path: string[], args: any[]) => {
      if (path.at(-1) === 'sendAndSaveTokenTransaction')
        return Promise.reject(error);
      return prior(path, args);
    });
    mockHandleTransactionError.mockReturnValue(handled);
    render(<SendConfirm />);
    const confirm = screen.getByRole('button', { name: 'buttons.confirm' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockHandleTransactionError).toHaveBeenCalledWith(
        error,
        mockAlert,
        expect.any(Function),
        mockState.vault.accounts.HDAccount[0],
        mockState.vault.activeNetwork,
        mockLocation.state.tx
      )
    );
    expect(mockHandleTransactionError).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: 'buttons.cancel' })
    ).toBeEnabled();
    if (handled) {
      expect(mockLogError).not.toHaveBeenCalled();
      expect(mockAlert.error).not.toHaveBeenCalled();
    } else {
      expect(mockLogError).toHaveBeenCalledWith(
        `error send ${type}`,
        'Transaction',
        error
      );
      expect(mockAlert.error).toHaveBeenCalledWith('send.cantCompleteTxs');
      expect(mockLogError.mock.invocationCallOrder[0]).toBeLessThan(
        mockAlert.error.mock.invocationCallOrder[0]
      );
    }
  }
);

it('copies full sender and recipient addresses from the unchanged review rows', async () => {
  prepareEvmRecipientConfirmation('0x2222222222222222222222222222222222222222');
  await act(async () => {
    render(<SendConfirm />);
  });
  for (const [label, address] of [
    ['send.from', mockLocation.state.tx.sender],
    ['send.to', mockLocation.state.tx.receivingAddress],
  ]) {
    const row = screen.getByText(label);
    expect(row).toHaveClass(
      'flex flex-col w-full text-xs text-brand-gray200 font-poppins font-normal'
    );
    fireEvent.click(row.querySelector('button')!);
    expect(mockCopy).toHaveBeenLastCalledWith(address);
  }
});

it.each([
  {
    kind: 'ERC-721',
    name: 'Reviewed NFT',
    symbol: 'NFT',
    title: 'Reviewed NFT',
  },
  { kind: 'ERC-1155', name: '', symbol: '', title: 'NFT' },
  {
    kind: 'ERC-20',
    name: 'Reviewed token',
    symbol: 'TOK',
    title: 'Reviewed token',
  },
  { kind: 'ERC-20', name: '', symbol: 'TOK', title: 'TOK' },
  { kind: 'SPT', name: '', symbol: 'SPT', title: 'SPT' },
])(
  'preserves $kind heading fallback $title and full contract/GUID copying',
  async ({ kind, name, symbol, title }) => {
    const identifier =
      kind === 'SPT'
        ? '1234567890'
        : '0x5555555555555555555555555555555555555555';
    if (kind !== 'SPT')
      prepareEvmRecipientConfirmation(
        '0x2222222222222222222222222222222222222222'
      );
    mockLocation.state.tx.token = {
      name,
      symbol,
      isNft: kind === 'ERC-721' || kind === 'ERC-1155',
      tokenStandard: kind,
      tokenId: '1',
      contractAddress: kind === 'SPT' ? undefined : identifier,
      assetGuid: kind === 'SPT' ? identifier : undefined,
    };
    await act(async () => {
      render(<SendConfirm />);
    });
    const heading = screen.getByRole('heading', { name: title });
    expect(heading).toHaveClass('text-white font-medium text-base');
    const type = heading.parentElement!.querySelector('span');
    expect(type).toHaveTextContent(kind);
    expect(type).toHaveClass('text-xs px-2 py-1 rounded-full');
    const card = heading.closest('.bg-bkg-2')!;
    fireEvent.click(card.querySelector('button')!);
    expect(mockCopy).toHaveBeenLastCalledWith(identifier);
  }
);

it.each(
  [TransactionType.ERC721, TransactionType.ERC1155].flatMap((type) =>
    [
      '1',
      '9007199254740993',
      '115792089237316195423570985008687907853269984665640564039457584007913129639935',
    ].map((tokenId) => ({ type, tokenId }))
  )
)(
  'submits the reviewed $type identifier without numeric rounding: $tokenId',
  async ({ type, tokenId }) => {
    prepareEvmRecipientConfirmation(
      '0x2222222222222222222222222222222222222222'
    );
    mockLocation.state.tx.transactionType = type;
    mockLocation.state.tx.token = {
      contractAddress: '0x5555555555555555555555555555555555555555',
      tokenId,
      decimals: 0,
      name: 'Synthetic NFT',
      symbol: 'NFT',
      isNft: true,
    };
    const prior = mockControllerEmitter.getMockImplementation()!;
    mockControllerEmitter.mockImplementation(
      async (path: string[], args: any[]) => {
        if (path.at(-1) === 'checkAddressBlacklist')
          return { isBlacklisted: false };
        if (path.at(-1) === 'sendAndSaveTokenTransaction')
          return { hash: 'synthetic-hash' };
        return prior(path, args);
      }
    );
    render(<SendConfirm />);
    const confirm = () =>
      screen.getByRole('button', { name: 'buttons.confirm' });
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(confirm());
    await waitFor(() =>
      expect(
        mockControllerEmitter.mock.calls.some(
          ([path]) => path.at(-1) === 'sendAndSaveTokenTransaction'
        )
      ).toBe(true)
    );
    const submitted = mockControllerEmitter.mock.calls.find(
      ([path]) => path.at(-1) === 'sendAndSaveTokenTransaction'
    )!;
    expect(submitted[1][1].tokenId).toBe(tokenId);
    expect(submitted[1][1]).toMatchObject({
      isLegacy: true,
      gasPrice: '1000000000',
    });
    expect(submitted[1][1].gasLimit.toString()).toBe('21000');
    expect(submitted[1][1]).not.toHaveProperty('maxFeePerGas');
    expect(submitted[1][1]).not.toHaveProperty('maxPriorityFeePerGas');
  }
);

it.each([
  '1',
  '42',
  '115792089237316195423570985008687907853269984665640564039457584007913129639935',
])(
  'keeps the reviewed ERC1155 quantity %s exact in a wrapping amount row and on keyboard Cancel',
  async (amount) => {
    prepareEvmRecipientConfirmation(
      '0x2222222222222222222222222222222222222222'
    );
    mockLocation.state.tx.transactionType = TransactionType.ERC1155;
    mockLocation.state.tx.amount = amount;
    mockLocation.state.tx.token = {
      contractAddress: '0x5555555555555555555555555555555555555555',
      tokenId: '7',
      decimals: 0,
      name: 'Synthetic quantity NFT',
      symbol: 'QTY',
      tokenStandard: 'ERC-1155',
      isNft: true,
    };
    const txBefore = JSON.stringify(mockLocation.state.tx);
    const contextBefore = JSON.stringify(mockLocation.state.returnContext);
    const identityBefore = JSON.stringify(mockState.vault);
    const user = userEvent.setup();
    render(<SendConfirm />);
    const heading = screen.getByRole('heading', {
      name: 'Synthetic quantity NFT',
    });
    const card = heading.closest('.bg-bkg-2')!;
    const amountRow = Array.from(card.querySelectorAll('p')).find(
      (element) => element.textContent === 'send.amount'
    )!.parentElement!;
    const displayedAmount = amountRow.querySelector('p.text-lg')!;
    expect(displayedAmount.textContent).toBe(amount);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'buttons.confirm' })
      ).toBeEnabled()
    );
    const cancel = screen.getByRole('button', { name: 'buttons.cancel' });
    cancel.focus();
    expect(cancel).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(mockNavigateBack).toHaveBeenCalledWith(mockNavigate, {
      state: { returnContext: mockLocation.state.returnContext },
    });
    expect(mockNavigate).toHaveBeenCalledWith('/send/eth');
    expect(JSON.stringify(mockLocation.state.tx)).toBe(txBefore);
    expect(JSON.stringify(mockLocation.state.returnContext)).toBe(
      contextBefore
    );
    expect(JSON.stringify(mockState.vault)).toBe(identityBefore);
    expect(
      mockControllerEmitter.mock.calls.some(([methods]) =>
        /^(?:send|sign|broadcast)/i.test(methods.at(-1))
      )
    ).toBe(false);
    expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
    expect(mockClearNavigationState).not.toHaveBeenCalled();
    // Preserve the exact raw amount; only its display may wrap. Browser
    // geometry separately proves this stays within the actual narrow card.
    if (amount.length > 20) expect(displayedAmount).toHaveClass('break-all');
  }
);

it.each([TransactionType.ERC721, TransactionType.ERC1155])(
  'retains the full uint256 identifier in smart-account %s calldata',
  async (type) => {
    prepareSmartAccountConfirmation();
    const tokenId =
      '115792089237316195423570985008687907853269984665640564039457584007913129639935';
    mockLocation.state.tx.transactionType = type;
    mockLocation.state.tx.token = {
      contractAddress: '0x5555555555555555555555555555555555555555',
      tokenId,
      decimals: 0,
      name: 'Synthetic NFT',
      symbol: 'NFT',
      isNft: true,
    };
    render(<SendConfirm />);
    const confirm = () =>
      screen.getByRole('button', { name: 'buttons.confirm' });
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(confirm());
    await waitFor(() =>
      expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
    );
    const sent = (signAndSubmitSmartAccountExecutions as jest.Mock).mock
      .calls[0][0];
    const abi = new Interface([
      type === TransactionType.ERC721
        ? 'function safeTransferFrom(address,address,uint256)'
        : 'function safeTransferFrom(address,address,uint256,uint256,bytes)',
    ]);
    expect(
      abi.parseTransaction({ data: sent.executions[0].data }).args[2].toString()
    ).toBe(tokenId);
  }
);

it.each([24, 255])(
  'forwards exact ERC20 base units at %s decimals to the SDK',
  async (decimals) => {
    prepareEvmRecipientConfirmation(
      '0x2222222222222222222222222222222222222222'
    );
    mockLocation.state.tx.transactionType = TransactionType.ERC20;
    mockLocation.state.tx.amount = `0.${'0'.repeat(decimals - 1)}1`;
    mockLocation.state.tx.tokenAmountUnits = '1';
    mockLocation.state.tx.token = {
      contractAddress: '0x5555555555555555555555555555555555555555',
      decimals,
      name: 'Synthetic token',
      symbol: 'TOKEN',
      isNft: false,
    };
    const prior = mockControllerEmitter.getMockImplementation()!;
    mockControllerEmitter.mockImplementation(
      async (path: string[], args: any[]) => {
        if (path.at(-1) === 'checkAddressBlacklist')
          return { isBlacklisted: false };
        if (path.at(-1) === 'sendAndSaveTokenTransaction')
          return { hash: 'synthetic-hash' };
        return prior(path, args);
      }
    );
    render(<SendConfirm />);
    const confirm = () =>
      screen.getByRole('button', { name: 'buttons.confirm' });
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(confirm());
    await waitFor(() =>
      expect(
        mockControllerEmitter.mock.calls.some(
          ([path]) => path.at(-1) === 'sendAndSaveTokenTransaction'
        )
      ).toBe(true)
    );
    const submitted = mockControllerEmitter.mock.calls.find(
      ([path]) => path.at(-1) === 'sendAndSaveTokenTransaction'
    )!;
    expect(submitted[1][0]).toBe('ERC20');
    const reviewed = mockOpenWalletTokenReview.mock.calls[0][0].transaction;
    expect(reviewed).toMatchObject({
      tokenAmountUnits: '1',
      isLegacy: true,
      gasPrice: '1000000000',
      gasLimit: '21000',
    });
    expect(reviewed).not.toHaveProperty('tokenAmount');
    expect(reviewed).not.toHaveProperty('maxFeePerGas');
    expect(reviewed).not.toHaveProperty('maxPriorityFeePerGas');
  }
);

it.each([
  ['missing exact units', TransactionType.ERC20, 18, undefined],
  [
    'missing verified decimals',
    TransactionType.ERC20,
    undefined,
    '1000000000000000000',
  ],
  ['mismatched exact units', TransactionType.ERC20, 18, '2'],
  ['missing token transaction type', undefined, 18, '1000000000000000000'],
  [
    'native transaction type with a token',
    TransactionType.NATIVE_ETH,
    18,
    '1000000000000000000',
  ],
] as const)(
  'blocks a restored token review with %s before signing',
  async (_, type, decimals, units) => {
    prepareEvmRecipientConfirmation(
      '0x2222222222222222222222222222222222222222'
    );
    const { tx } = mockLocation.state;
    tx.transactionType = type;
    tx.tokenAmountUnits = units;
    tx.token = {
      contractAddress: '0x5555555555555555555555555555555555555555',
      decimals,
      symbol: 'TOKEN',
    };
    render(<SendConfirm />);
    await screen.findByText('send.tokenVerificationFailed');
    const confirm = screen.getByRole('button', { name: 'buttons.confirm' });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(
      mockControllerEmitter.mock.calls.some(([path]) =>
        ['sendAndSaveTokenTransaction', 'sendAndSaveEthTransaction'].includes(
          path.at(-1)
        )
      )
    ).toBe(false);
  }
);

it.each([
  TransactionType.NATIVE_ETH,
  TransactionType.ERC20,
  TransactionType.ERC721,
  TransactionType.ERC1155,
])(
  'shows and forwards the trusted full smart-account charge for %s',
  async (transactionType) => {
    prepareSmartAccountConfirmation();
    mockLocation.state.tx.transactionType = transactionType;
    if (transactionType === TransactionType.ERC20)
      mockLocation.state.tx.tokenAmountUnits = '1000000000000000000';
    if (transactionType !== TransactionType.NATIVE_ETH)
      mockLocation.state.tx.token = {
        contractAddress: '0x5555555555555555555555555555555555555555',
        tokenId: '1',
        decimals: 18,
        name: 'Test token',
        symbol: 'TEST',
        isNft: transactionType !== TransactionType.ERC20,
      };
    (prepareSmartAccountFeeQuote as jest.Mock).mockResolvedValue({
      feePayer,
      payerBudget,
      gasUnits: '863456',
      maximumFeeWei: '43172800000000000',
    });
    render(<SendConfirm />);
    await waitFor(() =>
      expect(screen.getAllByText('0.0431728 TSYS').length).toBeGreaterThan(0)
    );
    expect(screen.getByText('send.smartAccountMaxFee')).toBeTruthy();
    expect(screen.getByText('send.smartAccountFeeReimbursement')).toBeTruthy();
    expect(screen.getByText('transactions.feePayer')).toBeTruthy();
    expect(screen.getByText(feePayer.address)).toBeTruthy();
    expect(screen.getAllByText('0.0431728 TSYS').length).toBeGreaterThan(0);
    expect(screen.getByText('transactions.replay.maximumFee')).toBeTruthy();
    expect(screen.getByText('0.000021 TSYS')).toBeTruthy();
    if (transactionType === TransactionType.NATIVE_ETH)
      expect(screen.getByText('send.smartAccountTotal')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() =>
      expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
    );
    const sent = (signAndSubmitSmartAccountExecutions as jest.Mock).mock
      .calls[0][0];
    const quoted = (prepareSmartAccountFeeQuote as jest.Mock).mock.calls.at(
      -1
    )[0];
    expect(sent.approvedFeeQuote).toEqual(
      expect.objectContaining({
        maximumFeeWei: '43172800000000000',
        feePayer,
        payerBudget,
      })
    );
    expect(quoted.includePayerBudget).toBe(true);
    expect(sent).not.toHaveProperty('feeConsent');
    expect(
      screen.queryByRole('dialog', {
        name: 'settings.smartAccountFeeReviewTitle',
      })
    ).toBeNull();
    expect(sent.executions).toEqual(quoted.executions);
    expect(sent.expectedContext).toEqual(quoted.expectedContext);
    expect(
      mockControllerEmitter.mock.calls.some(([path]) =>
        ['getTxGasLimit', 'getFreshNativeEvmGasLimit'].includes(path.at(-1)!)
      )
    ).toBe(false);
  }
);

it('quotes and displays the exact native MAX net before signing, without a submit-time fee read', async () => {
  prepareSmartAccountConfirmation(true);
  (prepareSmartAccountFeeQuote as jest.Mock).mockResolvedValue({
    feePayer,
    payerBudget,
    gasUnits: '863456',
    maximumFeeWei: '43172800000000000',
    nativeAmountWei: '99956826200000000000',
  });
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('99.9568262 TSYS')).toBeTruthy());
  expect(prepareSmartAccountFeeQuote).toHaveBeenCalledTimes(1);
  const requestedExecution = {
    target: mockLocation.state.tx.receivingAddress,
    data: '0x',
    value: '0x0',
  };
  expect(prepareSmartAccountFeeQuote).toHaveBeenCalledWith(
    expect.objectContaining({
      nativeMaximum: true,
      executions: [requestedExecution],
    })
  );
  expect(
    mockControllerEmitter.mock.calls.some(
      ([path]) => path.at(-1) === 'refreshActiveAccountBalances'
    )
  ).toBe(false);
  const reads = mockControllerEmitter.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
  );
  expect(
    (signAndSubmitSmartAccountExecutions as jest.Mock).mock.calls[0][0]
      .executions
  ).toEqual([
    {
      ...requestedExecution,
      value: BigNumber.from('99956826200000000000').toHexString(),
    },
  ]);
  expect(prepareSmartAccountFeeQuote).toHaveBeenCalledTimes(1);
  expect(
    mockControllerEmitter.mock.calls
      .slice(reads)
      .some(([path]) =>
        /getRecommendedGasPrice|getFeeData|getSmartAccountNativeGasStatus/.test(
          path.at(-1)
        )
      )
  ).toBe(false);
});

it('adds a native 1-wei amount to the full charge without rounding the displayed total', async () => {
  prepareSmartAccountConfirmation();
  mockLocation.state.tx.amount = '0.000000000000000001';
  (prepareSmartAccountFeeQuote as jest.Mock).mockResolvedValue({
    feePayer,
    payerBudget,
    gasUnits: '863456',
    maximumFeeWei: '43172800000000000',
  });
  render(<SendConfirm />);
  await waitFor(() =>
    expect(screen.getByText('0.043172800000000001 TSYS')).toBeTruthy()
  );
  expect(
    (prepareSmartAccountFeeQuote as jest.Mock).mock.calls.at(-1)[0]
      .executions[0].value
  ).toBe('0x01');
});

it('requires explicit refresh after a proven fee increase, and never auto-resubmits', async () => {
  prepareSmartAccountConfirmation();
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
  (signAndSubmitSmartAccountExecutions as jest.Mock).mockRejectedValueOnce(
    Object.assign(new Error('PALI_SMART_ACCOUNT_FEE_QUOTE_CHANGED'), {
      transactionNotBroadcast: true,
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(screen.getByText('send.smartAccountFeeQuoteChanged')).toBeTruthy()
  );
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1);
  (prepareSmartAccountFeeQuote as jest.Mock).mockResolvedValue({
    feePayer,
    payerBudget,
    gasUnits: '900000',
    maximumFeeWei: '900000000000000',
  });
  fireEvent.click(screen.getByRole('button', { name: 'send.refreshFeeQuote' }));
  await waitFor(() => expect(screen.getByText('0.0009 TSYS')).toBeTruthy());
  expect(screen.getByRole('button', { name: 'buttons.confirm' })).toBeEnabled();
  expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1);
});

it('opens Activity after the payer fee exceeds the approved cap without offering to sign again', async () => {
  prepareSmartAccountConfirmation();
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
  (signAndSubmitSmartAccountExecutions as jest.Mock).mockImplementationOnce(
    async (params) => {
      await params.onBeforeSubmit({ executionContextId: 'consumed' });
      throw Object.assign(
        new Error('PALI_SMART_ACCOUNT_PAYER_BUDGET_EXCEEDED'),
        {
          transactionNotBroadcast: true,
        }
      );
    }
  );
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  const activity = await screen.findByRole('button', {
    name: 'buttons.activity',
  });
  expect(screen.getByText('send.smartAccountPayerFeeExceeded')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'send.refreshFeeQuote' })
  ).toBeNull();
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1);
  fireEvent.click(activity);
  expect(mockNavigate).toHaveBeenCalledWith('/home?tab=activity', {
    replace: true,
  });
});

it('requires a payer fee cap before enabling Confirm', async () => {
  prepareSmartAccountConfirmation();
  (prepareSmartAccountFeeQuote as jest.Mock).mockResolvedValueOnce({
    feePayer,
    gasUnits: '650000',
    maximumFeeWei: '650000000000000',
  });
  render(<SendConfirm />);
  await screen.findByText('send.unableToCalculateFees');
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
});

it('cancels from the combined review without authorizing either fee', async () => {
  prepareSmartAccountConfirmation();
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'buttons.cancel' }));
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('uses trusted zero account-charge tank mode for native MAX without subtracting outer payer fees', async () => {
  prepareSmartAccountConfirmation(true);
  (prepareSmartAccountFeeQuote as jest.Mock).mockResolvedValue({
    feePayer,
    payerBudget: { ...payerBudget, gasTank: true },
    gasUnits: '863456',
    maximumFeeWei: '0',
    nativeAmountWei: '99999999000000000000',
  });
  render(<SendConfirm />);
  await waitFor(() =>
    expect(screen.getAllByText('99.999999 TSYS').length).toBeGreaterThan(0)
  );
  expect(screen.getByText('0.0 TSYS')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
  );
  expect(
    (signAndSubmitSmartAccountExecutions as jest.Mock).mock.calls[0][0]
  ).toMatchObject({
    approvedFeeQuote: expect.objectContaining({ maximumFeeWei: '0', feePayer }),
    executions: [
      { value: BigNumber.from('99999999000000000000').toHexString() },
    ],
  });
});

it.each([
  [true, 'send.smartAccountPendingReview'],
  [false, 'transactions.replay.unknown'],
])(
  'maps a Smart Account pending-state error on wallet submit (not broadcast: %s)',
  async (transactionNotBroadcast, key) => {
    prepareSmartAccountConfirmation();
    mockHandleTransactionError.mockImplementationOnce(
      jest.requireActual('utils/errorHandling').handleTransactionError
    );
    (signAndSubmitSmartAccountExecutions as jest.Mock).mockImplementation(
      async (options) => {
        await options.onBeforeSubmit();
        throw Object.assign(new Error('SMART_ACCOUNT_PENDING_STATE'), {
          transactionNotBroadcast,
        });
      }
    );
    render(<SendConfirm />);
    await screen.findByText('0.00065 TSYS');
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() => expect(mockAlert.error).toHaveBeenCalledWith(key));
    expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1);
  }
);

it.each([undefined, false, true])(
  'preserves uncertain submission instead of refreshing a matching post-publication fee error (marker=%p)',
  async (marker) => {
    prepareSmartAccountConfirmation();
    (signAndSubmitSmartAccountExecutions as jest.Mock).mockImplementation(
      async (options) => {
        await options.onBeforeSubmit();
        throw Object.assign(new Error('PALI_SMART_ACCOUNT_FEE_QUOTE_CHANGED'), {
          ...(marker === undefined ? {} : { transactionNotBroadcast: marker }),
        });
      }
    );
    render(<SendConfirm />);
    await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() =>
      expect(mockAlert.error).toHaveBeenCalledWith(
        'transactions.replay.unknown'
      )
    );
    expect(mockNavigate).toHaveBeenLastCalledWith('/home?tab=activity', {
      replace: true,
    });
    expect(
      screen.queryByRole('button', { name: 'send.refreshFeeQuote' })
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeDisabled();
    expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1);
  }
);

it.each([
  new SmartAccountPayerPendingError(),
  new SmartAccountPayerPendingError().message,
])(
  'shows the payer wait message before signing and permits a fresh quote',
  async (error) => {
    prepareSmartAccountConfirmation();
    (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(error);
    render(<SendConfirm />);
    await screen.findByText('send.smartAccountPayerPending');
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'send.refreshFeeQuote' })
    ).toBeEnabled();
    expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
  }
);

it.each(['preparation refused', 'fee quote malformed'])(
  'keeps Confirm disabled when trusted AA preparation fails: %s',
  async (message) => {
    prepareSmartAccountConfirmation();
    (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(
      new Error(message)
    );
    render(<SendConfirm />);
    await waitFor(() =>
      expect(screen.getByText('send.unableToCalculateFees')).toBeTruthy()
    );
    expect(screen.queryAllByText('send.calculating')).toHaveLength(0);
    expect(screen.getByText('send.smartAccountMaxFee')).toHaveTextContent(
      'send.feeUnavailable'
    );
    const total = screen.getByText('send.smartAccountTotal');
    expect(total).toHaveTextContent('send.feeUnavailable');
    expect(total).not.toHaveTextContent('1.00000000 TSYS');
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
  }
);

it.each([
  new Error('SMART_ACCOUNT_PENDING_STATE'),
  { message: 'SMART_ACCOUNT_PENDING_STATE', transactionNotBroadcast: true },
  'SMART_ACCOUNT_PENDING_STATE',
])(
  'guides unresolved Smart account sends to Activity without signing: %p',
  async (error) => {
    prepareSmartAccountConfirmation();
    (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(error);
    render(<SendConfirm />);
    await screen.findByText('send.smartAccountPendingReview');
    expect(screen.queryByText('send.unableToCalculateFees')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'send.refreshFeeQuote' })
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeDisabled();
    expect(screen.getByText('send.smartAccountTotal')).toHaveTextContent(
      'send.feeUnavailable'
    );
    fireEvent.click(screen.getByRole('button', { name: 'buttons.activity' }));
    expect(mockNavigate).toHaveBeenCalledWith('/home?tab=activity', {
      replace: true,
    });
    expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
  }
);

it('offers signer regeneration before signing a restored account', async () => {
  prepareSmartAccountConfirmation();
  (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(
    Object.assign(new Error('Signer missing'), {
      code: 'SLH_DSA_LOCAL_SIGNER_MISSING',
    })
  );
  render(<SendConfirm />);
  const repair = await screen.findByRole('button', {
    name: 'settings.smartAccountAccountPolicy',
  });
  expect(prepareSmartAccountFeeQuote).toHaveBeenCalledWith(
    expect.objectContaining({ requireLocalSlhSigner: true })
  );
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(screen.getByRole('button', { name: 'buttons.cancel' })).toBeEnabled();
  fireEvent.click(repair);
  expect(mockNavigate).toHaveBeenCalledWith(
    '/settings/account/smart-account-policy',
    { replace: true }
  );
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
});

it('keeps generic fee retry for text merely containing the pending error name', async () => {
  prepareSmartAccountConfirmation();
  (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(
    new Error('RPC failed before SMART_ACCOUNT_PENDING_STATE could be read')
  );
  render(<SendConfirm />);
  await screen.findByText('send.unableToCalculateFees');
  expect(screen.queryByText('send.smartAccountPendingReview')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'send.refreshFeeQuote' })
  ).toBeEnabled();
});

it('does not use an old Activity action after its confirmation loses ownership', async () => {
  prepareSmartAccountConfirmation();
  (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(
    new Error('SMART_ACCOUNT_PENDING_STATE')
  );
  render(<SendConfirm />);
  await screen.findByText('send.smartAccountPendingReview');
  mockPublishedAuth = { ...mockAuth, isUnlocked: false };
  fireEvent.click(screen.getByRole('button', { name: 'buttons.activity' }));
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
});

it('discards a late pending-transaction quote failure after leaving the confirmation', async () => {
  prepareSmartAccountConfirmation();
  let rejectQuote!: (error: Error) => void;
  (prepareSmartAccountFeeQuote as jest.Mock).mockImplementation(
    () =>
      new Promise((_, reject) => {
        rejectQuote = reject;
      })
  );
  const view = render(<SendConfirm />);
  await waitFor(() => expect(prepareSmartAccountFeeQuote).toHaveBeenCalled());
  view.unmount();
  await act(async () => rejectQuote(new Error('SMART_ACCOUNT_PENDING_STATE')));
  expect(screen.queryByText('send.smartAccountPendingReview')).toBeNull();
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
});

it('keeps Smart account fee and total unavailable until a fresh retry succeeds', async () => {
  prepareSmartAccountConfirmation(true);
  let resolveQuote!: (quote: any) => void;
  (prepareSmartAccountFeeQuote as jest.Mock)
    .mockRejectedValueOnce(new Error('Fee quote unavailable'))
    .mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveQuote = resolve;
        })
    );
  render(<SendConfirm />);
  await screen.findByText('send.unableToCalculateFees');
  const total = screen.getByText('send.smartAccountTotal');
  expect(total).toHaveTextContent('send.feeUnavailable');
  expect(screen.queryAllByText('send.calculating')).toHaveLength(0);
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'send.refreshFeeQuote' }));
  await waitFor(() =>
    expect(prepareSmartAccountFeeQuote).toHaveBeenCalledTimes(2)
  );
  expect(screen.queryByText('send.unableToCalculateFees')).toBeNull();
  expect(total).toHaveTextContent('send.calculating');
  expect(total).not.toHaveTextContent('100.00000000 TSYS');
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();

  await act(async () =>
    resolveQuote({
      feePayer,
      payerBudget,
      gasUnits: '650000',
      maximumFeeWei: '650000000000000',
      nativeAmountWei: '99999349000000000000',
    })
  );
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeEnabled()
  );
  expect(prepareSmartAccountFeeQuote).toHaveBeenCalledTimes(2);
  expect(total).toHaveTextContent('99.999999 TSYS');
  expect(screen.queryAllByText('send.feeUnavailable')).toHaveLength(0);
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
});

it('shows an unavailable Smart token fee without an amount-only total', async () => {
  prepareSmartAccountConfirmation();
  mockLocation.state.tx.transactionType = TransactionType.ERC20;
  mockLocation.state.tx.tokenAmountUnits = '1000000000000000000';
  mockLocation.state.tx.token = {
    contractAddress: '0x5555555555555555555555555555555555555555',
    decimals: 18,
    name: 'Test token',
    symbol: 'TEST',
  };
  (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(
    new Error('Fee quote unavailable')
  );
  render(<SendConfirm />);
  await screen.findByText('send.unableToCalculateFees');
  expect(screen.queryAllByText('send.calculating')).toHaveLength(0);
  expect(screen.getByText('send.smartAccountMaxFee')).toHaveTextContent(
    'send.feeUnavailable'
  );
  expect(screen.getByText('send.smartAccountTotal')).toHaveTextContent(
    'send.feeUnavailable'
  );
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
});

it('refuses to sign when the backend rejects bounded MAX refinement', async () => {
  prepareSmartAccountConfirmation(true);
  (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(
    new Error('Smart account maximum amount did not stabilize')
  );
  render(<SendConfirm />);
  await waitFor(() =>
    expect(screen.getByText('send.unableToCalculateFees')).toBeTruthy()
  );
  expect(prepareSmartAccountFeeQuote).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
});

it('refuses MAX when the backend reports insufficient balance', async () => {
  prepareSmartAccountConfirmation(true);
  (prepareSmartAccountFeeQuote as jest.Mock).mockRejectedValue(
    new Error('Insufficient funds for smart account fee')
  );
  render(<SendConfirm />);
  await waitFor(() =>
    expect(screen.getByText('send.unableToCalculateFees')).toBeTruthy()
  );
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
  expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
});

it.each([false, true])(
  'forwards the exact edited positive legacy price to ordinary native SA execution (Max=%s)',
  async (isMax) => {
    prepareSmartAccountConfirmation(isMax);
    mockAllowLegacyFeeEditing = true;
    render(<SendConfirm />);
    await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
    fireEvent.click(
      screen.getByRole('button', { name: 'choose-legacy-price' })
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'buttons.confirm' })
      ).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() =>
      expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
    );
    const sent = (signAndSubmitSmartAccountExecutions as jest.Mock).mock
      .calls[0][0];
    expect(sent.feeOverrides).toEqual({ gasPrice: '123456789' });
    expect(sent.executions).toEqual([
      {
        target: mockLocation.state.tx.receivingAddress,
        data: '0x',
        value: BigNumber.from(
          isMax
            ? BigInt('100000000000000000000') -
                BigInt(650000) * BigInt(123456789) -
                BigInt('1000000000000')
            : BigInt('1000000000000000000')
        ).toHexString(),
      },
    ]);
    expect(sent.onBeforeSubmit).toEqual(expect.any(Function));
  }
);

it.each([
  TransactionType.ERC20,
  TransactionType.ERC721,
  TransactionType.ERC1155,
])(
  'forwards the same explicit legacy price through the generic SA token consumer (%s)',
  async (transactionType) => {
    prepareSmartAccountConfirmation();
    mockAllowLegacyFeeEditing = true;
    mockLocation.state.tx.transactionType = transactionType;
    if (transactionType === TransactionType.ERC20)
      mockLocation.state.tx.tokenAmountUnits = '1000000000000000000';
    mockLocation.state.tx.token = {
      contractAddress: '0x5555555555555555555555555555555555555555',
      tokenId: '1',
      decimals: 18,
      name: 'Test token',
      symbol: 'TEST',
      isNft: transactionType !== TransactionType.ERC20,
    };
    render(<SendConfirm />);
    await waitFor(() =>
      expect(screen.getAllByText('0.00065 TSYS').length).toBeGreaterThan(0)
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'choose-legacy-price' })
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'buttons.confirm' })
      ).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() =>
      expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
    );
    const sent = (signAndSubmitSmartAccountExecutions as jest.Mock).mock
      .calls[0][0];
    expect(sent.feeOverrides).toEqual({ gasPrice: '123456789' });
    expect(sent.executions[0]).toMatchObject({
      target: mockLocation.state.tx.token.contractAddress,
      value: '0x0',
    });
    expect(sent.executions[0].data).toMatch(/^0x[\da-f]+$/i);
  }
);

it('binds the reviewed non-custom legacy Max price without a hidden submit-time replacement', async () => {
  prepareSmartAccountConfirmation(true);
  let priceReads = 0;
  const prior = mockControllerEmitter.getMockImplementation()!;
  mockControllerEmitter.mockImplementation(
    async (path: string[], args: any[]) => {
      if (path.at(-1) === 'getRecommendedGasPrice')
        return ++priceReads === 1 ? '1000000000' : '2000000000';
      return prior(path, args);
    }
  );
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
  );
  const sent = (signAndSubmitSmartAccountExecutions as jest.Mock).mock
    .calls[0][0];
  expect(sent.feeOverrides).toEqual({ gasPrice: '1000000000' });
  expect(BigNumber.from(sent.executions[0].value).toString()).toBe(
    String(
      BigInt('100000000000000000000') -
        BigInt(650000) * BigInt('1000000000') -
        BigInt('1000000000000')
    )
  );
});

it.each([false, true])(
  'refuses a zero selected legacy SA price instead of fetching or sending different fees (Max=%s)',
  async (isMax) => {
    prepareSmartAccountConfirmation(isMax);
    mockAllowLegacyFeeEditing = true;
    mockEditedLegacyGasPrice = 0;
    render(<SendConfirm />);
    await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
    fireEvent.click(
      screen.getByRole('button', { name: 'choose-legacy-price' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeDisabled();
    expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
    expect(
      mockControllerEmitter.mock.calls.filter(
        ([path]) => path.at(-1) === 'getRecommendedGasPrice'
      )
    ).toHaveLength(1);
  }
);

it.each(['network', 'fee'])(
  'discards a pending Max quote after %s changes before approval',
  async (change) => {
    prepareSmartAccountConfirmation(true);
    mockAllowLegacyFeeEditing = true;
    let finishReserve!: (value: any) => void;
    (prepareSmartAccountFeeQuote as jest.Mock).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishReserve = resolve;
        })
    );
    render(<SendConfirm />);
    await waitFor(() => expect(finishReserve).toBeDefined());
    if (change === 'network')
      mockNavigationScope = {
        ...mockNavigationScope,
        network: 'changed-network',
      };
    else
      fireEvent.click(
        screen.getByRole('button', { name: 'choose-legacy-price' })
      );
    await act(async () =>
      finishReserve({
        feePayer,
        payerBudget,
        gasUnits: '650000',
        maximumFeeWei: '650000000000000',
        nativeAmountWei: '99999349000000000000',
      })
    );
    expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
  }
);

it.each(['ecdsa', 'p256-webauthn'])(
  'shows only the signer currently requested for an SLH-DSA + %s send',
  async (secondSigner) => {
    prepareSmartAccountConfirmation();
    mockState.vault.accounts.HDAccount[0].smartAccount.auth = {
      module: 'composite',
    };
    let finish!: () => void;
    const submit = signAndSubmitSmartAccountExecutions as jest.Mock;
    submit.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { hash: 'synthetic-sa-hash' };
    });
    render(<SendConfirm />);
    const confirm = screen.getByRole('button', { name: 'buttons.confirm' });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    const {
      onAuthenticatorSigningStarted: start,
      onAuthenticatorSigningResolved: end,
    } = submit.mock.calls[0][0];
    const passkey = 'transactions.useYourPasskey';
    const slh = 'settings.slhDsaSigningInProgress';

    act(() => start('composite'));
    expect(screen.queryByText(passkey)).toBeNull();
    act(() => start('slh-dsa'));
    expect(screen.getByText(slh)).toBeInTheDocument();
    expect(screen.queryByText(passkey)).toBeNull();
    act(() => end('slh-dsa'));
    act(() => start(secondSigner));
    expect(screen.queryByText(slh)).toBeNull();
    if (secondSigner === 'p256-webauthn') {
      expect(screen.getByText(passkey)).toBeInTheDocument();
    } else {
      expect(screen.queryByText(passkey)).toBeNull();
    }
    act(() => end(secondSigner));
    expect(screen.queryByText(passkey)).toBeNull();
    await act(async () => {
      finish();
    });
  }
);

it('rechecks the approved native-SA fee selection immediately before publication after authenticator preparation', async () => {
  prepareSmartAccountConfirmation();
  mockAllowLegacyFeeEditing = true;
  let finishPreparation!: () => void;
  const publication = jest.fn();
  (signAndSubmitSmartAccountExecutions as jest.Mock).mockImplementation(
    async (options) => {
      await new Promise<void>((resolve) => {
        finishPreparation = resolve;
      });
      await options.onBeforeSubmit();
      publication();
      return { hash: 'synthetic-sa-hash' };
    }
  );
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() => expect(finishPreparation).toBeDefined());
  fireEvent.click(screen.getByRole('button', { name: 'choose-legacy-price' }));
  await act(async () => finishPreparation());
  expect(publication).not.toHaveBeenCalled();
  expect(mockAlert.error).toHaveBeenCalled();
});

it('rejects an edited fee after fresh preparation before any authenticator signing slot is consumed', async () => {
  prepareSmartAccountConfirmation();
  mockAllowLegacyFeeEditing = true;
  let finishPreparation!: () => void;
  const sign = jest.fn();
  (signAndSubmitSmartAccountExecutions as jest.Mock).mockImplementation(
    async (options) => {
      await new Promise<void>((resolve) => {
        finishPreparation = resolve;
      });
      options.onPrepared();
      sign();
      await options.onBeforeSubmit();
      return { hash: 'synthetic-sa-hash' };
    }
  );
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('0.00065 TSYS')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() => expect(finishPreparation).toBeDefined());
  fireEvent.click(screen.getByRole('button', { name: 'choose-legacy-price' }));
  await act(async () => finishPreparation());
  expect(sign).not.toHaveBeenCalled();
  expect(mockAlert.error).toHaveBeenCalled();
});

it('retains positive-cap zero-tip EIP1559 SA pricing on the native Max path', async () => {
  prepareSmartAccountConfirmation(true);
  mockEip1559Compatible = true;
  mockAllowFeeEditing = true;
  const prior = mockControllerEmitter.getMockImplementation()!;
  mockControllerEmitter.mockImplementation((path: string[], args: any[]) => {
    if (path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas')
      return {
        maxFeePerGas: BigNumber.from('2000000000'),
        maxPriorityFeePerGas: BigNumber.from('1000000000'),
      };
    return prior(path, args);
  });
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('0.0013 TSYS')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'choose-zero-tip' }));
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeEnabled()
  );
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
  );
  expect(
    (signAndSubmitSmartAccountExecutions as jest.Mock).mock.calls[0][0]
      .feeOverrides
  ).toEqual({ maxFeePerGas: '2000000000', maxPriorityFeePerGas: '0' });
});

it.each([undefined, null])(
  'does not quote or sign Max with missing priority %p',
  async (priority) => {
    prepareSmartAccountConfirmation(true);
    mockEip1559Compatible = true;
    const prior = mockControllerEmitter.getMockImplementation()!;
    mockControllerEmitter.mockImplementation((path: string[], args: any[]) => {
      if (path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas')
        return {
          maxFeePerGas: BigNumber.from('2000000000'),
          maxPriorityFeePerGas: priority,
        };
      return prior(path, args);
    });
    render(<SendConfirm />);
    await waitFor(() =>
      expect(screen.getByText('send.unableToLoad')).toBeTruthy()
    );
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeDisabled();
    expect(prepareSmartAccountFeeQuote).not.toHaveBeenCalled();
    expect(signAndSubmitSmartAccountExecutions).not.toHaveBeenCalled();
  }
);

it('keeps a genuinely fresh zero-tip Max quote as EIP1559 SA pricing without a custom selection', async () => {
  prepareSmartAccountConfirmation(true);
  mockEip1559Compatible = true;
  const prior = mockControllerEmitter.getMockImplementation()!;
  mockControllerEmitter.mockImplementation((path: string[], args: any[]) => {
    if (path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas')
      return {
        maxFeePerGas: BigNumber.from('2000000000'),
        maxPriorityFeePerGas: BigNumber.from(0),
      };
    return prior(path, args);
  });
  render(<SendConfirm />);
  await waitFor(() => expect(screen.getByText('0.0013 TSYS')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1)
  );
  expect(
    (signAndSubmitSmartAccountExecutions as jest.Mock).mock.calls[0][0]
      .feeOverrides
  ).toEqual({ maxFeePerGas: '2000000000', maxPriorityFeePerGas: '0' });
});

it.each([false, true])(
  'preserves a valid native-send zero tip from fresh/cached fee data (%s)',
  async (cached) => {
    const fees = prepareZeroTipNativeConfirmation(cached);
    render(<SendConfirm />);
    await waitFor(() =>
      expect(
        mockControllerEmitter.mock.calls.some(
          ([path]) => path.at(-1) === 'getFreshNativeEvmGasLimit'
        )
      ).toBe(true)
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'buttons.confirm' })
          .hasAttribute('disabled')
      ).toBe(false)
    );
    await waitFor(() =>
      expect(screen.getAllByText(/0\.000042/).length).toBeGreaterThan(0)
    );
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() =>
      expect(mockControllerEmitter).toHaveBeenCalledWith(
        ['wallet', 'sendAndSaveEthTransaction'],
        [
          expect.objectContaining({
            to: mockLocation.state.tx.receivingAddress,
            maxFeePerGas: expect.anything(),
            maxPriorityFeePerGas: expect.anything(),
          }),
          false,
          undefined,
          undefined,
          {
            nativeReview: {
              id: 'fixture-review',
              scope: mockLocation.state.walletScope,
            },
          },
        ],
        expect.any(Number)
      )
    );
    expect(mockControllerEmitter).toHaveBeenCalledWith(
      ['wallet', 'reviewNativeEvmFee'],
      [
        expect.objectContaining({ maxPriorityFeePerGas: '0' }),
        false,
        '42000000000000',
        mockLocation.state.walletScope,
      ]
    );
    const [, [sent, legacy]] = mockControllerEmitter.mock.calls.find(
      ([path]) => path.at(-1) === 'sendAndSaveEthTransaction'
    )!;
    expect(legacy).not.toBe(true);
    expect(BigNumber.from(sent.maxFeePerGas).toString()).toBe(
      fees.maxFeePerGas.toString()
    );
    expect(BigNumber.from(sent.maxPriorityFeePerGas).isZero()).toBe(true);
    expect(sent).not.toHaveProperty('gasPrice');
    if (cached)
      expect(
        mockControllerEmitter.mock.calls.some(
          ([path]) =>
            path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas'
        )
      ).toBe(false);
  }
);

it.each([
  TransactionType.NATIVE_ETH,
  TransactionType.ERC20,
  TransactionType.ERC721,
  TransactionType.ERC1155,
])(
  'preserves the user-selected zero tip at actual native/token submission (%s)',
  async (transactionType) => {
    const fees = prepareZeroTipNativeConfirmation();
    fees.maxPriorityFeePerGas = BigNumber.from('1000000000');
    mockAllowFeeEditing = true;
    mockLocation.state.tx.transactionType = transactionType;
    if (transactionType === TransactionType.ERC20)
      mockLocation.state.tx.tokenAmountUnits = '1000000000000000000';
    if (transactionType !== TransactionType.NATIVE_ETH) {
      mockLocation.state.tx.token = {
        contractAddress: '0x5555555555555555555555555555555555555555',
        tokenId: '1',
        decimals: 18,
        name: 'Test token',
        symbol: 'TEST',
        isNft: transactionType !== TransactionType.ERC20,
      };
    }
    render(<SendConfirm />);
    await waitFor(() =>
      expect(screen.getAllByText(/0\.000042/).length).toBeGreaterThan(0)
    );
    fireEvent.click(screen.getByRole('button', { name: 'choose-zero-tip' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'buttons.confirm' })
      ).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    const method =
      transactionType === TransactionType.NATIVE_ETH
        ? 'sendAndSaveEthTransaction'
        : 'sendAndSaveTokenTransaction';
    await waitFor(() =>
      expect(
        mockControllerEmitter.mock.calls.some(
          ([path]) => path.at(-1) === method
        )
      ).toBe(true)
    );
    const [, args] = mockControllerEmitter.mock.calls.find(
      ([path]) => path.at(-1) === method
    )!;
    const sent =
      transactionType === TransactionType.NATIVE_ETH
        ? args[0]
        : transactionType === TransactionType.ERC20
        ? mockOpenWalletTokenReview.mock.calls[0][0].transaction
        : args[1];
    expect(BigNumber.from(sent.maxFeePerGas).toString()).toBe('2000000000');
    expect(BigNumber.from(sent.maxPriorityFeePerGas).isZero()).toBe(true);
    if (transactionType === TransactionType.NATIVE_ETH)
      expect(args[1]).not.toBe(true);
    else {
      expect(sent.isLegacy).toBe(false);
      expect(sent).not.toHaveProperty('gasPrice');
      expect(sent.gasLimit.toString()).toBe('21000');
    }
  }
);

it.each([
  { maxFeePerGas: undefined, maxPriorityFeePerGas: '0' },
  { maxFeePerGas: '2000000000', maxPriorityFeePerGas: undefined },
  { maxFeePerGas: '0', maxPriorityFeePerGas: '0' },
  { maxFeePerGas: '2000000000', maxPriorityFeePerGas: '2000000001' },
  { maxFeePerGas: '2000000000', maxPriorityFeePerGas: null },
])(
  'does not fabricate a native-send zero-tip quote from missing or invalid fees %p',
  async (fees) => {
    prepareZeroTipNativeConfirmation();
    const prior = mockControllerEmitter.getMockImplementation()!;
    mockControllerEmitter.mockImplementation(
      (path: string[], args: any[] = []) => {
        if (path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas')
          return fees;
        return prior(path, args);
      }
    );
    render(<SendConfirm />);
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'buttons.confirm' })
          .hasAttribute('disabled')
      ).toBe(true)
    );
    await waitFor(() =>
      expect(screen.getAllByText('send.unableToLoad').length).toBeGreaterThan(0)
    );
    expect(
      mockControllerEmitter.mock.calls.some(
        ([path]) => path.at(-1) === 'sendAndSaveEthTransaction'
      )
    ).toBe(false);
  }
);

it.each([
  ['wrong-network', 'send.smartAccountWrongNetwork'],
  ['same-chain unverified', 'receive.addressUnavailable'],
])(
  'blocks a %s smart recipient in confirmation before fee preparation or submission',
  async (reason, message) => {
    const sameChain = reason === 'same-chain unverified';
    prepareEvmRecipientConfirmation(
      sameChain ? currentNetworkSmartAddress : wrongNetworkSmartAddress
    );
    if (sameChain)
      mockState.vault.accounts.SmartAccount[1].xpub = wrongNetworkSmartAddress;
    render(<SendConfirm />);
    const confirm = screen.getByRole('button', { name: 'buttons.confirm' });
    expect(screen.getByText(message)).toBeTruthy();
    expect(confirm.hasAttribute('disabled')).toBe(true);
    expect(mockControllerEmitter).not.toHaveBeenCalled();
    // Calling the captured callback bypasses the DOM disabled attribute and
    // verifies that the submission boundary independently rejects the recipient.
    await act(async () => {
      mockConfirmClick();
    });
    expect(mockAlert.error).toHaveBeenCalledWith(message);
    expect(mockControllerEmitter).not.toHaveBeenCalled();
    expect(mockClearNavigationState).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  }
);

it('offers a fresh fee quote after a rejected reviewed nonce without showing an idle calculation', async () => {
  prepareEvmRecipientConfirmation('0x2222222222222222222222222222222222222222');
  const normal = mockControllerEmitter.getMockImplementation()!;
  mockControllerEmitter.mockImplementation(async (path, ...args) => {
    if (path.at(-1) === 'sendAndSaveEthTransaction') {
      throw Object.assign(
        new Error('EVM nonce changed. Review this transaction again.'),
        {
          transactionNotBroadcast: true,
        }
      );
    }
    return normal(path, ...args);
  });
  render(<SendConfirm />);
  const confirm = screen.getByRole('button', { name: 'buttons.confirm' });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  const refresh = await screen.findByRole('button', {
    name: 'send.refreshFeeQuote',
  });
  expect(confirm).toBeDisabled();
  expect(screen.getAllByText('send.feeUnavailable')).toHaveLength(2);
  expect(screen.queryByText('send.calculating')).toBeNull();
  fireEvent.click(refresh);
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(
    mockControllerEmitter.mock.calls.filter(
      ([path]) => path.at(-1) === 'sendAndSaveEthTransaction'
    )
  ).toHaveLength(1);
});

it.each(['undeployed smart account', 'EOA'])(
  'allows confirmation to send to a compatible %s using the normal transaction path',
  async (kind) => {
    const receiver =
      kind === 'EOA'
        ? '0x2222222222222222222222222222222222222222'
        : currentNetworkSmartAddress;
    prepareEvmRecipientConfirmation(receiver);
    render(<SendConfirm />);
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'buttons.confirm' })
          .hasAttribute('disabled')
      ).toBe(false)
    );
    expect(screen.queryByText('send.smartAccountWrongNetwork')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() =>
      expect(mockControllerEmitter).toHaveBeenCalledWith(
        ['wallet', 'sendAndSaveEthTransaction'],
        [
          expect.objectContaining({ to: receiver }),
          true,
          undefined,
          undefined,
          {
            nativeReview: {
              id: 'fixture-review',
              scope: mockLocation.state.walletScope,
            },
          },
        ],
        expect.any(Number)
      )
    );
    expect(mockControllerEmitter).toHaveBeenCalledWith(
      ['wallet', 'reviewNativeEvmFee'],
      [
        expect.objectContaining({ gasPrice: '1000000000' }),
        true,
        '21000000000000',
        mockLocation.state.walletScope,
      ]
    );
    expect(
      mockControllerEmitter.mock.calls.some(
        ([path]) => path.at(-1) === 'getCode'
      )
    ).toBe(false);
  }
);

it.each([
  { state: undefined, isBitcoinBased: true },
  { state: null, isBitcoinBased: false },
  { state: {}, isBitcoinBased: false },
])(
  'returns an empty direct confirmation home without RPC calls: %j',
  ({ state, isBitcoinBased }) => {
    mockLocation.state = state;
    mockState.vault.isBitcoinBased = isBitcoinBased;

    render(<SendConfirm />);

    expect(mockNavigate).toHaveBeenCalledWith('/home');
    expect(
      screen.queryByRole('button', { name: 'buttons.confirm' })
    ).toBeNull();
    expect(mockControllerEmitter).not.toHaveBeenCalled();
    expect(mockSaveNavigationState).not.toHaveBeenCalled();
  }
);

it('does not persist a confirmation payload or erase the caller on idle unmount', () => {
  const view = render(<SendConfirm />);
  expect(screen.getByRole('button', { name: 'buttons.confirm' })).toBeTruthy();
  expect(mockSaveNavigationState).not.toHaveBeenCalled();
  expect(mockClearNavigationState).not.toHaveBeenCalled();
  view.unmount();
  expect(mockClearNavigationState).not.toHaveBeenCalled();
});

it('Cancel returns to the immediate unsigned draft without submitting', () => {
  render(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.cancel' }));
  expect(mockNavigateBack).toHaveBeenCalledWith(mockNavigate, {
    state: { returnContext: mockLocation.state.returnContext },
  });
  expect(mockNavigate).toHaveBeenCalledWith('/send/sys');
  expect(mockControllerEmitter).not.toHaveBeenCalled();
});

it.each(['connectionUnavailable', 'isLoading'] as const)(
  'an idle %s trust check hides confirmation temporarily and recovers without discarding its draft',
  (trustField) => {
    const view = render(<SendConfirm />);
    mockAuth[trustField] = true;
    view.rerender(<SendConfirm />);
    expect(
      screen.queryByRole('button', { name: 'buttons.confirm' })
    ).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
    mockAuth[trustField] = false;
    view.rerender(<SendConfirm />);
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeTruthy();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockControllerEmitter).not.toHaveBeenCalled();
  }
);

it('a departed confirmation cannot override Back before React commits the draft route', () => {
  const view = render(<SendConfirm />);
  window.history.replaceState(
    { key: 'new-draft-entry' },
    '',
    '/app.html#/send/sys'
  );
  view.rerender(<SendConfirm />);
  expect(screen.queryByRole('button', { name: 'buttons.confirm' })).toBeNull();
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(mockControllerEmitter).not.toHaveBeenCalled();
});

it('a late successful submission cannot replace a native caller departure with Home', async () => {
  let finishSend!: (value: any) => void;
  mockControllerEmitter.mockImplementation(async ([, method]: string[]) => {
    if (method === 'refreshActiveAccountBalances')
      return { nativeBalance: '100' };
    return new Promise((resolve) => {
      finishSend = resolve;
    });
  });
  const view = render(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() => expect(finishSend).toBeDefined());
  mockNavigate.mockClear();
  window.history.replaceState(
    { key: 'new-caller-entry' },
    '',
    '/app.html#/settings/about'
  );
  view.rerender(<SendConfirm />);
  await act(async () => finishSend({ txid: 'synthetic-txid' }));
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(mockAlert.success).not.toHaveBeenCalled();
});

it.each(['connectionUnavailable', 'isLoading'] as const)(
  '%s during preparation permanently prevents broadcast after trust recovers',
  async (trustField) => {
    let finishPreparation!: (value: any) => void;
    mockControllerEmitter.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishPreparation = resolve;
        })
    );
    const view = render(<SendConfirm />);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() => expect(finishPreparation).toBeDefined());
    mockAuth[trustField] = true;
    view.rerender(<SendConfirm />);
    mockAuth[trustField] = false;
    view.rerender(<SendConfirm />);
    await act(async () => finishPreparation({ nativeBalance: '100' }));
    expect(mockControllerEmitter).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('button', { name: 'buttons.confirm' })
    ).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalledWith('/send/confirm', {
      replace: true,
      state: mockLocation.state,
    });
  }
);

it.each(['isLoading', 'connectionUnavailable'] as const)(
  'published %s before React commits blocks a prepared broadcast permanently',
  async (trustField) => {
    let finishPreparation!: (value: any) => void;
    mockControllerEmitter.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishPreparation = resolve;
        })
    );
    const view = render(<SendConfirm />);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() => expect(finishPreparation).toBeDefined());
    mockPublishedAuth = { ...mockAuth, [trustField]: true };
    await act(async () => finishPreparation({ nativeBalance: '100' }));
    expect(
      mockControllerEmitter.mock.calls.filter(
        ([[, method]]) => method === 'signSendAndSaveTransaction'
      )
    ).toHaveLength(0);
    mockPublishedAuth = { ...mockAuth };
    view.rerender(<SendConfirm />);
    expect(
      screen.queryByRole('button', { name: 'buttons.confirm' })
    ).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalledWith('/send/confirm', {
      replace: true,
      state: mockLocation.state,
    });
  }
);

it.each([
  ['UTXO_SUBMISSION_RATE_LIMITED', 'transactions.replay.rateLimited'],
  ['UTXO_SUBMISSION_UNKNOWN', 'transactions.replay.unknown'],
])(
  'opens Activity with the original transaction ID for %s',
  async (code, message) => {
    mockControllerEmitter.mockImplementation(async ([, method]: string[]) => {
      if (method === 'signSendAndSaveTransaction')
        throw Object.assign(new Error(code), {
          code,
          transactionNotBroadcast: false,
          txid: 'ab'.repeat(32),
        });
      return { nativeBalance: '100' };
    });
    render(<SendConfirm />);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() =>
      expect(mockAlert.error).toHaveBeenCalledWith(
        `${message}\nsend.transactionId: ${'ab'.repeat(32)}`,
        expect.objectContaining({ closeOnClick: false, pauseOnHover: true })
      )
    );
    expect(mockNavigate).toHaveBeenLastCalledWith('/home?tab=activity', {
      replace: true,
    });
    expect(mockAlert.error).toHaveBeenCalledTimes(1);
  }
);

it('an ambiguous attempt opens Activity without restoring its draft after trust recovers', async () => {
  mockLocation.state.returnContext.returnContext = {
    returnRoute: '/home?tab=activity',
    walletScope: mockNavigationScope,
    state: { tab: 'activity', tx: { psbt: 'private-history-payload' } },
  };
  let finishSend!: (value: any) => void;
  mockControllerEmitter.mockImplementation(async ([, method]: string[]) => {
    if (method === 'refreshActiveAccountBalances')
      return { nativeBalance: '100' };
    return new Promise((resolve) => {
      finishSend = resolve;
    });
  });
  const view = render(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() => expect(finishSend).toBeDefined());
  mockAuth.connectionUnavailable = true;
  view.rerender(<SendConfirm />);
  mockAuth.connectionUnavailable = false;
  view.rerender(<SendConfirm />);
  expect(screen.queryByRole('button', { name: 'buttons.confirm' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'buttons.close' })).toBeNull();
  expect(mockAlert.error).toHaveBeenCalledWith('transactions.replay.unknown');
  expect(mockNavigate).toHaveBeenLastCalledWith('/home?tab=activity', {
    replace: true,
  });
  expect(mockNavigateBack).not.toHaveBeenCalled();
  await act(async () => finishSend({ txid: 'synthetic-txid' }));
  expect(mockAlert.success).not.toHaveBeenCalled();
  expect(mockAlert.error).toHaveBeenCalledTimes(1);
});

it.each([
  { pathname: '/send/confirm', external: false, ordinaryWalletSend: true },
  {
    pathname: '/external/tx/send/confirm',
    external: true,
    ordinaryWalletSend: false,
  },
  { pathname: '/send/confirm', external: true, ordinaryWalletSend: false },
])(
  'discards persisted navigation before submission on $pathname (external=$external)',
  async ({ pathname, external, ordinaryWalletSend }) => {
    mockLocation.pathname = pathname;
    mockLocation.state.external = external;
    const utxoFeeReview = { feeSatoshis: '452', unsignedHash: 'a'.repeat(64) };
    if (ordinaryWalletSend) mockLocation.state.tx.utxoFeeReview = utxoFeeReview;
    let finishDiscard!: () => void;
    mockClearNavigationState.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDiscard = resolve;
        })
    );
    render(<SendConfirm />);
    if (ordinaryWalletSend)
      expect(screen.getByText('0.00000452 SYS')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(mockClearNavigationState).toHaveBeenCalledTimes(1);
    expect(mockClearNavigationState).toHaveBeenCalledWith({
      requireDiscard: true,
      assertCurrent: expect.any(Function),
    });
    expect(mockControllerEmitter).not.toHaveBeenCalled();

    await act(async () => finishDiscard());
    await waitFor(() =>
      expect(mockControllerEmitter).toHaveBeenCalledWith(
        ['wallet', 'signSendAndSaveTransaction'],
        [
          {
            psbt: 'synthetic-psbt',
            isTrezor: undefined,
            isLedger: undefined,
            ordinaryWalletSend,
            ...(ordinaryWalletSend && { utxoFeeReview }),
          },
        ],
        30000
      )
    );
    expect(mockSaveNavigationState).not.toHaveBeenCalled();
  }
);

it('storage discard failure stays on the active confirmation with a recoverable error and zero RPC', async () => {
  mockClearNavigationState.mockRejectedValueOnce(
    new Error('Synthetic storage failure')
  );
  const view = render(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(mockAlert.error).toHaveBeenCalledWith('send.cantCompleteTxs')
  );
  expect(mockControllerEmitter).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalledWith('/home');
  expect(
    screen
      .getByRole('button', { name: 'buttons.confirm' })
      .hasAttribute('disabled')
  ).toBe(false);
  mockAuth.isLoading = true;
  view.rerender(<SendConfirm />);
  expect(screen.queryByRole('button', { name: 'buttons.confirm' })).toBeNull();
  mockAuth.isLoading = false;
  view.rerender(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() => expect(mockControllerEmitter).toHaveBeenCalled());
});

it('opens Activity and does not save the confirmation again when the send outcome is unknown', async () => {
  mockControllerEmitter.mockImplementation(async ([, method]: string[]) => {
    if (method === 'refreshActiveAccountBalances')
      return { nativeBalance: '100' };
    throw new Error('Synthetic response lost after submission');
  });
  render(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(mockAlert.error).toHaveBeenCalledWith('transactions.replay.unknown')
  );
  expect(mockClearNavigationState).toHaveBeenCalledTimes(1);
  expect(mockSaveNavigationState).not.toHaveBeenCalled();
  expect(
    screen
      .getByRole('button', { name: 'buttons.confirm' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.queryByRole('status')).toBeNull();
  expect(mockNavigate).toHaveBeenCalledWith('/send/confirm', {
    replace: true,
    state: {
      submissionStarted: true,
      walletScope: mockNavigationScope,
      returnContext: undefined,
    },
  });
  expect(mockNavigate).toHaveBeenLastCalledWith('/home?tab=activity', {
    replace: true,
  });
});

it('a proven fee rejection keeps the active unsigned confirmation editable without unknown status', async () => {
  const originalState = mockLocation.state;
  mockControllerEmitter.mockImplementation(async ([, method]: string[]) => {
    if (method === 'refreshActiveAccountBalances')
      return { nativeBalance: '100' };
    throw Object.assign(new Error('Lower the transaction fee'), {
      transactionNotBroadcast: true,
    });
  });
  render(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() => expect(mockAlert.error).toHaveBeenCalled());
  expect(screen.queryByRole('status')).toBeNull();
  expect(
    screen
      .getByRole('button', { name: 'buttons.confirm' })
      .hasAttribute('disabled')
  ).toBe(false);
  expect(mockNavigate).toHaveBeenLastCalledWith('/send/confirm', {
    replace: true,
    state: originalState,
  });
  fireEvent.click(screen.getByRole('button', { name: 'buttons.cancel' }));
  expect(mockNavigate).toHaveBeenLastCalledWith('/send/sys');
});

it('removes transaction payload from history before RPC and rejects a duplicate pending attempt', async () => {
  let finishDiscard!: () => void;
  mockClearNavigationState.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishDiscard = resolve;
      })
  );
  render(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  expect(mockNavigate).toHaveBeenCalledWith('/send/confirm', {
    replace: true,
    state: {
      submissionStarted: true,
      walletScope: mockNavigationScope,
      returnContext: undefined,
    },
  });
  expect(
    screen
      .getByRole('button', { name: 'buttons.cancel' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(mockControllerEmitter).not.toHaveBeenCalled();
  await act(async () => finishDiscard());
  await waitFor(() =>
    expect(
      mockControllerEmitter.mock.calls.filter(
        ([[, method]]) => method === 'signSendAndSaveTransaction'
      )
    ).toHaveLength(1)
  );
});

it('a marker recreated by native Forward or a new document cannot confirm again', () => {
  mockLocation.state = { submissionStarted: true };
  render(<SendConfirm />);
  expect(screen.queryByRole('button', { name: 'buttons.confirm' })).toBeNull();
  expect(mockControllerEmitter).not.toHaveBeenCalled();
  expect(mockNavigate).toHaveBeenCalledWith('/home');
});

it('a Smart Account send with an ambiguous 502 opens Activity and consumes the old confirmation', async () => {
  prepareSmartAccountConfirmation();
  (signAndSubmitSmartAccountExecutions as jest.Mock).mockImplementation(
    async (options) => {
      await options.onBeforeSubmit();
      throw Object.assign(new Error('Unexpected HTTP status code: 502'), {
        transactionNotBroadcast: false,
      });
    }
  );
  const first = render(<SendConfirm />);
  await screen.findByText('0.00065 TSYS');
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(mockNavigate).toHaveBeenLastCalledWith('/home?tab=activity', {
      replace: true,
    })
  );
  first.rerender(<SendConfirm />);
  expect(mockAlert.error.mock.calls).toEqual([['transactions.replay.unknown']]);
  first.unmount();
  mockControllerEmitter.mockClear();
  mockNavigate.mockClear();
  const reopened = render(<SendConfirm />);
  expect(screen.queryByRole('button', { name: 'buttons.confirm' })).toBeNull();
  expect(mockControllerEmitter).not.toHaveBeenCalled();
  expect(signAndSubmitSmartAccountExecutions).toHaveBeenCalledTimes(1);
  expect(mockSaveNavigationState).not.toHaveBeenCalled();
  expect(mockNavigate.mock.calls).toEqual([
    ['/home?tab=activity', { replace: true }],
  ]);
  reopened.unmount();
  mockNavigate.mockClear();
  mockAlert.error.mockClear();
  mockNavigationScope = { ...mockNavigationScope, account: 'other-account' };
  render(<SendConfirm />);
  expect(screen.queryByRole('button', { name: 'buttons.confirm' })).toBeNull();
  expect(mockControllerEmitter).not.toHaveBeenCalled();
  expect(mockNavigate.mock.calls).toEqual([['/home']]);
  expect(mockAlert.error).not.toHaveBeenCalled();
});

it('allows retry only after an explicitly safe pre-broadcast rejection', async () => {
  mockControllerEmitter.mockImplementation(async ([, method]: string[]) => {
    if (method === 'refreshActiveAccountBalances')
      return { nativeBalance: '100' };
    throw Object.assign(new Error('Synthetic validation failure'), {
      transactionNotBroadcast: true,
    });
  });
  render(<SendConfirm />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() => expect(mockAlert.error).toHaveBeenCalled());
  expect(
    screen
      .getByRole('button', { name: 'buttons.confirm' })
      .hasAttribute('disabled')
  ).toBe(false);
  expect(screen.queryByRole('status')).toBeNull();
  expect(mockNavigate).toHaveBeenCalledWith('/send/confirm', {
    replace: true,
    state: mockLocation.state,
  });
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  await waitFor(() =>
    expect(
      mockControllerEmitter.mock.calls.filter(
        ([[, method]]) => method === 'signSendAndSaveTransaction'
      )
    ).toHaveLength(2)
  );
});

it.each([true, false])(
  'a failure settling after departure leaves navigation alone (transactionNotBroadcast=%s)',
  async (transactionNotBroadcast) => {
    let rejectSend!: (error: Error) => void;
    mockControllerEmitter.mockImplementation(async ([, method]: string[]) => {
      if (method === 'refreshActiveAccountBalances')
        return { nativeBalance: '100' };
      return new Promise((_, reject) => {
        rejectSend = reject;
      });
    });
    const view = render(<SendConfirm />);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() => expect(rejectSend).toBeDefined());
    view.unmount();
    mockNavigate.mockClear();
    await act(async () =>
      rejectSend(
        Object.assign(new Error('Synthetic submission failure'), {
          transactionNotBroadcast,
        })
      )
    );
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockAlert.error).not.toHaveBeenCalledWith(
      'transactions.replay.unknown'
    );
  }
);

it.each(['account', 'network'])(
  'an idle confirmation exits when its %s scope changes',
  (field) => {
    const view = render(<SendConfirm />);
    mockNavigationScope = { ...mockNavigationScope, [field]: 'changed-scope' };
    view.rerender(<SendConfirm />);
    expect(
      screen.queryByRole('button', { name: 'buttons.confirm' })
    ).toBeNull();
    expect(mockControllerEmitter).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith('/home');
  }
);

it('does not revive an unstamped legacy internal transaction entry', () => {
  delete mockLocation.state.walletScope;
  render(<SendConfirm />);
  expect(screen.queryByRole('button', { name: 'buttons.confirm' })).toBeNull();
  expect(mockControllerEmitter).not.toHaveBeenCalled();
  expect(mockNavigate).toHaveBeenCalledWith('/home');
});

it('keeps authoritative external confirmation context compatible with an unstamped payload', () => {
  mockLocation.pathname = '/external/tx/send/confirm';
  delete mockLocation.state.walletScope;
  render(<SendConfirm />);
  expect(screen.getByRole('button', { name: 'buttons.confirm' })).toBeTruthy();
  expect(mockControllerEmitter).not.toHaveBeenCalled();
});

it.each([
  { gross: 0.001, fee: 0.00000113, net: '0.00099887' },
  { gross: 1e-7, fee: 1e-8, net: '0.00000009' },
  { gross: 2e-8, fee: 1e-8, net: '0.00000001' },
  { gross: 1, fee: 0, net: '1' },
  { gross: '21000000.00000001', fee: 1e-8, net: '21000000' },
  { gross: 0.3, fee: 0.1, net: '0.2' },
])(
  'native MAX display shows exact net $net while retaining its gross transaction',
  ({ gross, fee, net }) => {
    const tx = { ...mockLocation.state.tx, amount: gross, fee, isMax: true };
    mockLocation.state.tx = tx;
    render(<SendConfirm />);

    const headline = screen.getByText('buttons.send').parentElement!;
    expect(headline.querySelectorAll('p')[1].textContent?.trim()).toBe(
      `${net} SYS`
    );
    expect(mockLocation.state.tx).toBe(tx);
    expect(tx.amount).toBe(gross);
    expect(tx.fee).toBe(fee);
    expect(tx.psbt).toBe('synthetic-psbt');
    expect(mockControllerEmitter).not.toHaveBeenCalled();
  }
);

it('native MAX display leaves the total as gross debit and displays the quoted fee separately', () => {
  mockLocation.state.tx = {
    ...mockLocation.state.tx,
    amount: 0.001,
    fee: 0.00000113,
    isMax: true,
  };
  render(<SendConfirm />);
  expect(
    screen.getByText('send.total (send.amountAndNetworkFee)').textContent
  ).toContain('0.00100000 SYS');
  expect(screen.getByText('send.networkFee').textContent).toContain(
    '0.00000113 SYS'
  );
});

it.each([
  { amount: '90071992.54740993', fee: 1e-8, total: '90,071,992.54740994' },
  { amount: '90071992.99999999', fee: 1e-8, total: '90,071,993.00000000' },
  { amount: '0.1', fee: 0.2, total: '0.30000000' },
  { amount: '1', fee: 0, total: '1.00000000' },
])(
  'native non-MAX total adds fee exactly: $total',
  ({ amount, fee, total }) => {
    const tx = { ...mockLocation.state.tx, amount, fee, isMax: false };
    mockLocation.state.tx = tx;
    render(<SendConfirm />);
    expect(
      screen.getByText('send.total (send.amountAndNetworkFee)').textContent
    ).toContain(`${total} SYS`);
    expect(
      screen.getByText('buttons.send').parentElement?.textContent
    ).toContain(`${amount} SYS`);
    expect(mockLocation.state.tx).toBe(tx);
    expect(tx.amount).toBe(amount);
    expect(tx.fee).toBe(fee);
    expect(mockControllerEmitter).not.toHaveBeenCalled();
  }
);

it.each([false, true])(
  'does not treat an input fee as the measured total for an EVM draft (UTXO token: %s)',
  async (token) => {
    mockState.vault.isBitcoinBased = token;
    mockLocation.state.tx = {
      ...mockLocation.state.tx,
      amount: '0.001',
      fee: 0.00000113,
      token: token ? { symbol: 'SPT', guid: '123', decimals: 8 } : null,
      isMax: false,
    };
    await act(async () => {
      render(<SendConfirm />);
    });
    expect(
      screen.getByText(
        `send.total (${
          token ? 'send.amountAndNetworkFee' : 'send.amountAndFee'
        })`
      ).textContent
    ).toContain(token ? '0.001 SPTsend.plusNetworkFee' : '0.00100000 SYS');
    expect(
      screen.queryByText(
        `send.total (${
          token ? 'send.amountAndFee' : 'send.amountAndNetworkFee'
        })`
      )
    ).toBeNull();
  }
);

it.each([
  {
    isBitcoinBased: true,
    isMax: false,
    token: null,
    symbol: 'SYS',
    amount: '0.001',
  },
  {
    isBitcoinBased: true,
    isMax: true,
    token: { symbol: 'SPT', guid: '123', decimals: 8 },
    symbol: 'SPT',
    amount: '0.001',
  },
  {
    isBitcoinBased: false,
    isMax: true,
    token: null,
    symbol: 'SYS',
    amount: 'send.calculating',
  },
])(
  'native MAX preserves other headlines and waits for an EOA quote: %j',
  async ({ isBitcoinBased, isMax, token, symbol, amount }) => {
    mockState.vault.isBitcoinBased = isBitcoinBased;
    mockLocation.state.tx = {
      ...mockLocation.state.tx,
      amount: 0.001,
      fee: 0.00000113,
      isMax,
      token,
    };
    await act(async () => {
      render(<SendConfirm />);
    });
    const headline = screen.getByText('buttons.send').parentElement!;
    expect(headline.querySelectorAll('p')[1].textContent?.trim()).toBe(
      `${amount} ${symbol}`
    );
  }
);

it.each([undefined, 'invalid-fee', -0.1, 2, 1e-9])(
  'native MAX display does not invent a net amount from invalid quote %p',
  (fee) => {
    mockLocation.state.tx = {
      ...mockLocation.state.tx,
      amount: 1,
      fee,
      isMax: true,
    };
    render(<SendConfirm />);
    const headline = screen.getByText('buttons.send').parentElement!;
    expect(headline.querySelectorAll('p')[1].textContent?.trim()).toBe(
      'send.calculating SYS'
    );
    expect(mockControllerEmitter).not.toHaveBeenCalled();
  }
);
