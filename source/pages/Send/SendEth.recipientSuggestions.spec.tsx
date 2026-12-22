/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import {
  act,
  fireEvent,
  render,
  screen,
  cleanup,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { smartAccountAddressFixture } from '../../../tests/fixtures/smartAccountAddress';
import * as profile from '../../shared/guardianNetworkConfig';
import * as transport from '../../shared/guardianPort';
import * as nevm from '../../shared/nevmFrameNetwork';
import de from 'assets/locales/de.json';
import en from 'assets/locales/en.json';
import es from 'assets/locales/es.json';
import fr from 'assets/locales/fr.json';
import ja from 'assets/locales/ja.json';
import ko from 'assets/locales/ko.json';
import pt from 'assets/locales/pt.json';
import ru from 'assets/locales/ru.json';
import zh from 'assets/locales/zh.json';
import { SendEth } from 'pages/Send/SendEth';
import vaultReducer, {
  createAccount,
  setAccountBalances,
  setAccountLabel,
  setAccountTransactions,
  setActiveNetwork,
  setIsBitcoinBased,
} from 'state/vault';
import { TransactionsType } from 'state/vault/types';
import globalReducer, { setEnsName } from 'state/vaultGlobal';
import {
  initialActiveHdAccountState,
  INetworkType,
  KeyringAccountType,
} from 'types/network';
import { EVM_TRANSACTION_HISTORY_SOURCE } from 'utils/evmNonce';
import { ellipsis } from 'utils/format';
import { getWalletNavigationScope } from 'utils/navigationState';

// This native regression uses the real SendEth form, Ant Design inputs,
// account reducers, compatibility/recipient selectors and locale resources.
// Only the controller transport, navigation and unrelated chrome are replaced.
// It never opens a browser, creates a secret, signs or broadcasts.
const mockEmitter = jest.fn();
const mockSave = jest.fn();
const mockNavigate = jest.fn();
const mockNavigateWithContext = jest.fn();
const mockStatus = {
  isUnlocked: true,
  isLoading: false,
  connectionUnavailable: false,
};
let mockState: any;
let mockLocale: any = en;
const mockLocation = {
  key: 'recipient',
  pathname: '/send/eth',
  state: undefined as Record<string, unknown> | undefined,
};
const FIRST = '0x1111111111111111111111111111111111111111';
const SECOND = '0x2222222222222222222222222222222222222222';
const RECENT = '0x3333333333333333333333333333333333333333';
const locales = [
  ['en', en],
  ['de', de],
  ['es', es],
  ['fr', fr],
  ['ja', ja],
  ['ko', ko],
  ['pt', pt],
  ['ru', ru],
  ['zh', zh],
] as const;
const mockGuardian = jest.fn().mockReturnValue(null);
jest.mock('../Settings/GuardianSettings', () => ({
  __esModule: true,
  default: (p: any) => mockGuardian(p),
}));

const originalResizeObserver = globalThis.ResizeObserver;
const originalMessageChannel = globalThis.MessageChannel;
const originalMatchMedia = window.matchMedia;

jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState },
}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('react-router-dom', () => ({ useLocation: () => mockLocation }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { symbol?: string }) => {
      const message =
        key
          .split('.')
          .reduce((value: any, part) => value?.[part], mockLocale) ?? key;
      return options?.symbol
        ? message.replace('{{symbol}}', options.symbol)
        : message;
    },
  }),
}));
jest.mock('hooks/controllerStatus', () => ({
  getControllerStatus: () => mockStatus,
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ ...mockStatus, controllerEmitter: mockEmitter }),
}));
jest.mock('hooks/index', () => ({
  useUtils: () => ({
    navigate: mockNavigate,
    alert: { error: jest.fn(), info: jest.fn() },
  }),
}));
jest.mock('hooks/useAdjustedExplorer', () => ({
  useAdjustedExplorer: () => 'https://explorer.invalid',
}));
jest.mock('utils/navigationState', () => ({
  ...jest.requireActual('utils/navigationState'),
  saveNavigationState: (...args: any[]) => mockSave(...args),
  clearTransactionNavigationState: jest.fn(async () => undefined),
}));
jest.mock('utils/index', () => ({
  getWalletNavigationScope: (...args: any[]) =>
    jest
      .requireActual('utils/navigationState')
      .getWalletNavigationScope(...args),
  getAssetBalance: () => '0',
  ellipsis: (...args: any[]) =>
    jest.requireActual('utils/format').ellipsis(...args),
  adjustUrl: (value: string) => value,
  formatFullPrecisionBalance: (value: any) => String(value),
  createNavigationContext: jest.fn(),
  navigateWithContext: (...args: any[]) => mockNavigateWithContext(...args),
  getTokenTypeBadgeColor: () => '',
  truncateToDecimals: (value: string) => value,
}));
jest.mock('components/Icon/Icon', () => ({
  PaliWhiteSmallIconSvg: () => null,
  ArrowDownSvg: () => null,
  LoadingSvg: () => null,
}));
jest.mock('components/index', () => ({
  Button: ({ children, variant, fullWidth, loading, icon, ...props }: any) => {
    void variant;
    void fullWidth;
    return (
      <button {...props} disabled={props.disabled || loading}>
        {children}
        {icon}
      </button>
    );
  },
  Tooltip: ({ children }: any) => <>{children}</>,
  Icon: () => null,
}));
jest.mock('components/ToastActionFooter', () => ({
  ToastActionFooter: ({ children }: any) => <footer>{children}</footer>,
}));
jest.mock('@headlessui/react', () => {
  const Pass = ({ children }: any) => (
    <>{typeof children === 'function' ? children({ open: false }) : children}</>
  );
  return {
    Menu: Object.assign(Pass, { Button: Pass, Items: Pass, Item: Pass }),
  };
});

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {
      return undefined;
    }
    unobserve() {
      return undefined;
    }
    disconnect() {
      return undefined;
    }
  } as typeof ResizeObserver;
  globalThis.MessageChannel = class {
    port1 = { onmessage: undefined as (() => void) | undefined };
    port2 = {
      postMessage: () => queueMicrotask(() => this.port1.onmessage?.()),
    };
  } as unknown as typeof MessageChannel;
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
  globalThis.ResizeObserver = originalResizeObserver;
  globalThis.MessageChannel = originalMessageChannel;
  window.matchMedia = originalMatchMedia;
});
afterEach(cleanup);

