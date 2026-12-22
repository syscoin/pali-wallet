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

import SentryKeys from './SentryKeys';

const mockEmitter = jest.fn();
let mockState: any;
jest.mock('react-redux', () => ({
  useSelector: (selector: any) => selector(mockState),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) =>
      key.startsWith('sentry.')
        ? key
            .split('.')
            .reduce((value: any, part: string) => value?.[part], mockEnglish) ||
          key
        : key,
  }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockEmitter }),
}));
jest.mock('components/index', () => ({
  Icon: () => null,
  PageActionFooter: ({ children, error }: any) => (
    <div>
      {error && <p role="alert">{error}</p>}
      {children}
    </div>
  ),
  Button: ({ children, loading, ...props }: any) => (
    <button {...props} aria-busy={loading}>
      {children}
    </button>
  ),
}));
const settings = {
  network: 'testnet',
  serviceUrl: 'https://nodes.test',
  maxFeeSatoshis: '100000',
  keys: [],
};
beforeEach(() => {
  jest.clearAllMocks();
  mockState = {
    vault: {
      activeAccount: { id: 0, type: 'HDAccount' },
      activeNetwork: {
        kind: 'syscoin',
        chainId: 5700,
        label: 'Syscoin Testnet',
      },
    },
    vaultGlobal: { activeSlip44: 1 },
  };
  mockEmitter.mockResolvedValue(settings);
});
it('creates a canonical owner using local authentication', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Create SHRINCS owner key' })
  );
  expect(screen.queryByLabelText('Sentry private key (hex)')).toBeNull();
  const save = screen.getByRole('button', { name: 'buttons.save' });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'fixture' },
  });
  fireEvent.click(save);
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'generateSentryOwner'],
      [{ label: 'SHRINCS owner', password: 'fixture' }],
      180000,
      false
    )
  );
});

it('requires explicit backup acknowledgement and local reauthentication for a key import', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.change(screen.getByLabelText('Key label'), {
    target: { value: 'Local operator' },
  });
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '11'.repeat(48) },
  });
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  expect(
    screen
      .getByRole('button', { name: 'buttons.import' })
      .hasAttribute('disabled')
  ).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'importSentryKey'],
      [
        {
          role: 'operator',
          scheme: 'shrincs-sha256',
          label: 'Local operator',
          secretKey: '11'.repeat(48),
          password: 'synthetic-password',
        },
      ],
      180000,
      false
    )
  );
  await screen.findByText('Operator key imported securely.');
  expect(screen.queryByDisplayValue('synthetic-password')).toBeNull();
  expect(screen.queryByDisplayValue('11'.repeat(48))).toBeNull();
});

it('imports one reviewed batch with optional labels and one explicit backup acknowledgement', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Batch import' }));
  const text = `First node | ${'11'.repeat(48)}\nSecond node | ${'22'.repeat(
    48
  )}`;
  fireEvent.change(screen.getByLabelText('Sentry keys (one per line)'), {
    target: { value: text },
  });
  expect(screen.queryByLabelText('Sentry private key (hex)')).toBeNull();
  expect(screen.getByText('1. First node')).toBeInTheDocument();
  expect(screen.getByText('2. Second node')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  expect(screen.getByRole('button', { name: 'buttons.import' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'importSentryKeys'],
      [
        {
          role: 'operator',
          scheme: 'shrincs-sha256',
          password: 'synthetic-password',
          entries: [
            { label: 'First node', secretKey: '11'.repeat(48) },
            { label: 'Second node', secretKey: '22'.repeat(48) },
          ],
        },
      ],
      180000,
      false
    )
  );
  await waitFor(() => expect(screen.queryByDisplayValue(text)).toBeNull());
  expect(screen.queryByDisplayValue('synthetic-password')).toBeNull();
});

it('invalidates the whole-batch acknowledgement on edits and never submits invalid lines', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Batch import' }));
  const input = screen.getByLabelText('Sentry keys (one per line)');
  fireEvent.change(input, { target: { value: '11'.repeat(48) } });
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByRole('checkbox')).toBeChecked();
  fireEvent.change(input, {
    target: { value: `${'11'.repeat(48)}\nBad | invalid-secret` },
  });
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByRole('alert')).toHaveTextContent('enter a complete key');
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'pw' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByRole('button', { name: 'buttons.import' })).toBeDisabled();
  expect(
    mockEmitter.mock.calls.some(([method]) => method[1] === 'importSentryKeys')
  ).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Single key' }));
  expect(screen.queryByDisplayValue('invalid-secret')).toBeNull();
  expect(screen.getByRole('checkbox')).not.toBeChecked();
});

