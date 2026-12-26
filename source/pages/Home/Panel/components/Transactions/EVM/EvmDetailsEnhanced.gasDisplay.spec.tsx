/**
 * @jest-environment jsdom
 */
// These history/rendering tests never admit a UTXO descriptor or submit a
// retained transaction. Fail if either boundary is crossed; loading native
// signer cryptography inside JSDOM is outside this EVM view's contract.
jest.mock('@sidhujag/sysweb3-keyring/cjs/utils/watch-descriptor.js', () => ({
  descriptorChecksum: jest.fn(() => {
    throw new Error('Unexpected UTXO descriptor admission');
  }),
}));
jest.mock('@sidhujag/sysweb3-keyring/cjs/software.js', () => ({
  captureEvmSubmission: jest.fn(() => {
    throw new Error('Unexpected retained submission');
  }),
  submitSignedEvmTransaction: jest.fn(() => {
    throw new Error('Unexpected retained submission');
  }),
  evmSubmissionFailure: jest.fn(() => {
    throw new Error('Unexpected retained submission');
  }),
}));

afterEach(() => {
  expect(
    jest.requireMock('@sidhujag/sysweb3-keyring/cjs/utils/watch-descriptor.js')
      .descriptorChecksum
  ).not.toHaveBeenCalled();
  for (const method of Object.values(
    jest.requireMock('@sidhujag/sysweb3-keyring/cjs/software.js')
  ))
    expect(method).not.toHaveBeenCalled();
});

import { retryableFetch } from '@sidhujag/sysweb3-network';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { JsonRpcProvider } from 'ethers/providers';
import React from 'react';

// Replay has separate actual consent tests; isolate unrelated detail decoding here.

import MainController from 'scripts/Background/controllers/MainController';
import EvmTransactionsController from 'scripts/Background/controllers/transactions/evm';

import { EvmTransactionDetailsEnhanced } from './EvmDetailsEnhanced';

const ACCOUNT = `0x${'11'.repeat(20)}`;
const TARGET = `0x${'22'.repeat(20)}`;
const PRICE_LABELS = [
  'Gas Price',
  'Max Fee Per Gas',
  'Max Priority Fee Per Gas',
];
let mockState: any;
let mockHistory: any[];
let mockWallet: any;
const mockReads = jest.fn();

jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
  wrapTransactionResponse: jest.requireActual(
    '@sidhujag/sysweb3-keyring/cjs/providers'
  ).wrapTransactionResponse,
}));
jest.mock('@sidhujag/sysweb3-network', () => ({
  ...jest.requireActual('@sidhujag/sysweb3-network'),
  retryableFetch: jest.fn(),
}));
jest.mock('utils/syscoinPsbtValues', () => ({}));
jest.mock(
  'scripts/Background/controllers/providers/patchFetchWithPaliHeaders',
  () => ({
    patchFetchWithPaliHeaders: jest.fn(),
  })
);
jest.mock('scripts/Background', () => ({
  getController: jest.fn(),
  notificationManager: { cleanup: jest.fn() },
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState, dispatch: jest.fn() },
}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockReads }),
}));
jest.mock('hooks/index', () => ({
  useUtils: () => ({
    useCopyClipboard: () => [false, jest.fn()],
    alert: {},
  }),
  useTransactionsListConfig: () => ({
    getTxType: () => 'Sent',
    getTxStatusIcons: () => null,
    getTxStatus: () => 'Confirmed',
  }),
}));
jest.mock('utils/navigationState', () => ({
  getWalletNavigationScope: () => ({
    account: ACCOUNT,
    network: 'synthetic-gas-display',
  }),
}));
jest.mock('state/vault/selectors', () => ({
  selectActiveAccount: () => ({ id: 0, address: ACCOUNT }),
  selectActiveAccountTransactions: () => ({
    ethereum: { [mockState.vault.activeNetwork.chainId]: mockHistory },
  }),
  selectValidEnsCache: () => ({}),
}));
jest.mock('utils/index', () => ({
  camelCaseToText: (value: string) =>
    value
      .replace(/([A-Z])/g, ' $1')
      .replace(/^./, (letter) => letter.toUpperCase()),
}));
jest.mock('utils/addressPoisoning', () => ({
  getTrustedEvmRecipients: () => new Set(),
  getEvmHistoryAddressCopyRisk: () => null,
}));
jest.mock('components/TransactionDetails', () => ({
  TransactionHeader: ({ displayInfo, txStatus }: any) => (
    <>
      <div data-testid="header">
        {displayInfo?.formattedValue} {displayInfo?.displaySymbol}
      </div>
      <div data-testid="settlement">{txStatus}</div>
    </>
  ),
  TransactionDetailsList: ({ details }: any) => (
    <div>
      {details.map((item: any) => (
        <span key={item.label} data-testid={item.label}>
          {String(item.value)}
        </span>
      ))}
    </div>
  ),
  TransactionEventLogs: () => null,
  DecodedTransactionParams: () => null,
}));