beforeEach(() => {
  jest.clearAllMocks();
  mockLocale = en;
  window.history.replaceState(null, '', '/app.html');
  const network = {
    kind: INetworkType.Ethereum,
    chainId: 1,
    slip44: 60,
    url: 'https://rpc.invalid',
    currency: 'eth',
    label: 'Ethereum',
    explorer: 'https://explorer.invalid',
  };
  let vault = vaultReducer(undefined, { type: 'test/init' });
  vault = vaultReducer(vault, setActiveNetwork(network));
  vault = vaultReducer(vault, setIsBitcoinBased(false));
  for (const [id, address, label] of [
    [0, FIRST, 'Daily recipient'],
    [1, SECOND, 'Savings recipient'],
  ] as const) {
    vault = vaultReducer(
      vault,
      createAccount({
        account: {
          ...initialActiveHdAccountState,
          id,
          address,
          label,
          xpub: `public-${id}`,
        },
        accountType: KeyringAccountType.HDAccount,
      })
    );
  }
  mockState = {
    vault,
    vaultGlobal: { activeSlip44: 60, isBitcoinBased: false, ensCache: {} },
  };
  mockEmitter.mockImplementation(async (path) =>
    path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas'
      ? { maxFeePerGas: '1000000000', maxPriorityFeePerGas: '100000000' }
      : undefined
  );
  mockSave.mockResolvedValue(undefined);
});

it('hides copy and disables the explorer for an unverified active smart address', async () => {
  mockEmitter.mockResolvedValue({
    maxFeePerGas: '1000000000',
    maxPriorityFeePerGas: '100000000',
  });
  const { account } = smartAccountAddressFixture();
  const activeAccount = { id: 0, type: KeyringAccountType.SmartAccount };
  mockState.vault = {
    ...mockState.vault,
    activeAccount,
    accounts: {
      ...mockState.vault.accounts,
      SmartAccount: {
        0: {
          ...initialActiveHdAccountState,
          ...account,
          id: 0,
          label: 'Smart sending account',
          isSmartAccount: true,
        },
      },
    },
  };
  const view = render(<SendEth />);
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: en.home.viewAccountOnExplorer })
    ).toBeEnabled()
  );
  expect(
    screen.getByRole('button', { name: en.buttons.copy })
  ).toHaveTextContent(ellipsis(account.address, 4, 4));

  mockState = {
    ...mockState,
    vault: {
      ...mockState.vault,
      accounts: {
        ...mockState.vault.accounts,
        SmartAccount: {
          0: {
            ...mockState.vault.accounts.SmartAccount[0],
            address: FIRST,
            xpub: FIRST,
          },
        },
      },
    },
  };
  await act(async () => view.rerender(<SendEth />));
  expect(screen.getByText('Smart sending account')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: en.buttons.copy })).toBeNull();
  expect(screen.queryByText(ellipsis(FIRST, 4, 4))).toBeNull();
  expect(
    screen.getByRole('button', {
      name: new RegExp(en.home.viewAccountOnExplorer),
    })
  ).toBeDisabled();
});