it('keeps an uncommitted batch editable after a rejected key and requires fresh approval', async () => {
  let imports = 0;
  mockEmitter.mockImplementation((methods) => {
    if (methods[1] === 'importSentryKeys' && ++imports === 1)
      return Promise.reject(new Error('Key 2: invalid key'));
    return Promise.resolve(settings);
  });
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Batch import' }));
  const text = `First | ${'11'.repeat(48)}\nSecond | ${'00'.repeat(48)}`;
  const input = screen.getByLabelText('Sentry keys (one per line)');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Show private keys' }));
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'pw' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  await screen.findByText('Key 2: invalid key');
  expect(input).toHaveValue(text);
  expect(screen.getByLabelText('Wallet password')).toHaveValue('');
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(
    screen.getByRole('button', { name: 'Show private keys' })
  ).toBeVisible();
  fireEvent.change(input, {
    target: { value: text.replace('00'.repeat(48), '22'.repeat(48)) },
  });
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'pw' },
  });
  expect(screen.getByRole('button', { name: 'buttons.import' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  await waitFor(() =>
    expect(screen.queryByLabelText('Sentry keys (one per line)')).toBeNull()
  );
  expect(imports).toBe(2);
});

it('clears a committed batch even when the following settings refresh fails', async () => {
  let loads = 0;
  mockEmitter.mockImplementation((methods) => {
    if (methods[1] === 'getSentrySettings' && ++loads > 1)
      return Promise.reject(new Error('Refresh failed'));
    return Promise.resolve(settings);
  });
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Batch import' }));
  fireEvent.change(screen.getByLabelText('Sentry keys (one per line)'), {
    target: { value: '11'.repeat(48) },
  });
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'pw' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  await screen.findByText(mockEnglish.sentry.unableToLoadSentrySettings);
  expect(screen.getByText(mockEnglish.sentry.batchImported)).toBeVisible();
  expect(screen.queryByLabelText('Sentry keys (one per line)')).toBeNull();
  expect(screen.queryByLabelText('Wallet password')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Import Sentry key' })
  ).toBeVisible();
  expect(
    mockEmitter.mock.calls.filter(
      ([method]) => method[1] === 'importSentryKeys'
    )
  ).toHaveLength(1);
});

it('invalidates single-key backup acknowledgement when its label changes', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Key label'), {
    target: { value: 'Changed label' },
  });
  expect(screen.getByRole('checkbox')).not.toBeChecked();
});

it.each(['same-row', 'cross-row'])(
  'hides private keys misplaced in %s preview labels until corrected',
  async (kind) => {
    render(<SentryKeys />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Import Sentry key' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Batch import' }));
    const first = '11'.repeat(48);
    const second = '22'.repeat(48);
    const input = screen.getByLabelText('Sentry keys (one per line)');
    fireEvent.change(input, {
      target: {
        value: `${
          kind === 'same-row' ? first : second
        } | ${first}\nBeta | ${second}`,
      },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('private keys');
    const preview = screen
      .queryAllByRole('listitem')
      .map((item) => item.textContent)
      .join(' ');
    expect(preview).not.toContain(first);
    expect(preview).not.toContain(second);
    expect(input.className).toContain('[-webkit-text-security:disc]');
    fireEvent.change(screen.getByLabelText('Wallet password'), {
      target: { value: 'pw' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(
      screen.getByRole('button', { name: 'buttons.import' })
    ).toBeDisabled();
    expect(
      mockEmitter.mock.calls.some(
        ([method]) => method[1] === 'importSentryKeys'
      )
    ).toBe(false);
    fireEvent.change(input, {
      target: { value: `Alpha | ${first}\nBeta | ${second}` },
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(
      screen.getByRole('button', { name: 'buttons.import' })
    ).toBeEnabled();
  }
);
it('requires a fresh backup acknowledgement for each consecutive import', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.change(screen.getByLabelText('Key label'), {
    target: { value: 'First operator' },
  });
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '11'.repeat(48) },
  });
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  await screen.findByText('Operator key imported securely.');

  fireEvent.click(screen.getByRole('button', { name: 'Import Sentry key' }));
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(
    false
  );
  fireEvent.change(screen.getByLabelText('Key label'), {
    target: { value: 'Second operator' },
  });
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '22'.repeat(48) },
  });
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  expect(screen.getByRole('button', { name: 'buttons.import' })).toBeDisabled();
  expect(
    mockEmitter.mock.calls.filter(([method]) => method[1] === 'importSentryKey')
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  await waitFor(() =>
    expect(
      mockEmitter.mock.calls.filter(
        ([method]) => method[1] === 'importSentryKey'
      )
    ).toHaveLength(2)
  );
});

