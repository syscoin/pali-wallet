/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import React, { lazy, Suspense } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { clearNavigationState, navigateBack } from 'utils/navigationState';

import { AppLayout } from './AppLayout';

let mockPath = '/home';
let mockSubmissionStarted = false;
let mockUnavailable = false;
let mockChanging = false;
let mockOverlayLoading = true;
const mockNavigate = jest.fn();
let mockReturnContext: any;
jest.mock('react-router-dom', () => ({
  useLocation: () => ({
    pathname: mockPath,
    search: '',
    hash: '',
    state: {
      submissionStarted: mockSubmissionStarted,
      returnContext: mockReturnContext,
    },
  }),
  useNavigate: () => mockNavigate,
  useNavigationType: () => 'POP',
  Outlet: () => <main>Secret view</main>,
}));
jest.mock('react-redux', () => ({
  useSelector: (select: any) =>
    select({
      vault: { activeNetwork: { currency: 'sys' } },
      vaultGlobal: { networkStatus: mockChanging ? 'switching' : 'idle' },
    }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (copyKey: string, copyValues?: any) =>
      jest
        .requireActual('../../../tests/helpers/localizedUiCopy')
        .localizedUiCopy(copyKey, copyValues) ??
      (((key: string) => key) as any)(copyKey, copyValues),
  }),
}));
jest.mock('components/Header/Header', () => ({
  Header: () => <nav>Wallet navigation</nav>,
}));
jest.mock('components/index', () => ({
  Icon: () => null,
  IconButton: (props: any) => <button {...props}>Back</button>,
}));
jest.mock('components/Loading/PageLoadingOverlay', () => ({
  PageLoadingOverlay: () => null,
}));
jest.mock('hooks/useAppReady', () => ({ useAppReady: jest.fn() }));
jest.mock('hooks/useController', () => ({
  useController: () => ({ connectionUnavailable: mockUnavailable }),
}));
jest.mock('hooks/usePageLoadingState', () => ({
  ...jest.requireActual('hooks/usePageLoadingState'),
  usePageLoadingState: () => ({
    isLoading: mockChanging && mockOverlayLoading,
    isContextChanging: mockChanging,
  }),
}));
jest.mock('utils/navigationState', () => ({
  navigateBack: jest.fn(),
  getWalletNavigationScope: () => ({ account: 'test', network: 'test' }),
  clearNavigationState: jest.fn(),
}));

