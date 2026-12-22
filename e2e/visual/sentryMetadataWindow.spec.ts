import { expect, test } from '@playwright/test';

import { E2E_CONFIG } from '../harness/config';
import { PaliWallet } from '../harness/pali';
import {
  createUtxoFixture,
  installUtxoFixtureRoutes,
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

test('Sentry settings wrap a long custom network label in small windows', async ({}, info) => {
  const before = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'SentryMetadataSynthetic!2026',
    chainId: 5700,
    networkLabel: 'Syscoin Testnet',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch('sentry-metadata-small-window', {
      offlineHttpProxy: server.url,
    });
    const routes = await installUtxoFixtureRoutes(
      wallet.context,
      createUtxoFixture(),
      server.url
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.switchNetwork('Syscoin Testnet', 'UTXO');
    await wallet.ensureOnHome();
    const page = await wallet.context.newPage();
    const label = 'CustomSentryNetwork'.repeat(8);
    // Renderer-only public metadata; no new network or credential is installed.
    await page.addInitScript((longLabel) => {
      const original = chrome.runtime.sendMessage.bind(chrome.runtime);
      const fixture = (state: any) => {
        if (!state?.vault?.activeNetwork) return state;
        const copy = structuredClone(state);
        copy.vault.activeNetwork.label = longLabel;
        return copy;
      };
      chrome.runtime.sendMessage = ((...args: any[]) => {
        const [message, callback] = args;
        if (message?.type === 'getCurrentState') {
          if (typeof callback === 'function')
            return (original as any)(message, (state: any) =>
              callback(fixture(state))
            );
          return (original as any)(message).then(fixture);
        }
        return (original as any)(...args);
      }) as typeof chrome.runtime.sendMessage;
    }, label);
    await page.goto(wallet.appUrl('#/settings/sentry'));
    const metadata = page.locator('form').getByText(label, { exact: true });
    await expect(metadata).toBeVisible();
    const checkLabel = async () => {
      await metadata.scrollIntoViewIfNeeded();
      const bounds = await metadata.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          width: window.innerWidth,
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          clientHeight: element.clientHeight,
          scrollHeight: element.scrollHeight,
        };
      });
      expect(bounds.right).toBeLessThanOrEqual(bounds.width);
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth);
      expect(bounds.scrollHeight).toBeLessThanOrEqual(bounds.clientHeight);
    };
    for (const viewport of [
      { width: 320, height: 360 },
      { width: 400, height: 480 },
    ]) {
      await page.setViewportSize(viewport);
      await checkLabel();
      await info.attach(`sentry-network-${viewport.width}x${viewport.height}`, {
        body: await page.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
      const open = page.getByRole('button', { name: 'Import Sentry key' });
      await open.scrollIntoViewIfNeeded();
      await open.click();
      await expect(page.getByLabel('Key role')).toBeVisible();
      await checkLabel();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    expect(routes.deniedWrites).toEqual([]);
    expect(routes.syntheticBroadcasts).toEqual([]);
    if (test.info().errors.length === 0) status = 'passed';
  } finally {
    try {
      await wallet?.dispose(status);
    } finally {
      try {
        Object.assign(E2E_CONFIG, before);
      } finally {
        await server.close();
      }
    }
  }
});