it('invalidates backup acknowledgement when the private key changes', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '11'.repeat(48) },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '22'.repeat(48) },
  });
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(
    false
  );
});
it('does not leak or reuse secret draft when wallet account/network scope changes', async () => {
  const view = render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '22'.repeat(48) },
  });
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-secret' },
  });
  mockState.vault.activeAccount = { id: 1, type: 'HDAccount' };
  view.rerender(<SentryKeys />);
  await screen.findByRole('button', { name: 'Import Sentry key' });
  expect(screen.queryByDisplayValue('synthetic-secret')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Import Sentry key' }));
  expect(
    (screen.getByLabelText('Sentry private key (hex)') as HTMLInputElement)
      .value
  ).toBe('');
});
it('clears secret drafts when replacing a wallet with the same account id and network', async () => {
  mockState.vault.accounts = { HDAccount: { 0: { xpub: 'first-vault' } } };
  const view = render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '22'.repeat(48) },
  });
  mockState.vault.accounts.HDAccount[0].xpub = 'second-vault';
  view.rerender(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  expect(
    (screen.getByLabelText('Sentry private key (hex)') as HTMLInputElement)
      .value
  ).toBe('');
});

it('keeps removal local and shows that registration/collateral are not removed', async () => {
  mockEmitter.mockResolvedValue({
    ...settings,
    keys: [
      {
        id: 'key-1',
        label: 'Node one',
        role: 'operator',
        scheme: 'bls-basic',
        publicKey: 'aa'.repeat(48),
      },
    ],
  });
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Remove local key' })
  );
  expect(
    screen.getByText(
      /does not revoke the operator on-chain or release collateral/
    )
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'buttons.remove' }));
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'removeSentryKey'],
      [{ id: 'key-1', password: 'synthetic-password' }],
      30000,
      false
    )
  );
});
it('identifies the exact selected key beside the final removal password', async () => {
  const firstPublicKey = 'aa'.repeat(48);
  const secondPublicKey = '02' + 'bb'.repeat(32);
  mockEmitter.mockResolvedValue({
    ...settings,
    keys: [
      {
        id: 'key-one',
        label: 'Other operator',
        role: 'operator',
        scheme: 'bls-basic',
        publicKey: firstPublicKey,
      },
      {
        id: 'key-two',
        label: 'Voting key to remove',
        role: 'voting',
        scheme: 'secp256k1',
        publicKey: secondPublicKey,
      },
    ],
  });
  render(<SentryKeys />);
  fireEvent.click(
    (await screen.findAllByRole('button', { name: 'Remove local key' }))[1]
  );
  expect(screen.getByText('Voting key to remove')).toBeVisible();
  expect(screen.getByText(/secp256k1.*Voting/)).toBeVisible();
  expect(screen.getByText(secondPublicKey)).toBeVisible();
  expect(screen.queryByText(firstPublicKey)).toBeNull();
  expect(screen.getByLabelText('Wallet password')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'buttons.remove' }));
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'removeSentryKey'],
      [{ id: 'key-two', password: 'synthetic-password' }],
      30000,
      false
    )
  );
});
it('never loads Sentry settings on an EVM chain sharing the testnet chain id', async () => {
  mockState.vault.activeNetwork.kind = 'ethereum';
  render(<SentryKeys />);
  await act(async () => undefined);
  expect(screen.getByText(/Switch to Syscoin/)).toBeTruthy();
  expect(mockEmitter).not.toHaveBeenCalled();
});

