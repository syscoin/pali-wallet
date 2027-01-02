/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import React from 'react';

import { typedDataValidationMiddleware } from 'scripts/Background/controllers/message-handler/middleware/typedDataValidationMiddleware';

import EthSign from './SignEth';

const ACCOUNT = `0x${'11'.repeat(20)}`;
const CONTRACT = `0x${'77'.repeat(20)}`;
const genericAddresses = {
  to: `0x${'22'.repeat(20)}`,
  recipient: `0x${'33'.repeat(20)}`,
  operator: `0x${'44'.repeat(20)}`,
  approved: `0x${'55'.repeat(20)}`,
  delegate: `0x${'66'.repeat(20)}`,
};
const mockEmitter = jest.fn();
const mockTranslate = (key: string) => key;
const mockAlert = { error: jest.fn(), info: jest.fn(), success: jest.fn() };
let mockQuery: any;
let mockFlagged = true;

jest.mock('state/store', () => ({
  __esModule: true,
  default: {
    getState: () => ({
      vault: {
        activeAccount: { type: 'HDAccount', id: 0 },
        activeNetwork: { chainId: 1 },
      },
    }),
  },
}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) =>
    select({
      vault: {
        accounts: {
          HDAccount: {
            0: {
              address: ACCOUNT,
              balances: { ethereum: '1' },
              label: 'Public account',
            },
          },
        },
        activeAccount: { type: 'HDAccount', id: 0 },
        activeNetwork: {
          currency: 'ETH',
          chainId: 1,
          url: 'https://rpc.invalid',
        },
        isBitcoinBased: false,
      },
    }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockTranslate }),
}));
jest.mock('hooks/index', () => ({
  useQueryData: () => mockQuery,
  useUtils: () => ({
    alert: mockAlert,
    useCopyClipboard: () => [false, jest.fn()],
  }),
}));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockEmitter }),
}));
jest.mock('utils/alarmUtils', () => ({ createTemporaryAlarm: jest.fn() }));
jest.mock('utils/browser', () => ({ dispatchBackgroundEvent: jest.fn() }));
jest.mock('utils/network', () => ({ getNetworkChain: () => 'ethereum' }));
jest.mock('utils/smartAccount', () => ({}));
jest.mock('components/Loading', () => ({
  LoadingComponent: () => null,
  PqSigningOverlay: () => null,
}));
jest.mock('components/index', () => ({
  Button: ({ children, onClick, disabled, loading }: any) => (
    <button disabled={disabled || loading} onClick={onClick}>
      {children}
    </button>
  ),
  ErrorModal: ({ show, log }: any) =>
    show ? <div role="alert">{log}</div> : null,
  WarningModal: ({ show, title, warningMessage }: any) =>
    show ? (
      <div role="alert">
        {title} {warningMessage}
      </div>
    ) : null,
  DeviceWaitingBanner: () => null,
  Icon: () => null,
  IconButton: ({ children }: any) => <span>{children}</span>,
}));

const typedMessage = (
  primaryType: string,
  message: Record<string, string>
) => ({
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ],
    [primaryType]: Object.keys(message).map((name) => ({
      name,
      type: 'address',
    })),
  },
  domain: {
    name: 'Public typed request',
    version: '1',
    chainId: 1,
    verifyingContract: CONTRACT,
  },
  primaryType,
  message,
});

const prepare = async (method: string, payload: object) => {
  // Exercise the same typed-data validation used before the real popup is
  // created, so the regression cannot depend on an inadmissible route payload.
  const admitted = jest.fn().mockResolvedValue(undefined);
  await typedDataValidationMiddleware(
    {
      originalRequest: { method, params: [ACCOUNT, payload] },
    } as any,
    admitted
  );
  expect(admitted).toHaveBeenCalledTimes(1);
  mockQuery = {
    host: 'https://public-dapp.invalid',
    eventName: method,
    0: ACCOUNT,
    1: payload,
  };
  const view = render(<EthSign />);
  // Finish the component's initial loading delay independently of CI timing.
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  await screen.findByRole('button', { name: 'buttons.confirm' });
  return view;
};

const checkedAddresses = () =>
  mockEmitter.mock.calls
    .filter(([path]) => path.at(-1) === 'checkAddressBlacklist')
    .map(([, [address]]) => address);

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockFlagged = true;
  // No signer or network call is allowed. The advisory response is synthetic
  // and independent of the valid payload's field names and values.
  mockEmitter.mockImplementation(async (path) => {
    if (path.at(-1) !== 'checkAddressBlacklist')
      throw new Error(`Unexpected method ${path.join('.')}`);
    return {
      isBlacklisted: mockFlagged,
      severity: 'high',
      reason: 'Synthetic advisory fixture',
    };
  });
});