const receiver = () =>
  screen.getByPlaceholderText(mockLocale.send.receiver) as HTMLInputElement;
const rows = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>('.sender-custom-input button')
  );
const open = async (count = 2) => {
  render(<SendEth />);
  await act(async () => {
    fireEvent.focus(receiver());
  });
  await waitFor(() => expect(rows()).toHaveLength(count));
};
const nameBothTheSame = () => {
  for (const accountId of [0, 1]) {
    mockState = {
      ...mockState,
      vault: vaultReducer(
        mockState.vault,
        setAccountLabel({
          accountId,
          accountType: KeyringAccountType.HDAccount,
          label: 'Shared recipient',
        })
      ),
    };
  }
};
const rowEvidence = () =>
  rows().map((row) => ({
    text: row.textContent,
    title: row.getAttribute('title'),
    ariaLabel: row.getAttribute('aria-label'),
    ariaDescription: row.getAttribute('aria-description'),
    describedBy: row.getAttribute('aria-describedby'),
  }));
const addRecent = () => {
  mockState = {
    ...mockState,
    vault: vaultReducer(
      mockState.vault,
      setAccountTransactions({
        accountId: 0,
        accountType: KeyringAccountType.HDAccount,
        chainId: 1,
        networkType: TransactionsType.Ethereum,
        transactions: [
          {
            hash: `0x${'aa'.repeat(32)}`,
            from: FIRST,
            to: RECENT,
            input: '0x',
            historySource: EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction,
            ['txreceipt_status']: '1',
            blockNumber: 1,
            confirmations: 1,
          } as any,
        ],
      })
    ),
  };
};
const expectDestinationIdentity = (
  row: HTMLButtonElement,
  label: string,
  address: string,
  source: string
) => {
  expect(row).toHaveAttribute('title', address);
  expect(row).toHaveAccessibleName(`${label}, ${address}, ${source}`);
  expect(
    screen.getByRole('button', {
      name: `${label}, ${address}, ${source}`,
    })
  ).toBe(row);
};

it('healthy control: distinct labels identify choices and Enter writes the exact chosen address', async () => {
  await open();
  expect(rows()[0]).toHaveAccessibleName(/Daily recipient/);
  expect(rows()[1]).toHaveAccessibleName(/Savings recipient/);
  expectDestinationIdentity(
    rows()[0],
    'Daily recipient',
    FIRST,
    en.transactions.account
  );
  expectDestinationIdentity(
    rows()[1],
    'Savings recipient',
    SECOND,
    en.transactions.account
  );
  rows()[1].focus();
  await userEvent.keyboard('{Enter}');
  expect(receiver()).toHaveValue(SECOND);
  expect(rows()).toHaveLength(0);
  expect(mockNavigateWithContext).not.toHaveBeenCalled();
});

it('behavior control: duplicate labels select two different exact addresses without submission', async () => {
  nameBothTheSame();
  await open();
  rows()[0].focus();
  await userEvent.keyboard(' ');
  expect(receiver()).toHaveValue(FIRST);
  fireEvent.change(receiver(), { target: { value: '' } });
  fireEvent.focus(receiver());
  await waitFor(() => expect(rows()).toHaveLength(2));
  rows()[1].focus();
  await userEvent.keyboard('{Enter}');
  expect(receiver()).toHaveValue(SECOND);
  expect(mockNavigateWithContext).not.toHaveBeenCalled();
});

it('regression: duplicate editable labels must retain distinct recipient identity before activation', async () => {
  nameBothTheSame();
  await open();
  const evidence = rowEvidence();
  console.info('recipient_identity_evidence=' + JSON.stringify(evidence));
  for (const [index, address] of [FIRST, SECOND].entries()) {
    expectDestinationIdentity(
      rows()[index],
      'Shared recipient',
      address,
      en.transactions.account
    );
    expect(rows()[index]).toHaveTextContent(ellipsis(address, 8, 6));
  }
});

