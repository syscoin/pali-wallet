import { expect, test, type Page } from '@playwright/test';
import path from 'path';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import { clickClosingPopup } from '../harness/dismissRejectedApproval';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import {
  approve,
  extensionEvidence,
  popupFor,
  providerRequest,
  rpcObservation,
  settle,
  startRequest,
} from '../harness/testDappConformance';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

const LABEL = 'Dapp connected account';
const MESSAGE = 'Synthetic account switch; cancel without signing';
const publicState = (page: Page, host: string) =>
  page.evaluate(async (origin) => {
    const state = await chrome.runtime.sendMessage({ type: 'getCurrentState' });
    const ref = state.vault.activeAccount;
    return {
      accounts: Object.entries(state.vault.accounts).map(([type, accounts]) => [
        type,
        Object.keys(accounts as object),
      ]),
      active: {
        ...ref,
        address: state.vault.accounts[ref.type][ref.id].address,
      },
      grant: state.dapp.dapps[origin]
        ? {
            accountId: state.dapp.dapps[origin].accountId,
            accountType: state.dapp.dapps[origin].accountType,
          }
        : null,
    };
  }, host);

test('a dapp can switch back to its connected EVM account before approval', async ({}, info) => {
  expect(process.env.PALI_TEST_DAPP_REVISION).toMatch(/^[a-f0-9]{40}$/);
  expect(path.isAbsolute(E2E_CONFIG.extensionPath)).toBe(true);
  const previous = { ...E2E_CONFIG };
  const fixture = createIsolatedVaultFixture();
  const server = await startUtxoFixtureServer();
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'DappSwitchSynthetic!2026',
    rpcUrl: server.url,
    chainId: 5700,
    networkLabel: 'Syscoin NEVM Testnet',
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  const observations: Record<string, unknown> = {
    runtime: extensionEvidence(),
    chainResponses:
      'synthetic reads; no public chain or transaction publication',
    controllerStateReplaced: false,
    controllerResultsReplaced: false,
  };
  try {
    wallet = await PaliWallet.launch('account-dapp-switch', {
      offlineHttpProxy: server.url,
      recordVideo: false,
      viewport: { width: 400, height: 620 },
    });
    const routes = await installIsolatedVaultRoutes(
      wallet.context,
      fixture,
      server.url
    );
    const page = wallet.page;
    const [first, address] = fixture.evmAddresses;
    const grant = { accountId: 1, accountType: 'HDAccount' };
    const host = new URL(server.url).origin;
    await wallet.step(
      'create a second EVM account through the real account menu',
      async () => {
        await wallet!.importSeedAndCreatePassword();
        await wallet!.switchNetwork('Syscoin NEVM Testnet', 'EVM');
        await wallet!.ensureOnHome();
        await page.locator('#general-settings-button').click();
        await page
          .getByText(en.accountMenu.createNewAccount, { exact: true })
          .click();
        await page.locator('#account-name-input').fill(LABEL);
        await page
          .getByRole('radio', { name: en.settings.legacyEvmAccount })
          .check();
        await page.locator('#create-btn').click();
        await page.getByRole('button', { name: /^ok$/i }).first().click();
        await wallet!.ensureOnHome();
        await expect
          .poll(() => publicState(page, host))
          .toMatchObject({
            active: { id: 1, type: 'HDAccount', address },
            grant: null,
          });
      }
    );
    const dapp = await wallet.context.newPage();
    await dapp.goto(server.url);
    await dapp.waitForFunction(() => Boolean((window as any).pali?.request));
    await wallet.step(
      'reject retired wallet_prepareSmartAccount without opening a popup or creating an account',
      async () => {
        const before = await publicState(page, host);
        const opened: Page[] = [];
        const onPage = (popup: Page) => opened.push(popup);
        wallet!.context.on('page', onPage);
        try {
          const id = await startRequest(dapp, 'wallet_prepareSmartAccount', [
            {},
          ]);
          const result = await settle(dapp, id, 10_000);
          expect(result.error).toMatchObject({ code: -32601 });
          expect(result.result).toBeUndefined();
          expect(routes.deniedWrites).toEqual([]);
          expect(await publicState(page, host)).toEqual(before);
          expect(opened).toEqual([]);
        } finally {
          wallet!.context.off('page', onPage);
        }
      }
    );
    await wallet.step(
      'connect the inert local dapp to the created account',
      async () => {
        const id = await startRequest(dapp, 'eth_requestAccounts');
        const popup = await popupFor(wallet!.context, dapp, id);
        await popup.getByRole('searchbox').fill(address);
        const row = popup.getByRole('button').filter({ hasText: LABEL });
        await expect(row).toBeVisible();
        await row.click();
        const result = await approve(wallet!.context, dapp, id);
        expect(
          result.result.map((value: string) => value.toLowerCase())
        ).toEqual([address.toLowerCase()]);
        await expect
          .poll(() => publicState(page, host))
          .toMatchObject({ grant });
      }
    );
    await wallet.step(
      'select the first account without changing the dapp grant',
      async () => {
        await wallet!.ensureOnHome();
        await page.locator('#general-settings-button').click();
        const row = page.locator('#account-HDAccount-0');
        await expect(row).toBeVisible();
        await row.getByRole('menuitem').first().click();
        await expect
          .poll(() => publicState(page, host))
          .toMatchObject({
            active: { id: 0, type: 'HDAccount', address: first },
            grant,
          });
        expect(await providerRequest(dapp, 'eth_accounts')).toEqual([
          address.toLowerCase(),
        ]);
        await wallet!.ensureOnHome();
      }
    );
    const requestSign = async (account: string) => {
      const id = await startRequest(dapp, 'personal_sign', [
        `0x${Buffer.from(MESSAGE, 'utf8').toString('hex')}`,
        account,
      ]);
      const popup = await popupFor(wallet!.context, dapp, id);
      await expect(
        popup.getByText(en.connections.accountMismatch, { exact: true })
      ).toBeVisible();
      expect((await rpcObservation(dapp, id)).settled).not.toBe(true);
      return { id, popup };
    };
    const cancel = async (popup: Page, id: number, code: number) => {
      await clickClosingPopup({
        click: () =>
          popup
            .getByRole('button', { name: en.buttons.cancel, exact: true })
            .click(),
        isClosed: () => popup.isClosed(),
      });
      const result = await settle(dapp, id, 30_000);
      expect(result.error).toMatchObject({ code });
      expect(result.result).toBeUndefined();
      return result.error;
    };
    await wallet.step(
      'decline access to the active account and retain the existing permission',
      async () => {
        const before = await publicState(page, host);
        const { id, popup } = await requestSign(first);
        await cancel(popup, id, 4100);
        expect(await publicState(page, host)).toEqual(before);
        expect(await providerRequest(dapp, 'eth_accounts')).toEqual([
          address.toLowerCase(),
        ]);
      }
    );
    await wallet.step(
      'review the real switch prompt and cancel the signing request',
      async (capture) => {
        const { id, popup } = await requestSign(address);
        const payload = JSON.parse(
          new URL(popup.url()).searchParams.get('data') || '{}'
        );
        expect(payload.accountType).toBe('HDAccount');
        expect(payload.connectedAccount).toEqual({
          id: 1,
          address,
          label: LABEL,
        });
        const switchButton = popup.getByRole('button', {
          name: en.connections.switchAccount,
          exact: true,
        });
        await capture(popup);
        await expect(
          popup.getByText(en.receive.addressUnavailable, { exact: true })
        ).toHaveCount(0);
        await expect(
          popup.getByText(`${address.slice(0, 8)}...${address.slice(-4)}`, {
            exact: true,
          })
        ).toBeVisible();
        await expect(switchButton).toBeEnabled();
        // Keep the accepted prompt registered briefly to exercise a slow
        // browser-window close before the subsequent signing approval opens.
        await popup.evaluate(() => {
          const close = window.close.bind(window);
          window.close = () => {
            window.setTimeout(close, 250);
          };
        });
        await clickClosingPopup({
          click: () => switchButton.click(),
          isClosed: () => popup.isClosed(),
        });
        await expect.poll(() => popup.isClosed()).toBe(true);
        await expect
          .poll(() => publicState(page, host))
          .toMatchObject({
            active: { id: 1, type: 'HDAccount', address },
            grant,
          });
        const signing = await popupFor(wallet!.context, dapp, id);
        await expect(signing.getByText(MESSAGE, { exact: true })).toBeVisible();
        observations.switch = {
          available: true,
          signingCancellation: await cancel(signing, id, 4001),
        };
      }
    );
    expect(await providerRequest(dapp, 'eth_accounts')).toEqual([
      address.toLowerCase(),
    ]);
    expect(routes.deniedWrites).toEqual([]);
    observations.network = routes;
    await info.attach('account-dapp-switch-evidence', {
      body: Buffer.from(JSON.stringify(observations, null, 2)),
      contentType: 'application/json',
    });
    status = 'passed';
  } finally {
    if (wallet) await wallet.dispose(status);
    await server.close();
    Object.assign(E2E_CONFIG, previous);
  }
});
