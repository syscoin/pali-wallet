import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { getBytes, verifyMessage } from 'ethers';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import { dismissRejectedApproval } from '../harness/dismissRejectedApproval';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet, REGISTERED_RPC } from '../harness/pali';
import {
  approve,
  popupFor,
  settle,
  startRequest,
} from '../harness/testDappConformance';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

async function withWallet(
  name: string,
  run: (wallet: PaliWallet, origin: string) => Promise<void>
) {
  const before = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'Qa120RegressionSynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch(name, {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    const routes = await installIsolatedVaultRoutes(
      wallet.context,
      createIsolatedVaultFixture(),
      server.url
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.ensureOnHome();
    await wallet.switchNetwork('Syscoin NEVM Testnet', 'EVM');
    await run(wallet, server.url);
    expect(routes.deniedWrites).toEqual([]);
    if (test.info().errors.length === 0) status = 'passed';
  } finally {
    try {
      await wallet?.dispose(status);
    } finally {
      try {
        await server.close();
      } finally {
        Object.assign(E2E_CONFIG, before);
      }
    }
  }
}

async function connect(wallet: PaliWallet, origin: string) {
  await wallet.page.goto('about:blank');
  const dapp = await wallet.context.newPage();
  await dapp.goto(origin);
  await dapp.waitForFunction(() => Boolean((window as any).pali));
  const result = await approve(
    wallet.context,
    dapp,
    await startRequest(dapp, 'eth_requestAccounts')
  );
  return { dapp, address: result.result[0] as string };
}

async function importSigner(wallet: PaliWallet, label: string) {
  await wallet.gotoRoute('#/settings/account/import');
  await wallet.page.locator('#account-name-input').fill(label);
  // Public deterministic fixture key, never used with real funds.
  await wallet.page.locator('#import-account-identifier').fill('11'.repeat(32));
  await wallet.page
    .getByRole('button', { name: en.buttons.import, exact: true })
    .click();
  await expect(
    wallet.page.getByText(en.settings.accountImported, { exact: true })
  ).toBeVisible();
  await wallet.ensureOnHome();
}

async function capture(page: Page, info: TestInfo, name: string) {
  const file = info.outputPath(`${name}.png`);
  await page.screenshot({ path: file, animations: 'disabled' });
  await info.attach(name, { path: file, contentType: 'image/png' });
}

for (const method of ['eth_signTypedData_v3', 'eth_signTypedData_v4']) {
  test(`${method} rejects malformed data before approval and retains a working Data tab`, async ({}, info) => {
    test.setTimeout(120000);
    await withWallet(`qa120-${method}`, async (wallet, origin) => {
      const { dapp, address } = await connect(wallet, origin);
      const errors: string[] = [];
      wallet.context.on('page', (page) =>
        page.on('pageerror', (error) => errors.push(error.message))
      );
      const rejected = await settle(
        dapp,
        await startRequest(dapp, method, [address, 'not-json'])
      );
      expect(rejected.error?.code).toBe(-32602);
      expect(
        wallet.context
          .pages()
          .filter((page) => page.url().includes('/external'))
      ).toHaveLength(0);
      const data = {
        types: {
          EIP712Domain: [],
          Test: [{ name: 'value', type: 'uint256' }],
        },
        primaryType: 'Test',
        domain: {},
        message: { value: '1' },
      };
      const id = await startRequest(dapp, method, [
        address,
        JSON.stringify(data),
      ]);
      const popup = await popupFor(wallet.context, dapp, id);
      const details = popup.getByRole('region', {
        name: en.send.structuredData,
      });
      await expect(details.getByText('Test', { exact: true })).toBeVisible();
      await expect(details.getByText('1', { exact: true })).toBeVisible();
      await popup.getByRole('button', { name: 'Data', exact: true }).click();
      await expect(
        popup.getByText('Structured Data', { exact: true })
      ).toBeVisible();
      await capture(popup, info, `${method}-valid-data`);
      const canceled = await dismissRejectedApproval({
        click: () =>
          popup
            .getByRole('button', { name: en.buttons.cancel, exact: true })
            .click(),
        isClosed: () => popup.isClosed(),
        settle: () => settle(dapp, id),
      });
      expect(canceled.error?.code).toBe(4001);
      expect(errors).toEqual([]);
    });
  });
}

