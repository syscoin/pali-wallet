/** @jest-environment jsdom */

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Wallet } from 'ethers/wallet';
import React from 'react';
import {
  SYNTHETIC_ENTRYPOINT_USER_OPERATION,
  withReviewedSmartAccountExecution,
} from 'tests/fixtures/reviewedSmartAccountExecution';

import { KeyringAccountType } from 'types/network';
import { dispatchBackgroundEvent } from 'utils/browser';
import { getAddress } from 'utils/ethersV6Compat';
import { SLH_DSA_SIGNATURE_LIMIT, getSLHDSAKeyId } from 'utils/slhDsa';
import {
  encodeEcdsaValidatorInitData,
  encodeSLHDSAValidatorInitData,
  getPaliModuleAddress,
  paliSmartAccountInterface,
} from 'utils/smartAccount';

import { PrepareSmartAccount } from './PrepareSmartAccount';

let mockRequest: any;
let mockSupported: boolean;
const mockEmitter = jest.fn();
const mockClose = jest.fn();

jest.mock('components/Icon/Icon', () => ({
  LoadingSvg: () => <span />,
  DropdownArrowSvg: () => <span />,
}));
jest.mock('components/index', () => ({
  Button: ({ children, disabled, onClick }: any) => (
    <button disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  Card: ({ children }: any) => <div>{children}</div>,
  ConfirmationModal: ({ show, children, title, onClick, onClose }: any) =>
    show ? (
      <div role="dialog" aria-label={title}>
        {children}
        <button onClick={onClick}>Confirm fee</button>
        <button onClick={onClose}>Cancel fee</button>
      </div>
    ) : null,
  Icon: () => <span />,
}));
jest.mock('components/Loading', () => ({ PqOperationStatus: () => null }));
jest.mock('hooks/useController', () => ({
  useController: () => ({
    controllerEmitter: mockEmitter,
    handleWalletLockedError: () => false,
  }),
}));
jest.mock('hooks/index', () => ({
  useQueryData: () => ({ host: 'pq.example.test', request: mockRequest }),
}));
jest.mock('react-redux', () => ({
  useSelector: (selector: any) =>
    selector({
      vault: {
        accounts: {
          HDAccount: {
            0: { id: 0, address: mockOwnerWallet.address },
          },
        },
        activeNetwork: {
          chainId: 57057,
          currency: 'ZKSYS',
          kind: 'ethereum',
          url: 'https://rpc.example',
          slip44: 60,
        },
      },
    }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('utils/browser', () => ({ dispatchBackgroundEvent: jest.fn() }));
jest.mock('utils/smartAccount', () => ({
  ...jest.requireActual('utils/smartAccount'),
  isSLHDSAOffscreenSignerSupported: () => mockSupported,
}));

const CHAIN_ID = 57057;
const ACCOUNT_ID = 19;
const ACCOUNT = '0x2222222222222222222222222222222222222222';
const mockOwnerWallet = new Wallet('0x' + '32'.repeat(32));
const OWNER = mockOwnerWallet.address;
const ECDSA = getPaliModuleAddress(CHAIN_ID, 'ecdsa');
const SLH_DSA = getPaliModuleAddress(CHAIN_ID, 'slh-dsa');
const CONFIG = {
  parameterSet: 'SLH-DSA-SHA2-128-24' as const,
  pkRoot: `0x${'33'.repeat(32)}`,
  pkSeed: `0x${'44'.repeat(32)}`,
  signatureLimit: SLH_DSA_SIGNATURE_LIMIT,
};
const BOOTSTRAP = {
  auth: {
    data: encodeEcdsaValidatorInitData([OWNER], 1),
    module: 'ecdsa',
    validator: ECDSA,
  },
  chainId: CHAIN_ID,
  installedModules: [
    {
      address: ECDSA,
      config: { owners: [OWNER], threshold: 1 },
      id: 'ecdsa',
      type: 'validator',
    },
  ],
  isDeployed: false,
};

const methods = () => mockEmitter.mock.calls.map(([[, method]]) => method);
const approveBothEntryPointCharges = async () => {
  for (let index = 0; index < 2; index++) {
    const dialog = await screen.findByRole('dialog', {
      name: 'settings.smartAccountFeeReviewTitle',
    });
    expect(
      mockEmitter.mock.calls.filter(
        ([[, method]]) => method === 'signSmartAccountPreparedOwner'
      )
    ).toHaveLength(index);
    fireEvent.click(within(dialog).getByText('Confirm fee'));
    await waitFor(() =>
      expect(
        mockEmitter.mock.calls.filter(
          ([[, method]]) => method === 'approveSmartAccountExecutionFeeQuote'
        )
      ).toHaveLength(index + 1)
    );
  }
};

describe('wallet-managed SLH-DSA creation boundary', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSupported = true;
    mockRequest = { authenticator: { id: 'slh-dsa' }, label: 'Local PQ' };
    jest.spyOn(window, 'close').mockImplementation(mockClose);
    mockEmitter.mockImplementation(
      async ([, method]: string[], params: any[]) => {
        switch (method) {
          case 'createSmartAccount':
            return {
              address: ACCOUNT,
              id: ACCOUNT_ID,
              isSmartAccount: true,
              smartAccount: BOOTSTRAP,
            };
          case 'setAccount':
          case 'connect':
          case 'assertSmartAccountPreparedNonce':
          case 'assertSmartAccountExecutionContext':
            return undefined;
          case 'provisionSLHDSASmartAccountValidator':
            return { ...CONFIG, keyId: getSLHDSAKeyId(CONFIG) };
          case 'getSmartAccountNativeGasStatus':
            return { hasNativeGas: true };
          case 'prepareSmartAccountExecutions':
            return {
              accountId: ACCOUNT_ID,
              actionHash: `0x${'55'.repeat(32)}`,
              executionContextId:
                params[0][0].data === '0x'
                  ? 'local-pq-register'
                  : 'local-pq-install',
              executions: params[0],
              smartAccount: BOOTSTRAP,
            };
          case 'signSmartAccountPreparedOwner':
            return mockOwnerWallet.signingKey.sign(`0x${'55'.repeat(32)}`)
              .serialized;
          case 'submitSmartAccountExecution':
            return { hash: `0x${'77'.repeat(32)}` };
          case 'hydrateSmartAccount': {
            const data = encodeSLHDSAValidatorInitData(CONFIG);
            return {
              ...BOOTSTRAP,
              isDeployed: true,
              auth: { module: 'slh-dsa', validator: SLH_DSA, data },
              installedModules: [
                {
                  id: 'slh-dsa',
                  type: 'validator',
                  address: SLH_DSA,
                  data,
                  config: { ...CONFIG, keyId: getSLHDSAKeyId(CONFIG) },
                },
              ],
            };
          }
          default:
            throw new Error(`Unexpected controller method ${method}`);
        }
      }
    );
    const rawTransport = mockEmitter.getMockImplementation()!;
    mockEmitter.mockImplementation(
      withReviewedSmartAccountExecution(
        {
          controllerEmitter: rawTransport,
          executions: [],
          smartAccount: BOOTSTRAP as any,
        },
        {
          payer: { address: OWNER, id: 0, type: 'HDAccount' },
          userOperation: {
            ...SYNTHETIC_ENTRYPOINT_USER_OPERATION,
            sender: ACCOUNT,
          },
        }
      ).controllerEmitter
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['authenticator', {}],
    ['authenticator', { keyId: 'external-key' }],
    ['authenticator', { pkRoot: CONFIG.pkRoot, pkSeed: CONFIG.pkSeed }],
    ['initialAuthenticator', {}],
    ['initialAuthenticator', { keyId: 'external-key' }],
    ['initialAuthenticator', { pkRoot: CONFIG.pkRoot, pkSeed: CONFIG.pkSeed }],
    ['policy', {}],
    ['policy', { keyId: 'external-key' }],
    ['policy', { pkRoot: CONFIG.pkRoot, pkSeed: CONFIG.pkSeed }],
    ['authenticator', []],
    ['authenticator', true],
    ['authenticator', 1],
    ['authenticator', 'external-key'],
  ])(
    'rejects supplied %s config %p before any privileged call',
    async (field, config) => {
      const authenticator = { config, id: 'slh-dsa' };
      mockRequest =
        field === 'policy'
          ? { policy: { authenticator } }
          : { [field as string]: authenticator };
      render(<PrepareSmartAccount />);
      fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));

      await screen.findByText('connections.smartAccountPrepareFailed');
      expect(mockEmitter).not.toHaveBeenCalled();
      expect(dispatchBackgroundEvent).not.toHaveBeenCalled();
      expect(mockClose).not.toHaveBeenCalled();
    }
  );

  it('rejects an unsupported signer browser before allocating an account', async () => {
    mockSupported = false;
    render(<PrepareSmartAccount />);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await screen.findByText('connections.smartAccountPrepareFailed');
    expect(mockEmitter).not.toHaveBeenCalled();
  });

  it('provisions the new account locally before installing or connecting its validator', async () => {
    render(<PrepareSmartAccount />);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await approveBothEntryPointCharges();
    await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));

    expect(methods().slice(0, 4)).toEqual([
      'createSmartAccount',
      'setAccount',
      'provisionSLHDSASmartAccountValidator',
      'prepareSmartAccountExecutions',
    ]);
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'setAccount'],
      [ACCOUNT_ID, KeyringAccountType.SmartAccount, true, ACCOUNT]
    );
    expect(mockEmitter).toHaveBeenCalledWith(
      ['wallet', 'provisionSLHDSASmartAccountValidator'],
      [{ accountId: ACCOUNT_ID }],
      600000
    );
    const prepare = mockEmitter.mock.calls.find(
      ([[, method], payload]) =>
        method === 'prepareSmartAccountExecutions' &&
        payload[0][0].data !== '0x'
    )!;
    expect(prepare[1][1]).toBe(ACCOUNT_ID);
    const [install, removeBootstrap] = prepare[1][0];
    expect(install.target).toBe(ACCOUNT);
    const installed = paliSmartAccountInterface.parseTransaction({
      data: install.data,
    });
    expect(installed.name).toBe('installModule');
    expect(installed.args[1]).toBe(getAddress(SLH_DSA));
    expect(installed.args[2]).toBe(encodeSLHDSAValidatorInitData(CONFIG));
    const removed = paliSmartAccountInterface.parseTransaction({
      data: removeBootstrap.data,
    });
    expect(removed.name).toBe('uninstallModule');
    expect(removed.args[1]).toBe(getAddress(ECDSA));
    expect(
      methods().indexOf('provisionSLHDSASmartAccountValidator')
    ).toBeLessThan(methods().indexOf('submitSmartAccountExecution'));
    expect(methods().slice(-2)).toEqual(['hydrateSmartAccount', 'connect']);
    expect(dispatchBackgroundEvent).toHaveBeenCalledWith(
      'wallet_prepareSmartAccount.pq.example.test',
      { address: ACCOUNT, chainId: '0xdee1', installedValidator: SLH_DSA }
    );
  });

  it('does not install or connect when local provisioning fails after account allocation', async () => {
    const original = mockEmitter.getMockImplementation()!;
    mockEmitter.mockImplementation((path: string[], params: any[]) => {
      if (path[1] === 'provisionSLHDSASmartAccountValidator') {
        throw new Error('Local signer unavailable');
      }
      return original(path, params);
    });
    render(<PrepareSmartAccount />);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await screen.findByText('Local signer unavailable');
    expect(methods()).toEqual([
      'createSmartAccount',
      'setAccount',
      'provisionSLHDSASmartAccountValidator',
    ]);
    expect(dispatchBackgroundEvent).not.toHaveBeenCalled();
    expect(mockClose).not.toHaveBeenCalled();
  });

  it('requires the requested SLH public root after outer confirmation and retries only fresh adoption reads', async () => {
    const original = mockEmitter.getMockImplementation()!;
    let hydrationReads = 0;
    mockEmitter.mockImplementation(async (path: string[], params: any[]) => {
      const result = await original(path, params);
      if (path[1] === 'hydrateSmartAccount' && ++hydrationReads === 1) {
        const config = { ...CONFIG, pkRoot: `0x${'88'.repeat(32)}` };
        const data = encodeSLHDSAValidatorInitData(config);
        return {
          ...result,
          auth: { ...result.auth, data },
          installedModules: [{ ...result.installedModules[0], config, data }],
        };
      }
      return result;
    });
    render(<PrepareSmartAccount />);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await approveBothEntryPointCharges();
    await screen.findByText('connections.smartAccountPrepareFailed');
    expect(
      methods().filter((method) => method === 'submitSmartAccountExecution')
    ).toHaveLength(2);
    expect(methods()).not.toContain('connect');
    expect(dispatchBackgroundEvent).not.toHaveBeenCalled();
    expect(mockClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    await waitFor(() => expect(mockClose).toHaveBeenCalledTimes(1));
    expect(hydrationReads).toBe(2);
    for (const method of [
      'createSmartAccount',
      'provisionSLHDSASmartAccountValidator',
    ])
      expect(methods().filter((value) => value === method)).toHaveLength(1);
    expect(
      methods().filter((value) => value === 'submitSmartAccountExecution')
    ).toHaveLength(2);
    expect(dispatchBackgroundEvent).toHaveBeenCalledTimes(1);
  });
});
