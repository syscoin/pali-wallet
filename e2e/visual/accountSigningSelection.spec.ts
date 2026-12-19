import { expect, test } from '@playwright/test';
import { verifyMessage } from 'ethers';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import {
  approve,
  popupFor,
  rpcObservation,
  settle,
  startRequest,
} from '../harness/testDappConformance';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

test('reviewed message signing uses the selected account and retires work after a change', async () => {
  const previous = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  const fixture = createIsolatedVaultFixture();
  const [anchor, second] = fixture.evmAddresses;
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'OfflineAccountChangeSynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch('account-signing-selection', {
      offlineHttpProxy: server.url,
    });
    const routes = await installIsolatedVaultRoutes(
      wallet.context,
      fixture,
      server.url
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.switchNetwork('Syscoin NEVM Testnet', 'EVM');
    const page = wallet.page;
    const selected = () =>
      page.evaluate(async () => {
        const { vault } = await chrome.runtime.sendMessage({
          type: 'getCurrentState',
        });
        const active = vault.activeAccount;
        return {
          id: active.id,
          type: active.type,
          address: vault.accounts[active.type][active.id].address,
        };
      });
    await wallet.gotoRoute('#/settings/account/new');
    await expect(
      page.getByRole('radio', { name: 'PQ Frame account' })
    ).toBeChecked();
    await expect(
      page.getByRole('button', { name: /create smart account/i })
    ).toHaveCount(0);
    await page.locator('#account-name-input').fill('Reviewed message account');
    await wallet.createLegacyEvmAccount();
    await page.getByRole('button', { name: /^ok$/i }).click();
    await wallet.ensureOnHome();
    await expect
      .poll(selected)
      .toEqual({ id: 1, type: 'HDAccount', address: second });
    const dapp = await wallet.context.newPage();
    await dapp.goto(server.url);
    await dapp.waitForFunction(() => Boolean((window as any).pali?.request));
    const connected = await approve(
      wallet.context,
      dapp,
      await startRequest(dapp, 'eth_requestAccounts')
    );
    expect(
      connected.result.map((address: string) => address.toLowerCase())
    ).toEqual([second.toLowerCase()]);
    const message = 'Local synthetic review only';
    const accepted = await approve(
      wallet.context,
      dapp,
      await startRequest(dapp, 'personal_sign', [message, second])
    );
    expect(accepted.error).toBeUndefined();
    expect(verifyMessage(message, accepted.result)).toBe(second);

    const changed = 'Another local review';
    const request = await startRequest(dapp, 'personal_sign', [
      changed,
      second,
    ]);
    const popup = await popupFor(wallet.context, dapp, request);
    await expect(popup.getByText(changed, { exact: true })).toBeVisible();
    await expect(
      popup.getByRole('button', { name: en.buttons.confirm, exact: true })
    ).toBeEnabled();
    expect((await rpcObservation(dapp, request)).settled).not.toBe(true);
    await page.reload();
    await wallet.waitAppReady();
    await expect(
      page.getByRole('heading', {
        name: 'Pali is Currently Active',
        exact: true,
      })
    ).toBeVisible();
    // The account menu is locked during review. Invoke the controller operation
    // used by that menu, without replacing any controller result or state.
    const response = await page.evaluate(
      async (address) =>
        (await chrome.runtime.sendMessage({
          type: 'CONTROLLER_ACTION',
          data: {
            methods: ['wallet', 'setAccount'],
            params: [0, 'HDAccount', false, address],
          },
        })) ?? null,
      anchor
    );
    expect(response).toBeNull();
    await expect
      .poll(selected)
      .toEqual({ id: 0, type: 'HDAccount', address: anchor });
    await expect.poll(() => popup.isClosed()).toBe(true);
    const declined = await settle(dapp, request);
    expect(declined.result).toBeUndefined();
    expect(declined.error?.code).toBe(4001);
    expect(routes.deniedWrites).toEqual([]);
    status = 'passed';
  } finally {
    try {
      await wallet?.dispose(status);
    } finally {
      await server.close();
      Object.assign(E2E_CONFIG, previous);
    }
  }
});