for (const method of ['eth_signTypedData_v3', 'eth_signTypedData_v4']) {
  test(`${method} Permit review shows the spending terms before confirmation`, async ({}, info) => {
    test.setTimeout(120000);
    await withWallet(`permit-review-${method}`, async (wallet, origin) => {
      const { dapp, address } = await connect(wallet, origin);
      const verifyingContract = `0x${'77'.repeat(20)}`;
      const spender = `0x${'33'.repeat(20)}`;
      const unlimited = method === 'eth_signTypedData_v4';
      const value = unlimited
        ? BigInt('0x' + 'ff'.repeat(32)).toString()
        : '9007199254740993';
      const permit = {
        types: {
          EIP712Domain: [
            { name: 'name', type: 'string' },
            { name: 'version', type: 'string' },
            { name: 'chainId', type: 'uint256' },
            { name: 'verifyingContract', type: 'address' },
          ],
          Permit: [
            { name: 'owner', type: 'address' },
            { name: 'spender', type: 'address' },
            { name: 'value', type: 'uint256' },
            { name: 'nonce', type: 'uint256' },
            { name: 'deadline', type: 'uint256' },
          ],
        },
        primaryType: 'Permit',
        domain: {
          name: 'Test Token',
          version: '1',
          chainId: 5700,
          verifyingContract,
        },
        message: {
          owner: address,
          spender,
          value: unlimited ? '  ' + value + ' ' : value,
          nonce: 0,
          deadline: 2000000000,
        },
      };
      const id = await startRequest(dapp, method, [
        address,
        JSON.stringify(permit),
      ]);
      const popup = await popupFor(wallet.context, dapp, id);
      await expect(
        popup.getByText(en.transactions.unlimited, { exact: true })
      ).toHaveCount(unlimited ? 1 : 0);
      for (const term of ['Permit', verifyingContract, spender, value]) {
        await expect(popup.getByText(term, { exact: true })).toBeInViewport({
          ratio: 1,
        });
      }
      const confirm = popup.getByRole('button', {
        name: en.buttons.confirm,
        exact: true,
      });
      const review = popup.getByRole('checkbox');
      await expect(review).not.toBeChecked();
      await expect(confirm).toBeDisabled();
      await capture(popup, info, 'permit-review');
      await review.check();
      await expect(confirm).toBeEnabled();
      const canceled = await dismissRejectedApproval({
        click: () =>
          popup
            .getByRole('button', { name: en.buttons.cancel, exact: true })
            .click(),
        isClosed: () => popup.isClosed(),
        settle: () => settle(dapp, id),
      });
      expect(canceled.error?.code).toBe(4001);
    });
  });
}

test('TransferWithAuthorization needs recipient review from either tab', async ({}, info) => {
  test.setTimeout(120000);
  await withWallet('review-transfer-authorization', async (wallet, origin) => {
    const { dapp, address } = await connect(wallet, origin);
    const to = '0x' + '33'.repeat(20);
    const verifyingContract = '0x' + '77'.repeat(20);
    const value = '9007199254740993';
    const request = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        TransferWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      primaryType: 'TransferWithAuthorization',
      domain: {
        name: 'Test Token',
        version: '1',
        chainId: 5700,
        verifyingContract,
      },
      message: {
        from: address,
        to,
        value,
        validAfter: 0,
        validBefore: 2000000000,
        nonce: '0x' + 'bc'.repeat(32),
      },
    };
    const id = await startRequest(dapp, 'eth_signTypedData_v4', [
      address,
      JSON.stringify(request),
    ]);
    const popup = await popupFor(wallet.context, dapp, id);
    const confirm = popup.getByRole('button', {
      name: en.buttons.confirm,
      exact: true,
    });
    for (const term of [to, verifyingContract, value]) {
      await expect(popup.getByText(term, { exact: true })).toBeInViewport({
        ratio: 1,
      });
    }
    await expect(confirm).toBeDisabled();
    await capture(popup, info, 'transfer-authorization');
    await popup
      .getByRole('button', { name: en.send.data, exact: true })
      .click();
    await expect(confirm).toBeDisabled();
    await popup
      .getByRole('button', { name: en.send.details, exact: true })
      .click();
    await popup.getByRole('checkbox', { name: en.send.reviewTransfer }).check();
    await expect(confirm).toBeEnabled();
    const canceled = await dismissRejectedApproval({
      click: () =>
        popup
          .getByRole('button', { name: en.buttons.cancel, exact: true })
          .click(),
      isClosed: () => popup.isClosed(),
      settle: () => settle(dapp, id),
    });
    expect(canceled.error?.code).toBe(4001);
  });
});

test('personal_sign handles canonical address-shaped messages and unambiguous legacy order', async ({}, info) => {
  test.setTimeout(120000);
  await withWallet('qa120-personal-sign', async (wallet, origin) => {
    const { dapp, address } = await connect(wallet, origin);
    for (const { name, message, params } of [
      {
        name: 'canonical-20-byte-message',
        message: `0x${'22'.repeat(20)}`,
        params: [`0x${'22'.repeat(20)}`, address],
      },
      {
        name: 'legacy-21-byte-message',
        message: `0x${'22'.repeat(21)}`,
        params: [address, `0x${'22'.repeat(21)}`],
      },
    ]) {
      const result = await approve(
        wallet.context,
        dapp,
        await startRequest(dapp, 'personal_sign', params),
        (popup) => capture(popup, info, name)
      );
      expect(
        verifyMessage(getBytes(message), result.result).toLowerCase()
      ).toBe(address.toLowerCase());
    }
  });
});