it('retires a pending old-account import without disabling the new account form', async () => {
  let finishOld!: () => void;
  const delayed = new Promise<void>((resolve) => {
    finishOld = resolve;
  });
  mockEmitter.mockImplementation((methods) =>
    methods[1] === 'importSentryKey' ? delayed : Promise.resolve(settings)
  );
  const view = render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.change(screen.getByLabelText('Key label'), {
    target: { value: 'Old node' },
  });
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '11'.repeat(48) },
  });
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'old-password' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  expect(
    screen
      .getByRole('button', { name: 'buttons.import' })
      .hasAttribute('disabled')
  ).toBe(true);
  mockState.vault.activeAccount = { id: 2, type: 'HDAccount' };
  view.rerender(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  expect(
    (screen.getByLabelText('Wallet password') as HTMLInputElement).disabled
  ).toBe(false);
  fireEvent.change(screen.getByLabelText('Sentry private key (hex)'), {
    target: { value: '22'.repeat(48) },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  await act(async () => finishOld());
  expect(screen.queryByText('Operator key imported securely.')).toBeNull();
  expect(
    (screen.getByLabelText('Wallet password') as HTMLInputElement).value
  ).toBe('');
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  expect(
    (screen.getByLabelText('Sentry private key (hex)') as HTMLInputElement)
      .value
  ).toBe('22'.repeat(48));
});

it('keeps owner and operator key schemes distinct', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.change(screen.getByLabelText('Key role'), {
    target: { value: 'owner' },
  });
  expect((screen.getByLabelText('Key type') as HTMLSelectElement).value).toBe(
    'shrincs-sha256'
  );
  expect(
    screen.queryByRole('option', { name: 'BLS (Basic scheme)' })
  ).toBeNull();
  fireEvent.change(screen.getByLabelText('Key role'), {
    target: { value: 'operator' },
  });
  expect((screen.getByLabelText('Key type') as HTMLSelectElement).value).toBe(
    'shrincs-sha256'
  );
  expect(
    screen.getByRole('option', { name: 'BLS (Basic scheme)' })
  ).toBeVisible();
});

it('imports the complete owner-bound Core collateral backup without exposing it in the review', async () => {
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Import Sentry key' })
  );
  fireEvent.change(screen.getByLabelText('Key role'), {
    target: { value: 'collateral' },
  });
  expect(screen.getByLabelText('Key type')).toHaveValue('shrincs-sha256');
  const backup = 'syspqkey2:5350514b020204' + 'ac'.repeat(148);
  const field = screen.getByLabelText(mockEnglish.sentry.coldBackup);
  expect(field).toHaveAttribute('type', 'password');
  expect((field as HTMLInputElement).maxLength).toBeGreaterThan(backup.length);
  fireEvent.change(field, { target: { value: backup } });
  fireEvent.change(screen.getByLabelText('Key label'), {
    target: { value: 'Cold' },
  });
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'fixture' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.import' }));
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'importSentryKey'],
      [
        {
          role: 'collateral',
          scheme: 'shrincs-sha256',
          secretKey: backup,
          password: 'fixture',
          label: 'Cold',
        },
      ],
      180000,
      false
    )
  );
  expect(screen.queryByText(backup)).toBeNull();
});

it('requires explicit stop-node acknowledgement and password before releasing only selected collateral', async () => {
  const reservation = {
    txid: 'ab'.repeat(32),
    vout: 1,
    proTxHash: 'cd'.repeat(32),
  };
  mockEmitter.mockResolvedValue({ ...settings, collateral: [reservation] });
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Remove wallet protection' })
  );
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'synthetic-password' },
  });
  expect(
    screen
      .getByRole('button', { name: 'Remove wallet protection' })
      .hasAttribute('disabled')
  ).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(
    screen.getByRole('button', { name: 'Remove wallet protection' })
  );
  await waitFor(() =>
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'releaseSentryCollateral'],
      [
        {
          reservation,
          password: 'synthetic-password',
          acknowledgeNodeStops: true,
        },
      ],
      30000,
      false
    )
  );
});

