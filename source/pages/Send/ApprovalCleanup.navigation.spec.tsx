/** @jest-environment jsdom */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import React from 'react';

import Sign from '../Transactions/Sign';
import { UTXO_APPROVAL_FAILED } from 'utils/approvalClient';
import { dispatchBackgroundEvent } from 'utils/browser';
import {
  getWalletNavigationScope,
  loadNavigationState,
  saveNavigationState,
} from 'utils/navigationState';

import { CallsStatus } from './CallsStatus';

const KEY = 'pali_navigation_state';
const POLICY = '/settings/account/smart-account-policy';
const mockEmitter = jest.fn();
const mockClose = jest.fn();
let mockSetTimeout: jest.SpyInstance;
let mockStorage: Record<string, any>;
let mockQuery: any;
let mockState: any;
const mockGet = jest.fn();
const mockSet = jest.fn();
const mockRemove = jest.fn();
let mockFailureDismiss: () => void;
let mockButtonHandlers: Record<string, () => any>;
const mockPsbtProps: unknown[] = [];

jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState },
}));
jest.mock('react-redux', () => ({
  useSelector: (selector: any) => selector(mockState),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('hooks/index', () => ({
  useQueryData: () => mockQuery,
  useUtils: () => ({
    alert: { success: jest.fn(), info: jest.fn(), error: jest.fn() },
  }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockEmitter }),
}));
jest.mock('utils/storageAPI', () => ({
  chromeStorage: {
    getItem: (...args: any[]) => mockGet(...args),
    setItem: (...args: any[]) => mockSet(...args),
    removeItem: (...args: any[]) => mockRemove(...args),
  },
}));
jest.mock('utils/browser', () => ({ dispatchBackgroundEvent: jest.fn() }));
jest.mock('utils/errorHandling', () => ({
  isUserCancellationError: jest.requireActual('utils/errorHandling')
    .isUserCancellationError,
  handleTransactionError: () => false,
}));
jest.mock('utils/syscoinErrorSanitizer', () => ({
  sanitizeErrorMessage: (error: any) => error.message,
}));
jest.mock('components/index', () => ({
  Button: ({ children, onClick, disabled, loading }: any) => {
    mockButtonHandlers[String(children)] = onClick;
    return (
      <button onClick={onClick} disabled={disabled || loading}>
        {children}
      </button>
    );
  },
  DeviceWaitingBanner: () => null,
  ErrorModal: ({ show, onClose, log }: any) => {
    if (!show) return null;
    mockFailureDismiss = onClose;
    return <button onClick={onClose}>Dismiss error: {log}</button>;
  },
}));
jest.mock('components/Loading', () => ({
  LoadingComponent: () => null,
  PqSigningOverlay: ({ show }: { show: boolean }) =>
    show ? <div role="status">P2MR signing</div> : null,
}));
jest.mock('components/TransactionDetails', () => ({
  SyscoinTransactionDetailsFromPSBT: ({ onReviewStateChange, psbt }: any) => {
    mockPsbtProps.push(psbt);
    React.useEffect(() => {
      onReviewStateChange(null);
    }, [onReviewStateChange]);
    return null;
  },
}));

const publicCaller = () => ({
  returnRoute: POLICY,
  state: {
    smartAccountPolicyView: 'recovery',
    policyParentScroll: 87,
    rawTransaction: 'never-copy-this',
  },
  scrollPositions: { 'smart-account-policy': 87 },
  walletScope: getWalletNavigationScope(),
});
const draft = async (caller = true, amount = '3') => {
  await saveNavigationState(
    '/send/eth',
    undefined,
    {
      formValues: { receiver: '0x' + '22'.repeat(20), amount },
      rawTransaction: 'discard-signed-payload',
      psbt: 'discard-psbt',
    },
    caller ? publicCaller() : undefined
  );
  expect(mockStorage[KEY].state.formValues.amount).toBe(amount);
};
const prepareSign = async (signOnly = true) => {
  const view = render(<Sign signOnly={signOnly} />);
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  return view;
};

const lastCloseTimer = (delay = 4000): (() => any) => {
  const calls = mockSetTimeout.mock.calls.filter(([, ms]) => ms === delay);
  const callback = calls[calls.length - 1]?.[0];
  if (typeof callback !== 'function') throw new Error('Missing close timer');
  return callback;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockSetTimeout = jest.spyOn(global, 'setTimeout');
  mockStorage = {};
  mockButtonHandlers = {};
  mockPsbtProps.length = 0;
  mockState = {
    vault: {
      activeAccount: { type: 'HDAccount', id: 0 },
      accounts: {
        HDAccount: {
          0: { id: 0, address: '0x' + '11'.repeat(20), xpub: 'public-xpub' },
        },
      },
      activeNetwork: { chainId: 1, slip44: 60, url: 'https://rpc.example' },
    },
    vaultGlobal: { activeSlip44: 60, advancedSettings: { autolock: 30 } },
  };
  mockQuery = {
    host: 'https://dapp.example',
    eventName: 'signPsbt',
    psbt: 'public-test-psbt',
    approvedContext: {},
  };
  mockGet.mockImplementation(async (key) => mockStorage[key] || null);
  mockSet.mockImplementation(async (key, value) => {
    mockStorage[key] = value;
  });
  mockRemove.mockImplementation(async (key) => {
    delete mockStorage[key];
  });
  jest.spyOn(window, 'close').mockImplementation(mockClose);
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('keeps the verified PSBT stable across successful fee signing and response delivery', async () => {
  mockEmitter.mockResolvedValue('public-signed-psbt');
  await prepareSign();
  const initial = mockPsbtProps[0];
  fireEvent.click(screen.getByRole('button', { name: 'send.sign' }));
  await act(async () => {
    await Promise.resolve();
    jest.advanceTimersByTime(2000);
    await Promise.resolve();
  });
  await waitFor(() => expect(dispatchBackgroundEvent).toHaveBeenCalled());
  expect(mockPsbtProps.length).toBeGreaterThan(1);
  expect(mockPsbtProps.every((value) => value === initial)).toBe(true);
});

it('status popup close preserves an ordinary Policy caller and scroll', async () => {
  await saveNavigationState(
    POLICY,
    undefined,
    publicCaller().state,
    undefined,
    publicCaller()
  );
  mockQuery = {
    host: 'https://dapp.example',
    eventName: 'showCallsStatus',
    callsStatus: {
      id: 'public-bundle',
      status: 200,
      chainId: '0x1',
      atomic: true,
      version: '2.0.0',
    },
  };
  render(<CallsStatus />);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.close' }));
  await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
  const saved = await loadNavigationState();
  expect(saved?.currentPath).toBe(POLICY);
  expect(saved?.scrollPositions).toEqual({ 'smart-account-policy': 87 });
  expect(saved?.state.smartAccountPolicyView).toBe('recovery');
  expect(JSON.stringify(saved)).not.toContain('never-copy-this');
});

it.each(['before opening status', 'while status is open'])(
  'status popup close preserves a separate send draft saved %s',
  async (when) => {
    mockQuery = {
      host: 'https://dapp.example',
      eventName: 'showCallsStatus',
      callsStatus: {
        id: 'public-bundle',
        status: 200,
        chainId: '0x1',
        atomic: true,
        version: '2.0.0',
      },
    };
    if (when === 'before opening status') await draft();
    render(<CallsStatus />);
    if (when === 'while status is open') await draft();
    const before = JSON.stringify(mockStorage[KEY]);
    mockSet.mockClear();
    mockRemove.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'buttons.close' }));
    await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));

    expect(JSON.stringify(mockStorage[KEY])).toBe(before);
    expect((await loadNavigationState())?.state.formValues.amount).toBe('3');
    expect(mockSet).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
  }
);