it.each(locales)(
  'regression: %s account suggestion badge uses the current locale',
  async (_language, resource) => {
    mockLocale = resource;
    await open();
    expect(receiver()).toHaveAttribute('placeholder', resource.send.receiver);
    const badge = rows()[0].querySelector(':scope > span:last-child');
    console.info(
      'recipient_locale_evidence=' +
        JSON.stringify({
          language: _language,
          receiver: resource.send.receiver,
          expectedAccount: resource.transactions.account,
          badge: badge?.textContent,
          ariaLabel: rows()[0].getAttribute('aria-label'),
        })
    );
    expect(badge).toHaveTextContent(resource.transactions.account);
    for (const [index, address] of [FIRST, SECOND].entries()) {
      expectDestinationIdentity(
        rows()[index],
        index === 0 ? 'Daily recipient' : 'Savings recipient',
        address,
        resource.transactions.account
      );
      expect(rows()[index]).toHaveTextContent(ellipsis(address, 8, 6));
    }
  }
);

it.each(locales)(
  '%s confirmed outgoing recent-recipient choice retains full identity and localized source',
  async (_language, resource) => {
    mockLocale = resource;
    addRecent();
    await open(3);
    const recent = rows()[2];
    const recentLabel = (
      resource.send as typeof resource.send & { recentRecipient: string }
    ).recentRecipient;
    expect(typeof recentLabel).toBe('string');
    expectDestinationIdentity(recent, RECENT, RECENT, recentLabel);
    expect(recent.querySelector(':scope > span:last-child')).toHaveTextContent(
      recentLabel
    );
    // With no distinct display label, the full address is shown only once.
    expect(recent.textContent?.split(RECENT).length).toBe(2);
    recent.focus();
    await userEvent.keyboard('{Enter}');
    expect(receiver()).toHaveValue(RECENT);
    expect(mockNavigateWithContext).not.toHaveBeenCalled();
  }
);

it('named recent recipient shows both the ENS display name and shortened concrete destination', async () => {
  addRecent();
  mockState = {
    ...mockState,
    vaultGlobal: globalReducer(
      mockState.vaultGlobal,
      setEnsName({ address: RECENT, name: 'friend.eth' })
    ),
  };
  await open(3);
  const recent = rows()[2];
  expectDestinationIdentity(
    recent,
    'friend.eth',
    RECENT,
    (en.send as any).recentRecipient
  );
  expect(recent).toHaveTextContent(ellipsis(RECENT, 8, 6));
  recent.focus();
  await userEvent.keyboard(' ');
  expect(receiver()).toHaveValue(RECENT);
  expect(mockNavigateWithContext).not.toHaveBeenCalled();
});

it('healthy: an unnamed recent recipient is searchable by its address and Enter selects exact bytes', async () => {
  addRecent();
  await open(3);
  fireEvent.change(receiver(), { target: { value: RECENT.slice(0, 10) } });
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]).toHaveAttribute('title', RECENT);
  rows()[0].focus();
  await userEvent.keyboard('{Enter}');
  expect(receiver()).toHaveValue(RECENT);
  expect(rows()).toHaveLength(0);
  expect(mockNavigateWithContext).not.toHaveBeenCalled();
});

it('healthy: a local account remains searchable by its address prefix and Enter selects exact bytes', async () => {
  await open(2);
  fireEvent.change(receiver(), { target: { value: SECOND.slice(0, 10) } });
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]).toHaveAttribute('title', SECOND);
  expect(rows()[0]).toHaveTextContent('Savings recipient');
  rows()[0].focus();
  await userEvent.keyboard('{Enter}');
  expect(receiver()).toHaveValue(SECOND);
  expect(rows()).toHaveLength(0);
  expect(mockNavigateWithContext).not.toHaveBeenCalled();
});

