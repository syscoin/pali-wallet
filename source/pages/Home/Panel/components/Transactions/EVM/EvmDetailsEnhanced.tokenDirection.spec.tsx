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
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import React from 'react';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';

// Replay has separate actual consent tests; isolate unrelated detail decoding here.

import { DetailsView } from 'pages/Home/Panel/components/Details';
import { EvmTransactionDetailsEnhanced } from 'pages/Home/Panel/components/Transactions/EVM/EvmDetailsEnhanced';
import { EvmTransactionsList } from 'pages/Home/Panel/components/Transactions/EVM/EvmList';
import MainController from 'scripts/Background/controllers/MainController';
import EvmTransactionsController from 'scripts/Background/controllers/transactions/evm';
import { validateAndManageUserTransactions } from 'scripts/Background/controllers/transactions/utils';
import { defaultAbiCoder, id, Interface } from 'utils/ethersV6Compat';
import { navigateBack } from 'utils/navigationState';

const OWNER = `0x${'11'.repeat(20)}`;
const SPENDER = `0x${'22'.repeat(20)}`;
const OTHER = `0x${'33'.repeat(20)}`;
const TOKEN = `0x${'44'.repeat(20)}`;
const API = 'https://explorer.synthetic.invalid/api';
const RPC = 'https://rpc.synthetic.invalid';
const BLOCK_HASH = `0x${'55'.repeat(32)}`;
let mockState: any;
let mockRows: any[];
let mockWallet: MainController;
let mockInput = '0x';
const mockReads = jest.fn();
const mockAlert = {
  success: jest.fn(),
  warning: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
};
const mockT = (key: string) =>
  ({
    'send.sent': 'Sent',
    'send.received': 'Received',
    'notifications.clickToView': 'View details',
    'send.confirmed': 'Confirmed',
  }[key] || key);
const originalFetch = globalThis.fetch;

jest.mock('@sidhujag/sysweb3-keyring', () => ({
  KeyringManager: jest.fn(),
  CustomJsonRpcProvider: jest.fn(),
  PsbtUtils: {},
}));
// Glyph rendering is outside token-direction and history binding assertions.
jest.mock('@ant-design/icons', () => ({}));
jest.mock('@sidhujag/sysweb3-network', () => ({
  ...jest.requireActual('@sidhujag/sysweb3-network'),
  retryableFetch: jest.fn(),
}));
jest.mock('utils/syscoinPsbtValues', () => ({}));
jest.mock(
  'scripts/Background/controllers/providers/patchFetchWithPaliHeaders',
  () => ({ patchFetchWithPaliHeaders: jest.fn() })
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
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: mockT }) }));
jest.mock('hooks/useUtils', () => ({
  useUtils: () => ({
    navigate: jest.requireActual('hooks/useSafeNavigate').useSafeNavigate(),
    alert: mockAlert,
  }),
}));
jest.mock('hooks/usePrice', () => ({
  usePrice: () => ({ getFiatAmount: () => 'test fiat' }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockReads }),
}));
jest.mock('scripts/Background/controllers/controllerEmitter', () => ({
  controllerEmitter: (...args: any[]) => mockReads(...args),
}));
jest.mock('hooks/index', () => ({
  useUtils: () => jest.requireMock('hooks/useUtils').useUtils(),
  useTransactionsListConfig: (...args: any[]) =>
    jest
      .requireActual(
        'pages/Home/Panel/components/Transactions/utils/useTransactionsInfos'
      )
      .useTransactionsListConfig(...args),
}));
jest.mock('utils/index', () => ({
  ...jest.requireActual('utils/format'),
  getKnownTokenLogo: () => undefined,
}));
jest.mock('components/Modal', () => ({ ConfirmationModal: () => null }));
jest.mock('components/TransactionOptions', () => ({
  TransactionOptions: () => null,
}));
jest.mock('components/TokenIcon', () => ({ TokenIcon: () => null }));
jest.mock('components/Tooltip', () => ({
  Tooltip: ({ children }: any) => <>{children}</>,
}));
jest.mock('components/TransactionDetails', () => ({
  TransactionHeader: (props: any) => {
    const Header = jest.requireActual(
      'components/TransactionDetails/TransactionHeader'
    ).TransactionHeader;
    return (
      <section data-testid="details-header">
        <Header {...props} />
      </section>
    );
  },
  TransactionDetailsList: ({ details }: any) => (
    <section data-testid="details-fields">
      {details.map((item: any) => (
        <span key={item.label} data-testid={item.label}>
          {String(item.value)}
        </span>
      ))}
    </section>
  ),
  TransactionEventLogs: (props: any) => {
    const Events = jest.requireActual(
      'components/TransactionDetails/TransactionEventLogs'
    ).TransactionEventLogs;
    return (
      <section data-testid="receipt-events">
        <Events {...props} />
      </section>
    );
  },
  DecodedTransactionParams: () => null,
}));
jest.mock('pages/Home/Panel/components/AssetDetails', () => ({
  AssetDetails: () => null,
}));
jest.mock('pages/Home/Panel/components/Nfts', () => ({
  NftsDetails: () => null,
}));
jest.mock('pages/Home/Panel/components/Transactions', () => ({
  SyscoinTransactionDetails: () => null,
}));