it('reveals a specific portable owner backup only after password confirmation and hides it on blur', async () => {
  const key = {
    id: 'owner-id',
    label: 'My owner',
    network: 'mainnet',
    role: 'owner',
    scheme: 'shrincs-sha256',
    publicKey: 'ad'.repeat(48),
    ownerMaster: true,
  };
  const backup = 'syspqkey2:5350514b020202' + 'ab'.repeat(116);
  mockEmitter.mockImplementation((methods: string[]) =>
    Promise.resolve(
      methods[1] === 'exportSentryOwner' ? backup : { ...settings, keys: [key] }
    )
  );
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', {
      name: mockEnglish.sentry.revealOwnerBackup,
    })
  );
  expect(screen.queryByText(backup)).toBeNull();
  fireEvent.change(screen.getByLabelText(mockEnglish.sentry.walletPassword), {
    target: { value: 'fixture' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: mockEnglish.sentry.revealOwnerBackup })
  );
  await screen.findByText(backup);
  expect(mockEmitter).toHaveBeenCalledWith(
    ['wallet', 'exportSentryOwner'],
    [{ id: 'owner-id', password: 'fixture' }],
    180000,
    false
  );
  fireEvent(window, new Event('blur'));
  await waitFor(() => expect(screen.queryByText(backup)).toBeNull());
});

it('links to the public Sysnode setup only for its pinned mainnet service', async () => {
  mockState.vault.activeNetwork.chainId = 57;
  mockState.vault.activeNetwork.label = 'Syscoin';
  mockEmitter.mockResolvedValue({
    ...settings,
    network: 'mainnet',
    serviceUrl: 'https://sysnode.info',
  });
  render(<SentryKeys />);
  expect(
    await screen.findByRole('link', { name: 'Start in Sysnode' })
  ).toHaveAttribute('href', 'https://sysnode.info/nodes?setup=register');
  expect(screen.getByText(/normal|ever[y]day SYS/i)).toBeInTheDocument();
});

it('does not link to the unconfigured dashboard on testnet', async () => {
  render(<SentryKeys />);
  expect(
    await screen.findByText(
      'Open the Sysnode dashboard for this network to start.'
    )
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('link', { name: 'Start in Sysnode' })
  ).not.toBeInTheDocument();
});

it('shows a linked cold Sentry even when this wallet has no local reservation', async () => {
  const proTxHash = '45'.repeat(32);
  const collateralTxid = '67'.repeat(32);
  mockEmitter.mockResolvedValue({
    ...settings,
    collateral: [],
    linkedNodes: [
      {
        service: '192.0.2.7:8369',
        proTxHash,
        collateralOutpoint: { txid: collateralTxid, vout: 1 },
      },
    ],
  });
  render(<SentryKeys />);
  expect(await screen.findByText(proTxHash)).toBeInTheDocument();
  expect(screen.getByText(`${collateralTxid}:1`)).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Unlock collateral' })
  ).not.toBeInTheDocument();
});

it('reviews the exact cold payout and retries a saved transaction without releasing its outpoint', async () => {
  const point = { txid: '52'.repeat(32), vout: 0, proTxHash: '66'.repeat(32) };
  const txid = '13'.repeat(32);
  const key = {
    id: 'id',
    label: 'Cold',
    role: 'collateral',
    scheme: 'shrincs-sha256',
    network: 'testnet',
    publicKey: 'ab'.repeat(48),
  };
  mockEmitter.mockImplementation((methods: string[]) =>
    Promise.resolve(
      methods[1] === 'reviewSentryWithdrawal'
        ? {
            id: 'original',
            txid,
            network: 'testnet',
            resubmit: true,
            proTxHash: point.proTxHash,
            recipient: 'tsys1zpayment',
            amountSatoshis: '9999999998042',
            feeSatoshis: '1958',
          }
        : methods[1] === 'confirmSentryWithdrawal'
        ? { txid, state: 'unknown' }
        : { ...settings, keys: [key], collateral: [point] }
    )
  );
  render(<SentryKeys />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Withdraw collateral' })
  );
  expect(await screen.findByText('99999.99998042 TSYS')).toBeVisible();
  expect(screen.getByText(/0\.00001958 TSYS/)).toBeVisible();
  expect(screen.getByText('tsys1zpayment')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Wallet password'), {
    target: { value: 'fixture' },
  });
  const confirm = screen.getByRole('button', { name: 'Resubmit original' });
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(confirm);
  await screen.findByText(/No confirmation yet/);
  expect(mockEmitter).toHaveBeenCalledWith(
    ['wallet', 'confirmSentryWithdrawal'],
    [{ id: 'original', password: 'fixture', acknowledgeNodeStops: true }],
    180000,
    false
  );
  expect(
    mockEmitter.mock.calls.some(
      (call) => call[0][1] === 'releaseSentryCollateral'
    )
  ).toBe(false);
});