test('personal_sign treats another owned address as message bytes, not signer selection', async ({}, info) => {
  test.setTimeout(120000);
  await withWallet('qa120-personal-owned-message', async (wallet, origin) => {
    const originalAddress = await wallet.page.evaluate(
      () =>
        new Promise<string>((resolve) =>
          chrome.runtime.sendMessage({ type: 'getCurrentState' }, (state) => {
            const { type, id } = state.vault.activeAccount;
            resolve(state.vault.accounts[type][id].address);
          })
        )
    );
    const label = 'QA120 signing account';
    await importSigner(wallet, label);
    const { dapp, address } = await connect(wallet, origin);
    expect(originalAddress.toLowerCase()).not.toBe(address.toLowerCase());
    const id = await startRequest(dapp, 'personal_sign', [
      originalAddress,
      address,
    ]);
    const popup = await popupFor(wallet.context, dapp, id);
    await expect(popup.getByText(label, { exact: true })).toBeVisible();
    await capture(popup, info, 'owned-address-as-message');
    await popup
      .getByRole('button', { name: en.buttons.confirm, exact: true })
      .click();
    const signed = await settle(dapp, id);
    expect(signed.error).toBeUndefined();
    expect(
      verifyMessage(getBytes(originalAddress), signed.result).toLowerCase()
    ).toBe(address.toLowerCase());
  });
});

test('long connected-account labels retain visible edit and disconnect controls', async ({}, info) => {
  test.setTimeout(120000);
  await withWallet('qa120-connected-label', async (wallet, origin) => {
    const page = wallet.page;
    const label = 'A'.repeat(80);
    await page
      .locator('[id="active-account-label items-center"]')
      .getByRole('button', { name: en.buttons.edit, exact: true })
      .click();
    await page.getByPlaceholder(en.settings.accountLabel).fill(label);
    await page
      .getByRole('button', { name: en.buttons.save, exact: true })
      .click();
    await expect(page).toHaveURL(/#\/home/);
    await connect(wallet, origin);
    await importSigner(wallet, 'QA120 other account');
    await wallet.gotoRoute('#/settings/networks/connected-sites');
    for (const viewport of [
      { width: 320, height: 360 },
      { width: 400, height: 480 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(
        page.getByText(`Connected to: ${label}`, { exact: true })
      ).toBeVisible();
      const button = page.getByRole('button', {
        name: `${en.settings.editConnection}: ${origin}`,
        exact: true,
      });
      const exposed = await button.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2
        );
        return (
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          !!hit &&
          (hit === element || element.contains(hit))
        );
      });
      expect(exposed).toBe(true);
      await capture(page, info, `connected-label-${viewport.width}`);
    }
    await page
      .getByRole('button', {
        name: `${en.settings.editConnection}: ${origin}`,
        exact: true,
      })
      .click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: en.settings.deleteConnected, exact: true })
      .click();
    await expect(
      page.getByText(en.settings.connectedSiteCount_zero, { exact: true })
    ).toBeVisible();
  });
});

test('network typeahead preserves spaces in group-prefixed custom names', async ({}, info) => {
  test.setTimeout(120000);
  await withWallet('qa120-network-typeahead', async (wallet, origin) => {
    const page = wallet.page;
    await wallet.switchNetwork('Syscoin Testnet', 'UTXO');
    await wallet.removeInactiveNetwork('Syscoin NEVM Testnet');
    const trigger = page
      .getByRole('button')
      .filter({ hasText: /UTXO|EVM/ })
      .first();
    await trigger.click();
    await page
      .getByRole('menuitem', { name: en.networkMenu.customRpc, exact: true })
      .click();
    await page
      .getByRole('combobox', { name: en.settings.label, exact: true })
      .fill('EVM Custom');
    await page.locator('#rpc_symbol').fill('TSYS');
    await page.locator('#rpc_chainId').fill('5700');
    await page.locator('#rpc_explorer').fill(`${origin}/explorer-5700`);
    await page.locator('#rpc_url').fill(REGISTERED_RPC[5700]);
    await page.locator('#rpc_url').press('Tab');
    await page
      .getByRole('button', { name: en.buttons.save, exact: true })
      .click();
    await expect(page).toHaveURL(/#\/home$/);
    await wallet.ensureOnHome();
    await page.setViewportSize({ width: 320, height: 360 });
    await trigger.click();
    const menu = page.getByRole('menu');
    const group = menu.getByRole('menuitem', {
      name: en.networkMenu.evmNetworks,
      exact: true,
    });
    if ((await group.getAttribute('aria-expanded')) !== 'true')
      await group.click();
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    await expect(
      menu.getByRole('menuitem', { name: 'Rollux', exact: true })
    ).toHaveCount(0);
    const target = menu.getByRole('menuitem', {
      name: 'EVM Custom',
      exact: true,
    });
    await expect(target).toBeVisible();
    await menu.press('Home');
    for (const key of ['E', 'V', 'M', 'Space', 'C']) await menu.press(key);
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    await expect(menu).toHaveAttribute(
      'aria-activedescendant',
      (await target.getAttribute('id'))!
    );
    await capture(page, info, 'network-prefix-typeahead');
    await menu.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });
});