const Back = () => {
  const navigate = useNavigate();
  const location = useLocation();
  return <button onClick={() => navigateBack(navigate, location)}>Back</button>;
};
const show = () =>
  render(
    <MemoryRouter initialEntries={['/home?tab=activity']}>
      <Routes>
        <Route
          path="/home"
          element={<EvmTransactionsList userTransactions={mockRows} />}
        />
        <Route
          path="/home/details"
          element={
            <>
              <DetailsView />
              <Back />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  jest.clearAllMocks();
  globalThis.fetch = jest.fn(
    async (endpoint: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(String(endpoint));
      if (url.origin + url.pathname !== mockState.vault.activeNetwork.apiUrl)
        throw new Error('Network forbidden');
      return jest.mocked(retryableFetch)(String(endpoint), options);
    }
  ) as typeof fetch;
  mockState = {
    vault: {
      activeAccount: { id: 0, type: 'HDAccount' },
      accounts: {
        HDAccount: {
          0: {
            id: 0,
            type: 'HDAccount',
            address: OWNER,
            evmTxCountByChainId: { 1: 1 },
          },
        },
      },
      accountAssets: {
        HDAccount: {
          0: {
            ethereum: [
              {
                chainId: 1,
                contractAddress: TOKEN,
                tokenSymbol: 'TOK',
                decimals: 6,
                isNft: false,
              },
            ],
            syscoin: [],
          },
        },
      },
      accountTransactions: { HDAccount: { 0: { ethereum: {}, syscoin: {} } } },
      activeNetwork: {
        kind: 'ethereum',
        chainId: 1,
        currency: 'eth',
        url: RPC,
        apiUrl: API,
      },
      isBitcoinBased: false,
    },
    vaultGlobal: { ensCache: {}, activeSlip44: 60 },
  };
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

const cases = [
  {
    name: 'delegated outgoing transferFrom',
    hash: 'a',
    token: true,
    from: OWNER,
    to: OTHER,
    outerFrom: SPENDER,
    transferFrom: true,
    expected: 'Sent',
  },
  {
    name: 'delegated incoming transferFrom',
    hash: 'b',
    token: true,
    from: OTHER,
    to: OWNER,
    outerFrom: SPENDER,
    transferFrom: true,
    expected: 'Received',
  },
  {
    name: 'owner-submitted outgoing transferFrom',
    hash: 'c',
    token: true,
    from: OWNER,
    to: OTHER,
    outerFrom: OWNER,
    transferFrom: true,
    expected: 'Sent',
  },
  {
    name: 'ordinary incoming token transfer',
    hash: 'd',
    token: true,
    from: OTHER,
    to: OWNER,
    outerFrom: OTHER,
    transferFrom: false,
    expected: 'Received',
  },
  {
    name: 'ordinary outgoing native transfer',
    hash: 'e',
    token: false,
    from: OWNER,
    to: OTHER,
    outerFrom: OWNER,
    transferFrom: false,
    expected: 'Sent',
  },
  {
    name: 'ordinary incoming native transfer',
    hash: 'f',
    token: false,
    from: OTHER,
    to: OWNER,
    outerFrom: OTHER,
    transferFrom: false,
    expected: 'Received',
  },
  {
    name: 'native history row with a matching token event',
    hash: '7',
    token: true,
    from: OTHER,
    to: OWNER,
    outerFrom: OWNER,
    transferFrom: true,
    expected: 'Sent',
    basePresent: true,
  },
];

it.each(cases)(
  '$name retains its direction from Activity through details and Back',
  async (scenario) => {
    const basePresent = 'basePresent' in scenario && scenario.basePresent;
    const hash = `0x${scenario.hash.repeat(64)}`;
    mockInput = !scenario.token
      ? '0x'
      : scenario.transferFrom
      ? id('transferFrom(address,address,uint256)').slice(0, 10) +
        defaultAbiCoder
          .encode(
            ['address', 'address', 'uint256'],
            [scenario.from, scenario.to, '1000000']
          )
          .slice(2)
      : id('transfer(address,uint256)').slice(0, 10) +
        defaultAbiCoder
          .encode(['address', 'uint256'], [scenario.to, '1000000'])
          .slice(2);
    const wire = {
      hash,
      from: scenario.from,
      to: scenario.to,
      value: scenario.token ? '1000000' : '1000000000000000000',
      input: '0x',
      timeStamp: '1700000000',
      blockNumber: '42',
      blockHash: BLOCK_HASH,
      confirmations: '3',
      nonce: '7',
      gasPrice: '20000000000',
      isError: '0',
      // eslint-disable-next-line camelcase -- Explorer wire field.
      txreceipt_status: '1',
      contractAddress: TOKEN,
      tokenDecimal: '6',
      tokenSymbol: 'TOK',
    };
    const nativeWire = scenario.token
      ? {
          ...wire,
          from: scenario.outerFrom,
          to: TOKEN,
          value: '0',
          input: mockInput,
        }
      : wire;
    jest.mocked(retryableFetch).mockImplementation(async (endpoint) => {
      const url = new URL(String(endpoint));
      expect(url.origin + url.pathname).toBe(API);
      expect(url.searchParams.get('address')).toBe(OWNER);
      const action = url.searchParams.get('action');
      expect(['txlist', 'tokentx']).toContain(action);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: '1',
          message: 'OK',
          result:
            action === 'txlist'
              ? !scenario.token || basePresent
                ? [nativeWire]
                : []
              : scenario.token
              ? [wire]
              : [],
        }),
      } as Response;
    });
    const result = await EvmTransactionsController().fetchTransactionsFromAPI(
      OWNER,
      1,
      API
    );
    expect(result.error).toBeUndefined();
    expect(result.transactions).toHaveLength(1);
    mockRows = validateAndManageUserTransactions(result.transactions!) as any[];
    expect(mockRows).toHaveLength(1);
    expect(mockRows[0].direction).toBe(
      scenario.expected === 'Sent' ? 'sent' : 'received'
    );
    mockState.vault.accountTransactions.HDAccount[0].ethereum[1] = mockRows;
    if (scenario.token && !basePresent)
      expect(mockRows[0]).toMatchObject({
        from: scenario.from,
        to: TOKEN,
        historySource: 'explorer-tokentx',
        tokenTransfer: { recipient: scenario.to, value: '1000000' },
      });
    if (basePresent) {
      expect(mockRows[0]).toMatchObject({
        from: OWNER,
        historySource: 'explorer-txlist',
      });
      expect(mockRows[0].tokenTransfer).toBeUndefined();
    }
    const tokenInterface = new Interface([
      'event Transfer(address indexed from,address indexed to,uint256 value)',
    ]);
    const logs = scenario.token
      ? [
          {
            ...tokenInterface.encodeEventLog(
              tokenInterface.getEvent('Transfer'),
              [scenario.from, scenario.to, '1000000']
            ),
            address: TOKEN,
            transactionHash: hash,
            blockHash: BLOCK_HASH,
            blockNumber: 42,
            index: 0,
            transactionIndex: 0,
          },
        ]
      : [];
    const provider = {
      signal: new AbortController().signal,
      _getConnection: () => ({ url: RPC }),
      readMany: jest.fn(
        async (requests: { method: string; params: unknown[] }[]) =>
          requests.map(({ method, params }) => {
            if (method !== 'eth_chainId' || params.length)
              throw Error('Unexpected identity RPC');
            return { status: 'fulfilled', value: '0x1' };
          })
      ),
      getTransaction: jest.fn(async (requested: string) => {
        expect(requested).toBe(hash);
        return {
          hash,
          from: scenario.outerFrom,
          to: scenario.token ? TOKEN : scenario.to,
          value: BigInt(scenario.token ? '0' : '1000000000000000000'),
          chainId: BigInt(1),
          data: mockInput,
          gasPrice: BigInt('20000000000'),
          gasLimit: BigInt(50000),
          nonce: 7,
          type: 0,
        };
      }),
      getTransactionReceipt: jest.fn(async (requested: string) => {
        expect(requested).toBe(hash);
        return {
          transactionHash: hash,
          from: scenario.outerFrom,
          to: scenario.token ? TOKEN : scenario.to,
          blockNumber: 42,
          blockHash: BLOCK_HASH,
          gasUsed: BigInt(45000),
          status: 1,
          effectiveGasPrice: BigInt('20000000000'),
          logs,
        };
      }),
      getBlockNumber: jest.fn(async () => 44),
      getBlock: jest.fn(async (block: number) => {
        expect(block).toBe(42);
        return { number: 42, hash: BLOCK_HASH, timestamp: 1700000000 };
      }),
    };
    mockWallet = Object.create(MainController.prototype);
    Object.defineProperty(mockWallet, 'ethereumTransaction', {
      value: { web3Provider: provider },
    });
    mockReads.mockImplementation(
      async ([owner, method]: string[], args: any[]) => {
        expect(owner).toBe('wallet');
        if (method === 'getEvmTransactionFromAPI') {
          expect(args).toEqual([hash, API]);
          return null;
        }
        if (method === 'getEvmTransactionFromProvider')
          return mockWallet.getEvmTransactionFromProvider(args[0]);
        if (method === 'decodeEvmTransactionData')
          return {
            method: scenario.token ? 'transferFrom' : 'Send',
            types: [],
            inputs: [],
            names: [],
          };
        throw new Error(`Forbidden controller action ${method}`);
      }
    );
    const snapshot = JSON.stringify(mockState);
    const initialFetchCalls = jest.mocked(globalThis.fetch).mock.calls.length;
    show();
    const expectedAmount = scenario.token
      ? basePresent
        ? '1 TOK'
        : '1.0 TOK'
      : '1 ETH';
    await screen.findByText(expectedAmount);
    if (!basePresent) expect(screen.getByText(scenario.expected)).toBeTruthy();
    const amount = screen.getByText(expectedAmount);
    expect(amount.parentElement?.textContent).toContain(
      `${scenario.expected === 'Sent' ? '-' : '+'}${expectedAmount}`
    );
    fireEvent.click(screen.getByLabelText('View details'));
    await waitFor(() =>
      expect(provider.getTransaction).toHaveBeenCalledWith(hash)
    );
    await waitFor(() =>
      expect(screen.getByTestId('Gas Used').textContent).toBe('45,000')
    );
    const header = screen.getByTestId('details-header');
    expect(within(header).getByText(expectedAmount)).toBeTruthy();
    expect(screen.getByTestId('To').textContent).toBe(scenario.to);
    expect(screen.getByTestId('From').textContent).toBe(scenario.outerFrom);
    expect(screen.getByTestId('Hash').textContent).toBe(hash);
    expect(screen.getByTestId('Gas Price').textContent).toBe('20.00 Gwei');
    expect(JSON.stringify(mockState)).toBe(snapshot);
    expect(within(header).getByText(scenario.expected)).toBeTruthy();
    fireEvent.click(screen.getByText('Back'));
    await screen.findByText(expectedAmount);
    if (!basePresent) expect(screen.getByText(scenario.expected)).toBeTruthy();
    expect(globalThis.fetch).toHaveBeenCalledTimes(initialFetchCalls);
  }
);

