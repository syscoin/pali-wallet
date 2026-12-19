/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

import PrivateZksysProfile from './PrivateZksysProfile';

const mockConfirm = jest.fn();
const mockReview = {
  kind: 'native-frame',
  summary: {
    sender: 'Account address',
    recipient: 'Recipient address',
    amount: '10000',
    calldata: '0x',
    totalFeeCap: '300',
    successor: 'Next commitment',
    rotation: '2',
  },
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const [group, label] = key.split('.');
      return (
        jest.requireActual('../../assets/locales/en.json')[group]?.[label] ??
        key
      );
    },
  }),
}));
jest.mock('../../utils/sentry/backgroundPaymentWorker', () => ({}));
jest.mock('../../wallet/privateFreshClient', () => ({}));
jest.mock('../../wallet/privateFrameSlotDb', () => ({
  extensionPrivateFrameSlots: () => ({}),
}));
jest.mock('../../wallet/privateReceiptJournal', () => ({
  privateReceiptJournal: () => ({}),
}));
jest.mock('../../wallet/usePrivateZksysProfile', () => ({
  usePrivateZksysProfile: () => ({
    account: { backup: 'Encrypted backup bytes' },
    confirm: mockConfirm,
    sender: 'Account address',
    review: mockReview,
    replacements: [],
    entries: [],
    lookupIntent: {
      kind: 'native-frame',
      sender: 'Activity sender',
      rotationStatus: 'success',
      actions: [
        {
          kind: 'contract-call',
          to: 'Activity recipient',
          data: '0x1234',
          value: '0',
          status: 'failed',
        },
      ],
    },
  }),
}));

it('opens the real extension Frames profile in a payment review, showing intent before optional rotation details', () => {
  render(<PrivateZksysProfile onBack={jest.fn()} />);
  expect(screen.getByRole('heading', { name: 'zkSYS Frames' })).toBeTruthy();
  expect(screen.getByText('Private node preview')).toBeTruthy();
  expect(screen.getByText('Send native funds')).toBeTruthy();
  expect(screen.getAllByText('From')).toHaveLength(2);
  expect(screen.getByText('Recipient address')).toBeTruthy();
  expect(screen.getByText('300')).toBeTruthy();
  expect(screen.getByText('Next commitment').closest('details')?.open).toBe(
    false
  );
  expect(mockConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Approve payment' }));
  expect(mockConfirm).toHaveBeenCalledTimes(1);
});

it('keeps application failure distinct from successful key rotation in verified Activity details', () => {
  render(<PrivateZksysProfile onBack={jest.fn()} />);
  expect(screen.getByText('Contract call · Action reverted')).toBeTruthy();
  expect(screen.getByText('Activity sender')).toBeTruthy();
  expect(screen.getByText('Activity recipient')).toBeTruthy();
  expect(screen.getByText('Account key rotation confirmed')).toBeTruthy();
});