it.each([
  ['cancellation', true],
  ['error dismissal', true],
  ['sign-only completion', true],
  ['submission completion', false],
] as const)(
  'Sign %s preserves a separate Send draft saved while the popup is open',
  async (mode, signOnly) => {
    await draft();
    const result = signOnly ? 'public-test-response' : { txid: 'acknowledged' };
    mockEmitter.mockImplementation(async () => {
      if (mode === 'error dismissal') throw new Error('signing refused');
      return result;
    });
    await prepareSign(signOnly);
    if (mode !== 'cancellation')
      await act(async () =>
        mockButtonHandlers[signOnly ? 'send.sign' : 'buttons.confirm']()
      );
    await draft(true, '4');
    const saved = JSON.stringify(mockStorage[KEY]);
    mockGet.mockClear();
    mockSet.mockClear();
    mockRemove.mockClear();

    if (mode === 'cancellation')
      fireEvent.click(screen.getByRole('button', { name: 'buttons.cancel' }));
    else if (mode === 'error dismissal')
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss error: signing refused' })
      );
    else {
      await act(async () => jest.advanceTimersByTime(2000));
      expect(dispatchBackgroundEvent).toHaveBeenCalledTimes(1);
      expect(dispatchBackgroundEvent).toHaveBeenCalledWith(
        'signPsbt.https://dapp.example',
        result
      );
    }
    expect(mockClose).toHaveBeenCalledTimes(1);
    if (mode === 'error dismissal') {
      expect(dispatchBackgroundEvent).toHaveBeenCalledWith(
        'signPsbt.https://dapp.example',
        { type: UTXO_APPROVAL_FAILED, code: -32603, message: 'signing refused' }
      );
    }
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockSet).not.toHaveBeenCalled();
    expect(mockRemove).not.toHaveBeenCalled();
    expect(JSON.stringify(mockStorage[KEY])).toBe(saved);
    expect((await loadNavigationState())?.state.formValues.amount).toBe('4');
  }
);