it('shows unknown retained token precision safely in real Details and invalidates the no-input method cache', async () => {
  const hash = `0x${'8'.repeat(64)}`;
  mockState.vault.accountAssets.HDAccount[0].ethereum = [];
  mockRows = [];
  mockReads.mockImplementation(async ([owner, method]: string[]) => {
    expect(owner).toBe('wallet');
    if (
      method === 'getEvmTransactionFromAPI' ||
      method === 'getEvmTransactionFromProvider'
    )
      return null;
    throw new Error(`Forbidden controller action ${method}`);
  });
  const native = {
    hash,
    chainId: 1,
    from: OWNER,
    to: TOKEN,
    value: '0',
    dataBytes: 0,
    historySource: 'local-signed',
    timestamp: 1700000000,
    nonce: '7',
  };
  const details = (tx: any) => (
    <MemoryRouter>
      <EvmTransactionDetailsEnhanced hash={hash} tx={tx} />
    </MemoryRouter>
  );
  const view = render(details(native));
  await waitFor(() =>
    expect(screen.getByTestId('Method').textContent).toBe('buttons.send')
  );
  const token = {
    ...native,
    dataBytes: 68,
    tokenTransfer: {
      chainId: 1,
      contractAddress: TOKEN,
      recipient: OTHER,
      value: '6000000',
    },
  };
  view.rerender(details(token));
  const header = await screen.findByTestId('details-header');
  await waitFor(() =>
    expect(within(header).getByText('? 0x4444...4444')).toBeTruthy()
  );
  await waitFor(() =>
    expect(screen.getByTestId('Method').textContent).toBe(
      'transactionDisplay.tokenTransfer'
    )
  );
  expect(within(header).queryByText('6000000 0x4444...4444')).toBeNull();
  expect(within(header).getByText('Sent')).toBeTruthy();
  view.rerender(details(native));
  await waitFor(() =>
    expect(screen.getByTestId('Method').textContent).toBe('buttons.send')
  );
  view.rerender(
    details({
      ...token,
      tokenTransfer: { ...token.tokenTransfer, decimals: 6, symbol: 'TOK' },
    })
  );
  await waitFor(() => expect(within(header).getByText('6.0 TOK')).toBeTruthy());
  await waitFor(() =>
    expect(screen.getByTestId('Method').textContent).toBe(
      'transactionDisplay.tokenTransfer'
    )
  );
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it.each(
  [5757, 57057].flatMap((chainId) =>
    ['same', 'txlist', 'tokentx', 'refreshed'].map((first) => ({
      chainId,
      first,
    }))
  )
)(
  'keeps a Frame credit to the fee payer on $chainId ($first first page)',
  async ({ chainId, first }) => {
    const apiUrl =
      chainId === 5757
        ? 'https://explorer-zk.syscoin.org/api'
        : 'https://explorer-zk.tanenbaum.io/api';
    Object.assign(mockState.vault.activeNetwork, {
      chainId,
      currency: chainId === 5757 ? 'sys' : 'tsys',
      apiUrl,
    });
    const body = {
      hash: id('paged-token'),
      from: OWNER,
      to: '',
      type: '6',
      value: '0',
      nonce: '5',
      blockNumber: '42',
      blockHash: BLOCK_HASH,
      confirmations: '4',
      timeStamp: '1700000000',
      isError: '0',
      nativeTransfers: [],
    };
    const credit = {
      ...body,
      from: OTHER,
      to: OWNER,
      value: '12340000',
      contractAddress: TOKEN,
      tokenDecimal: '6',
      tokenSymbol: 'ABC',
    };
    mockState.vault.accountAssets.HDAccount[0].ethereum.push({
      chainId,
      contractAddress: TOKEN,
      tokenSymbol: 'ABC',
      decimals: 6,
      isNft: false,
    });
    let refreshed = false;
    jest.mocked(retryableFetch).mockImplementation(async (endpoint) => {
      const params = new URL(String(endpoint)).searchParams;
      const action = params.get('action');
      const pageOne = params.get('page') === '1';
      const onPage =
        first === 'refreshed'
          ? pageOne && (action === 'txlist' || refreshed)
          : first === 'same' || (action === first) === pageOne;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: '1',
          message: 'OK',
          result: onPage ? [action === 'txlist' ? body : credit] : [],
        }),
      } as Response;
    });
    const controller = EvmTransactionsController();
    const page = await controller.fetchTransactionsPageFromAPI(
      OWNER,
      chainId,
      apiUrl,
      1
    );
    expect(page.error).toBeUndefined();
    mockRows = page.transactions!;
    expect(mockRows).toHaveLength(1);
    show();
    if (first !== 'same') {
      refreshed = true;
      mockReads.mockImplementation(
        (
          [, method],
          args: Parameters<typeof controller.fetchTransactionsPageFromAPI>
        ) => {
          expect(method).toBe('getEvmTransactionsPage');
          return controller.fetchTransactionsPageFromAPI(...args);
        }
      );
      fireEvent.click(screen.getByText('buttons.loadMore'));
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: /buttons\.(loading|loadMore)/ })
        ).toBeNull()
      );
      expect(mockReads).toHaveBeenCalledTimes(2);
    }
    const amount = await screen.findByText('12.34 ABC');
    expect(amount.parentElement?.textContent).toContain('+12.34 ABC');
    expect(screen.getByText('Received')).toBeTruthy();
    expect(retryableFetch).toHaveBeenCalledTimes(first === 'same' ? 2 : 6);
    expect(globalThis.fetch).toHaveBeenCalledTimes(first === 'same' ? 2 : 6);
  }
);

