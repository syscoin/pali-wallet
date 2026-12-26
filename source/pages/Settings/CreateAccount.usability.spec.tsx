/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import CreateAccount from './CreateAccount';

const mockEmitter = jest.fn();
let mockNetwork = {
  chainId: 57,
  slip44: 57,
  kind: 'syscoin',
  url: 'https://fixture.invalid',
};

jest.mock('antd', () => ({
  Form: Object.assign(
    ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
    {
      Item: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    }
  ),
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input {...props} />
  ),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('react-redux', () => ({
  useSelector: (select: (state: object) => unknown) =>
    select({ vault: { activeNetwork: mockNetwork } }),
}));
jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ state: null }),
}));
jest.mock('components/index', () => ({
  Button: ({
    children,
    disabled,
  }: {
    children: React.ReactNode;
    disabled: boolean;
  }) => <button disabled={disabled}>{children}</button>,
  PageActionFooter: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
jest.mock('components/Modal/WarningBaseModal', () => ({
  CreatedAccountSuccessfully: () => null,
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
jest.mock('types/network', () => ({
  INetworkType: { Syscoin: 'syscoin', Ethereum: 'ethereum' },
}));
jest.mock('utils/navigationState', () => ({ navigateBack: jest.fn() }));
jest.mock('../../shared/syscoinNetworkPolicy', () => ({
  supportsLegacyEvmWalletAccount: () => false,
}));
jest.mock('../../shared/p2mrPaymentAddress', () => ({
  p2mrPaymentNetwork: ({ chainId }: { chainId: number }) =>
    chainId === 57 ? 'mainnet' : chainId === 5700 ? 'testnet' : undefined,
}));

beforeEach(() => mockEmitter.mockReset());

it.each([57, 5700])(
  'reads the actual public SHRINCS status on chain %i',
  async (chainId) => {
    mockNetwork = { ...mockNetwork, chainId, slip44: chainId === 57 ? 57 : 1 };
    mockEmitter.mockResolvedValue(true);
    render(<CreateAccount />);
    await waitFor(() =>
      expect(mockEmitter).toHaveBeenCalledWith([
        'wallet',
        'getP2MRPaymentActive',
      ])
    );
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(
      (
        screen.getByRole('radio', {
          name: 'settings.p2mrRecommended',
        }) as HTMLInputElement
      ).checked
    ).toBe(true);
  }
);

it('keeps legacy recovery through an activation refresh only on the same network', async () => {
  mockEmitter.mockResolvedValue(false);
  const { rerender } = render(<CreateAccount />);
  await screen.findByText('settings.p2mrInactive');
  fireEvent.click(
    screen.getByRole('radio', { name: 'settings.recoverLegacySyscoinAccount' })
  );
  expect(screen.queryByText('settings.p2mrInactive')).toBeNull();
  const index = () =>
    screen.getByRole('spinbutton', {
      name: 'settings.legacySyscoinAccountIndex',
    }) as HTMLInputElement;
  fireEvent.change(index(), { target: { value: '1' } });
  mockNetwork = { ...mockNetwork };
  rerender(<CreateAccount />);
  expect(index().value).toBe('1');

  mockNetwork = { ...mockNetwork, url: 'https://other.invalid' };
  rerender(<CreateAccount />);
  await screen.findByText('settings.p2mrInactive');
  expect(screen.queryByRole('spinbutton')).toBeNull();
});