it('Sign cancellation preserves a separate Send draft without a return route', async () => {
  await draft(false);
  await prepareSign();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.cancel' }));
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect((await loadNavigationState())?.state.formValues.amount).toBe('3');
});

it.each(['before render', 'after render'])(
  'Sign cancellation blocks approval %s',
  async (phase) => {
    await draft();
    await prepareSign();
    const cancel = mockButtonHandlers['buttons.cancel'];
    const sign = mockButtonHandlers['send.sign'];
    act(() => {
      void cancel();
      if (phase === 'before render') void sign();
    });
    if (phase === 'after render')
      fireEvent.click(screen.getByRole('button', { name: 'send.sign' }));
    expect(mockEmitter).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole('button', {
          name: 'buttons.cancel',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'send.sign' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(mockClose).toHaveBeenCalledTimes(1);
    await act(async () => sign());
    expect(mockEmitter).not.toHaveBeenCalled();
  }
);

it('duplicate Sign cancellation closes once without reading navigation storage', async () => {
  await draft();
  mockGet.mockClear();
  await prepareSign();
  const cancel = mockButtonHandlers['buttons.cancel'];
  act(() => {
    void cancel();
    void cancel();
  });
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockClose).toHaveBeenCalledTimes(1);
});

it('a stale Cancel callback cannot close a Sign submission already in flight', async () => {
  await draft();
  mockGet.mockClear();
  let finishSigning!: (value: string) => void;
  mockEmitter.mockImplementationOnce(
    () => new Promise((resolve) => (finishSigning = resolve))
  );
  await prepareSign();
  const cancel = mockButtonHandlers['buttons.cancel'];
  const sign = mockButtonHandlers['send.sign'];
  act(() => {
    void sign();
    void cancel();
  });
  expect(mockEmitter).toHaveBeenCalledTimes(1);
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockClose).not.toHaveBeenCalled();
  await act(async () => finishSigning('public-test-response'));
  await act(async () => cancel());
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockClose).not.toHaveBeenCalled();
});

it('shows the known transaction ID on a rate-limited dapp send without offering another submission', async () => {
  await draft();
  const txid = 'ab'.repeat(32);
  mockEmitter.mockRejectedValueOnce(
    Object.assign(new Error('rate limited'), {
      code: 'UTXO_SUBMISSION_RATE_LIMITED',
      transactionNotBroadcast: false,
      txid,
    })
  );
  await prepareSign(false);
  await act(async () => mockButtonHandlers['buttons.confirm']());
  const notice = screen.getByRole('status').textContent;
  expect(notice).toContain('transactions.replay.rateLimited');
  expect(notice?.split(txid)).toHaveLength(2);
  expect(
    (
      screen.getByRole('button', {
        name: 'buttons.confirm',
      }) as HTMLButtonElement
    ).disabled
  ).toBe(true);
  expect(dispatchBackgroundEvent).not.toHaveBeenCalled();
});

