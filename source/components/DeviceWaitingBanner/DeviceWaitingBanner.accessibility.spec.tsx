/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import React from 'react';

import { DeviceWaitingBanner } from './index';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it.each([
  [{ isLedgerWallet: true }, 'transactions.confirmOnDevice'],
  [{ isTrezorWallet: true }, 'transactions.confirmOnDevice'],
])(
  'announces the requested out-of-app confirmation for %j',
  (account, title) => {
    const { rerender } = render(
      <DeviceWaitingBanner account={account} show={false} />
    );
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<DeviceWaitingBanner account={account} show />);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain(title);
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.getAttribute('aria-atomic')).toBe('true');
    rerender(<DeviceWaitingBanner account={account} show={false} />);
    expect(screen.queryByRole('status')).toBeNull();
  }
);

it.each([true, false])(
  'omits device instructions for software signers (smart account: %s)',
  (isSmartAccount) => {
    render(<DeviceWaitingBanner account={{ isSmartAccount }} show />);
    expect(screen.queryByRole('status')).toBeNull();
  }
);