let sequence = 0;
const nextHash = () => `0x${(++sequence).toString(16).padStart(64, '0')}`;
beforeEach(() => {
  jest.clearAllMocks();
  mockState = {
    vault: {
      activeNetwork: {
        kind: 'ethereum',
        chainId: 5700,
        currency: 'eth',
        url: 'https://synthetic.invalid',
      },
      activeAccount: { id: 0, type: 'HDAccount' },
      accounts: { HDAccount: { 0: { id: 0, address: ACCOUNT } } },
      accountAssets: { HDAccount: { 0: { ethereum: [] } } },
    },
  };
  mockWallet = Object.create(MainController.prototype);
});
afterEach(cleanup);

const renderDetails = async (row: any) => {
  mockHistory = [row];
  render(<EvmTransactionDetailsEnhanced hash={row.hash} tx={row} />);
  await waitFor(() =>
    expect(screen.getByTestId('header').textContent).toBe('1 ETH')
  );
};

const renderProviderTransaction = async (
  gasPrice: bigint,
  maxFee: bigint = gasPrice,
  priority: bigint = gasPrice
) => {
  const hash = nextHash();
  const provider = {
    signal: new AbortController().signal,
    _getConnection: () => ({ url: 'https://synthetic.invalid' }),
    readMany: jest.fn(
      async (requests: { method: string; params: unknown[] }[]) =>
        requests.map(({ method, params }) => {
          if (method !== 'eth_chainId' || params.length)
            throw Error('Unexpected identity RPC');
          return { status: 'fulfilled', value: '0x1644' };
        })
    ),
    _wrapTransactionResponse: Reflect.get(
      JsonRpcProvider.prototype,
      '_wrapTransactionResponse'
    ),
    send: jest.fn(async (method, [requested]) => {
      if (method !== 'eth_getTransactionByHash' || requested !== hash)
        throw Error('Unexpected transaction RPC');
      return {
        hash,
        from: ACCOUNT,
        to: TARGET,
        value: '0xde0b6b3a7640000',
        chainId: '0x1644',
        input: '0x',
        gasPrice: '0x' + gasPrice.toString(16),
        gas: '0x5208',
        maxFeePerGas: '0x' + maxFee.toString(16),
        maxPriorityFeePerGas: '0x' + priority.toString(16),
        nonce: '0x1',
        type: '0x2',
        blockHash: `0x${'33'.repeat(32)}`,
        blockNumber: '0x2a',
        transactionIndex: '0x0',
        accessList: [],
        r: '0x1',
        s: '0x2',
        v: '0x0',
      };
    }),
    getTransactionReceipt: jest.fn(async () => ({
      transactionHash: hash,
      from: ACCOUNT,
      to: TARGET,
      blockNumber: 42,
      blockHash: `0x${'33'.repeat(32)}`,
      gasUsed: BigInt(21000),
      status: 1,
      effectiveGasPrice: gasPrice,
      logs: [],
    })),
    getBlockNumber: jest.fn(async () => 44),
    getBlock: jest.fn(async () => ({
      number: 42,
      hash: `0x${'33'.repeat(32)}`,
      timestamp: 1700000000,
    })),
  };
  Object.defineProperty(mockWallet, 'ethereumTransaction', {
    value: { web3Provider: provider },
    configurable: true,
  });
  const row = await mockWallet.getEvmTransactionFromProvider(hash);
  expect(row.gasPrice).toBe(gasPrice.toString());
  expect(row.maxFeePerGas).toBe(maxFee.toString());
  expect(row.maxPriorityFeePerGas).toBe(priority.toString());
  expect(row.value).toBe('1000000000000000000');
  mockReads.mockImplementation(
    async ([, method]: string[], [requestedHash]: string[]) => {
      if (method === 'getEvmTransactionFromProvider')
        return mockWallet.getEvmTransactionFromProvider(requestedHash);
      throw new Error(`Unexpected controller call: ${method}`);
    }
  );
  await renderDetails(row);
  expect(screen.getByTestId('Gas Limit').textContent).toBe('21,000');
  expect(screen.getByTestId('Gas Used').textContent).toBe('21,000');
};

it('shows mined placement with an unknown execution outcome for a historical RPC detail', async () => {
  const hash = nextHash();
  mockState.vault.activeNetwork.chainId = 1;
  const row = {
    hash,
    chainId: 1,
    from: ACCOUNT,
    to: TARGET,
    value: '1000000000000000000',
    input: '0x',
  };
  mockReads.mockImplementation(async ([, method]: string[]) => {
    if (method === 'getEvmTransactionFromProvider')
      return {
        ...row,
        blockNumber: 42,
        blockHash: `0x${'33'.repeat(32)}`,
        confirmations: 1,
        status: 'unknown',
        success: null,
        txreceipt_status: null,
        gasUsed: '21000',
      };
    throw new Error('Unexpected detail read');
  });
  await renderDetails(row);
  expect(await screen.findByText('notifications.activityUnknown')).toBeTruthy();
  expect(screen.queryByTestId('Success')).toBeNull();
  expect(screen.getByTestId('Gas Used').textContent).toBe('21,000');
});

