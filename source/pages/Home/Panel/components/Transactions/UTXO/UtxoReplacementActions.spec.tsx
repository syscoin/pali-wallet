/** @jest-environment jsdom */

import '@testing-library/jest-dom';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { getWalletBrowserTabId } from 'pages/Send/hardwareSendDraft';
import { controllerEmitter } from 'scripts/Background/controllers/controllerEmitter';

import { UtxoReplacementActions } from './UtxoReplacementActions';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('pages/Send/hardwareSendDraft', () => ({
  getWalletBrowserTabId: jest.fn(),
}));
jest.mock('scripts/Background/controllers/controllerEmitter', () => ({
  controllerEmitter: jest.fn(),
}));

const original = 'ab'.repeat(32);
const replacement = 'cd'.repeat(32);
const mockEmitter = jest.mocked(controllerEmitter);
const originalResizeObserver = globalThis.ResizeObserver;

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  };
});
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});
beforeEach(() => mockEmitter.mockReset());

it('reviews exact cancellation outputs and checks the replacement after an uncertain submission', async () => {
  const user = userEvent.setup();
  mockEmitter
    .mockResolvedValueOnce({ cancel: true, speedUp: true })
    .mockResolvedValueOnce({
      kind: 'cancel',
      id: 'review-id',
      validForMs: 90_000,
      previousFeeSatoshis: '1000',
      feeSatoshis: '1500',
      outputs: [{ address: 'wallet-output', amountSatoshis: '75000' }],
    })
    .mockRejectedValueOnce({
      transactionNotBroadcast: false,
      txid: replacement,
    })
    .mockResolvedValueOnce('confirmed');

  render(<UtxoReplacementActions txid={original} currency="SYS" />);
  await user.click(
    await screen.findByRole('button', { name: 'header.cancelTx' })
  );

  const dialog = within(
    await screen.findByRole('dialog', { name: 'header.cancelTx' })
  );
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(
    dialog.getByText('transactions.utxoReplacement.cancelDescription')
  ).toBeVisible();
  expect(dialog.getByText('send.networkFee')).toBeVisible();
  expect(dialog.getByText('0.000015 SYS')).toBeVisible();
  expect(dialog.getByText(original)).not.toBeVisible();
  expect(dialog.getByText('wallet-output')).not.toBeVisible();
  await user.click(dialog.getByText('send.details'));
  expect(dialog.getByText(original)).toBeVisible();
  expect(dialog.getByText('0.00001 SYS')).toBeVisible();
  expect(dialog.getByText('0.00075 SYS')).toBeVisible();
  expect(dialog.getByText('wallet-output')).toBeVisible();
  expect(mockEmitter.mock.calls.map(([method]) => method[1])).toEqual([
    'getUtxoReplacementActions',
    'prepareUtxoReplacement',
  ]);
  await user.click(dialog.getByRole('button', { name: 'buttons.confirm' }));
  expect(mockEmitter).toHaveBeenNthCalledWith(
    3,
    ['wallet', 'confirmUtxoReplacement'],
    ['review-id'],
    65_000,
    false
  );
  expect(
    await screen.findByText('transactions.utxoReplacement.unknown')
  ).toBeVisible();
  expect(screen.getByText(replacement)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'header.speedUp' })).toBeNull();
  await user.click(
    screen.getByRole('button', {
      name: 'transactions.utxoReplacement.checkStatus',
    })
  );
  expect(mockEmitter).toHaveBeenNthCalledWith(
    4,
    ['wallet', 'checkRetainedUtxoTransfer'],
    [replacement],
    15_000,
    false
  );
  expect(await screen.findByText('send.confirmed')).toBeVisible();
});