it('a dapp send timeout consumes its approval and cannot be retried by a retained handler', async () => {
  await draft();
  mockEmitter.mockRejectedValueOnce(new Error('Network request timed out'));
  await prepareSign(false);
  const confirm = mockButtonHandlers['buttons.confirm'];
  await act(async () => confirm());
  expect(screen.getByRole('status').textContent).toBe(
    'transactions.replay.unknown'
  );
  expect(
    (
      screen.getByRole('button', {
        name: 'buttons.confirm',
      }) as HTMLButtonElement
    ).disabled
  ).toBe(true);
  await act(async () => {
    await confirm();
    jest.advanceTimersByTime(4000);
  });
  expect(mockEmitter).toHaveBeenCalledTimes(1);
  expect(mockClose).not.toHaveBeenCalled();
  expect(dispatchBackgroundEvent).not.toHaveBeenCalled();
  await draft(true, '4');
  await act(async () => mockButtonHandlers['buttons.close']());
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect((await loadNavigationState())?.state.formValues.amount).toBe('4');
});

it.each([true, false])(
  'a PSBT failure reports immediately and keeps its modal open (signOnly=%s)',
  async (signOnly) => {
    const message = 'The SYSX burn input is unavailable';
    mockEmitter.mockRejectedValueOnce(
      Object.assign(new Error(message), { transactionNotBroadcast: true })
    );
    await prepareSign(signOnly);
    const label = signOnly ? 'send.sign' : 'buttons.confirm';
    const sign = mockButtonHandlers[label];
    await act(async () => sign());
    expect(dispatchBackgroundEvent).toHaveBeenCalledTimes(1);
    expect(dispatchBackgroundEvent).toHaveBeenCalledWith(
      'signPsbt.https://dapp.example',
      { type: UTXO_APPROVAL_FAILED, code: -32603, message }
    );
    await act(async () => {
      await sign();
      jest.advanceTimersByTime(8000);
    });
    expect(mockEmitter).toHaveBeenCalledTimes(1);
    expect(mockClose).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('button', { name: label }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    const dismiss = mockFailureDismiss;
    fireEvent.click(
      screen.getByRole('button', { name: `Dismiss error: ${message}` })
    );
    await act(async () => {
      dismiss();
      await sign();
    });
    expect(mockClose).toHaveBeenCalledTimes(1);
    expect(mockEmitter).toHaveBeenCalledTimes(1);
    expect(dispatchBackgroundEvent).toHaveBeenCalledTimes(1);
  }
);

it('message-only device cancellation remains a provider rejection', async () => {
  const message = 'Device signing cancelled';
  mockEmitter.mockRejectedValueOnce(
    Object.assign(new Error(message), { transactionNotBroadcast: true })
  );
  await prepareSign(false);
  await act(async () => mockButtonHandlers['buttons.confirm']());
  expect(dispatchBackgroundEvent).toHaveBeenCalledWith(
    'signPsbt.https://dapp.example',
    { type: UTXO_APPROVAL_FAILED, code: 4001, message }
  );
});

it('unmount invalidates a retained Sign failure dismissal', async () => {
  mockEmitter.mockRejectedValueOnce(new Error('Device signing cancelled'));
  const view = await prepareSign();
  const sign = mockButtonHandlers['send.sign'];
  await act(async () => sign());
  const dismiss = mockFailureDismiss;
  view.unmount();
  await act(async () => {
    dismiss();
    await sign();
  });
  expect(mockEmitter).toHaveBeenCalledTimes(1);
  expect(mockClose).not.toHaveBeenCalled();
  expect(dispatchBackgroundEvent).toHaveBeenCalledTimes(1);
});

it.each(['resolved', 'rejected'])(
  'unmounted Sign ignores a late %s signer result',
  async (result) => {
    await draft();
    let finish!: (value: string) => void;
    let fail!: (error: Error) => void;
    mockEmitter.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve;
          fail = reject;
        })
    );
    const view = await prepareSign();
    let signing!: Promise<any>;
    act(() => {
      signing = mockButtonHandlers['send.sign']();
    });
    view.unmount();
    mockSetTimeout.mockClear();
    await act(async () => {
      if (result === 'resolved') finish('test-response');
      else fail(new Error('Device signing cancelled'));
      await signing;
      jest.advanceTimersByTime(4000);
    });
    expect(mockSetTimeout).not.toHaveBeenCalled();
    expect(mockClose).not.toHaveBeenCalled();
    expect(dispatchBackgroundEvent).not.toHaveBeenCalled();
  }
);