it.each([
  [5757, 'zkSYS', ACCOUNT],
  [5757, null, ACCOUNT],
  [57, 'SYS', TARGET],
  [5700, 'TSYS', TARGET],
  [57, null, TARGET],
] as const)(
  'shows only the provider-reported Frame fee and payer on %s (%s)',
  async (chainId, asset, payer) => {
    mockState.vault.activeNetwork.chainId = chainId;
    const row = {
      hash: nextHash(),
      chainId,
      from: ACCOUNT,
      to: null,
      type: 6,
      value: '0',
      input: '0x',
    };
    mockReads.mockImplementation(async ([, method]: string[]) => {
      if (method !== 'getEvmTransactionFromProvider')
        throw new Error('Unexpected detail read');
      return {
        ...row,
        blockNumber: 42,
        blockHash: `0x${'33'.repeat(32)}`,
        status: 'success',
        gasUsed: '4',
        effectiveGasPrice: '2',
        ...(asset && {
          reportedFrameFee: { units: '9', asset, payer },
        }),
      };
    });
    const summary = {
      ...row,
      reportedFrameFee: { units: '8', asset: 'SYS', payer: TARGET },
    };
    mockHistory = [summary];
    const view = render(
      <EvmTransactionDetailsEnhanced hash={row.hash} tx={summary as any} />
    );
    await screen.findByTestId('Gas Used');
    expect(screen.queryByTestId('Fees')?.textContent).toBe(
      asset ? '0.000000000000000009 ' + asset : undefined
    );
    expect(screen.queryByTestId('transactions.feePayer')?.textContent).toBe(
      asset ? payer : undefined
    );
    const replaced = {
      ...summary,
      blockNumber: 42,
      blockHash: `0x${'44'.repeat(32)}`,
    };
    mockHistory = [replaced];
    view.rerender(
      <EvmTransactionDetailsEnhanced hash={row.hash} tx={replaced as any} />
    );
    expect(screen.queryByTestId('Fees')).toBeNull();
    expect(screen.queryByTestId('transactions.feePayer')).toBeNull();
  }
);

it('retains ordinary fees and value through the actual provider normalizer', async () => {
  await renderProviderTransaction(
    BigInt('20000000000'),
    BigInt('30000000000'),
    BigInt('1000000000')
  );
  expect(screen.getByTestId('Gas Price').textContent).toBe('20.00 Gwei');
  expect(screen.getByTestId('Max Fee Per Gas').textContent).toBe('30.00 Gwei');
  expect(screen.getByTestId('Max Priority Fee Per Gas').textContent).toBe(
    '1.00 Gwei'
  );
});

it.each([
  ['1', '0.000000001 Gwei'],
  ['10000', '0.00001 Gwei'],
  ['4999999', '0.004999999 Gwei'],
  ['5000000', '0.01 Gwei'],
  ['0', '0.00 Gwei'],
])(
  'formats %s wei without turning a positive price into zero',
  async (wei, expected) => {
    await renderProviderTransaction(BigInt(wei));
    for (const label of PRICE_LABELS)
      expect(screen.getByTestId(label).textContent).toBe(expected);
  }
);

const renderExplorerTransaction = async (fields: any) => {
  const hash = nextHash();
  const apiUrl = 'https://explorer.synthetic.invalid/api';
  mockState.vault.activeNetwork.apiUrl = apiUrl;
  const result = {
    hash,
    chainId: 5700,
    from: ACCOUNT,
    to: TARGET,
    value: '1000000000000000000',
    input: '0x',
    ...fields,
  };
  jest.mocked(retryableFetch).mockResolvedValue({
    json: async () => ({ status: '1', result }),
  } as Response);
  const api = EvmTransactionsController();
  const row = await api.fetchTransactionDetailsFromAPI(hash, apiUrl);
  expect(row).toEqual(result);
  mockReads.mockImplementation(async ([, method], args) => {
    if (method === 'getEvmTransactionFromAPI')
      return api.fetchTransactionDetailsFromAPI(args[0], args[1]);
    throw new Error(`Unexpected controller call: ${method}`);
  });
  await renderDetails(row);
};

it('keeps malformed explorer price fields unavailable', async () => {
  await renderExplorerTransaction({
    gasPrice: 'not-a-price',
    maxFeePerGas: 'not-a-price',
    maxPriorityFeePerGas: 'not-a-price',
  });
  for (const label of PRICE_LABELS)
    expect(screen.getByTestId(label).textContent).toBe('N/A');
});

it('does not invent absent or null explorer price fields', async () => {
  await renderExplorerTransaction({ maxFeePerGas: null });
  for (const label of PRICE_LABELS)
    expect(screen.queryByTestId(label)).toBeNull();
});

jest.mock('scripts/Background/controllers/controllerEmitter', () => ({
  controllerEmitter: jest.fn().mockResolvedValue(null),
}));