it('shows the exact Speed Up fee before confirmation and discards an abandoned review', async () => {
  const user = userEvent.setup();
  mockEmitter
    .mockResolvedValueOnce({ speedUp: true })
    .mockResolvedValueOnce({
      kind: 'speed-up',
      id: 'review-id',
      validForMs: 90_000,
      previousFeeSatoshis: '1000',
      feeSatoshis: '2049',
      outputs: [{ address: 'recipient-output', amountSatoshis: '75000' }],
    })
    .mockResolvedValueOnce(undefined);

  render(<UtxoReplacementActions txid={original} currency="SYS" />);
  await user.click(
    await screen.findByRole('button', { name: 'header.speedUp' })
  );
  const dialog = within(
    await screen.findByRole('dialog', { name: 'header.speedUp' })
  );
  expect(
    dialog.getByText('transactions.utxoReplacement.speedUpDescription')
  ).toBeVisible();
  expect(dialog.getByText('0.00002049 SYS')).toBeVisible();
  expect(dialog.getByText('recipient-output')).not.toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'buttons.cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mockEmitter.mock.calls.map(([method]) => method[1])).toEqual([
    'getUtxoReplacementActions',
    'prepareUtxoReplacement',
    'discardUtxoReplacement',
  ]);
  expect(mockEmitter).toHaveBeenLastCalledWith(
    ['wallet', 'discardUtxoReplacement'],
    ['review-id'],
    10_000,
    false
  );
});

it('opens a hardware transaction in a standalone wallet tab without preparing or signing', async () => {
  const user = userEvent.setup();
  jest.mocked(getWalletBrowserTabId).mockResolvedValueOnce(undefined);
  mockEmitter.mockResolvedValueOnce({
    cancel: true,
    speedUp: true,
    hardware: true,
  });
  const create = jest.fn((_options, callback: (tab: { id: number }) => void) =>
    callback({ id: 7 })
  );
  const previous = globalThis.chrome;
  globalThis.chrome = {
    ...previous,
    runtime: {
      ...previous.runtime,
      getURL: (path) => `chrome-extension://pali-extension/${path}`,
    },
    tabs: { ...previous.tabs, create },
  } as unknown as typeof chrome;
  try {
    render(<UtxoReplacementActions txid={original} currency="SYS" />);
    await user.click(
      await screen.findByRole('button', { name: 'send.openWalletTab' })
    );
    expect(create).toHaveBeenCalledWith(
      {
        url: `chrome-extension://pali-extension/app.html#/home/details?utxoTxid=${original}`,
      },
      expect.any(Function)
    );
    expect(mockEmitter.mock.calls.map(([method]) => method[1])).toEqual([
      'getUtxoReplacementActions',
    ]);
  } finally {
    globalThis.chrome = previous;
  }
});

it('opens the same fee review from a scoped Activity row menu without signing early', async () => {
  const user = userEvent.setup();
  const scope = { account: 'account-a', network: 'network-a' };
  const alert = { success: jest.fn(), info: jest.fn(), error: jest.fn() };
  mockEmitter
    .mockResolvedValueOnce({ cancel: false, speedUp: true })
    .mockResolvedValueOnce({
      kind: 'speed-up',
      id: 'row-review',
      validForMs: 90_000,
      previousFeeSatoshis: '1000',
      feeSatoshis: '1500',
      outputs: [],
    })
    .mockResolvedValueOnce({ txid: replacement });
  render(
    <UtxoReplacementActions
      txid={original}
      currency="SYS"
      menu={{ alert, scope, onDetails: jest.fn() }}
    />
  );
  expect(mockEmitter).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole('button', { name: 'transactions.transactionOptions' })
  );
  await user.click(
    await screen.findByRole('menuitem', { name: 'header.speedUp' })
  );
  const dialog = within(
    await screen.findByRole('dialog', { name: 'header.speedUp' })
  );
  expect(dialog.getByText('0.000015 SYS')).toBeVisible();
  expect(mockEmitter).toHaveBeenLastCalledWith(
    ['wallet', 'prepareUtxoReplacement'],
    [original, 'speed-up', scope],
    35_000,
    false,
    { signal: expect.any(AbortSignal) }
  );
  expect(mockEmitter).toHaveBeenCalledTimes(2);
  await user.click(dialog.getByRole('button', { name: 'buttons.confirm' }));
  expect(mockEmitter).toHaveBeenLastCalledWith(
    ['wallet', 'confirmUtxoReplacement'],
    ['row-review'],
    65_000,
    false
  );
  expect(alert.success).toHaveBeenCalledWith(
    'transactions.utxoReplacement.submitted',
    undefined,
    expect.any(Function)
  );
  expect(screen.queryByText(replacement)).toBeNull();
});

