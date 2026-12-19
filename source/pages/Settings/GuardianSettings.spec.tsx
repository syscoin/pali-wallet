/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

import * as network from '../../shared/guardianNetworkConfig';

import GuardianSettings from './GuardianSettings';

const wallet = () => ({
  vault: {
    activeAccount: { id: 0, type: 'HDAccount' },
    accounts: { HDAccount: { 0: { id: 0, address: '0xabc', xpub: 'public' } } },
    activeNetwork: {
      chainId: 5757,
      kind: 'ethereum',
      slip44: 60,
      url: 'https://rpc-zk.syscoin.org',
    },
  },
  vaultGlobal: { activeSlip44: 60 },
});
let mockState = wallet();
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState },
}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('components/Icon/Icon', () => ({ LoadingSvg: () => null }));
jest.mock('components/GuardianQr', () => ({}));
const mockPanel = jest.fn(({ initial }, onExit) => ({
  title: initial.title,
  actions: [{ label: 'Exit', run: onExit }],
}));
jest.mock('../../wallet/useGuardianPanel', () => ({
  useGuardianPanel: (...args: Parameters<typeof mockPanel>) =>
    mockPanel(...args),
}));

const connect = jest.fn();
const originalConnect = chrome.runtime.connect;
beforeEach(() => {
  chrome.runtime.connect = connect;
  mockState = wallet();
  window.history.replaceState(null, '', '/app.html#/settings/guardian');
  jest.clearAllMocks();
  jest.spyOn(network, 'guardianNetworkConfig').mockReturnValue({
    genesis: '0x' + '12'.repeat(32),
    url: 'https://rpc-zk.syscoin.org',
  });
});
afterEach(() => {
  chrome.runtime.connect = originalConnect;
  jest.restoreAllMocks();
});

const input = () =>
  screen.getByLabelText('localPasskey.password') as HTMLInputElement;
function unlock() {
  const port = {
    postMessage: jest.fn(),
    disconnect: jest.fn(),
    onMessage: { addListener: jest.fn(), removeListener: jest.fn() },
    onDisconnect: { addListener: jest.fn(), removeListener: jest.fn() },
  };
  connect.mockReturnValueOnce(port);
  fireEvent.change(input(), { target: { value: 'wallet password' } });
  fireEvent.click(screen.getByText('guardian.open'));
  expect(input().value).toBe('');
  expect(input().disabled).toBe(true);
  return {
    ...port,
    reply: (reply: object = { result: { title: 'Review' } }) =>
      act(async () => {
        port.onMessage.addListener.mock.calls[0][0]({ id: 1, ...reply });
      }),
  };
}

test('an unpinned deployment never asks for the wallet password', () => {
  jest.spyOn(network, 'guardianNetworkConfig').mockReturnValue(undefined);
  render(<GuardianSettings />);
  expect(screen.getByRole('status').textContent).toBe('guardian.notReady');
  expect(screen.queryByLabelText('localPasskey.password')).toBeNull();
  expect(connect).not.toHaveBeenCalled();
});

test('opens explicitly and closes on exit and lock without replaying any request', async () => {
  const view = render(<GuardianSettings />);
  expect(connect).not.toHaveBeenCalled();
  const port = unlock();
  expect(connect).toHaveBeenCalledWith({ name: 'pali-guardian-v1' });
  expect(port.postMessage).toHaveBeenCalledWith({
    id: 1,
    command: { kind: 'unlock', password: 'wallet password' },
  });
  await port.reply();
  const connection = mockPanel.mock.calls[0][0];
  view.rerender(<GuardianSettings />);
  expect(mockPanel.mock.calls.at(-1)?.[0]).toBe(connection);
  fireEvent.click(screen.getByText('Exit'));
  expect(port.disconnect).toHaveBeenCalledTimes(1);
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  expect(input().value).toBe('');
  const again = unlock();
  await again.reply();
  act(() => again.onDisconnect.addListener.mock.calls[0][0]());
  expect(screen.queryByText('Review')).toBeNull();
  expect(input().value).toBe('');
  expect(connect).toHaveBeenCalledTimes(2);
});

test('hiding the page or changing account retires a pending session', async () => {
  const view = render(<GuardianSettings />);
  const first = unlock();
  mockState.vault.accounts.HDAccount[0].xpub = 'another wallet';
  view.rerender(<GuardianSettings />);
  expect(first.disconnect).toHaveBeenCalledTimes(1);
  const second = unlock();
  await first.reply();
  expect(input().disabled).toBe(true);
  expect(mockPanel).not.toHaveBeenCalled();
  await second.reply();
  expect(screen.getByText('Review')).toBeDefined();
  jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  expect(second.disconnect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Review')).toBeNull();
  expect(input().value).toBe('');
});

test('a failed unlock discards credentials and raw errors, and leaving stops a retry', async () => {
  const view = render(<GuardianSettings />);
  const first = unlock();
  await first.reply({ error: 'sensitive details' });
  expect(screen.getByRole('alert').textContent).toBe('guardian.failed');
  expect(input().value).toBe('');
  expect(first.disconnect).toHaveBeenCalledTimes(1);
  const second = unlock();
  view.unmount();
  await second.reply();
  expect(second.disconnect).toHaveBeenCalledTimes(1);
  expect(mockPanel).not.toHaveBeenCalled();
});

test.each([
  ['/external.html', 'HDAccount', 'https://rpc-zk.syscoin.org'],
  [
    '/app.html?externalRoute=connect',
    'HDAccount',
    'https://rpc-zk.syscoin.org',
  ],
  ['/app.html', 'Imported', 'https://rpc-zk.syscoin.org'],
  ['/app.html', 'HDAccount', 'https://untrusted.invalid'],
])('refuses a password prompt on %s for %s at %s', (path, type, url) => {
  window.history.replaceState(null, '', path + '#/settings/guardian');
  mockState.vault.activeAccount.type = type;
  mockState.vault.activeNetwork.url = url;
  render(<GuardianSettings />);
  expect(screen.getByRole('status').textContent).toBe('guardian.unavailable');
  expect(screen.queryByLabelText('localPasskey.password')).toBeNull();
  expect(connect).not.toHaveBeenCalled();
});

test('Guardian Send only prefills the freshly unlocked session, never requests a signature', async () => {
  const payment = {
    asset: 'zkSYS' as const,
    recipient: '0x' + '12'.repeat(20),
    amount: '0.123456789012345678',
  };
  render(<GuardianSettings payment={payment} />);
  const port = unlock();
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  await port.reply({ result: { rev: 4 } });
  expect(port.postMessage).toHaveBeenLastCalledWith({
    id: 2,
    command: { ...payment, op: 'compose', rev: 4 },
  });
  await port.reply({ id: 2, result: { title: 'Send zkSYS' } });
  expect(screen.getByText('Send zkSYS')).toBeDefined();
  expect(port.postMessage).toHaveBeenCalledTimes(2);
});