it.each([
  'incoming',
  'outgoing',
  'mixed',
  'combined',
  'partial',
  'candidate',
  'large',
  'oversized',
  'token-only',
  'unknown',
  'empty',
  'missing',
  'reorg',
  'pending',
  'failed',
  'unavailable',
  'nevm-incoming',
  'nevm-candidate',
])(
  'Frame native payment via %s keeps one original envelope',
  async (scenario) => {
    const nevm = scenario.startsWith('nevm-');
    const source = scenario.replace(/^nevm-/, '');
    const paged = [
      'outgoing',
      'mixed',
      'unknown',
      'pending',
      'failed',
    ].includes(source);
    const testnet = paged || scenario === 'nevm-candidate';
    const chainId = nevm ? (testnet ? 5700 : 57) : paged ? 57057 : 5757;
    const hostname = testnet ? 'tanenbaum.io' : 'syscoin.org';
    const apiUrl =
      'https://explorer' + (nevm ? '' : '-zk') + '.' + hostname + '/api';
    const symbol = testnet ? 'TSYS' : 'SYS';
    Object.assign(mockState.vault.activeNetwork, {
      chainId,
      currency: symbol.toLowerCase(),
      apiUrl,
    });
    const tokenOnly = source === 'token-only';
    const token =
      tokenOnly ||
      source === 'combined' ||
      source === 'partial' ||
      source === 'unknown';
    const hash = id(source);
    const incoming = {
      from: OTHER,
      to: OWNER,
      value: '1000000000000000001',
      logIndex: '13',
    };
    const outgoing = {
      from: OWNER,
      to: OTHER,
      value: '2000000000000000000',
      logIndex: '15',
    };
    const debit = { ...outgoing, value: '12340000', logIndex: '16' };
    const mined = {
      hash,
      type: '6',
      nonce: '17',
      blockNumber: '42',
      blockHash: BLOCK_HASH,
      confirmations: '4',
      timeStamp: '1700000000',
      isError: '0',
      // eslint-disable-next-line camelcase -- Explorer wire field.
      txreceipt_status: '1',
    };
    const outer = {
      ...mined,
      from: SPENDER,
      to: '',
      value: '0',
      input: '0xdeadbeef',
    };
    const candidate = source === 'candidate';
    const oversized = source === 'oversized' || source === 'large';
    const wire = candidate
      ? {
          ...outer,
          isError: '1',
          // eslint-disable-next-line camelcase -- Explorer wire field.
          txreceipt_status: '0',
          nativeTransfers: [],
          nativeTransferCandidates: [{ ...incoming, value: '27' }],
        }
      : {
          ...outer,
          nativeTransfers: oversized
            ? Array.from({ length: 513 }, (_, i) => ({
                ...incoming,
                logIndex: String(i),
              }))
            : source === 'mixed'
            ? [incoming, outgoing]
            : [incoming],
        };
    const event = {
      ...mined,
      ...debit,
      contractAddress: TOKEN,
      tokenDecimal: '6',
      tokenSymbol: 'ABC',
    };
    if (token && source !== 'unknown')
      mockState.vault.accountAssets.HDAccount[0].ethereum.push({
        chainId,
        contractAddress: TOKEN,
        tokenSymbol: 'ABC',
        decimals: 6,
        isNft: false,
      });
    jest.mocked(retryableFetch).mockImplementation(async (endpoint) => {
      const url = new URL(String(endpoint));
      const base = url.searchParams.get('action') === 'txlist';
      expect(url.origin + url.pathname).toBe(apiUrl);
      expect(url.searchParams.get('frame_transfers')).toBe(base ? '1' : null);
      expect(url.searchParams.get('frame_candidates')).toBe(
        base && chainId !== 57057 ? '1' : null
      );
      const result = base ? (tokenOnly ? [] : [wire]) : token ? [event] : [];
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: '1', message: 'OK', result }),
      } as Response;
    });
    const controller = EvmTransactionsController();
    const page = paged
      ? await controller.fetchTransactionsPageFromAPI(OWNER, chainId, apiUrl, 2)
      : await controller.fetchTransactionsFromAPI(OWNER, chainId, apiUrl);
    expect(page.error).toBeUndefined();
    mockRows = validateAndManageUserTransactions(page.transactions!) as any[];
    expect(mockRows).toHaveLength(1);
    if (oversized) {
      expect(mockRows[0].frameCandidateFor).toBe(OWNER.toLowerCase());
      expect(mockRows[0].nativeTransfers).toBeUndefined();
    } else if (candidate)
      expect(mockRows[0]).toMatchObject({
        nativeTransfers: [],
        frameCandidateFor: OWNER.toLowerCase(),
      });
    else if (!tokenOnly)
      expect(mockRows[0]).toMatchObject({
        from: SPENDER,
        to: '',
        nonce: 17,
        value: '0',
        nativeTransfers: expect.arrayContaining([
          { ...incoming, logIndex: 13 },
        ]),
      });
    mockState.vault.accountTransactions.HDAccount[0].ethereum[chainId] =
      mockRows;
    const original = JSON.stringify(mockRows);
    const abi = new Interface([
      'event Transfer(address indexed from,address indexed to,uint256 value)',
    ]);
    const log = (
      { from, to, value, logIndex }: typeof incoming,
      address = '0xfffffffffffffffffffffffffffffffffffffffe'
    ) => ({
      ...abi.encodeEventLog(abi.getEvent('Transfer'), [from, to, value]),
      address,
      transactionHash: hash,
      blockHash: BLOCK_HASH,
      blockNumber: 42,
      index: Number(logIndex),
      transactionIndex: 0,
    });
    const logs = oversized
      ? Array.from({ length: source === 'large' ? 513 : 1025 }, (_, index) => ({
          ...log(incoming),
          index,
        }))
      : source === 'empty'
      ? []
      : source === 'missing'
      ? undefined
      : source === 'outgoing'
      ? [log(outgoing)]
      : source === 'mixed'
      ? [log(incoming), log(outgoing)]
      : token
      ? [log(incoming), log(debit, TOKEN), log(debit, TOKEN)]
      : [log(incoming)];
    const detail = {
      ...outer,
      chainId,
      to: null,
      confirmations: 1,
      gasUsed: '41000',
      logs,
    };
    const read = jest.fn(async () => {
      switch (source) {
        case 'unavailable':
          return null;
        case 'pending':
          return {
            ...detail,
            logs: [],
            confirmations: 0,
            blockHash: null,
            blockNumber: null,
            status: 'pending',
            isError: null,
            // eslint-disable-next-line camelcase -- Provider wire field.
            txreceipt_status: null,
          };
        case 'candidate':
        case 'partial':
        case 'failed':
          return {
            ...detail,
            partialFrame: source === 'partial' || candidate,
            status: 'failed',
            success: false,
            isError: '1',
            // eslint-disable-next-line camelcase -- Provider wire field.
            txreceipt_status: '0',
          };
        case 'reorg':
          return { ...detail, blockHash: id('reorged') };
        default:
          return detail;
      }
    });
    mockReads.mockImplementation(async ([, method]: string[]) => {
      if (method === 'getEvmTransactionFromProvider') return read();
      if (method === 'decodeEvmTransactionData') return null;
      throw Error('Unexpected read ' + method);
    });
    const initialFetchCalls = jest.mocked(globalThis.fetch).mock.calls.length;
    show();
    const amount = '1.000000000000000001 ' + symbol;
    if (candidate || oversized) {
      await screen.findByText('transactions.seeDetails');
      expect(screen.queryByText('Received')).toBeNull();
      expect(screen.queryByText('Sent')).toBeNull();
      expect(screen.queryByText(/ SYS$/)).toBeNull();
    } else {
      const list = await screen.findByText(
        tokenOnly ? '12.34 ABC' : source === 'mixed' ? '? ' + symbol : amount
      );
      if (source !== 'mixed') {
        expect(screen.getByText(tokenOnly ? 'Sent' : 'Received')).toBeTruthy();
        expect(list.parentElement?.textContent).toContain(
          tokenOnly ? '-12.34 ABC' : '+' + amount
        );
      }
    }
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('View details'));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const header = within(screen.getByTestId('details-header'));
    if (
      source === 'pending' ||
      source === 'failed' ||
      source === 'unavailable'
    ) {
      await header.findByText(
        source === 'unavailable'
          ? 'notifications.activityUnknown'
          : 'send.' + source
      );
      expect(header.queryByText('Confirmed')).toBeNull();
      expect(header.queryByText(amount)).toBeNull();
    } else {
      await waitFor(() =>
        expect(screen.getByTestId('Gas Used').textContent).toBe('41,000')
      );
      if (source === 'large') {
        const events = within(screen.getByTestId('receipt-events'));
        expect(events.getAllByText(amount)).toHaveLength(513);
        expect(header.queryByText(amount)).toBeNull();
      } else if (oversized) {
        await header.findByText(
          'transactions.eventLogs · settings.unavailable'
        );
        expect(header.queryByText('Confirmed')).toBeNull();
        expect(header.queryByText(amount)).toBeNull();
      } else if (source === 'partial' || candidate) {
        await header.findByText('send.partiallyReverted');
        expect(header.queryByText('Confirmed')).toBeNull();
        expect(header.queryByText(amount)).toBeNull();
        const events = within(screen.getByTestId('receipt-events'));
        expect(events.getAllByText(amount)).toHaveLength(1);
      } else if (['empty', 'missing', 'reorg', 'mixed'].includes(source)) {
        if (source === 'mixed') await header.findByText('? ' + symbol);
        expect(header.queryByText(amount)).toBeNull();
        expect(header.queryByText('Received')).toBeNull();
      } else {
        await header.findByText(source === 'outgoing' ? '2 TSYS' : amount);
        expect(
          header.getByText(source === 'outgoing' ? 'Sent' : 'Received')
        ).toBeTruthy();
        expect(screen.getByTestId('transactions.recipient').textContent).toBe(
          source === 'outgoing' ? OTHER : OWNER
        );
      }
      expect(screen.getByTestId('From').textContent).toBe(SPENDER);
      expect(screen.getByTestId('Nonce').textContent).toBe('17');
      expect(screen.queryByTestId('To')).toBeNull();
    }
    if (token) {
      const events = within(screen.getByTestId('receipt-events'));
      expect(
        events.getByText(
          source === 'unknown'
            ? 'assetTransfer.rawUnits · 12340000'
            : '12.34 ABC'
        )
      ).toBeTruthy();
      expect(events.getByText('assetTransfer.contract: ' + TOKEN)).toBeTruthy();
      expect(events.getByText('send.from: ' + OWNER)).toBeTruthy();
      expect(events.getByText('send.to: ' + OTHER)).toBeTruthy();
      expect(header.queryByText('Sent')).toBeNull();
    }
    expect(JSON.stringify(mockRows)).toBe(original);
    expect(
      mockReads.mock.calls.some(
        ([[, method]]) => method === 'getEvmTransactionFromAPI'
      )
    ).toBe(false);
    expect(retryableFetch).toHaveBeenCalledTimes(2);
    if (source === 'incoming') {
      mockRows = [
        {
          ...mockRows[0],
          nativeTransfers: [
            { ...incoming, logIndex: 13, value: '3000000000000000000' },
          ],
        },
      ];
      mockState.vault.accountTransactions.HDAccount[0].ethereum[chainId] =
        mockRows;
      cleanup();
      show();
      await screen.findByText('3 SYS');
    }
    expect(globalThis.fetch).toHaveBeenCalledTimes(initialFetchCalls);
  }
);

