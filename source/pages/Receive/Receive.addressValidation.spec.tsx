/**
 * @jest-environment jsdom
 * @jest-environment-options {"customExportConditions":["node","node-addons"]}
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QRCodeSVG } from 'qrcode.react';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { smartAccountAddressFixture } from 'tests/fixtures/smartAccountAddress';

import { Receive } from './Receive';

const mockWrite = jest.fn();
const mockSuccess = jest.fn();
const mockError = jest.fn();
const mockDismiss = jest.fn();
let mockState: any;
const mockValidate = jest.fn();
let clock = 2_000_000_000_000;
jest.mock('scripts/Background/controllers/controllerEmitter', () => ({
  controllerEmitter: (methods: string[], params: unknown[]) =>
    mockValidate(methods, params),
}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState },
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('i18next', () => ({
  __esModule: true,
  default: { t: () => 'transactions.copyFailed' },
}));
jest.mock('react-toastify', () => ({
  toast: Object.assign(jest.fn(), {
    success: (...args: any[]) => mockSuccess(...args),
    error: (...args: any[]) => mockError(...args),
    dismiss: (...args: any[]) => mockDismiss(...args),
  }),
}));
jest.mock('hooks/index', () => ({
  useUtils: jest.requireActual('../../hooks/useUtils').useUtils,
}));
jest.mock('../../hooks/useSafeNavigate', () => ({
  useSafeNavigate: () => jest.requireActual('react-router-dom').useNavigate(),
}));
jest.mock('components/index', () => ({
  Button: jest.requireActual('../../components/Button/Button').Button,
}));
jest.mock('components/Icon/Icon', () => ({ LoadingSvg: () => null }));

const records = {
  HDAccount: {
    id: 0,
    address: 'tsys1q6rz28mcfaxtmd6v789l9rrlrusdprr9p4ugvp5',
    xpub: 'public-xpub',
  },
  Imported: {
    id: 1,
    address: '0x1111111111111111111111111111111111111111',
    isImported: true,
    isReadOnly: true,
  },
  SmartAccount: {
    ...smartAccountAddressFixture().account,
    id: 2,
    isSmartAccount: true,
  },
};
const select = (
  type: keyof typeof records,
  address = records[type].address
) => {
  const record = { ...records[type], address };
  mockState = {
    vault: {
      accounts: { [type]: { [record.id]: record } },
      activeAccount: { id: record.id, type },
      activeNetwork: {
        kind: type === 'HDAccount' ? 'syscoin' : 'ethereum',
        chainId: type === 'HDAccount' ? 5700 : 1,
        slip44: type === 'HDAccount' ? 1 : 60,
        label: type === 'HDAccount' ? 'Syscoin Testnet' : 'Ethereum Testnet',
        url: 'https://synthetic.invalid/',
        apiUrl: 'https://synthetic.invalid/api',
      },
    },
    vaultGlobal: {
      activeSlip44: type === 'HDAccount' ? 1 : 60,
      networks: { ethereum: {}, syscoin: {} },
    },
  };
};
const Shell = () => {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate('/home')}>Back to Home</button>
      <Routes>
        <Route
          path="/home"
          element={
            <button onClick={() => navigate('/receive')}>Open Receive</button>
          }
        />
        <Route path="/receive" element={<Receive />} />
      </Routes>
    </>
  );
};
const mount = () =>
  render(
    <MemoryRouter initialEntries={['/home']}>
      <Shell />
    </MemoryRouter>
  );
const enter = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Open Receive' }));
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0);
  });
};
const qrPath = (address: string) => {
  const element = document.createElement('div');
  element.innerHTML = renderToStaticMarkup(<QRCodeSVG value={address} />);
  return Array.from(element.querySelectorAll('path')).map((path) =>
    path.getAttribute('d')
  );
};
const visibleQr = () =>
  Array.from(document.querySelectorAll('#qr-code path')).map((path) =>
    path.getAttribute('d')
  );
const pending = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((pass, fail) => {
    resolve = pass;
    reject = fail;
  });
  return { promise, resolve, reject };
};
beforeEach(() => {
  jest.useFakeTimers();
  clock += 60_000;
  jest.setSystemTime(clock);
  jest.clearAllMocks();
  mockWrite.mockReset().mockResolvedValue(undefined);
  mockValidate.mockReset().mockImplementation((methods, [address, chainId]) => {
    expect(methods).toEqual(['wallet', 'validateSysAddress']);
    expect(chainId).toBe(5700);
    const bitcoin = jest.requireActual('bitcoinjs-lib');
    try {
      // Only the controller transport is replaced. Its public test response
      // uses the real decoder with the Syscoin Testnet encoding.
      bitcoin.address.toOutputScript(address, {
        ...bitcoin.networks.testnet,
        bech32: 'tsys',
        pubKeyHash: 65,
      });
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mockWrite },
  });
  select('HDAccount');
});
afterEach(() => jest.useRealTimers());

it.each([
  ['HDAccount', 'receive.hdAccount', 'Syscoin Testnet'],
  ['Imported', 'components.imported', 'Ethereum Testnet'],
  ['SmartAccount', 'receive.smartAccount', 'Ethereum Testnet'],
] as const)(
  'shows and copies the same public address for %s',
  async (type, label, network) => {
    select(type);
    mount();
    enter();
    await settle();
    const address = records[type].address;
    expect(screen.getByText(address)).toBeDefined();
    expect(screen.getByText(label)).toBeDefined();
    expect(screen.getByText(network)).toBeDefined();
    expect(visibleQr()).toEqual(qrPath(address));
    fireEvent.click(screen.getByRole('button', { name: 'buttons.copy' }));
    expect(mockWrite).toHaveBeenCalledWith(address);
    await settle();
    expect(mockSuccess).toHaveBeenCalledWith('home.addressCopied', undefined);
    expect(mockError).not.toHaveBeenCalled();
  }
);

it('does not display, encode or copy an unverifiable saved smart account', async () => {
  const substituted = '0x2222222222222222222222222222222222222222';
  select('SmartAccount', substituted);
  mockState.vault.accounts.SmartAccount[2].xpub = substituted;
  mount();
  enter();
  await settle();
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  expect(screen.queryByText(substituted)).toBeNull();
  expect(visibleQr()).toEqual([]);
  expect(screen.queryByRole('button', { name: 'buttons.copy' })).toBeNull();
  expect(mockWrite).not.toHaveBeenCalled();
});

it.each(['{Enter}', ' '])(
  'copies through native keyboard %s activation',
  async (key) => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: mockWrite },
    });
    mount();
    enter();
    await settle();
    screen.getByRole('button', { name: 'buttons.copy' }).focus();
    await user.keyboard(key);
    await settle();
    expect(mockWrite).toHaveBeenCalledTimes(1);
    expect(mockWrite).toHaveBeenCalledWith(records.HDAccount.address);
  }
);

it('shows a real clipboard rejection without a copied success notice', async () => {
  mockWrite.mockRejectedValueOnce(new Error('Synthetic denied clipboard'));
  mount();
  enter();
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.copy' }));
  await settle();
  expect(mockError).toHaveBeenCalledWith('transactions.copyFailed');
  expect(mockSuccess).not.toHaveBeenCalled();
});

it.each(['resolve', 'reject'] as const)(
  'retires copy feedback after leaving Receive before %s',
  async (outcome) => {
    const held = pending();
    mockWrite.mockReturnValueOnce(held.promise);
    mount();
    enter();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'buttons.copy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }));
    expect(document.querySelector('#qr-code')).toBeNull();
    await act(async () => {
      if (outcome === 'resolve') held.resolve();
      else held.reject(new Error('Synthetic late rejection'));
    });
    await settle();
    expect(mockSuccess).not.toHaveBeenCalled();
    expect(mockError).not.toHaveBeenCalled();
  }
);

it('waits for a missing public address then recovers and copies the actual address', async () => {
  select('HDAccount', '');
  const view = mount();
  enter();
  expect(screen.queryByRole('button', { name: 'buttons.copy' })).toBeNull();
  await act(async () => jest.advanceTimersByTimeAsync(8000));
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  expect(document.querySelector('#qr-code')).toBeNull();
  select('HDAccount');
  view.rerender(
    <MemoryRouter initialEntries={['/home']}>
      <Shell />
    </MemoryRouter>
  );
  await settle();
  expect(screen.getByText(records.HDAccount.address)).toBeDefined();
  expect(visibleQr()).toEqual(qrPath(records.HDAccount.address));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.copy' }));
  await settle();
  expect(mockWrite).toHaveBeenCalledWith(records.HDAccount.address);
});

const descriptor =
  'wpkh(tpubDC3pD7UZXnsgh3EBjbtBQiB1FnLask7UHBSunZ1DPK4dCFFZoFRkgxHB8gt42FvLzx1DpxfHWxAsYaY6b643RVcGjDxXxns7wKKYnnfEcbB)';
const validation = () => {
  let resolve!: (valid: boolean) => void;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const redraw = (view: ReturnType<typeof mount>) =>
  view.rerender(
    <MemoryRouter initialEntries={['/home']}>
      <Shell />
    </MemoryRouter>
  );

it('never exposes an old raw descriptor as address text, QR or copy target', async () => {
  select('HDAccount', descriptor);
  mockState.vault.activeAccount.type = 'Imported';
  mockState.vault.accounts = {
    Imported: {
      0: {
        ...records.HDAccount,
        address: descriptor,
        xpub: descriptor,
        isImported: true,
      },
    },
  };
  mount();
  enter();
  expect(document.querySelector('#qr-code')).toBeNull();
  expect(screen.queryByRole('button', { name: 'buttons.copy' })).toBeNull();
  await settle();
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  expect(screen.queryByText(descriptor)).toBeNull();
  expect(mockWrite).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'receive.retry' }));
  await settle();
  expect(mockValidate).toHaveBeenCalledTimes(2);
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  expect(document.querySelector('#qr-code')).toBeNull();
});

it('keeps the address hidden until its current network validation completes', async () => {
  const held = validation();
  mockValidate.mockReturnValueOnce(held.promise);
  mount();
  enter();
  expect(document.querySelector('#qr-code')).toBeNull();
  await act(async () => held.resolve(true));
  expect(screen.getByText(records.HDAccount.address)).toBeDefined();
  expect(visibleQr()).toEqual(qrPath(records.HDAccount.address));
});

it('shows a canonical UTXO watch-only address while retaining its descriptor reference', async () => {
  const address = 'tsys1qalwlmdxd2ggue4290ekzxl9tetg56neeepgwhk';
  select('HDAccount', address);
  mockState.vault.activeAccount.type = 'Imported';
  mockState.vault.accounts = {
    Imported: {
      0: { ...records.HDAccount, address, xpub: descriptor, isImported: true },
    },
  };
  mount();
  enter();
  await settle();
  expect(screen.getByText(address)).toBeDefined();
  expect(visibleQr()).toEqual(qrPath(address));
  fireEvent.click(screen.getByRole('button', { name: 'buttons.copy' }));
  await settle();
  expect(mockWrite).toHaveBeenCalledWith(address);
  expect(mockState.vault.accounts.Imported[0].xpub).toBe(descriptor);
});

it('rejects a stale network result even when the public address is unchanged', async () => {
  const held = validation();
  mockValidate.mockReturnValueOnce(held.promise);
  const view = mount();
  enter();
  mockValidate.mockResolvedValueOnce(false);
  mockState.vault.activeNetwork.url = 'https://other-synthetic.invalid/';
  redraw(view);
  await settle();
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  await act(async () => held.resolve(true));
  expect(document.querySelector('#qr-code')).toBeNull();
  expect(screen.queryByRole('button', { name: 'buttons.copy' })).toBeNull();
});

it('does not let an old successful validation reveal a newly selected raw descriptor', async () => {
  const held = validation();
  mockValidate.mockReturnValueOnce(held.promise);
  const view = mount();
  enter();
  select('HDAccount', descriptor);
  redraw(view);
  await settle();
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  await act(async () => held.resolve(true));
  expect(document.querySelector('#qr-code')).toBeNull();
  expect(screen.queryByRole('button', { name: 'buttons.copy' })).toBeNull();
});

it('does not let an old refusal hide the newly validated account', async () => {
  select('HDAccount', descriptor);
  const held = validation();
  mockValidate.mockReturnValueOnce(held.promise);
  const view = mount();
  enter();
  select('Imported');
  redraw(view);
  await settle();
  expect(screen.getByText(records.Imported.address)).toBeDefined();
  await act(async () => held.resolve(false));
  expect(screen.getByText(records.Imported.address)).toBeDefined();
  expect(visibleQr()).toEqual(qrPath(records.Imported.address));
});

it('fails closed when background address validation rejects', async () => {
  const error = jest
    .spyOn(console, 'error')
    .mockImplementation(() => undefined);
  try {
    mockValidate.mockRejectedValueOnce(
      new Error('Synthetic validation refusal')
    );
    mount();
    enter();
    await settle();
    expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
    expect(document.querySelector('#qr-code')).toBeNull();
    expect(mockWrite).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});

it('Retry revalidates the current SYS address in place after a transient refusal', async () => {
  const error = jest
    .spyOn(console, 'error')
    .mockImplementation(() => undefined);
  try {
    mockValidate.mockRejectedValueOnce(
      new Error('synthetic transient failure')
    );
    mount();
    enter();
    await settle();
    expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
    expect(mockValidate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'receive.retry' }));
    await settle();
    expect(mockValidate).toHaveBeenCalledTimes(2);
    expect(mockValidate).toHaveBeenLastCalledWith(
      ['wallet', 'validateSysAddress'],
      [records.HDAccount.address, 5700]
    );
    expect(screen.getByText(records.HDAccount.address)).toBeDefined();
    expect(visibleQr()).toEqual(qrPath(records.HDAccount.address));
  } finally {
    error.mockRestore();
  }
});

it('announces pending validation on initial load and Retry, then clears the status', async () => {
  const initial = validation();
  const retry = validation();
  mockValidate
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(retry.promise);
  mount();
  enter();
  expect(screen.getByRole('status').textContent).toBe('buttons.loading');
  expect(
    screen.getByRole('status').querySelector('[aria-hidden="true"]')
  ).not.toBeNull();
  await act(async () => initial.resolve(false));
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'receive.retry' }));
  expect(screen.getByRole('status').textContent).toBe('buttons.loading');
  expect(document.querySelector('#qr-code')).toBeNull();
  await act(async () => retry.resolve(true));
  expect(screen.queryByRole('status')).toBeNull();
  expect(visibleQr()).toEqual(qrPath(records.HDAccount.address));
});

it('retires a timed-out validation immediately when retry begins', async () => {
  const old = validation();
  const current = validation();
  mockValidate
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise);
  mount();
  enter();
  await act(async () => jest.advanceTimersByTimeAsync(8000));
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'receive.retry' }));
  await act(async () => old.resolve(true));
  expect(document.querySelector('#qr-code')).toBeNull();
  await act(async () => current.resolve(true));
  expect(screen.getByText(records.HDAccount.address)).toBeDefined();
  expect(visibleQr()).toEqual(qrPath(records.HDAccount.address));
});

it('keeps the successful retry when the original validation later refuses', async () => {
  const old = validation();
  const current = validation();
  mockValidate
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise);
  mount();
  enter();
  await act(async () => jest.advanceTimersByTimeAsync(8000));
  fireEvent.click(screen.getByRole('button', { name: 'receive.retry' }));
  await act(async () => current.resolve(true));
  expect(visibleQr()).toEqual(qrPath(records.HDAccount.address));
  await act(async () => old.resolve(false));
  expect(screen.getByText(records.HDAccount.address)).toBeDefined();
  expect(visibleQr()).toEqual(qrPath(records.HDAccount.address));
  expect(screen.queryByText('receive.addressUnavailable')).toBeNull();
});

it('offers Back after a missing address times out without requesting SYS validation', async () => {
  select('HDAccount', '');
  mount();
  enter();
  await act(async () => jest.advanceTimersByTimeAsync(8000));
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'receive.retry' })).toBeNull();
  expect(mockValidate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.back' }));
  expect(screen.getByRole('button', { name: 'Open Receive' })).toBeDefined();
  expect(mockValidate).not.toHaveBeenCalled();
});

it('restarts the timeout when retry is still pending', async () => {
  const old = validation();
  const current = validation();
  mockValidate
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise);
  mount();
  enter();
  await act(async () => jest.advanceTimersByTimeAsync(8000));
  fireEvent.click(screen.getByRole('button', { name: 'receive.retry' }));
  expect(screen.queryByText('receive.addressUnavailable')).toBeNull();
  await act(async () => jest.advanceTimersByTimeAsync(7999));
  expect(screen.queryByText('receive.addressUnavailable')).toBeNull();
  await act(async () => jest.advanceTimersByTimeAsync(1));
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  expect(document.querySelector('#qr-code')).toBeNull();
});

it.each(['account', 'network', 'leave'] as const)(
  'does not apply an in-flight retry after %s changes',
  async (change) => {
    const retry = validation();
    mockValidate
      .mockResolvedValueOnce(false)
      .mockReturnValueOnce(retry.promise);
    const view = mount();
    enter();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'receive.retry' }));
    if (change === 'account') {
      select('Imported');
      redraw(view);
      await settle();
      expect(screen.getByText(records.Imported.address)).toBeDefined();
    } else if (change === 'network') {
      mockValidate.mockResolvedValueOnce(false);
      mockState.vault.activeNetwork.url = 'https://other-synthetic.invalid/';
      redraw(view);
      await settle();
      expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }));
    }
    await act(async () => retry.resolve(true));
    if (change === 'account') {
      expect(visibleQr()).toEqual(qrPath(records.Imported.address));
      expect(screen.queryByText(records.HDAccount.address)).toBeNull();
    } else {
      expect(document.querySelector('#qr-code')).toBeNull();
      expect(screen.queryByRole('button', { name: 'buttons.copy' })).toBeNull();
    }
  }
);

it.each(['{Enter}', ' '])(
  'retries SYS validation through keyboard %s',
  async (key) => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    mockValidate.mockResolvedValueOnce(false);
    mount();
    enter();
    await settle();
    screen.getByRole('button', { name: 'receive.retry' }).focus();
    await user.keyboard(key);
    await settle();
    expect(mockValidate).toHaveBeenCalledTimes(2);
    expect(screen.getByText(records.HDAccount.address)).toBeDefined();
  }
);

it('uses Back for an invalid EVM address instead of offering a false retry', async () => {
  select('Imported', 'not-an-ethereum-address');
  mount();
  enter();
  expect(screen.getByText('receive.addressUnavailable')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'receive.retry' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.back' }));
  expect(screen.getByRole('button', { name: 'Open Receive' })).toBeDefined();
  expect(mockValidate).not.toHaveBeenCalled();
});

it('publishes a saved P2MR QR only after preparation and rechecks before copying', async () => {
  const address = 'tsys1z' + 'q'.repeat(52);
  select('HDAccount', address);
  let prepared = false;
  mockValidate.mockImplementation(
    async ([, action]) => action === 'validateSysAddress' || prepared
  );
  mount();
  enter();
  await settle();
  expect(document.querySelector('#qr-code')).toBeNull();
  prepared = true;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(15_000);
  });
  expect(visibleQr()).toEqual(qrPath(address));
  prepared = false;
  fireEvent.click(screen.getByRole('button', { name: 'buttons.copy' }));
  await settle();
  expect(mockWrite).not.toHaveBeenCalled();
  expect(document.querySelector('#qr-code')).toBeNull();
});