afterEach(() => {
  expect(
    mockEmitter.mock.calls.every(
      ([path]) => path.at(-1) === 'checkAddressBlacklist'
    )
  ).toBe(true);
  cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
});

const spender = genericAddresses.recipient;
const token = genericAddresses.to;
const maximum = (bits: number) =>
  BigInt('0x' + 'f'.repeat(bits / 4)).toString();
const permit = {
  ...typedMessage('Permit', {}),
  types: {
    ...typedMessage('Permit', {}).types,
    Permit: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
  },
  message: {
    owner: ACCOUNT,
    spender,
    value: maximum(256),
    nonce: 0,
    deadline: 1900000000,
  },
};

it.each(['eth_signTypedData_v3', 'eth_signTypedData_v4'])(
  '%s shows the permit on opening and requires a separate review',
  async (method) => {
    mockFlagged = false;
    await prepare(method, permit);
    expect(screen.getByText('Permit')).toBeVisible();
    for (const value of [
      spender,
      CONTRACT,
      ACCOUNT,
      maximum(256),
      '0',
      '1900000000',
    ])
      expect(screen.getByText(value)).toBeVisible();
    expect(screen.getByText('transactions.unlimited')).toBeVisible();
    const confirm = screen.getByRole('button', { name: 'buttons.confirm' });
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(confirm).toBeEnabled();
  }
);

it.each(['eth_signTypedData_v3', 'eth_signTypedData_v4'])(
  '%s identifies a padded maximum without changing the request',
  async (method) => {
    mockFlagged = false;
    const value = '  ' + maximum(256) + ' \t';
    const request = { ...permit, message: { ...permit.message, value } };
    await prepare(method, request);
    expect(screen.getByText('transactions.unlimited')).toBeVisible();
    expect(screen.getByText(maximum(256)).textContent).toBe(maximum(256));
    fireEvent.click(screen.getByRole('button', { name: 'send.data' }));
    expect(
      screen.getAllByText(JSON.stringify(request), {
        normalizer: (text) => text,
      })[0]
    ).toBeVisible();
    expect(request.message.value).toBe(value);
  }
);

const transfer = (primaryType: string) => ({
  primaryType,
  domain: permit.domain,
  types: {
    EIP712Domain: permit.types.EIP712Domain,
    [primaryType]: [
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' },
      { name: 'validBefore', type: 'uint256' },
      { name: 'nonce', type: 'bytes32' },
    ],
  },
  message: {
    from: ACCOUNT,
    to: genericAddresses.to,
    value: maximum(256),
    validAfter: 0,
    validBefore: 1900000000,
    nonce: '0x' + 'bc'.repeat(32),
  },
});

it.each(['TransferWithAuthorization', 'ReceiveWithAuthorization'])(
  '%s requires review of the recipient and transfer amount even on the Data tab',
  async (primaryType) => {
    mockFlagged = false;
    const payload = transfer(primaryType);
    const view = await prepare('eth_signTypedData_v4', payload);
    const confirm = screen.getByRole('button', { name: 'buttons.confirm' });
    expect(confirm).toBeDisabled();
    expect(checkedAddresses()).toEqual([payload.message.to]);
    expect(screen.getByText('send.transferAuthorizationWarning')).toBeVisible();
    expect(screen.getByText('transactions.recipient')).toBeVisible();
    for (const term of [
      CONTRACT,
      payload.message.to,
      payload.message.value,
      payload.message.nonce,
    ])
      expect(screen.getByText(term)).toBeVisible();
    expect(screen.queryByText('transactions.unlimited')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'send.data' }));
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'send.details' }));
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'send.reviewTransfer' })
    );
    expect(confirm).toBeEnabled();
    mockQuery = {
      ...mockQuery,
      1: { ...payload, message: { ...payload.message, to: spender } },
    };
    await act(async () => {
      view.rerender(<EthSign />);
    });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(checkedAddresses()).toEqual([payload.message.to, spender]);
  }
);

