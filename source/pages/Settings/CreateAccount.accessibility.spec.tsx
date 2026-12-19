/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { EVM_NETWORK_DEFINITIONS } from '../../shared/evmNetworks';
import { INetworkType } from 'types/network';

import CreateAccount from './CreateAccount';

const mockT = (key: string) => key;
const mockEmitter = jest.fn();
let mockLocation: any;
let mockChainId: number;
let mockKind: INetworkType;
let mockOfficialEvm: boolean;
let mockSyscoinPayment: boolean;
const mockPaymentNetwork = {
  kind: INetworkType.Syscoin,
  chainId: 57,
  slip44: 57,
  url: 'https://fixture.invalid',
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) =>
    select({
      vault: {
        activeNetwork: mockOfficialEvm
          ? EVM_NETWORK_DEFINITIONS.find(
              ({ network }) => network.chainId === mockChainId
            )?.network
          : mockSyscoinPayment
          ? mockPaymentNetwork
          : { kind: mockKind, chainId: mockChainId },
      },
    }),
}));
jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => mockLocation,
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({
    controllerEmitter: mockEmitter,
    handleWalletLockedError: jest.fn(),
  }),
}));
jest.mock('hooks/usePageLoadingState', () => ({
  usePageLoadingState: () => ({ isContextChanging: false }),
}));
jest.mock('components/index', () => ({
  Icon: () => null,
  PageActionFooter: ({ children }: any) => <footer>{children}</footer>,
  Button: ({ children, type, disabled, loading }: any) => (
    <button type={type} disabled={disabled || loading}>
      {children}
    </button>
  ),
}));
jest.mock('components/Modal/WarningBaseModal', () => ({
  CreatedAccountSuccessfully: () => null,
}));
jest.mock('utils/navigationState', () => ({ navigateBack: jest.fn() }));

const originalMessageChannel = globalThis.MessageChannel;
const originalMatchMedia = window.matchMedia;
beforeAll(() => {
  window.matchMedia = jest.fn().mockImplementation(() => ({
    matches: false,
    addListener: jest.fn(),
    removeListener: jest.fn(),
  }));
  globalThis.MessageChannel = class {
    port1 = { onmessage: undefined as (() => void) | undefined };
    port2 = {
      postMessage: () => setTimeout(() => this.port1.onmessage?.(), 0),
    };
  } as unknown as typeof MessageChannel;
});
afterAll(() => {
  globalThis.MessageChannel = originalMessageChannel;
  window.matchMedia = originalMatchMedia;
});
beforeEach(() => {
  mockEmitter.mockReset().mockResolvedValue({ address: 'synthetic-address' });
  mockLocation = { state: {} };
  mockChainId = 57;
  mockOfficialEvm = false;
  mockSyscoinPayment = false;
  mockKind = INetworkType.Syscoin;
});

it('keeps the optional name accessible when creating a native account', async () => {
  render(<CreateAccount />);
  const name = 'settings.label (settings.optional)';
  const input = screen.getByRole('textbox', { name });
  expect(input.getAttribute('placeholder')).toBe(name);
  fireEvent.change(input, { target: { value: 'Travel account' } });
  expect(screen.getByRole('textbox', { name })).toBe(input);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.create' }));
  await waitFor(() => expect(mockEmitter).toHaveBeenCalledTimes(1));
  expect(mockEmitter).toHaveBeenCalledWith(
    ['wallet', 'createAccount'],
    ['Travel account']
  );
});

it('keeps the name optional when creating a normal account', async () => {
  render(<CreateAccount />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.create' }));
  await waitFor(() => expect(mockEmitter).toHaveBeenCalledTimes(1));
  expect(mockEmitter).toHaveBeenCalledWith(
    ['wallet', 'createAccount'],
    [undefined]
  );
});

it.each([
  [5757, false],
  [5757, true],
  [57, false],
  [1, true],
  [8453, true],
])(
  'does not offer legacy creation on EVM chain %s (smart-only link: %s)',
  (chainId, smartAccountOnly) => {
    mockKind = INetworkType.Ethereum;
    mockChainId = chainId;
    mockLocation = { state: { smartAccountOnly } };
    render(<CreateAccount />);
    expect(
      screen.getByRole('heading', { name: 'settings.pqFrameAccount' })
    ).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'settings.createSmartAccount' })
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'buttons.create' })).toBeNull();
    expect(mockEmitter).not.toHaveBeenCalled();
  }
);

it('recreates the next ECDSA account only after choosing Legacy on an official EVM network', async () => {
  mockKind = INetworkType.Ethereum;
  mockChainId = 57;
  mockOfficialEvm = true;
  render(<CreateAccount />);
  const create = screen.getByRole('button', { name: 'buttons.create' });
  expect((create as HTMLButtonElement).disabled).toBe(true);
  expect(mockEmitter).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('radio', { name: 'settings.legacyEvmAccount' })
  );
  expect((create as HTMLButtonElement).disabled).toBe(false);
  fireEvent.change(
    screen.getByRole('textbox', { name: 'settings.label (settings.optional)' }),
    { target: { value: 'Old savings' } }
  );
  fireEvent.click(create);
  await waitFor(() => expect(mockEmitter).toHaveBeenCalledTimes(1));
  expect(mockEmitter).toHaveBeenCalledWith(
    ['wallet', 'createLegacyEvmAccount'],
    ['Old savings']
  );
});

it('creates phrase-backed Syscoin accounts without a random payment option', async () => {
  mockSyscoinPayment = true;
  render(<CreateAccount />);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(
    screen.getByRole('radio', { name: 'settings.p2mrRecommended' })
  ).toHaveProperty('checked', true);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.create' }));
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'createAccount'],
      [undefined]
    )
  );
});

it.each([0, 2])(
  'recovers the original legacy Syscoin account at index %i',
  async (index) => {
    mockSyscoinPayment = true;
    render(<CreateAccount />);
    const label = 'settings.recoverLegacySyscoinAccount';
    fireEvent.click(screen.getByRole('radio', { name: label }));
    const recover = screen.getByRole('button', { name: label });
    const field = screen.getByRole('spinbutton', {
      name: 'settings.legacySyscoinAccountIndex',
    });
    expect(field).toHaveProperty('value', '0');
    expect(recover).toHaveProperty('disabled', false);
    if (index !== 0) {
      for (const invalid of ['', '-1', '1.5', '2147483648']) {
        fireEvent.change(field, { target: { value: invalid } });
        expect(recover).toHaveProperty('disabled', true);
        fireEvent.click(recover);
        expect(mockEmitter).not.toHaveBeenCalledWith(
          ['wallet', 'restoreLegacySyscoinAccount'],
          expect.anything()
        );
      }
      fireEvent.change(field, { target: { value: String(index) } });
    }
    fireEvent.click(recover);
    await waitFor(() =>
      expect(mockEmitter).toHaveBeenCalledWith(
        ['wallet', 'restoreLegacySyscoinAccount'],
        [undefined, index]
      )
    );
  }
);