describe('wallet content safety during background changes', () => {
  beforeEach(() => {
    mockPath = '/home';
    mockSubmissionStarted = false;
    mockUnavailable = false;
    mockChanging = false;
    mockOverlayLoading = true;
    mockReturnContext = undefined;
    jest.clearAllMocks();
  });

  it('replaces Home with a local loading state while a destination chunk loads', async () => {
    let loaded!: (module: { default: React.ComponentType }) => void;
    const Send = lazy(
      () =>
        new Promise<{ default: React.ComponentType }>((resolve) => {
          loaded = resolve;
        })
    );
    const renderRoute = (child: React.ReactNode) => (
      <Suspense fallback={<p>Outer startup loader</p>}>
        <AppLayout>{child}</AppLayout>
      </Suspense>
    );
    const view = render(renderRoute(<button>Home send action</button>));
    expect(
      screen.getByRole('button', { name: 'Home send action' })
    ).toBeTruthy();
    mockPath = '/send/eth';
    view.rerender(renderRoute(<Send />));
    expect(
      screen.queryByRole('button', { name: 'Home send action' })
    ).toBeNull();
    expect(screen.queryByText('Outer startup loader')).toBeNull();
    expect(screen.getByRole('navigation')).toBeTruthy();
    expect(screen.getByRole('status')).toBeTruthy();
    await act(async () =>
      loaded({ default: () => <button>Recipient input</button> })
    );
    expect(
      screen.getByRole('button', { name: 'Recipient input' })
    ).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('suppresses a fast loading flash and shows feedback for a genuinely slow route', async () => {
    jest.useFakeTimers();
    try {
      const Pending = lazy(
        () => new Promise<{ default: React.ComponentType }>(() => undefined)
      );
      mockPath = '/send/eth';
      const view = render(
        <AppLayout>
          <Pending />
        </AppLayout>
      );
      expect(screen.getByRole('status').textContent).toBe('');
      act(() => jest.advanceTimersByTime(149));
      expect(screen.getByRole('status').textContent).toBe('');
      act(() => jest.advanceTimersByTime(1));
      expect(screen.getByRole('status').textContent).not.toBe('');
      view.unmount();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('hides global Back and Close once confirmation submission starts', () => {
    mockPath = '/send/confirm';
    mockSubmissionStarted = true;
    expect(renderToStaticMarkup(<AppLayout />)).not.toContain('>Back</button>');
    mockSubmissionStarted = false;
    expect(renderToStaticMarkup(<AppLayout />)).toContain('>Back</button>');
  });

  it.each(['back', 'close'])(
    'commits %s without waiting for storage and cannot redirect a later destination',
    async (action) => {
      let finishClear!: () => void;
      (clearNavigationState as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishClear = resolve;
          })
      );
      mockPath = '/settings/edit-account';
      mockReturnContext = { returnRoute: '/settings/manage-accounts' };
      const view = render(<AppLayout />);
      fireEvent.click(
        screen.getByRole('button', { name: `buttons.${action}` })
      );
      if (action === 'back') expect(navigateBack).toHaveBeenCalledTimes(1);
      else
        expect(mockNavigate).toHaveBeenCalledWith('/home', { replace: true });
      expect(clearNavigationState).not.toHaveBeenCalled();
      const calls = mockNavigate.mock.calls.length;
      mockPath = '/receive';
      view.rerender(<AppLayout />);
      await act(async () => {
        if (finishClear) finishClear();
        await Promise.resolve();
      });
      expect(mockNavigate).toHaveBeenCalledTimes(calls);
      if (action === 'back') expect(navigateBack).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    '/settings/seed',
    '/settings/account/private-key',
    '/settings/forget-wallet',
    '/settings/seed/',
    '/Settings/Seed',
    '/settings/account/private-key/',
    '/SETTINGS/ACCOUNT/PRIVATE-KEY',
    '/settings/forget-wallet/',
    '/SETTINGS/FORGET-WALLET',
    '/%73ettings/%73eed',
  ])('unmounts secret content at %s while preserving navigation', (path) => {
    mockPath = path;
    mockUnavailable = true;
    const SecretContent = jest.fn(() => <p>Cached plaintext secret</p>);
    const markup = renderToStaticMarkup(
      <AppLayout>
        <SecretContent />
      </AppLayout>
    );
    expect(SecretContent).not.toHaveBeenCalled();
    expect(markup).not.toContain('Cached plaintext secret');
    expect(markup).toContain('Wallet navigation');
    expect(markup).toContain('Reconnect to your wallet');
  });

  it.each(['/home', '/HOME/', '/%68ome'])(
    'makes Home actions inert at %s during a transition but keeps the header outside',
    (path) => {
      mockPath = path;
      mockChanging = true;
      const markup = renderToStaticMarkup(
        <AppLayout>
          <button>Delete token</button>
        </AppLayout>
      );
      expect(markup).toContain('inert=""');
      expect(markup.indexOf('</nav>')).toBeLessThan(markup.indexOf('inert=""'));
      expect(markup.indexOf('inert=""')).toBeLessThan(
        markup.indexOf('Delete token')
      );
    }
  );

  it('keeps ordinary wallet content visible during reconnection', () => {
    mockUnavailable = true;
    const markup = renderToStaticMarkup(
      <AppLayout>
        <p>Account balances</p>
      </AppLayout>
    );
    expect(markup).toContain('Account balances');
    expect(markup).toContain('Wallet navigation');
  });

  const qrRoutes = [
    '/receive',
    '/RECEIVE/',
    '/%72eceive',
    '/settings/guardian',
    '/Settings/%67uardian/',
  ];
  it.each(qrRoutes)(
    'hides QR content at %s until the wallet context is authoritative',
    (path) => {
      mockPath = path;
      mockOverlayLoading = false;
      const ReceiveContent = jest.fn(() => (
        <div>
          <svg aria-label="Receive QR code" />
          <button>Copy old address</button>
        </div>
      ));
      for (const unavailable of [false, true]) {
        mockUnavailable = unavailable;
        mockChanging = !unavailable;
        const markup = renderToStaticMarkup(
          <AppLayout>
            <ReceiveContent />
          </AppLayout>
        );
        expect(ReceiveContent).not.toHaveBeenCalled();
        expect(markup).not.toContain('Receive QR code');
        expect(markup).not.toContain('Copy old address');
        expect(markup).toContain('Wallet navigation');
        expect(markup).toContain('inert=""');
      }
      mockUnavailable = false;
      mockChanging = false;
      const settled = renderToStaticMarkup(
        <AppLayout>
          <ReceiveContent />
        </AppLayout>
      );
      expect(settled).toContain('Receive QR code');
      expect(settled).toContain('Copy old address');
      expect(settled).not.toContain('inert=""');
    }
  );

  it.each(['/faucet', '/FAUCET/', '/%66aucet'])(
    'keeps faucet claims at %s inert until the wallet context settles',
    (path) => {
      mockPath = path;
      // The bounded loading overlay can already have stopped blocking while
      // the account/network is still changing or the worker is unavailable.
      mockOverlayLoading = false;
      const content = <button>Request faucet tokens</button>;
      for (const unavailable of [false, true]) {
        mockUnavailable = unavailable;
        mockChanging = !unavailable;
        const markup = renderToStaticMarkup(<AppLayout>{content}</AppLayout>);
        expect(markup).toContain('inert=""');
        expect(markup.indexOf('</nav>')).toBeLessThan(
          markup.indexOf('inert=""')
        );
        expect(markup.indexOf('inert=""')).toBeLessThan(
          markup.indexOf('Request faucet tokens')
        );
      }

      mockUnavailable = false;
      mockChanging = false;
      const settled = renderToStaticMarkup(<AppLayout>{content}</AppLayout>);
      expect(settled).not.toContain('inert=""');
      expect(settled).toContain('Request faucet tokens');
    }
  );

  it.each([
    '/settings/networks/edit',
    '/SETTINGS/NETWORKS/EDIT/',
    '/%73ettings/networks/%65dit',
    '/settings/networks/custom-rpc',
    '/SETTINGS/NETWORKS/CUSTOM-RPC/',
  ])(
    'keeps network mutations at %s guarded independently of the loading overlay',
    (path) => {
      mockPath = path;
      mockChanging = true;
      // The route guard must survive the overlay becoming nonblocking or being
      // excluded for CustomRPC; its safety depends on the transition itself.
      mockOverlayLoading = false;
      const content = <button>Delete or edit network</button>;
      const markup = renderToStaticMarkup(<AppLayout>{content}</AppLayout>);
      expect(markup).toContain('inert=""');
      expect(markup.indexOf('</nav>')).toBeLessThan(markup.indexOf('inert=""'));
      expect(markup.indexOf('inert=""')).toBeLessThan(
        markup.indexOf('Delete or edit network')
      );

      mockChanging = false;
      const settled = renderToStaticMarkup(<AppLayout>{content}</AppLayout>);
      expect(settled).not.toContain('inert=""');
      expect(settled).toContain('Delete or edit network');
    }
  );

  it.each([
    '/external/connect-wallet',
    '/external/change-account',
    '/external/change-active-connected-account',
  ])(
    'disables account consent at %s during a transition or disconnection',
    (path) => {
      mockPath = path;
      for (const unavailable of [false, true]) {
        mockUnavailable = unavailable;
        mockChanging = !unavailable;
        const markup = renderToStaticMarkup(
          <AppLayout>
            <button>Confirm account permission</button>
          </AppLayout>
        );
        expect(markup).toContain('inert=""');
        expect(markup.indexOf('inert=""')).toBeLessThan(
          markup.indexOf('Confirm account permission')
        );
      }
    }
  );
});
