/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

import { GuardianPanel } from './GuardianPanel';
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));
jest.mock('../../components/Icon/Icon', () => ({
  Icon: () => null,
  RightOutlined: () => null,
  LoadingSvg: () => null,
}));
jest.mock('../../components/GuardianQr', () => ({
  GuardianQrDisplay: () => <span>QR</span>,
  GuardianQrInput: () => null,
}));
test('preserves field focus and exact amounts and disables interaction while reviewing', () => {
  const run = jest.fn(),
    change = jest.fn(),
    back = jest.fn();
  const address = '0x' + 'ab'.repeat(20);
  const model = {
    back,
    title: 'Guardian',
    badge: 'Protected',
    rows: [
      { label: 'Recipient', value: address },
      { label: 'Amount', value: '1.000000000000000001 SYS', emphasis: true },
    ],
    choices: [{ label: 'Wallet B', detail: address, selected: true, run }],
    actions: [{ label: 'Review', run }],
    display: {
      frames: ['PG1:x'],
      isCurrent: () => true,
      label: 'Code',
      next: 'Next',
      previous: 'Back',
    },
  };
  const field = {
    id: 'amount',
    label: 'Amount to send',
    change,
    numeric: true,
    hint: 'In SYS',
    value: '1',
  };
  const secret = {
    id: 'password',
    label: 'Password',
    value: '',
    change,
    secret: true,
    multiline: true,
  };
  const v = render(
    <GuardianPanel view={{ ...model, fields: [field, secret] }} />
  );
  const input = screen.getByLabelText(field.label);
  input.focus();
  fireEvent.change(input, { target: { value: '1.1' } });
  expect(change).toHaveBeenCalledWith('1.1');
  v.rerender(
    <GuardianPanel
      view={{
        ...model,
        fields: [{ ...field, value: '1.1' }, secret],
        notice: 'Ready',
      }}
    />
  );
  expect(document.activeElement).toBe(input);
  expect(screen.getByLabelText(secret.label).getAttribute('type')).toBe(
    'password'
  );
  expect(screen.getByText('1.000000000000000001 SYS')).toBeDefined();
  expect(screen.getAllByText(address)).toHaveLength(2);
  expect(screen.getByText('QR')).toBeDefined();
  fireEvent.click(
    screen.getByRole('button', { name: /Wallet B/, pressed: true })
  );
  fireEvent.click(screen.getByText('Review'));
  expect(run).toHaveBeenCalledTimes(2);
  v.rerender(
    <GuardianPanel
      view={{ ...model, fields: [field], busy: true, error: 'Review changed' }}
    />
  );
  expect(screen.getByRole('alert').textContent).toBe('Review changed');
  expect(screen.queryByText('QR')).toBeNull();
  expect(
    (screen.getByLabelText(field.label) as HTMLInputElement).disabled
  ).toBe(true);
  for (const button of screen.getAllByRole('button')) fireEvent.click(button);
  expect(back).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledTimes(2);
});

test('keeps the review visible and groups only secondary verification data', () => {
  const recipient = '0x' + 'a9'.repeat(20);
  const commitment = '0x' + 'cc'.repeat(32);
  const values = ['1.000000000000000001 SYS', recipient, commitment];
  const rows = [
    { label: 'Amount', value: values[0], emphasis: true },
    { label: 'Recipient', value: recipient, emphasis: true, technical: true },
    { label: 'Confirm this key', value: commitment },
    { label: 'Digest', value: '0x' + 'b1'.repeat(32), technical: true },
    { label: 'Proof ID', value: '0x' + 'ab'.repeat(32), technical: true },
  ];
  const view = { title: 'Review', rows, actions: [], rev: 1 };
  const { rerender } = render(<GuardianPanel view={view} />);
  const details = () =>
    screen.getByText('guardianControls.details').closest('details');
  expect(details()?.open).toBe(false);
  for (const value of values)
    expect(screen.getByText(value).closest('details')).toBeNull();
  for (const { value } of rows.slice(3))
    expect(screen.getByText(value).closest('details')).toBe(details());
  fireEvent.click(screen.getByText('guardianControls.details'));
  expect(details()?.open).toBe(true);
  rerender(<GuardianPanel view={{ ...view, busy: true }} />);
  expect(details()?.open).toBe(true);
  rerender(<GuardianPanel view={{ ...view, rev: 2 }} />);
  expect(details()?.open).toBe(false);
  rerender(
    <GuardianPanel
      view={{ title: 'Wallet', rows: rows.slice(0, 3), actions: [] }}
    />
  );
  expect(screen.queryByText('guardianControls.details')).toBeNull();
});

test('keeps a single tab stop per menu item, including descriptions and disabled state', async () => {
  const user = userEvent.setup();
  const run = jest.fn();
  const detail = 'Choose a second key or set a delay for all payments.';
  const actions = [
    { label: 'Send', run },
    { label: 'Protection', detail, style: 'menu' as const, run },
    { label: 'Recovery', style: 'menu' as const, run, disabled: true },
    { label: 'Exit', style: 'link' as const, run },
  ];
  const { rerender } = render(
    <GuardianPanel view={{ title: 'Guardian', actions }} />
  );
  const buttons = screen.getAllByRole('button');
  expect(buttons).toHaveLength(4);
  const menu = screen.getByRole('button', {
    name: 'Protection',
    description: detail,
  });
  expect(menu).toBe(buttons[1]);
  expect(screen.getByRole('button', { name: 'Exit' })).toBe(buttons[3]);
  buttons[0].focus();
  await user.tab();
  expect(document.activeElement).toBe(menu);
  await user.keyboard('{Enter}');
  await user.tab();
  expect(document.activeElement).toBe(buttons[3]);
  fireEvent.click(buttons[2]);
  expect(run).toHaveBeenCalledTimes(1);
  rerender(<GuardianPanel view={{ title: 'Guardian', actions, busy: true }} />);
  fireEvent.click(menu);
  expect(run).toHaveBeenCalledTimes(1);
});
