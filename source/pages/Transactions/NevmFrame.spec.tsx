/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import NevmFrame from './NevmFrame';

let mockEventName = 'eth_sendTransaction';
jest.mock('hooks/useQuery', () => ({
  useQueryData: () => ({
    approvalId: 'worker-request',
    host: 'https://bridge.invalid',
    eventName: mockEventName,
  }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ isUnlocked: true, connectionUnavailable: false }),
}));
jest.mock('utils/approvalClient', () => ({
  FIREFOX_EVENT_PAGE: true,
  APPROVAL_EVENT: 'PALI_APPROVAL_EVENT',
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('components/index', () => ({
  PageActionFooter: ({ children, error }: any) => (
    <div>
      {error && <p role="alert">{error}</p>}
      {children}
    </div>
  ),
  Button: jest.requireActual('components/Button').Button,
}));

const address = 'sys1z' + 'q'.repeat(58);
const review = {
  title: 'Bridge SYS to Syscoin',
  description: 'This rotates the owner.',
  rows: [
    { label: 'Receiving address', value: address },
    { label: 'Maximum fee', value: '0.00025 SYS' },
  ],
  button: 'Send SYS',
};
const command = jest.fn();
beforeEach(() => {
  mockEventName = 'eth_sendTransaction';
  command
    .mockReset()
    .mockImplementationOnce((_message, reply) => reply({ view: review }));
  Object.defineProperty(globalThis, 'chrome', {
    value: { runtime: { sendMessage: command } },
    configurable: true,
  });
  jest.spyOn(window, 'close').mockImplementation(jest.fn());
});
afterEach(() => jest.restoreAllMocks());

async function open() {
  render(<NevmFrame />);
  expect(screen.getByText('https://bridge.invalid')).toBeInTheDocument();
  const button = screen.getByText('Review');
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText('sentry.walletPassword'), {
    target: { value: 'fixture' },
  });
  fireEvent.click(button);
  expect(await screen.findByText(address)).toBeInTheDocument();
  expect(screen.getByText('0.00025 SYS')).toBeInTheDocument();
  expect(screen.queryByLabelText('sentry.walletPassword')).toBeNull();
  expect(command).toHaveBeenCalledTimes(1);
  expect(command.mock.calls[0][0].command).toEqual({
    kind: 'unlock',
    password: 'fixture',
  });
}

it('unlocks for review only and cancels without confirming', async () => {
  await open();
  fireEvent.click(screen.getByText('buttons.cancel'));
  expect(window.close).toHaveBeenCalledTimes(1);
  expect(command).toHaveBeenCalledTimes(1);
});
it('the second click sends a bound confirmation with no transaction or password', async () => {
  command.mockImplementationOnce((_message, reply) =>
    reply({ approved: true })
  );
  await open();
  fireEvent.click(screen.getByText('Send SYS'));
  await waitFor(() => expect(window.close).toHaveBeenCalledTimes(1));
  expect(command.mock.calls[1][0]).toEqual({
    type: 'PALI_APPROVAL_EVENT',
    waitForReply: true,
    eventName: 'eth_sendTransaction.https://bridge.invalid',
    approvalId: 'worker-request',
    command: { kind: 'approve' },
  });
});
it.each(['eth_sendTransaction', 'wallet_sendCalls'])(
  'leaves ambiguous %s submission visible and prevents a retry',
  async (method) => {
    mockEventName = method;
    command.mockImplementationOnce((_message, reply) =>
      reply({ failed: true, uncertain: true })
    );
    await open();
    fireEvent.click(screen.getByText('Send SYS'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Submission status unknown'
    );
    expect(screen.queryByText('Send SYS')).toBeNull();
    expect(window.close).not.toHaveBeenCalled();
  }
);

it('shows the exact text after unlocking and needs a separate signature click', async () => {
  mockEventName = 'personal_sign';
  const message = 'My   statement 42';
  command
    .mockReset()
    .mockImplementationOnce((_message, reply) =>
      reply({
        view: {
          title: 'Sign in with your Frame account',
          description: 'No transaction.',
          rows: [{ label: 'Message', value: message }],
          button: 'Sign message',
        },
      })
    )
    .mockImplementationOnce((_message, reply) => reply({ approved: true }));
  render(<NevmFrame />);
  expect(screen.getByText('Review a Frame signature')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('sentry.walletPassword'), {
    target: { value: 'fixture' },
  });
  fireEvent.click(screen.getByText('Review'));
  const sign = await screen.findByText('Sign message');
  expect(sign).toHaveClass('bg-button-primary');
  expect(screen.getByText('buttons.cancel')).toHaveClass('bg-button-secondary');
  expect(screen.getByText('Message').nextElementSibling?.textContent).toBe(
    message
  );
  expect(command).toHaveBeenCalledTimes(1);
  fireEvent.click(sign);
  await waitFor(() => expect(window.close).toHaveBeenCalledTimes(1));
  expect(command.mock.calls[1][0].command).toEqual({ kind: 'approve' });
});
