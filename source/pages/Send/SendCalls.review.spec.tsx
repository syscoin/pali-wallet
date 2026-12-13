/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { getErc20Abi, getErc21Abi, getErc55Abi } from '@sidhujag/sysweb3-utils';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { onMessage } from 'scripts/Background/controllers/message-handler';
import { Interface } from 'utils/ethersV6Compat';

import { reviewedDappFeeFixture } from './fixtures/reviewedDappFee';
import { SendCalls } from './SendCalls';

let mockState: any;
let mockQuery: any;
let mockController: any;
const mockEmitter = jest.fn(
  async ([, method]: string[], args: any[] = []): Promise<any> => {
    if (method === 'getRecommendedNonceForBatch') return 0;
    if (method === 'reviewDappEvmFee') return reviewedDappFeeFixture(args[0]);
    if (method === 'discardNativeEvmFeeReview') return;
    if (
      method === 'recordSendCallsBundle' &&
      args[2].failed &&
      !args[2].submissionStarted
    )
      return;
    throw new Error('Review must not sign, submit or start a transaction');
  }
);
const mockCleanup = jest.fn(async () => undefined);
const mockDispatch = jest.fn();
const mockPopup = jest.fn();

jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState, dispatch: jest.fn() },
}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('hooks/index', () => ({
  useQueryData: () => mockQuery,
  useUtils: () => ({ alert: { error: jest.fn(), success: jest.fn() } }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockEmitter }),
}));
jest.mock('state/vault/selectors', () => ({
  selectEnsNameToAddress: () => ({}),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('components/index', () => ({
  Button: ({ children, onClick, disabled, type }: any) => (
    <button type={type} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
  Icon: () => null,
  Tooltip: jest.requireActual('components/Tooltip').Tooltip,
}));
jest.mock('components/Loading', () => ({
  LoadingComponent: () => null,
  PqSigningOverlay: () => null,
}));
jest.mock('utils/browser', () => ({
  dispatchBackgroundEvent: (...args: any[]) => mockDispatch(...args),
}));
jest.mock('utils/navigationState', () => ({
  clearTransactionNavigationState: () => mockCleanup(),
}));
jest.mock('utils/smartAccount', () => ({
  getSmartAccountLocalOwnerContexts: () => {
    throw new Error('Review must not sign');
  },
  prepareSmartAccountFeeQuote: () => {
    throw new Error('EOA review must not prepare a smart-account quote');
  },
  signAndSubmitSmartAccountExecutions: () => {
    throw new Error('Review must not sign');
  },
}));
jest.mock('scripts/Background', () => ({
  getController: () => mockController,
}));
jest.mock('scripts/Provider/EthProvider', () => ({ EthProvider: jest.fn() }));
jest.mock('scripts/Provider/SysProvider', () => ({ SysProvider: jest.fn() }));
jest.mock(
  'scripts/Background/controllers/message-handler/popup-promise',
  () => ({
    popupPromise: (options: any) => mockPopup(options),
  })
);
jest.mock(
  'scripts/Background/controllers/message-handler/sendCallsBundles',
  () => ({
    reserveSendCallsBundle: jest.fn(async () => true),
    generateWalletBundleId: () => '0x1234',
    releaseSendCallsBundleReservation: jest.fn(async () => undefined),
  })
);
jest.mock('utils/security/blacklistService', () => ({
  blacklistService: {
    checkUrl: jest.fn(async () => ({ isBlacklisted: false })),
    checkAddress: jest.fn(async () => ({ isBlacklisted: false })),
  },
}));

const ACCOUNT = `0x${'11'.repeat(20)}`;
const CONTRACT = `0x${'22'.repeat(20)}`;
const RECIPIENT = `0x${'33'.repeat(20)}`;
const HOST = 'https://batch-review.synthetic.invalid';
const unknownData = new Interface([
  'function ordinaryBatchMessage(bytes32 value)',
]).encodeFunctionData('ordinaryBatchMessage', [`0x${'a5'.repeat(32)}`]);
const knownData = new Interface([
  'function transfer(address to,uint256 amount)',
]).encodeFunctionData('transfer', [RECIPIENT, '17']);
type Call = { data?: string; to: string; value: string };
const call = (data = unknownData): Call => ({
  to: CONTRACT,
  value: '0x1',
  data,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(window, 'close').mockImplementation();
  mockQuery = {};
  mockState = {
    vault: {
      activeAccount: { id: 0, type: 'HDAccount' },
      activeNetwork: {
        kind: 'ethereum',
        chainId: 1,
        currency: 'ETH',
        url: 'https://ethereum-rpc.publicnode.com',
        slip44: 60,
      },
      accounts: { HDAccount: { 0: { id: 0, address: ACCOUNT } } },
      accountAssets: {
        HDAccount: { 0: { ethereum: [], syscoin: [] } },
      },
      isBitcoinBased: false,
    },
    vaultGlobal: { networkStatus: 'idle', activeSlip44: 60 },
    spamFilter: { config: { enabled: false }, dapps: {} },
  };
  mockController = {
    wallet: {
      isUnlocked: () => true,
      getWalletSessionGeneration: () => 1,
      getErc20Abi,
      getErc721Abi: getErc21Abi,
      getErc1155Abi: getErc55Abi,
      ethereumTransaction: {
        web3Provider: { call: async () => `0x${'0'.repeat(64)}` },
      },
    },
    dapp: {
      isConnected: () => true,
      getAccount: () => mockState.vault.accounts.HDAccount[0],
      get: (host: string) => ({ accountId: 0, accountType: 'HDAccount', host }),
    },
  };
  Object.assign(chrome, {
    tabs: {
      // The mocked popup owns no live browser tabs.
      query: jest.fn((_query: unknown, callback: (tabs: any[]) => void) =>
        callback([])
      ),
      onRemoved: { addListener: jest.fn(), removeListener: jest.fn() },
      onUpdated: { addListener: jest.fn(), removeListener: jest.fn() },
    },
  });
});
afterEach(() => {
  cleanup();
  for (const [[, method], args] of mockEmitter.mock.calls) {
    expect([
      'getRecommendedNonceForBatch',
      'getERC20TokenInfo',
      'checkContractType',
      'reviewDappEvmFee',
      'discardNativeEvmFeeReview',
      'recordSendCallsBundle',
    ]).toContain(method);
    if (method === 'recordSendCallsBundle') {
      expect(args[2].failed).toBe(true);
      expect(args[2].submissionStarted).not.toBe(true);
    }
  }
  jest.restoreAllMocks();
});

// Check runtime admission separately from rendering an existing review.
const request = (calls: Call[], host = HOST, atomicRequired = false) =>
  onMessage(
    {
      type: 'METHOD_REQUEST',
      data: {
        method: 'wallet_sendCalls',
        params: [
          {
            version: '2.0.0',
            chainId: '0x1',
            from: ACCOUNT,
            atomicRequired,
            calls,
          },
        ],
      },
    },
    { url: `${host}/ordinary-page`, origin: host, tab: { id: 50 } } as any
  );
const openReview = async (calls = [call()], host = HOST) => {
  const { activeNetwork, accounts } = mockState.vault;
  mockQuery = {
    calls,
    host,
    from: ACCOUNT,
    version: '2.0.0',
    eventName: 'wallet_sendCalls',
    bundleId: '0x1234',
    reservationId: '0x1234',
    atomicRequired: false,
    approvedContext: {
      account: { ...accounts.HDAccount[0], type: 'HDAccount' },
      chainId: activeNetwork.chainId,
      rpcUrl: activeNetwork.url,
      sessionGeneration: 1,
      slip44: activeNetwork.slip44,
    },
  };
  const view = render(<SendCalls />);
  expect(
    await screen.findByRole('button', {
      name: `buttons.confirm 1/${calls.length}`,
    })
  ).toBeEnabled();
  expect(screen.getByText(`send.from: ${ACCOUNT}`)).toBeVisible();
  return view;
};
const disclosure = (container: HTMLElement, index = 0) => {
  const details = container.querySelectorAll('details')[index];
  expect(details).toBeDefined();
  const summary = details.querySelector('summary')!;
  const bytes = details.querySelector('pre')!;
  return { details, summary, bytes };
};

const MAX_UINT256 =
  '115792089237316195423570985008687907853269984665640564039457584007913129639935';
const selectorVectors: Array<{
  args: unknown[];
  fields: Record<string, string>;
  method: string;
  selector: string;
  signature: string;
}> = [
  {
    selector: '0x095ea7b3',
    signature: 'approve(address,uint256)',
    method: 'approve',
    args: [RECIPIENT, MAX_UINT256],
    fields: { spender: RECIPIENT, amount: MAX_UINT256 },
  },
  {
    selector: '0xa9059cbb',
    signature: 'transfer(address,uint256)',
    method: 'transfer',
    args: [RECIPIENT, '17'],
    fields: { to: RECIPIENT, amount: '17' },
  },
  {
    selector: '0x23b872dd',
    signature: 'transferFrom(address,address,uint256)',
    method: 'transferFrom',
    args: [ACCOUNT, RECIPIENT, '0'],
    fields: { from: ACCOUNT, to: RECIPIENT, amountOrTokenId: '0' },
  },
  {
    selector: '0x39509351',
    signature: 'increaseAllowance(address,uint256)',
    method: 'increaseAllowance',
    args: [RECIPIENT, MAX_UINT256],
    fields: { spender: RECIPIENT, addedValue: MAX_UINT256 },
  },
  {
    selector: '0xa457c2d7',
    signature: 'decreaseAllowance(address,uint256)',
    method: 'decreaseAllowance',
    args: [RECIPIENT, '3'],
    fields: { spender: RECIPIENT, subtractedValue: '3' },
  },
  ...[false, true].map((approved) => ({
    selector: '0xa22cb465',
    signature: 'setApprovalForAll(address,bool)',
    method: 'setApprovalForAll',
    args: [RECIPIENT, approved],
    fields: { operator: RECIPIENT, approved: String(approved) },
  })),
  {
    selector: '0x42842e0e',
    signature: 'safeTransferFrom(address,address,uint256)',
    method: 'safeTransferFrom',
    args: [ACCOUNT, RECIPIENT, MAX_UINT256],
    fields: { from: ACCOUNT, to: RECIPIENT, tokenId: MAX_UINT256 },
  },
  {
    selector: '0xb88d4fde',
    signature: 'safeTransferFrom(address,address,uint256,bytes)',
    method: 'safeTransferFrom',
    args: [ACCOUNT, RECIPIENT, '9', '0x123456'],
    fields: { from: ACCOUNT, to: RECIPIENT, tokenId: '9' },
  },
  {
    selector: '0xf242432a',
    signature: 'safeTransferFrom(address,address,uint256,uint256,bytes)',
    method: 'safeTransferFrom',
    args: [ACCOUNT, RECIPIENT, MAX_UINT256, '2', '0xaabb'],
    fields: { from: ACCOUNT, to: RECIPIENT, id: MAX_UINT256, amount: '2' },
  },
  {
    selector: '0x2eb2c2d6',
    signature:
      'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)',
    method: 'safeBatchTransferFrom',
    args: [ACCOUNT, RECIPIENT, [], [], '0x'],
    // The shared decoder does not describe an empty ERC1155 batch as a transfer.
    fields: {},
  },
  {
    selector: '0x2eb2c2d6',
    signature:
      'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)',
    method: 'safeBatchTransferFrom',
    args: [ACCOUNT, RECIPIENT, ['0', MAX_UINT256], ['3', '0'], '0xabcd'],
    fields: {
      from: ACCOUNT,
      to: RECIPIENT,
      ids: `[0, ${MAX_UINT256}]`,
      amounts: '[3, 0]',
    },
  },
];

it.each(selectorVectors)(
  'preserves $signature decoded field order and exact values',
  async ({ selector, signature, method, args, fields }) => {
    const data = new Interface([`function ${signature}`]).encodeFunctionData(
      signature,
      args
    );
    expect(data.slice(0, 10)).toBe(selector);
    const { container } = await openReview([call(data)]);
    expect(screen.getByText(method, { exact: true })).toBeVisible();
    expect(
      Array.from(container.querySelectorAll('p.font-mono')).map(
        (element) => element.textContent
      )
    ).toEqual(
      Object.entries(fields).map(([name, value]) => `${name}: ${value}`)
    );
    const { summary, bytes } = disclosure(container);
    fireEvent.click(summary);
    expect(bytes).toBeVisible();
    // Trailing bytes remain inspectable even when not separately decoded.
    expect(bytes.textContent).toBe(data);
  }
);

it.each(
  selectorVectors.filter(
    ({ selector }, index, entries) =>
      entries.findIndex((entry) => entry.selector === selector) === index
  )
)(
  'retains method-only and full raw fallback for malformed $selector calldata',
  async ({ selector, method }) => {
    const data = `${selector}deadbeef`;
    const { container } = await openReview([call(data)]);
    expect(screen.getByText(method, { exact: true })).toBeVisible();
    expect(container.querySelectorAll('p.font-mono')).toHaveLength(0);
    const { summary, bytes } = disclosure(container);
    fireEvent.click(summary);
    expect(bytes.textContent).toBe(data);
    expect(bytes).toBeVisible();
  }
);

it.each([HOST, `https://${'a'.repeat(60)}.synthetic.invalid`])(
  'shows the trusted requesting origin %s from the real runtime pipeline',
  async (host) => {
    await openReview([call()], host);
    const origin = screen.getByText(host, { exact: true });
    expect(origin).toBeVisible();
    expect(origin).toHaveClass('break-all');
  }
);

it('lets a mouse user expand and collapse the exact unknown-method calldata', async () => {
  const { container } = await openReview();
  const { details, summary, bytes } = disclosure(container);
  expect(summary).toHaveTextContent('send.hex');
  expect(details).not.toHaveAttribute('open');
  expect(bytes.textContent).toBe(unknownData);
  expect(bytes).not.toBeVisible();
  await userEvent.setup().click(summary);
  expect(details).toHaveAttribute('open');
  expect(bytes).toBeVisible();
  await userEvent.setup().click(summary);
  expect(details).not.toHaveAttribute('open');
});

it('places the full unknown-calldata disclosure in native keyboard focus order', async () => {
  const { container } = await openReview();
  const { summary, details, bytes } = disclosure(container);
  expect(summary.tagName).toBe('SUMMARY');
  expect(summary.style.scrollMarginBottom).toBe(
    'var(--pali-toast-footer-clearance)'
  );
  const user = userEvent.setup();
  await user.tab();
  expect(summary).toHaveFocus();
  // user-event does not emulate Enter/Space default activation for SUMMARY.
  // Its native click toggle is covered here; real key activation is browser QA.
  fireEvent.click(summary);
  expect(details).toHaveAttribute('open');
  expect(bytes).toBeVisible();
  expect(bytes.textContent).toBe(unknownData);
});

it('retains decoded known-call parameters, exact bytes and the one-wei total', async () => {
  const { container } = await openReview([call(knownData)]);
  expect(screen.getByText('transfer', { exact: true })).toBeVisible();
  expect(screen.getByText('amount: 17', { exact: true })).toBeVisible();
  expect(screen.getByText(`to: ${RECIPIENT}`, { exact: true })).toBeVisible();
  const { summary, bytes } = disclosure(container);
  fireEvent.click(summary);
  expect(bytes).toBeVisible();
  expect(bytes.textContent).toBe(knownData);
  const values = screen.getAllByText('0.000000000000000001 ETH', {
    exact: true,
  });
  expect(values).toHaveLength(2);
  values.forEach((value) => expect(value).toBeVisible());
});

it('summarizes mixed token, NFT and native calls without changing the original call consent', async () => {
  const previous = mockEmitter.getMockImplementation()!;
  mockEmitter.mockImplementation(async (path: string[], args: any[] = []) => {
    if (path[1] === 'checkContractType') return { type: 'ERC-20' };
    if (path[1] === 'getERC20TokenInfo')
      return { name: 'Synthetic Token', symbol: 'TOK', decimals: 6 };
    return previous(path, args);
  });
  try {
    const erc20 = new Interface([
      'function transfer(address,uint256)',
    ]).encodeFunctionData('transfer', [RECIPIENT, '2500000']);
    const erc1155 = new Interface([
      'function safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)',
    ]).encodeFunctionData('safeBatchTransferFrom', [
      ACCOUNT,
      RECIPIENT,
      [0, 9],
      [2, 3],
      '0x',
    ]);
    await openReview([
      call(erc20),
      call(erc1155),
      { to: RECIPIENT, value: '0x2', data: '0x' },
    ]);
    expect(await screen.findByText('TOK')).toBeVisible();
    const summaries = screen.getAllByRole('region', {
      name: 'assetTransfer.summary',
    });
    expect(summaries).toHaveLength(2);
    expect(within(summaries[0]).getByText('2.5')).toBeVisible();
    expect(within(summaries[0]).getByText(RECIPIENT)).toBeVisible();
    expect(
      within(summaries[1]).getByText('#0').parentElement
    ).toHaveTextContent('2 assetTransfer.units');
    expect(
      within(summaries[1]).getByText('#9').parentElement
    ).toHaveTextContent('3 assetTransfer.units');
    expect(
      screen.getByRole('button', { name: 'buttons.confirm 1/3' })
    ).toBeEnabled();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(
      screen
        .getAllByRole('checkbox')
        .every(
          (box) =>
            (box as HTMLInputElement).checked &&
            (box as HTMLInputElement).disabled
        )
    ).toBe(true);
    expect(
      mockEmitter.mock.calls.filter(([path]) => path[1] === 'getERC20TokenInfo')
    ).toHaveLength(1);
  } finally {
    mockEmitter.mockImplementation(previous);
  }
});

it('retains raw bytes when a recognized selector cannot decode its arguments', async () => {
  const data = '0xa9059cbbdeadbeef';
  const { container } = await openReview([call(data)]);
  expect(screen.getByText('transfer', { exact: true })).toBeVisible();
  const { summary, bytes } = disclosure(container);
  fireEvent.click(summary);
  expect(bytes.textContent).toBe(data);
  expect(bytes).toBeVisible();
});

it('keeps native transfers without calldata free of empty disclosures', async () => {
  const { container } = await openReview([call('0x')]);
  expect(container.querySelector('details')).toBeNull();
  expect(screen.getByText(HOST, { exact: true })).toBeVisible();
  expect(screen.getAllByText('0.000000000000000001 ETH')).toHaveLength(2);
});

it('keeps each original call and its exact data independently reviewable', async () => {
  const { container } = await openReview([
    call(),
    { ...call(knownData), value: '0x2' },
  ]);
  const first = disclosure(container, 0);
  const second = disclosure(container, 1);
  fireEvent.click(first.summary);
  expect(first.bytes.textContent).toBe(unknownData);
  expect(first.bytes).toBeVisible();
  expect(second.details).not.toHaveAttribute('open');
  fireEvent.click(second.summary);
  expect(second.bytes.textContent).toBe(knownData);
  expect(second.bytes).toBeVisible();
  const selection = screen.getAllByRole('checkbox') as HTMLInputElement[];
  expect(selection).toHaveLength(2);
  selection.forEach((checkbox) => {
    expect(checkbox).toBeChecked();
    expect(checkbox).toBeDisabled();
  });
  expect(screen.getByText('0.000000000000000003 ETH')).toBeVisible();
});

it('retains ordinary Reject without starting a transaction or accepting the request', async () => {
  await openReview();
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'buttons.reject' }));
  expect(mockCleanup).toHaveBeenCalledTimes(1);
  expect(window.close).toHaveBeenCalledTimes(1);
  expect(mockDispatch).not.toHaveBeenCalled();
});

it.each([false, true])(
  'refuses legacy wallet_sendCalls before approval (atomicRequired=%s)',
  async (atomic) => {
    expect(await request([call()], HOST, atomic)).toMatchObject({
      error: { code: 4200 },
    });
    expect(mockPopup).not.toHaveBeenCalled();
    expect(mockEmitter).not.toHaveBeenCalled();
  }
);