it('never commits the last payment while resolving a new list or detail placement', async () => {
  const chainId = 5757;
  Object.assign(mockState.vault.activeNetwork, { chainId, currency: 'sys' });
  const hash = id('new-live-placement');
  const event = {
    from: OTHER,
    to: OWNER,
    value: '1000000000000000001',
    logIndex: 13,
  };
  const original = {
    hash,
    chainId,
    type: 6,
    from: SPENDER,
    to: '',
    value: '0',
    input: '0x',
    nonce: 7,
    blockHash: BLOCK_HASH,
    blockNumber: 42,
    confirmations: 4,
    timestamp: 1700000000,
    isError: '0',
    nativeTransfers: [event],
  };
  const abi = new Interface([
    'event Transfer(address indexed from,address indexed to,uint256 value)',
  ]);
  const detail = {
    ...original,
    logs: [
      {
        ...abi.encodeEventLog(abi.getEvent('Transfer'), [
          OTHER,
          OWNER,
          event.value,
        ]),
        address: '0xfffffffffffffffffffffffffffffffffffffffe',
        transactionHash: hash,
        blockHash: BLOCK_HASH,
        blockNumber: 42,
        index: 13,
      },
    ],
  };
  const read = jest.fn(async () => detail);
  mockReads.mockImplementation(async ([, method]: string[]) =>
    method === 'getEvmTransactionFromProvider' ? read() : null
  );
  const commits: string[] = [];
  const paint = (tx: any) => {
    mockRows = [tx];
    mockState.vault.accountTransactions.HDAccount[0].ethereum[chainId] =
      mockRows;
    return (
      <MemoryRouter>
        <React.Profiler
          id="placement"
          onRender={() => {
            commits.push(document.body.textContent || '');
          }}
        >
          <EvmTransactionsList userTransactions={mockRows} />
          <EvmTransactionDetailsEnhanced hash={hash} tx={tx} />
        </React.Profiler>
      </MemoryRouter>
    );
  };
  const view = render(paint(original));
  const previous = '1.000000000000000001 SYS';
  await waitFor(() => expect(screen.getAllByText(previous)).toHaveLength(2));
  commits.length = 0;
  view.rerender(
    paint({
      ...original,
      blockHash: id('new-block'),
      nativeTransfers: [{ ...event, value: '3000000000000000000' }],
    })
  );
  await screen.findAllByText('3 SYS');
  expect(commits.length).toBeGreaterThan(0);
  expect(commits.every((text) => !text.includes(previous))).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
  const pending = {
    ...original,
    blockHash: null,
    blockNumber: null,
    confirmations: 0,
    nativeTransfers: undefined,
    isError: null,
    status: 'pending',
  };
  view.rerender(paint(pending));
  const header = within(screen.getByTestId('details-header'));
  await header.findByText('send.pending');
  expect(header.queryByText(previous)).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  view.unmount();
  const moved = {
    ...original,
    blockHash: id('new-block'),
    nativeTransfers: [{ ...event, value: '3000000000000000000' }],
  };
  read.mockResolvedValue({
    ...moved,
    logs: [
      {
        ...detail.logs[0],
        blockHash: moved.blockHash,
        data:
          '0x' +
          BigInt(moved.nativeTransfers[0].value).toString(16).padStart(64, '0'),
      },
    ],
  });
  const reopened = render(paint(moved));
  await waitFor(() => expect(screen.getAllByText('3 SYS')).toHaveLength(2));
  expect(read).toHaveBeenCalledTimes(2);
  reopened.unmount();
  render(paint({ ...moved, confirmations: 7 }));
  await waitFor(() => expect(screen.getAllByText('3 SYS')).toHaveLength(2));
  expect(read).toHaveBeenCalledTimes(2);
});
