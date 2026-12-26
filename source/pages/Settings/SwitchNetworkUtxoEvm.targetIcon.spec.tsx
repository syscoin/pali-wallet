/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';

let mockState: any;
let mockQuery: any;
const mockPopup = jest.fn();
const mockControllerEmitter = jest.fn();
jest.mock('state/store', () => ({
  __esModule: true,
  default: { getState: () => mockState },
}));
jest.mock('scripts/Background', () => ({
  getController: () => ({ dapp: { get: () => null } }),
}));
jest.mock(
  'scripts/Background/controllers/message-handler/method-handlers',
  () => ({
    clearProviderCache: jest.fn(),
  })
);
jest.mock(
  'scripts/Background/controllers/message-handler/popup-promise',
  () => ({
    popupPromise: (...args: any[]) => mockPopup(...args),
  })
);
jest.mock('react-redux', () => ({
  useSelector: (select: any) => select(mockState),
}));
jest.mock('hooks/index', () => ({ useQueryData: () => mockQuery }));
jest.mock('hooks/useController', () => ({
  useController: () => ({ controllerEmitter: mockControllerEmitter }),
}));
jest.mock('scripts/Background/controllers/controllerEmitter', () => ({
  controllerEmitter: (...args: any[]) => mockControllerEmitter(...args),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('components/index', () => ({
  PageActionFooter: jest.requireActual('components/PageActionFooter')
    .PageActionFooter,
  Button: ({ children }: React.PropsWithChildren) => (
    <button>{children}</button>
  ),
}));
jest.mock('components/Icon/Icon', () => ({
  BtcChainSvg: () => <svg data-testid="chain-symbol" data-coin="bitcoin" />,
  EthChainSvg: () => <svg data-testid="chain-symbol" data-coin="ethereum" />,
  SysChainSvg: () => <svg data-testid="chain-symbol" data-coin="syscoin" />,
  ChainFallbackSvg: () => (
    <svg data-testid="chain-symbol" data-coin="fallback" />
  ),
  RolluxChainSvg: () => <svg data-testid="chain-symbol" data-coin="rollux" />,
}));
jest.mock('utils/browser', () => ({ dispatchBackgroundEvent: jest.fn() }));

import { createExtensionEvmNetworks } from '../../shared/evmNetworks';
import { ChainIcon } from 'components/ChainIcon';
import { getMethodConfig } from 'scripts/Background/controllers/message-handler/method-registry';
import {
  requestCoordinator,
  utxoEvmSwitchMiddleware,
} from 'scripts/Background/controllers/message-handler/request-pipeline';
import { MethodRoute } from 'scripts/Background/controllers/message-handler/types';
import { INetworkType } from 'types/network';

import SwitchNetworkUtxoEvm from './SwitchNetworkUtxoEvm';

const syscoin = {
  kind: INetworkType.Syscoin,
  chainId: 57,
  slip44: 57,
  utxoBackendChain: 'main',
  label: 'Syscoin',
  url: 'https://syscoin.synthetic.invalid',
};
const ethereum = createExtensionEvmNetworks()[1];
const bitcoin = {
  kind: INetworkType.Syscoin,
  chainId: 0,
  slip44: 0,
  utxoBackendChain: 'main',
  label: 'Bitcoin',
  url: 'https://bitcoin.synthetic.invalid',
};
const bitcoinTestnet = {
  kind: INetworkType.Syscoin,
  chainId: 1,
  slip44: 1,
  utxoBackendChain: 'test',
  label: 'Bitcoin Testnet',
  url: 'https://bitcoin-testnet.synthetic.invalid',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPopup.mockResolvedValue(null);
  // Execute the real middleware's chosen popup callback; this test renders the
  // resulting approval data, not a hand-authored alternate route payload.
  jest
    .spyOn(requestCoordinator, 'coordinatePopupRequest')
    .mockImplementation(async (_context, open) => open());
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it.each([
  {
    method: 'eth_changeUTXOEVM',
    previous: bitcoin,
    target: ethereum,
    expectedIcon: 'ethereum',
  },
  {
    method: 'sys_changeUTXOEVM',
    previous: ethereum,
    target: bitcoinTestnet,
    expectedIcon: null,
  },
  {
    method: 'sys_changeUTXOEVM',
    previous: ethereum,
    target: bitcoin,
    expectedIcon: 'bitcoin',
  },
  {
    method: 'sys_switchChain',
    previous: ethereum,
    target: bitcoin,
    expectedIcon: 'bitcoin',
  },
  {
    method: 'sys_changeUTXOEVM',
    previous: ethereum,
    target: syscoin,
    expectedIcon: 'syscoin',
  },
] as const)(
  '$method from $previous.label to $target.label checks target eligibility and icon',
  async ({ method, previous, target, expectedIcon }) => {
    mockState = {
      vault: {
        activeNetwork: previous,
        isBitcoinBased: previous.kind === INetworkType.Syscoin,
      },
      vaultGlobal: {
        networks: {
          ethereum: { 1: ethereum },
          syscoin: { 0: bitcoin, 1: bitcoinTestnet, 57: syscoin },
        },
      },
    };
    const config = getMethodConfig(method);
    expect(config).toBeDefined();
    const next = jest.fn(async () => null);
    const request = utxoEvmSwitchMiddleware(
      {
        originalRequest: {
          method,
          host: 'https://dapp.synthetic.invalid',
          params: [{ chainId: target.chainId }],
        },
        methodConfig: config,
      } as any,
      next
    );
    if (!expectedIcon) {
      await expect(request).rejects.toThrow('unavailable for wallet activity');
      expect(mockPopup).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
      return;
    }
    await request;
    expect(mockPopup).toHaveBeenCalledTimes(1);
    const popup = mockPopup.mock.calls[0][0];
    expect(popup.route).toBe(MethodRoute.SwitchUtxoEvm);
    expect(popup.data.newNetwork).toEqual(target);
    expect(popup.data.newChainValue).toBe(target.kind);
    expect(next).toHaveBeenCalledTimes(1);
    mockQuery = { ...popup.data, host: popup.host, eventName: popup.eventName };
    render(<SwitchNetworkUtxoEvm />);
    expect(screen.getByText(target.label)).toBeVisible();
    const icons = screen.getAllByTestId('chain-symbol');
    expect(icons).toHaveLength(2);
    expect(icons[1]).toHaveAttribute('data-coin', expectedIcon);
    expect(mockControllerEmitter).not.toHaveBeenCalled();
  }
);

it('distinguishes Ethereum and Bitcoin Testnet icons without enabling a Testnet switch', () => {
  const { rerender } = render(
    <ChainIcon chainId={1} networkKind={INetworkType.Ethereum} />
  );
  expect(screen.getByTestId('chain-symbol')).toHaveAttribute(
    'data-coin',
    'ethereum'
  );
  rerender(<ChainIcon chainId={1} networkKind={INetworkType.Syscoin} />);
  expect(screen.getByTestId('chain-symbol')).toHaveAttribute(
    'data-coin',
    'bitcoin'
  );
});