it('holds a transfer for the recipient warning', async () => {
  const payload = transfer('TransferWithAuthorization');
  await prepare('eth_signTypedData_v3', payload);
  expect(screen.getByRole('alert')).toHaveTextContent(payload.message.to);
  expect(screen.getByRole('checkbox')).toBeDisabled();
  expect(
    screen.getByRole('button', { name: 'buttons.confirm' })
  ).toBeDisabled();
});

it('does not infer a token transfer from the name alone', async () => {
  mockFlagged = false;
  await prepare(
    'eth_signTypedData_v4',
    typedMessage('TransferWithAuthorization', { to: token })
  );
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByText('send.transferAuthorizationWarning')).toBeNull();
});

it.each(['PermitSingle', 'PermitBatch'])(
  'shows each %s token and exact amount, and checks the spender',
  async (primaryType) => {
    const batch = primaryType === 'PermitBatch';
    const details = {
      token,
      amount: batch ? '  0x' + 'f'.repeat(40) + ' ' : maximum(160),
      expiration: 1900000000,
      nonce: 0,
    };
    const second = {
      ...details,
      token: genericAddresses.operator,
      amount: '9007199254740993',
    };
    const data = typedMessage(primaryType, {});
    await prepare('eth_signTypedData_v4', {
      ...data,
      types: {
        ...data.types,
        [primaryType]: [
          {
            name: 'details',
            type: batch ? 'PermitDetails[]' : 'PermitDetails',
          },
          { name: 'spender', type: 'address' },
          { name: 'sigDeadline', type: 'uint256' },
        ],
        PermitDetails: [
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint160' },
          { name: 'expiration', type: 'uint48' },
          { name: 'nonce', type: 'uint48' },
        ],
      },
      message: {
        spender,
        details: batch ? [details, second] : details,
        sigDeadline: 1900000001,
      },
    });
    expect(checkedAddresses()).toEqual([spender]);
    expect(screen.getByRole('alert')).toHaveTextContent(spender);
    for (const value of [
      primaryType,
      CONTRACT,
      token,
      details.amount.trim(),
      '1900000001',
    ])
      expect(screen.getByText(value)).toBeVisible();
    expect(screen.getByText('transactions.unlimited')).toBeVisible();
    if (batch) {
      expect(screen.getByText(second.token)).toBeVisible();
      expect(screen.getByText(second.amount)).toBeVisible();
    }
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeDisabled();
  }
);

it('does not carry approval across requests or allow confirmation ahead of the lookup', async () => {
  mockFlagged = false;
  const view = await prepare('eth_signTypedData_v4', permit);
  fireEvent.click(screen.getByRole('checkbox'));
  const confirm = screen.getByRole('button', { name: 'buttons.confirm' });
  expect(confirm).toBeEnabled();
  let finish!: (result: unknown) => void;
  mockEmitter.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  mockQuery = {
    ...mockQuery,
    1: { ...permit, message: { ...permit.message, value: '0' } },
  };
  await act(async () => {
    view.rerender(<EthSign />);
  });
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.queryByText('transactions.unlimited')).toBeNull();
  expect(confirm).toBeDisabled();
  await act(async () => finish({ isBlacklisted: false, severity: 'low' }));
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(confirm).toBeEnabled();
});

it('keeps unfamiliar terms visible without assuming a standard allowance from the type name', async () => {
  mockFlagged = false;
  await prepare('eth_signTypedData_v4', {
    ...permit,
    types: {
      ...permit.types,
      Permit: permit.types.Permit.filter(({ name }) => name !== 'deadline'),
    },
    message: { ...permit.message, deadline: 123456789 },
  });
  expect(screen.getByText(maximum(256))).toBeVisible();
  expect(screen.queryByText('123456789')).not.toBeInTheDocument();
  expect(screen.queryByText('transactions.unlimited')).not.toBeInTheDocument();
  expect(screen.getByRole('checkbox')).not.toBeChecked();
});

it('reports unavailable address checks before allowing a separate acknowledgment', async () => {
  const errorLog = jest
    .spyOn(console, 'error')
    .mockImplementation(() => undefined);
  try {
    mockEmitter.mockRejectedValueOnce(new Error('lookup unavailable'));
    await prepare('eth_signTypedData_v4', permit);
    expect(screen.getByText('send.addressCheckFailed')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'buttons.confirm' })
    ).toBeDisabled();
    expect(screen.getByRole('checkbox')).toBeEnabled();
  } finally {
    errorLog.mockRestore();
  }
});