it.each(['leave Activity', 'open Explorer', 'switch account'])(
  'cancels an outstanding row preparation when the user chooses to %s',
  async (action) => {
    const user = userEvent.setup();
    const menu = {
      alert: { success: jest.fn(), info: jest.fn(), error: jest.fn() },
      scope: { account: 'account-a', network: 'network-a' },
      onDetails: jest.fn(),
      onExplorer: jest.fn(),
    };
    let finish!: (review: unknown) => void;
    mockEmitter
      .mockResolvedValueOnce({ cancel: true, speedUp: true })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValue(undefined);
    const node = (scope = menu.scope) => (
      <UtxoReplacementActions
        txid={original}
        currency="SYS"
        menu={{ ...menu, scope }}
      />
    );
    const view = render(node());
    const pencil = screen.getByRole('button', {
      name: 'transactions.transactionOptions',
    });
    await user.click(pencil);
    await user.click(
      await screen.findByRole('menuitem', { name: 'buttons.cancel' })
    );
    const signal = mockEmitter.mock.calls[1]?.[4]?.signal;
    expect(signal?.aborted).toBe(false);
    if (action === 'leave Activity') view.unmount();
    else if (action === 'switch account') {
      view.rerender(node({ ...menu.scope, account: 'account-b' }));
    } else {
      await user.click(pencil);
      await user.click(
        await screen.findByRole('menuitem', {
          name: 'transactions.seeOnBlockExplorer',
        })
      );
      expect(menu.onExplorer).toHaveBeenCalledTimes(1);
    }
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      finish({ id: 'stale-review' });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(menu.alert.error).not.toHaveBeenCalled();
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'discardUtxoReplacement'],
      ['stale-review'],
      10_000,
      false
    );
  }
);

it.each([
  [
    true,
    'UTXO_SUBMISSION_NOT_DISPATCHED',
    'transactions.utxoReplacement.unavailable',
  ],
  [false, 'UTXO_SUBMISSION_UNKNOWN', 'transactions.replay.unknown'],
  [false, 'UTXO_SUBMISSION_RATE_LIMITED', 'transactions.replay.rateLimited'],
] as const)(
  'reports a failed row submission by toast and permits retry only when it was not broadcast (%s)',
  async (transactionNotBroadcast, code, key) => {
    const user = userEvent.setup();
    const alert = { success: jest.fn(), info: jest.fn(), error: jest.fn() };
    mockEmitter
      .mockResolvedValueOnce({ cancel: true, speedUp: false })
      .mockResolvedValueOnce({
        kind: 'cancel',
        id: 'row-review',
        validForMs: 90_000,
        previousFeeSatoshis: '1000',
        feeSatoshis: '1500',
        outputs: [],
      })
      .mockRejectedValueOnce({
        transactionNotBroadcast,
        code,
        txid: replacement,
      })
      .mockResolvedValueOnce({ cancel: true, speedUp: false });
    render(
      <UtxoReplacementActions
        txid={original}
        currency="SYS"
        menu={{
          alert,
          scope: { account: 'account', network: 'network' },
          onDetails: jest.fn(),
        }}
      />
    );
    const pencil = screen.getByRole('button', {
      name: 'transactions.transactionOptions',
    });
    await user.click(pencil);
    await user.click(
      await screen.findByRole('menuitem', { name: 'buttons.cancel' })
    );
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'buttons.confirm',
      })
    );
    expect(screen.queryByText(replacement)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    if (transactionNotBroadcast) {
      expect(alert.error).toHaveBeenCalledWith(
        key,
        undefined,
        expect.any(Function)
      );
      await user.click(pencil);
      expect(
        await screen.findByRole('menuitem', { name: 'buttons.cancel' })
      ).toBeVisible();
    } else {
      expect(alert.info).toHaveBeenCalledWith(
        code === 'UTXO_SUBMISSION_RATE_LIMITED'
          ? `${key}\nsend.transactionId: ${replacement}`
          : key,
        code === 'UTXO_SUBMISSION_RATE_LIMITED'
          ? expect.objectContaining({ closeOnClick: false })
          : undefined,
        expect.any(Function)
      );
      await user.click(pencil);
      expect(
        screen.queryByRole('menuitem', { name: 'buttons.cancel' })
      ).toBeNull();
      expect(mockEmitter).toHaveBeenCalledTimes(3);
    }
  }
);
