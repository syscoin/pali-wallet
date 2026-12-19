/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import React from 'react';

import mockEnglish from 'assets/locales/en.json';

import SentryOperation from './SentryOperation';

const mockEmitter = jest.fn();
const mockDispatch = jest.fn();
const mockAlertError = jest.fn();
const mockQuery = {
  sentryApprovalId: 'scoped-approval',
  host: 'https://sysnode.test',
  eventName: 'sentryOperationSigned',
};
jest.mock('hooks/index', () => ({
  useQueryData: () => mockQuery,
  useUtils: () => ({ alert: { error: mockAlertError } }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) =>
      key.startsWith('sentry.') || key.startsWith('buttons.')
        ? key
            .split('.')
            .reduce((value: any, part: string) => value?.[part], mockEnglish) ||
          key
        : key,
  }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({
    controllerEmitter: mockEmitter,
    isUnlocked: true,
    connectionUnavailable: false,
  }),
}));
jest.mock('utils/browser', () => ({
  dispatchBackgroundEvent: (...args: any[]) => mockDispatch(...args),
}));
jest.mock('components/index', () => ({
  Icon: () => null,
  PageActionFooter: ({ children, error }: any) => (
    <div>
      {error && <p role="alert">{error}</p>}
      {children}
    </div>
  ),
  Button: jest.requireActual('components/Button').Button,
}));
const approval = {
  request: { operation: 'updateService', chain: { era: 'legacy-v3' } },
  id: 'scoped-approval',
  origin: 'https://sysnode.test',
  network: 'testnet',
  serviceUrl: 'https://trusted.test',
  keys: [{ id: 'local-key', label: 'Local operator' }],
  review: {
    operation: 'updateService',
    proTxHash: 'ab'.repeat(32),
    scheme: 'bls-basic',
    feeSatoshis: '1000',
    outputs: [],
    changes: {
      nevmAddress: { previous: '', next: '0x' + '12'.repeat(20) },
      service: { previous: '1.2.3.4:8369', next: '1.2.3.4:8369' },
      operatorPayoutScript: { previous: '00', next: '00' },
    },
  },
};
beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.sentryApprovalId = 'scoped-approval';
  mockEmitter.mockImplementation(async (methods) =>
    methods[1] === 'getSentryApproval'
      ? approval
      : { transactionHex: 'deadbeef' }
  );
  jest.spyOn(window, 'close').mockImplementation(() => undefined);
});
it('does not forward an error-only or malformed authorization result to the dapp', async () => {
  mockEmitter.mockImplementation(async (methods) =>
    methods[1] === 'getSentryApproval'
      ? approval
      : { success: false, error: '' }
  );
  render(<SentryOperation />);
  await screen.findByText('0x' + '12'.repeat(20));
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass(
    'bg-button-secondary'
  );
  expect(screen.getByRole('button', { name: 'Authorize update' })).toHaveClass(
    'bg-button-primary'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Authorize update' }));
  await waitFor(() =>
    expect(mockAlertError).toHaveBeenCalledWith(
      mockEnglish.sentry.unableToAuthorizeSentryUpdate
    )
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(mockDispatch).not.toHaveBeenCalled();
});
it('reviews the background-verified NEVM diff and sends only opaque approval id, key id and password to signing', async () => {
  render(<SentryOperation />);
  expect(await screen.findByText('0x' + '12'.repeat(20))).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Authorize update' }));
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'signSentryApproval'],
      [
        {
          id: 'scoped-approval',
          keyId: 'local-key',
          password: 'synthetic-password',
        },
      ],
      180000,
      false
    )
  );
  expect(mockDispatch).toHaveBeenCalledWith(
    'sentryOperationSigned.https://sysnode.test',
    { transactionHex: 'deadbeef' }
  );
});
it('refuses signing when no local key matches the registered operator', async () => {
  mockEmitter.mockResolvedValue({ ...approval, keys: [] });
  render(<SentryOperation />);
  await screen.findByText(/registered operator key is not in this wallet/);
  expect(
    screen
      .getByRole('button', { name: 'Authorize update' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.queryByLabelText('Wallet password')).toBeNull();
});
it('shows clearing NEVM as an explicit registration removal', async () => {
  mockEmitter.mockResolvedValue({
    ...approval,
    review: {
      ...approval.review,
      changes: {
        ...approval.review.changes,
        nevmAddress: { previous: '0x' + '12'.repeat(20), next: '' },
      },
    },
  });
  render(<SentryOperation />);
  expect(await screen.findByText('Remove registration')).toBeTruthy();
});

it.each([
  { previous: '', next: '', unchanged: true, proposed: 'Not set' },
  {
    previous: '00',
    next: '',
    unchanged: false,
    proposed: 'Remove registration',
  },
  { previous: '00', next: '00', unchanged: true, proposed: '00' },
  { previous: '', next: '0011', unchanged: false, proposed: '0011' },
])(
  'renders the exact payout change $previous -> $next',
  async ({ previous, next, unchanged, proposed }) => {
    mockEmitter.mockResolvedValue({
      ...approval,
      review: {
        ...approval.review,
        changes: {
          ...approval.review.changes,
          operatorPayoutScript: { previous, next },
        },
      },
    });
    render(<SentryOperation />);
    const heading = await screen.findByRole('heading', {
      name: `Operator payout script${unchanged ? ' · unchanged' : ''}`,
    });
    const change = heading.parentElement!;
    const values = Array.from(change.querySelectorAll('dd')).map(
      (node) => node.textContent
    );
    expect(values).toEqual([previous || 'Not set', proposed]);
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(
      mockEmitter.mock.calls.every(
        ([methods]) => methods[1] === 'getSentryApproval'
      )
    ).toBe(true);
  }
);

it('ignores a late response from a retired approval route', async () => {
  let resolveOld!: (value: typeof approval) => void;
  mockEmitter.mockImplementation((_method, args) =>
    args[0] === 'scoped-approval'
      ? new Promise((resolve) => {
          resolveOld = resolve;
        })
      : Promise.resolve({ ...approval, origin: 'https://new-node.test' })
  );
  const view = render(<SentryOperation />);
  mockQuery.sentryApprovalId = 'new-approval';
  view.rerender(<SentryOperation />);
  await screen.findByText('https://new-node.test');
  await act(async () => resolveOld(approval));
  expect(screen.getByText('https://new-node.test')).toBeTruthy();
  expect(screen.queryByText('https://sysnode.test')).toBeNull();
});

it('keeps approval-load errors visible on the page', async () => {
  mockEmitter.mockRejectedValue(new Error('Approval unavailable'));
  render(<SentryOperation />);
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Approval unavailable'
  );
  expect(mockAlertError).not.toHaveBeenCalled();
});

it('does not show a late submit error after the approval route changes', async () => {
  let reject!: (error: Error) => void;
  const submitted = new Promise((_resolve, rejectSubmission) => {
    reject = rejectSubmission;
  });
  mockEmitter.mockImplementation(([, method], args) =>
    method === 'signSentryApproval'
      ? submitted
      : Promise.resolve({ ...approval, origin: args[0] + '.test' })
  );
  const view = render(<SentryOperation />);
  await screen.findByText('scoped-approval.test');
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Authorize update' }));
  expect(mockEmitter).toHaveBeenCalledTimes(2);
  mockQuery.sentryApprovalId = 'new-approval';
  view.rerender(<SentryOperation />);
  await screen.findByText('new-approval.test');
  await act(async () => reject(new Error('Retired submission')));
  expect(mockAlertError).not.toHaveBeenCalled();
});