it('keeps the known Permit spender high-risk advisory', async () => {
  await prepare(
    'eth_signTypedData_v4',
    typedMessage('Permit', { spender: genericAddresses.recipient })
  );
  await waitFor(() =>
    expect(checkedAddresses()).toEqual([genericAddresses.recipient])
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    'blacklist.blacklistHighRisk'
  );
});

it('does not warn for a known Permit spender with a safe result', async () => {
  mockFlagged = false;
  await prepare(
    'eth_signTypedData_v4',
    typedMessage('Permit', { spender: genericAddresses.recipient })
  );
  await waitFor(() =>
    expect(checkedAddresses()).toEqual([genericAddresses.recipient])
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('retains the first high-risk warning when a later address lookup rejects', async () => {
  let rejectLater!: (error: Error) => void;
  const unavailable = new Error('lookup unavailable');
  const errorLog = jest
    .spyOn(console, 'error')
    .mockImplementation(() => undefined);
  mockEmitter
    .mockResolvedValueOnce({
      isBlacklisted: true,
      severity: 'high',
      reason: 'Known dangerous spender',
    })
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectLater = reject;
        })
    );
  try {
    await prepare(
      'eth_signTypedData_v4',
      typedMessage('Permit', {
        spender: genericAddresses.recipient,
        to: genericAddresses.delegate,
      })
    );
    await waitFor(() => expect(checkedAddresses()).toHaveLength(2));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Known dangerous spender'
    );
    await act(async () => rejectLater(unavailable));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Known dangerous spender'
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      genericAddresses.recipient
    );
    expect(errorLog).toHaveBeenCalledWith(
      'Error checking permit blacklist:',
      unavailable
    );
  } finally {
    errorLog.mockRestore();
  }
});

it('discards an old lookup after the request changes', async () => {
  let finish!: (result: unknown) => void;
  mockEmitter.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const view = await prepare(
    'eth_signTypedData_v4',
    typedMessage('Permit', { spender: genericAddresses.recipient })
  );
  mockFlagged = false;
  mockQuery = {
    ...mockQuery,
    1: typedMessage('Permit', { spender: genericAddresses.delegate }),
  };
  await act(async () => {
    view.rerender(<EthSign />);
  });
  await waitFor(() =>
    expect(checkedAddresses()).toEqual([
      genericAddresses.recipient,
      genericAddresses.delegate,
    ])
  );
  await act(async () =>
    finish({
      isBlacklisted: true,
      severity: 'high',
      reason: 'Stale request result',
    })
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText('Stale request result')).not.toBeInTheDocument();
});

it('clears a prior warning on request change while its later lookup is pending', async () => {
  let rejectLater!: (error: Error) => void;
  mockEmitter
    .mockResolvedValueOnce({
      isBlacklisted: true,
      severity: 'high',
      reason: 'Old request warning',
    })
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectLater = reject;
        })
    );
  const view = await prepare(
    'eth_signTypedData_v4',
    typedMessage('Permit', {
      spender: genericAddresses.recipient,
      to: genericAddresses.delegate,
    })
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Old request warning');
  mockFlagged = false;
  mockQuery = {
    ...mockQuery,
    1: typedMessage('Permit', { spender: genericAddresses.to }),
  };
  await act(async () => {
    view.rerender(<EthSign />);
  });
  await waitFor(() => expect(checkedAddresses()).toHaveLength(3));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await act(async () => rejectLater(new Error('old lookup failed')));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

describe.each(['eth_signTypedData_v3', 'eth_signTypedData_v4'])(
  '%s generic address advisories',
  (method) => {
    it('checks every displayed address field and shows flagged results', async () => {
      await prepare(method, typedMessage('Delivery', genericAddresses));
      await waitFor(() =>
        expect(checkedAddresses()).toEqual(Object.values(genericAddresses))
      );
      expect(screen.getByRole('alert')).toHaveTextContent(
        'blacklist.blacklistHighRisk'
      );
      for (const address of Object.values(genericAddresses)) {
        const matches = screen.getAllByText(address, { exact: true });
        // Both the signed fields and the address advisory identify the target.
        expect(matches).toHaveLength(2);
        matches.forEach((element) => expect(element).toBeVisible());
      }
    });

    it('checks every address without inventing a warning for safe results', async () => {
      mockFlagged = false;
      await prepare(method, typedMessage('Delivery', genericAddresses));
      await waitFor(() =>
        expect(checkedAddresses()).toEqual(Object.values(genericAddresses))
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.queryByText('blacklist.blacklistCriticalWarning')
      ).not.toBeInTheDocument();
    });
  }
);
