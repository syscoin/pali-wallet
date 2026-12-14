import {
  type Locator,
  type Page,
  type TestInfo,
  expect,
  test,
} from '@playwright/test';
import fs from 'fs';
import path from 'path';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

const outputDirectory =
  process.env.PALI_COMPOSITE_VISUAL_OUTPUT ||
  path.join(E2E_CONFIG.artifactsDir, 'composite-approvals');

const visibleHitTarget = (locator: Locator) =>
  locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const target = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2
    );
    return (
      box.width > 0 &&
      box.height > 0 &&
      box.x >= 0 &&
      box.y >= 0 &&
      box.right <= innerWidth &&
      box.bottom <= innerHeight &&
      !!target &&
      (target === element || element.contains(target))
    );
  });

const expectCenteredPanel = async (panel: Locator, page: Page) => {
  const viewport = page.viewportSize()!;
  const bounds = (await panel.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(15.5);
  expect(bounds.y).toBeGreaterThanOrEqual(15.5);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 15.5);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height - 15.5);
  expect(
    Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2)
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(bounds.y + bounds.height / 2 - viewport.height / 2)
  ).toBeLessThanOrEqual(1);
};

const capture = async (page: Page, name: string, info: TestInfo) => {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const file = path.join(outputDirectory, `${name}.png`);
  await page.mouse.move(0, 0);
  await page.screenshot({
    animations: 'disabled',
    path: file,
    mask: [page.locator('input[type=password],textarea')],
  });
  await info.attach(name, { contentType: 'image/png', path: file });
};

test('real extension fee editor uses the shared dialog layout', async ({}, info) => {
  test.setTimeout(120_000);
  const originalConfig = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  const fixture = createIsolatedVaultFixture();
  Object.assign(E2E_CONFIG, {
    password: 'ReadOnlyFeePreview!2026',
    seedPhrase: UTXO_FIXTURE_SEED,
    networkLabel: 'Syscoin NEVM Testnet',
    chainId: 5700,
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  const errors: string[] = [];
  const rpcReads: string[] = [];
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch('shared-fee-dialog-preview', {
      offlineHttpProxy: server.url,
    });
    const routes = await installIsolatedVaultRoutes(
      wallet.context,
      fixture,
      server.url
    );
    // Supplement the existing zero-balance fixture with a synthetic native
    // balance and ordinary fee-estimation reads. Unknown calls still reach
    // the fixture's fail-closed allowlist; no request reaches a public RPC.
    await wallet.context.route('https://rpc.tanenbaum.io/', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const rpc = route.request().postDataJSON();
      const calls = Array.isArray(rpc) ? rpc : [rpc];
      const replies = calls.map((call: any) => {
        let result: unknown;
        if (call.method === 'eth_getBalance') result = '0x8ac7230489e80000';
        if (call.method === 'eth_estimateGas') result = '0x5208';
        if (call.method === 'eth_feeHistory')
          result = {
            oldestBlock: '0x1',
            baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'],
            gasUsedRatio: [0.5],
            reward: [['0x3b9aca00']],
          };
        if (call.method === 'eth_chainId') result = '0x1644';
        if (result === undefined) return undefined;
        rpcReads.push(call.method);
        return { jsonrpc: '2.0', id: call.id, result };
      });
      if (!replies.every((reply) => reply !== undefined))
        return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(Array.isArray(rpc) ? replies : replies[0]),
      });
    });
    const page = wallet.page;
    page.on('pageerror', (error) => errors.push(error.message));
    await wallet.importSeedAndCreatePassword();
    await wallet.switchNetwork('Syscoin NEVM Testnet', 'EVM');
    await wallet.ensureOnHome();
    await page.locator('#send-btn').click();
    await expect(page).toHaveURL(/send\/eth/);
    await page
      .getByPlaceholder(/receiver/i)
      .first()
      .fill(fixture.evmAddresses[1]);
    await page
      .getByPlaceholder(/amount/i)
      .first()
      .fill('0.0001');
    const next = page.locator('#send-eth-next-btn');
    await expect(next).toBeEnabled({ timeout: 60_000 });
    await next.click();
    await expect(page).toHaveURL(/send\/confirm/);
    const edit = page.getByRole('button', {
      name: en.send.editFee,
      exact: true,
    });
    await expect(edit).toBeVisible({ timeout: 60_000 });
    await edit.click();
    const dialog = page.getByRole('dialog', {
      name: en.send.editFee,
      exact: true,
    });
    await expect(dialog).toBeVisible();
    for (const viewport of [
      { width: 600, height: 800 },
      { width: 400, height: 480 },
    ]) {
      await page.setViewportSize(viewport);
      const panel = dialog.locator('[id^="headlessui-dialog-panel-"]');
      await expectCenteredPanel(panel, page);
      for (const label of [
        en.buttons.close,
        en.buttons.cancel,
        en.buttons.save,
      ]) {
        const action = dialog.getByRole('button', { name: label, exact: true });
        expect(await visibleHitTarget(action)).toBe(true);
        const bounds = (await action.boundingBox())!;
        expect(bounds.height).toBeGreaterThanOrEqual(44);
      }
      await capture(
        page,
        `fee-editor-${viewport.width}x${viewport.height}`,
        info
      );
    }
    await dialog
      .getByRole('button', { name: en.buttons.cancel, exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/send\/confirm/);
    await wallet.gotoRoute('#/home');
    expect(errors).toEqual([]);
    expect(routes.deniedWrites).toEqual([]);
    expect(rpcReads).toContain('eth_getBalance');
    expect(rpcReads).toContain('eth_estimateGas');
    await info.attach('fee-dialog-offline-evidence', {
      body: JSON.stringify({
        syntheticHttpOnly: true,
        controllerStateReplaced: false,
        rpcReads,
        deniedWrites: routes.deniedWrites,
      }),
      contentType: 'application/json',
    });
    status = info.errors.length === 0 ? 'passed' : 'failed';
  } catch (error) {
    if (wallet)
      await capture(wallet.page, 'fee-editor-failure', info).catch(
        () => undefined
      );
    throw error;
  } finally {
    try {
      await wallet?.dispose(status);
    } finally {
      try {
        await server.close();
      } finally {
        Object.assign(E2E_CONFIG, originalConfig);
      }
    }
  }
});