it('healthy: a named recent recipient is searchable by its ENS label and Enter still selects its concrete address', async () => {
  addRecent();
  mockState = {
    ...mockState,
    vaultGlobal: globalReducer(
      mockState.vaultGlobal,
      setEnsName({ address: RECENT, name: 'friend.eth' })
    ),
  };
  await open(3);
  fireEvent.change(receiver(), { target: { value: 'friend' } });
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]).toHaveAttribute('title', RECENT);
  expect(rows()[0]).toHaveTextContent('friend.eth');
  rows()[0].focus();
  await userEvent.keyboard('{Enter}');
  expect(receiver()).toHaveValue(RECENT);
  expect(rows()).toHaveLength(0);
  expect(mockNavigateWithContext).not.toHaveBeenCalled();
});

it.each([RECENT.slice(0, 10), RECENT])(
  'a named recent recipient remains searchable by its address query %s',
  async (query) => {
    // Same real account/history/cache reducers as the existing named-recipient
    // fixture. Production MainController.reverseResolveEns -> resolveEns uses
    // this setEnsName producer after forward-verifying the destination.
    addRecent();
    mockState = {
      ...mockState,
      vaultGlobal: globalReducer(
        mockState.vaultGlobal,
        setEnsName({ address: RECENT, name: 'friend.eth' })
      ),
    };
    await open(3);
    fireEvent.change(receiver(), { target: { value: query } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveAttribute('title', RECENT);
    expect(rows()[0]).toHaveTextContent('friend.eth');
    rows()[0].focus();
    await userEvent.keyboard('{Enter}');
    expect(receiver()).toHaveValue(RECENT);
    expect(rows()).toHaveLength(0);
    expect(mockNavigateWithContext).not.toHaveBeenCalled();
  }
);

it.each(locales)(
  '%s ENS choice preserves the typed name and ENS acronym',
  async (_language, resource) => {
    mockLocale = resource;
    mockEmitter.mockImplementation(async (path) => {
      if (path[1] === 'resolveEns') return RECENT;
      if (path.at(-1) === 'getFeeDataWithDynamicMaxPriorityFeePerGas')
        return {
          maxFeePerGas: '1000000000',
          maxPriorityFeePerGas: '100000000',
        };
      return undefined;
    });
    await open();
    fireEvent.change(receiver(), { target: { value: 'destination.eth' } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    const ens = rows()[0];
    expectDestinationIdentity(
      ens,
      'destination.eth (ENS)',
      'destination.eth',
      'ENS'
    );
    expect(ens.querySelector(':scope > span:last-child')).toHaveTextContent(
      /^ENS$/
    );
    // ENS input remains a name so later Next revalidates its intent.
    ens.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() =>
      expect(mockEmitter).toHaveBeenCalledWith(
        ['wallet', 'resolveEns'],
        ['destination.eth']
      )
    );
    expect(receiver()).toHaveValue('destination.eth');
    expect(mockNavigateWithContext).not.toHaveBeenCalled();
  }
);

it.each([
  [SECOND, '0.123456789012345678', 'typed'],
  ['pay.eth', '0.123456789012345678', 'typed'],
  [SECOND, '1', 'typed'],
  [SECOND, '0.999999999999999999', 'edit'],
  ['pay.eth', '1.000000000000000001', 'clear'],
])('Guardian recipient %s at %s (%s)', async (input, amount, source) => {
  mockState.vault = vaultReducer(
    mockState.vault,
    setAccountBalances({ ethereum: 1, syscoin: 0 })
  );
  const payment = { asset: 'SYS', recipient: SECOND, amount };
  const setup = (url: string) => {
    mockState.vault = {
      ...mockState.vault,
      activeNetwork: { ...mockState.vault.activeNetwork, url, chainId: 5757 },
    };
  };
  const route = () => (
    <React.Suspense fallback={null}>
      <SendEth />
    </React.Suspense>
  );
  setup('https://rpc-zk.syscoin.org');
  const view = render(route());
  expect(screen.queryByText(en.guardian.send)).toBeNull();
  const pinned = jest.spyOn(profile, 'guardianNetworkConfig').mockReturnValue({
    genesis: '0x' + '42'.repeat(32),
    url: 'https://rpc-zk.syscoin.org',
  });
  try {
    setup('https://unlisted.invalid');
    view.rerender(route());
    expect(screen.queryByText(en.guardian.send)).toBeNull();
    setup('https://rpc-zk.syscoin.org');
    view.rerender(route());
    await act(async () => {
      fireEvent.change(receiver(), { target: { value: input } });
    });
    const field = screen.getByPlaceholderText(en.send.amount);
    if (source !== 'typed') {
      fireEvent.click(screen.getByRole('button', { name: en.send.max }));
      expect(screen.queryByText(en.guardian.send)).toBeNull();
      if (source === 'clear') {
        fireEvent.change(field, { target: { value: '' } });
        expect(screen.getByText(en.guardian.send)).toBeInTheDocument();
      }
    }
    fireEvent.change(field, { target: { value: amount } });
    expect(mockGuardian).not.toHaveBeenCalled();
    const choice = screen.getByRole('button', { name: en.guardian.send });
    await waitFor(() => expect(choice).toBeEnabled());
    const resolve = jest.fn().mockResolvedValue(SECOND);
    mockEmitter.mockImplementation(async (path) =>
      path[1] === 'resolveEns' ? resolve() : undefined
    );
    fireEvent.click(choice);
    await waitFor(() =>
      expect(mockGuardian).toHaveBeenCalledWith(
        expect.objectContaining({ payment })
      )
    );
    expect(resolve).toHaveBeenCalledTimes(input === SECOND ? 0 : 1);
    expect(mockNavigateWithContext).not.toHaveBeenCalled();
  } finally {
    pinned.mockRestore();
  }
});

it.each([
  ['pinned token', {}, true],
  ['same symbol, other contract', { contractAddress: SECOND }, false],
  ['wrong chain', { chainId: 57057 }, false],
  ['wrong decimals', { decimals: 6 }, false],
] as const)(
  'Guardian handoff respects the selected asset: %s',
  async (_name, asset, enabled) => {
    const profileMock = jest
      .spyOn(profile, 'guardianNetworkConfig')
      .mockReturnValue({
        genesis: '0x' + '12'.repeat(32),
        url: 'https://rpc-zk.syscoin.org',
      });
    mockState.vault = {
      ...mockState.vault,
      activeNetwork: {
        ...mockState.vault.activeNetwork,
        chainId: 5757,
        url: 'https://rpc-zk.syscoin.org',
      },
    };
    mockLocation.state = {
      walletScope: getWalletNavigationScope(),
      selectedAsset: {
        contractAddress: '0x6ebb170f69d886916d9ee9e585ce39e626cbc35d',
        chainId: 5757,
        tokenSymbol: 'zkSYS',
        decimals: 18,
        isNft: false,
        ...asset,
      },
    };
    try {
      render(
        <React.Suspense fallback={null}>
          <SendEth />
        </React.Suspense>
      );
      const button = screen.queryByRole('button', { name: en.guardian.send });
      if (!enabled) return expect(button).toBeNull();
      fireEvent.click(button!);
      await waitFor(() =>
        expect(mockGuardian).toHaveBeenCalledWith(
          expect.objectContaining({
            payment: { asset: 'zkSYS', recipient: '', amount: '' },
          })
        )
      );
    } finally {
      mockLocation.state = undefined;
      profileMock.mockRestore();
    }
  }
);

it.each([
  'submitted',
  'uncertain',
  'unavailable',
  'token',
  'shortfall',
  'reselect',
  'history',
])(
  'native Frame Send isolates the reviewed SYS payment (%s)',
  async (outcome) => {
    const uncertain = outcome === 'uncertain';
    const chainId = uncertain ? 5700 : 57;
    const symbol = uncertain ? 'tSYS' : 'SYS';
    const explorer = uncertain
      ? 'https://explorer.tanenbaum.io'
      : 'https://explorer.syscoin.org';
    mockState.vault = vaultReducer(
      mockState.vault,
      setAccountBalances({ ethereum: 1, syscoin: 0 })
    );
    mockState.vault = {
      ...mockState.vault,
      activeNetwork: {
        ...mockState.vault.activeNetwork,
        chainId,
        url: uncertain ? 'https://rpc.tanenbaum.io' : 'https://rpc.syscoin.org',
        currency: 'sys',
      },
    };
    const button = () =>
      screen.queryByRole('button', { name: 'Send ' + symbol + ' from Frame' });
    const route = () => (
      <React.Suspense fallback={null}>
        <SendEth />
      </React.Suspense>
    );
    if (outcome === 'token')
      mockLocation.state = {
        walletScope: getWalletNavigationScope(),
        selectedAsset: {
          contractAddress: SECOND,
          chainId,
          decimals: 18,
          tokenSymbol: 'SYS',
          isNft: false,
        },
      };
    const view = render(route());
    expect(button()).toBeNull();
    const hash = '0x' + '42'.repeat(32);
    const pin = jest.spyOn(nevm, 'nevmWalletNetwork').mockReturnValue({
      pins: { chainId, enabled: true, genesisHash: hash },
      url: uncertain ? 'https://rpc.tanenbaum.io' : 'https://rpc.syscoin.org',
    });
    const send = jest
      .fn()
      .mockResolvedValueOnce({
        title: 'Review SYS',
        infoOnly: outcome === 'shortfall',
        description: 'Check recipient',
        rows: [{ label: 'Recipient', value: SECOND }],
        button: 'Confirm payment',
      })
      .mockResolvedValueOnce({ hash, uncertain });
    if (outcome === 'unavailable')
      send.mockReset().mockRejectedValueOnce(Error('not available'));
    const close = jest.fn();
    const openPort = jest
      .spyOn(transport, 'openGuardianPort')
      .mockReturnValue({ send, close });
    try {
      view.rerender(route());
      if (outcome === 'token') {
        expect(button()).toBeNull();
        expect(openPort).not.toHaveBeenCalled();
        return;
      }
      expect(button()).toBeInTheDocument();
      const openRecent = async () => {
        fireEvent.click(button()!);
        fireEvent.click(
          await screen.findByRole('button', { name: 'Recent Frame payments' })
        );
        const field = screen.getByLabelText(en.localPasskey.password);
        expect(field).toHaveValue('');
        fireEvent.change(field, { target: { value: 'password' } });
        await act(async () => {
          fireEvent.click(
            screen.getByRole('button', { name: 'View payments' })
          );
        });
      };
      if (outcome === 'history') {
        const row = {
          sender: FIRST,
          recipient: SECOND,
          amount: '1.23',
          symbol: 'SYS',
          createdAt: 1700000000000,
        };
        send
          .mockReset()
          .mockResolvedValueOnce([{ ...row, id: hash, status: 'unknown' }])
          .mockResolvedValueOnce([
            { ...row, id: hash, status: 'included', fee: '0.001' },
          ]);
        await openRecent();
        expect(await screen.findByText(hash)).toHaveClass('select-text');
        expect(
          screen.getByText(/Unknown can mean you are offline/)
        ).toBeVisible();
        expect(screen.getByText('Unknown')).toBeVisible();
        expect(screen.getByText(FIRST, { selector: 'dd' })).toBeVisible();
        expect(screen.getByText(SECOND, { selector: 'dd' })).toBeVisible();
        expect(screen.getByText('1.23 SYS')).toBeVisible();
        expect(
          screen.getByRole('link', { name: /View transaction/ })
        ).toHaveAttribute('href', explorer + '/tx/' + hash);
        expect(close).toHaveBeenCalledTimes(1);
        view.unmount();
        render(route());
        expect(screen.queryByText(hash)).toBeNull();
        await openRecent();
        expect(
          await screen.findByText('Included · finality not checked')
        ).toBeVisible();
        expect(screen.getByText('0.001 SYS')).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: en.buttons.back }));
        expect(screen.getByLabelText(en.localPasskey.password)).toHaveValue('');
        expect(openPort).toHaveBeenCalledTimes(2);
        expect(close).toHaveBeenCalledTimes(2);
        const command = { kind: 'frame-history', password: 'password' };
        expect(send.mock.calls).toEqual([[command], [command]]);
        expect(mockNavigateWithContext).not.toHaveBeenCalled();
        return;
      }
      fireEvent.click(screen.getByRole('button', { name: en.send.max }));
      expect(button()).toBeNull();
      if (outcome === 'reselect') {
        fireEvent.click(screen.getByText(en.send.native));
        fireEvent.click(button()!);
        expect(await screen.findByLabelText('Amount in SYS')).toHaveValue('');
        expect(openPort).not.toHaveBeenCalled();
        return;
      }
      if (uncertain)
        mockEmitter.mockImplementation(async (path) =>
          path[1] === 'resolveEns' ? SECOND : undefined
        );
      await act(async () => {
        fireEvent.change(receiver(), {
          target: { value: uncertain ? 'pay.eth' : SECOND },
        });
      });
      fireEvent.change(screen.getByPlaceholderText(en.send.amount), {
        target: { value: '1.000000000000000001' },
      });
      fireEvent.click(button()!);
      const password = await screen.findByLabelText(en.localPasskey.password);
      expect(screen.getByLabelText('Amount in ' + symbol)).toHaveValue(
        '1.000000000000000001'
      );
      fireEvent.change(password, { target: { value: 'synthetic' } });
      fireEvent.click(screen.getByRole('button', { name: 'Review payment' }));
      if (outcome === 'unavailable') {
        await screen.findByText(/Could not open the review/);
        expect(password).toHaveValue('');
        expect(screen.getByPlaceholderText(en.send.receiver)).not.toBeVisible();
        expect(send).toHaveBeenCalledTimes(1);
        expect(mockNavigateWithContext).not.toHaveBeenCalled();
        return;
      }
      if (outcome === 'shortfall') {
        const back = await screen.findByRole('button', {
          name: en.buttons.back,
        });
        expect(
          screen.queryByRole('button', { name: 'Confirm payment' })
        ).toBeNull();
        expect(close).toHaveBeenCalled();
        fireEvent.click(back);
        expect(screen.getByLabelText('Amount in ' + symbol)).toHaveValue(
          '1.000000000000000001'
        );
        expect(screen.getByLabelText(en.localPasskey.password)).toHaveValue('');
        fireEvent.click(
          screen.getByRole('button', { name: en.buttons.cancel })
        );
        const typed = screen.getByPlaceholderText(
          en.send.amount
        ) as HTMLInputElement;
        expect(typed.value).toBe('1.000000000000000001');
        expect(send).toHaveBeenCalledTimes(1);
        return;
      }
      const confirm = await screen.findByRole('button', {
        name: 'Confirm payment',
      });
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({
        kind: 'review-frame',
        recipient: SECOND,
        amount: '1.000000000000000001',
        password: 'synthetic',
      });
      expect(screen.getByText(SECOND, { selector: 'dd' })).toBeInTheDocument();
      fireEvent.click(confirm);
      await screen.findByText(hash);
      expect(
        screen.getByRole('link', { name: /View transaction/ })
      ).toHaveAttribute('href', explorer + '/tx/' + hash);
      expect(
        screen.getByText(
          uncertain ? 'Submission status unknown' : 'Transaction submitted'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Confirm payment' })
      ).toBeNull();
      expect(send).toHaveBeenLastCalledWith({ kind: 'confirm-frame' });
      expect(close).toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: en.buttons.close }));
      expect(mockNavigate).toHaveBeenLastCalledWith('/home', { replace: true });
      if (uncertain) {
        view.unmount();
        send.mockResolvedValueOnce([
          {
            id: hash,
            status: 'pending',
            amount: '1.000000000000000001',
            symbol,
            createdAt: 1700000000000,
            sender: FIRST,
            recipient: SECOND,
          },
        ]);
        render(route());
        await openRecent();
        expect(screen.getByText('Pending')).toBeVisible();
        expect(screen.getByText('1.000000000000000001 tSYS')).toBeVisible();
        expect(screen.getByText(hash)).toBeVisible();
        expect(
          screen.getByRole('link', { name: /View transaction/ })
        ).toHaveAttribute('href', explorer + '/tx/' + hash);
        expect(send.mock.calls.map(([c]) => c.kind)).toEqual([
          'review-frame',
          'confirm-frame',
          'frame-history',
        ]);
      }
      expect(mockNavigateWithContext).not.toHaveBeenCalled();
    } finally {
      mockLocation.state = undefined;
      pin.mockRestore();
      openPort.mockRestore();
    }
  }
);

it.each(locales)(
  '%s renders the NEVM Send and history prompts in the selected language',
  async (_language, resource) => {
    mockLocale = resource;
    const { default: NevmWalletSend } = await import('./NevmWalletSend');
    const labels = resource.nevmPayment;
    render(
      <NevmWalletSend
        chainId={5700}
        draft={{ recipient: '', amount: '' }}
        issue={() => undefined}
        prepare={jest.fn()}
        onExit={jest.fn()}
      />
    );
    const withSymbol = (label: string) => label.replace('{{symbol}}', 'tSYS');
    expect(
      screen.getByRole('heading', { name: withSymbol(labels.send) })
    ).toBeVisible();
    expect(screen.getByLabelText(withSymbol(labels.amount))).toBeVisible();
    expect(screen.getByLabelText(labels.address)).toBeVisible();
    expect(screen.getByRole('button', { name: labels.review })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: labels.history }));
    expect(screen.getByRole('heading', { name: labels.history })).toBeVisible();
    expect(screen.getByRole('button', { name: labels.view })).toBeDisabled();
  }
);