it('unmount invalidates a scheduled successful Sign completion', async () => {
  await draft();
  mockEmitter.mockResolvedValueOnce('test-response');
  const view = await prepareSign();
  await act(async () => mockButtonHandlers['send.sign']());
  const completion = lastCloseTimer(2000);
  view.unmount();
  await act(async () => completion());
  expect(mockClose).not.toHaveBeenCalled();
  expect(dispatchBackgroundEvent).not.toHaveBeenCalled();
});

it.each([true, false])(
  'shows P2MR consent and progress only for an explicitly approved dapp PSBT (signOnly=%s)',
  async (signOnly) => {
    const { sentryP2MRAddress } = jest.requireActual(
      '@sidhujag/sysweb3-sentry/p2mr'
    );
    const address = sentryP2MRAddress('ab'.repeat(32), 'tsys');
    mockState.vault.activeNetwork = {
      kind: 'syscoin',
      chainId: 5700,
      slip44: 1,
    };
    mockState.vault.activeAccount = { type: 'Imported', id: 0 };
    mockState.vault.accounts.Imported = {
      0: { id: 0, address, xpub: address },
    };
    let finish!: (value: string) => void;
    mockEmitter.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const view = await prepareSign(signOnly);
    expect(view.getByText('settings.p2mrSigningConsent')).toBeDefined();
    expect(view.queryByText('P2MR signing')).toBeNull();
    let signing!: Promise<unknown>;
    await act(async () => {
      signing =
        mockButtonHandlers[signOnly ? 'send.sign' : 'buttons.confirm']();
    });
    expect(mockEmitter.mock.calls.at(-1)?.[2]).toBe(300_000);
    expect(view.getByText('P2MR signing')).toBeDefined();
    await act(async () => {
      finish('signed-result');
      await signing;
    });
    expect(view.queryByText('P2MR signing')).toBeNull();
  }
);

it.each([true, false])(
  'reports the owner rotation only for a verified failed Frame receipt (Frame %s)',
  async (frameBatch) => {
    const host = 'https://dapp.example';
    mockQuery = {
      host,
      eventName: 'wallet_showCallsStatus',
      frameBatch,
      callsStatus: {
        id: '0x1234',
        status: 500,
        atomic: true,
        chainId: '0x167d',
        version: '2.0.0',
        receipts: [
          {
            transactionHash: '0x' + '32'.repeat(32),
            gasUsed: '0x10',
            blockNumber: '0x23',
            status: '0x0',
            logs: [],
          },
        ],
      },
    };
    render(<CallsStatus />);
    expect(dispatchBackgroundEvent).toHaveBeenCalledWith(
      'wallet_showCallsStatus.' + host,
      null
    );
    expect(
      screen.queryByText('send.frameApplicationReverted (500)') !== null
    ).toBe(frameBatch);
    expect(screen.queryByText('send.frameRotationPersisted') !== null).toBe(
      frameBatch
    );
    expect(screen.getByText('35')).toBeDefined();
    expect(screen.getByText('16')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'buttons.close' }));
    expect(mockClose).toHaveBeenCalled();
  }
);

it('identifies a finalized Frame replacement without showing another transaction', () => {
  mockQuery = {
    host: 'https://dapp.example',
    eventName: 'wallet_showCallsStatus',
    frameBatch: true,
    callsStatus: {
      id: '0x1234',
      status: 400,
      atomic: true,
      chainId: '0x167d',
      version: '2.0.0',
    },
  };
  render(<CallsStatus />);
  expect(screen.getByText('transactions.replaced (400)')).toBeDefined();
  expect(screen.queryByText('send.frameRotationPersisted')).toBeNull();
});
