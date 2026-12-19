import { expect, test, type Page, type Worker } from '@playwright/test';
import path from 'path';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import { verifyExecutingWorker } from '../harness/runtimeIdentity';
import { extensionEvidence } from '../harness/testDappConformance';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

const CHAIN_ID = 5700;
const LABEL = 'Durable Local RPC';
const FAILURE = 'Synthetic network registry storage refusal';

const registry = (page: Page) =>
  page.evaluate(async (chainId) => {
    const state = await chrome.runtime.sendMessage({ type: 'getCurrentState' });
    const saved = await chrome.storage.local.get('state');
    const selected = (entry: any) =>
      entry
        ? {
            chainId: entry.chainId,
            kind: entry.kind,
            label: entry.label,
            url: entry.url,
            currency: entry.currency,
            slip44: entry.slip44,
          }
        : null;
    return {
      live: selected(state.vaultGlobal.networks.ethereum[chainId]),
      saved: selected(saved.state?.vaultGlobal?.networks?.ethereum?.[chainId]),
      activeNetwork: state.vault.activeNetwork,
    };
  }, CHAIN_ID);

test('custom RPC add and edit remain retryable after refused storage and survive a cold worker', async ({}, info) => {
  expect(process.env.PALI_TEST_DAPP_REVISION).toMatch(/^[a-f0-9]{40}$/);
  expect(path.isAbsolute(E2E_CONFIG.extensionPath)).toBe(true);
  const previous = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  const rpc = 'https://rpc.tanenbaum.io';
  const editedRpc = rpc + '/';
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'NetworkDurabilitySynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let worker: Worker | undefined;
  let status: 'passed' | 'failed' = 'failed';
  const observations: Record<string, unknown> = {};
  let routes:
    | Awaited<ReturnType<typeof installIsolatedVaultRoutes>>
    | undefined;
  try {
    wallet = await PaliWallet.launch('custom-network-durability', {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    routes = await installIsolatedVaultRoutes(
      wallet.context,
      createIsolatedVaultFixture(),
      server.url
    );
    const page = wallet.page;
    const save = page.getByRole('button', {
      name: en.buttons.save,
      exact: true,
    });
    const labelInput = page.getByRole('combobox', {
      name: en.settings.label,
      exact: true,
    });
    const rpcInput = page.locator('input#rpc_url');
    const expected = (url: string) => ({
      chainId: CHAIN_ID,
      kind: 'ethereum',
      label: LABEL,
      url,
      currency: 'tsys',
      slip44: 60,
    });
    await wallet.step(
      'open the ordinary custom RPC form in an offline wallet',
      async () => {
        await wallet!.importSeedAndCreatePassword();
        await wallet!.switchNetwork('Syscoin Testnet', 'UTXO');
        await wallet!.ensureOnHome();
        await wallet!.removeInactiveNetwork('Syscoin NEVM Testnet');
        await wallet!.gotoRoute('#/settings/networks/custom-rpc');
        await expect(labelInput).toBeVisible();
        await labelInput.fill(LABEL);
        await page.locator('input#rpc_symbol').fill('TSYS');
        await page.locator('input#rpc_chainId').fill(String(CHAIN_ID));
        await rpcInput.fill(rpc);
        await rpcInput.press('Tab');
        await expect
          .poll(() => routes!.reads.includes('synthetic-evm:eth_chainId'))
          .toBe(true);
        await expect(save).toBeEnabled();
      }
    );
    const before = await registry(page);
    expect(before.live).toBeNull();
    expect(before.saved).toBeNull();
    observations.before = before;
    worker = wallet.context
      .serviceWorkers()
      .find((candidate) =>
        candidate.url().startsWith(`chrome-extension://${wallet!.extensionId}/`)
      );
    expect(worker).toBeDefined();
    await worker!.evaluate(
      ({ chainId, rpcUrl, editUrl, failure }) => {
        const local = chrome.storage.local;
        const original = local.set;
        const probe = {
          mode: 'add',
          failures: { add: 0, edit: 0 },
          attempts: { add: 0, edit: 0 },
          restore: () => {
            local.set = original;
            delete (globalThis as any).__networkRegistryStorage;
          },
        };
        (globalThis as any).__networkRegistryStorage = probe;
        local.set = ((items: Record<string, any>, ...args: any[]) => {
          const mode = probe.mode as 'add' | 'edit';
          const entry = items.state?.vaultGlobal?.networks?.ethereum?.[chainId];
          if (entry?.url === (mode === 'add' ? rpcUrl : editUrl)) {
            probe.attempts[mode] += 1;
            if (!probe.failures[mode]) {
              probe.failures[mode] += 1;
              throw new Error(`${failure} (${mode})`);
            }
          }
          return (original as any).call(local, items, ...args);
        }) as typeof local.set;
      },
      { chainId: CHAIN_ID, rpcUrl: rpc, editUrl: editedRpc, failure: FAILURE }
    );
    const dismissRefusal = async (mode: 'add' | 'edit') => {
      const dialog = page
        .getByRole('dialog')
        .filter({ hasText: `${FAILURE} (${mode})` });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByText(`${FAILURE} (${mode})`, { exact: true })
      ).toBeVisible();
      await dialog
        .getByRole('button', { name: en.buttons.close, exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      await expect(save).toBeEnabled();
      await expect(save).toBeInViewport();
    };
    await wallet.step(
      'refuse add without publishing it and retry the same form',
      async () => {
        await save.click();
        await dismissRefusal('add');
        expect(await registry(page)).toEqual(before);
        await expect(rpcInput).toHaveValue(rpc);
        await expect(labelInput).toHaveValue(LABEL);
        await save.click();
        await expect(page).toHaveURL(/#\/home$/);
        await expect
          .poll(() => registry(page))
          .toEqual({
            live: expected(rpc),
            saved: expected(rpc),
            activeNetwork: before.activeNetwork,
          });
        observations.added = await registry(page);
      }
    );
    await wallet.step(
      'edit the real saved registry row and retain its prior config on refusal',
      async () => {
        await wallet!.gotoRoute('#/settings/networks/edit');
        const row = page
          .locator('li')
          .filter({ has: page.getByText(LABEL, { exact: true }) });
        await expect(row).toHaveCount(1);
        await row.locator('button').first().click();
        await expect(page).toHaveURL(/#\/settings\/networks\/custom-rpc$/);
        await expect(rpcInput).toHaveValue(rpc);
        await worker!.evaluate(() => {
          (globalThis as any).__networkRegistryStorage.mode = 'edit';
        });
        const beforeEdit = routes!.reads.length;
        await rpcInput.fill(editedRpc);
        await rpcInput.press('Tab');
        await expect
          .poll(() =>
            routes!.reads
              .slice(beforeEdit)
              .includes('synthetic-evm:eth_chainId')
          )
          .toBe(true);
        await save.click();
        await dismissRefusal('edit');
        expect(await registry(page)).toEqual(observations.added);
        await expect(rpcInput).toHaveValue(editedRpc);
        await save.click();
        await expect(page).toHaveURL(/#\/settings\/networks\/edit$/);
        await expect
          .poll(() => registry(page))
          .toEqual({
            live: expected(editedRpc),
            saved: expected(editedRpc),
            activeNetwork: before.activeNetwork,
          });
        observations.edited = await registry(page);
        observations.storage = await worker!.evaluate(() => {
          const probe = (globalThis as any).__networkRegistryStorage;
          const result = { attempts: probe.attempts, failures: probe.failures };
          probe.restore();
          return result;
        });
        expect(observations.storage).toMatchObject({
          failures: { add: 1, edit: 1 },
        });
      }
    );
    await wallet.step(
      'restore the accepted registry after an actual background-worker restart',
      async () => {
        const cdp = await wallet!.context.newCDPSession(page);
        try {
          const { targetInfos } = await cdp.send('Target.getTargets');
          const target = targetInfos.find(
            (entry) =>
              entry.type === 'service_worker' &&
              entry.url.startsWith(`chrome-extension://${wallet!.extensionId}/`)
          );
          expect(target).toBeDefined();
          expect(
            (
              await cdp.send('Target.closeTarget', {
                targetId: target!.targetId,
              })
            ).success
          ).toBe(true);
        } finally {
          await cdp.detach();
        }
        await page.reload();
        await wallet!.waitAppReady();
        if (await page.locator('#unlock-btn').isVisible())
          await wallet!.unlock();
        await wallet!.ensureOnHome();
        await verifyExecutingWorker(
          wallet!.context,
          wallet!.extensionId,
          E2E_CONFIG.extensionPath,
          (identity) => {
            observations.restartedWorker = identity;
          }
        );
        expect(await registry(page)).toEqual(observations.edited);
        await wallet!.gotoRoute('#/settings/networks/edit');
        const row = page
          .locator('li')
          .filter({ has: page.getByText(LABEL, { exact: true }) });
        await expect(row).toHaveCount(1);
        await row.locator('button').first().click();
        await expect(rpcInput).toHaveValue(editedRpc);
      }
    );
    expect(routes.deniedWrites).toEqual([]);
    status = 'passed';
  } finally {
    try {
      await info.attach('custom-network-durability-evidence', {
        contentType: 'application/json',
        body: JSON.stringify({
          runtime: extensionEvidence(),
          observations,
          reads: routes?.reads,
          deniedWrites: [...(routes?.deniedWrites || [])],
          proxyDeniedConnections: server.blocked.length,
          controllerStateReplaced: false,
        }),
      });
    } finally {
      await worker
        ?.evaluate(() =>
          (globalThis as any).__networkRegistryStorage?.restore()
        )
        .catch(() => undefined);
      try {
        await wallet?.dispose(status);
      } finally {
        try {
          await server.close();
        } finally {
          Object.assign(E2E_CONFIG, previous);
        }
      }
    }
  }
});
