import { type Locator, type Page, expect, test } from '@playwright/test';

import { E2E_CONFIG } from '../harness/config';
import { PaliWallet } from '../harness/pali';
import { startUtxoFixtureServer } from '../harness/utxoFixture';
import {
  createVisualFixture,
  installVisualFixtureRoutes,
  VISUAL_FIXTURE_ADDRESS,
  VISUAL_FIXTURE_CHAIN_ID,
  VISUAL_FIXTURE_SEED,
} from '../harness/visualFixture';

import { resetVisualScroll } from './scrollReset';
import { registerVisualSummaryHooks, visualJourneyName } from './summaryHooks';

// Pixel-baseline walk of the core screens. One onboarding, then every test
// navigates and asserts a masked screenshot against the committed baseline.
//
// Network reads come from a deterministic, launch-time fenced fixture. This
// covers the same funded-account layouts without depending on a public RPC.
// Masking policy: anything sourced from chain/market data is masked --
// balances, fiat values, fee estimates, tx history rows. Addresses and QR
// codes are deterministic for the fixed test seed and stay unmasked so
// regressions in address rendering are caught.

const SELF_ADDRESS = VISUAL_FIXTURE_ADDRESS;

let wallet: PaliWallet;
let smartAccountCreated = false;
let server: Awaited<ReturnType<typeof startUtxoFixtureServer>> | undefined;
let routes: Awaited<ReturnType<typeof installVisualFixtureRoutes>> | undefined;
let previousConfig: typeof E2E_CONFIG;

// Matches any "money-looking" number (balances, fiat, fees) anywhere on the
// page. The text engine resolves to the innermost matching elements.
const dynamicNumbers = (page: Page) => page.getByText(/\d[\d,]*\.\d{2,}/);

const commonMasks = (page = wallet.page): Locator[] => [
  dynamicNumbers(page),
  page.locator('#activity-panel-list'),
  page.locator('#activity-panel-empty'),
];

const settle = async (ms = 1200, page = wallet.page) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  // SYSCOIN: The last setup click can sit over the balance panel, whose
  // normal hover style dims the dots. Capture the neutral, non-hover state.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(ms);
  // SYSCOIN: Hash routing keeps one document alive across screens, so a scroll
  // container can carry either scroll axis from a previous test into the next
  // capture. Pin every baseline to its initial viewport for determinism.
  await page.evaluate(resetVisualScroll).catch(() => undefined);
  await page.waitForTimeout(150);
};

test.describe('visual baselines', () => {
  test.beforeAll(async ({}, workerInfo) => {
    previousConfig = { ...E2E_CONFIG };
    server = await startUtxoFixtureServer();
    const fixture = createVisualFixture();
    Object.assign(E2E_CONFIG, {
      chainId: VISUAL_FIXTURE_CHAIN_ID,
      networkLabel: 'zkTanenbaum',
      password: 'VisualFixture!2026',
      rpcUrl: server.url,
      seedPhrase: VISUAL_FIXTURE_SEED,
    });
    wallet = await PaliWallet.launch(
      visualJourneyName(workerInfo.workerIndex),
      {
        offlineHttpProxy: server.url,
      }
    );
    routes = await installVisualFixtureRoutes(
      wallet.context,
      fixture,
      server.url
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.switchNetwork(E2E_CONFIG.networkLabel);

    // Create the smart account up front so every account list below renders
    // the same set of rows regardless of test order.
    await wallet.gotoRoute('#/settings/account/new');
    await settle(600);
    const createSmartAccount = wallet.page
      .getByRole('button', { name: /create smart account/i })
      .first();
    const smartAccountsUnavailable = await wallet.page
      .getByText(/smart accounts are not ready on this network yet/i)
      .isVisible()
      .catch(() => false);
    if (
      !smartAccountsUnavailable &&
      (await createSmartAccount.isVisible().catch(() => false))
    ) {
      const unavailableMessage = wallet.page.getByText(
        /smart accounts are not ready on this network yet/i
      );
      const rpcTimeoutMessage = wallet.page.getByText(
        'Infrastructure RPC timed out. Refresh status before retrying.',
        { exact: true }
      );
      const okButton = wallet.page
        .getByRole('button', { name: /^ok$/i })
        .first();
      await createSmartAccount.click();
      const outcome = await Promise.race([
        unavailableMessage
          .waitFor({
            state: 'visible',
            timeout: E2E_CONFIG.slowActionTimeoutMs,
          })
          .then(() => 'unavailable' as const),
        rpcTimeoutMessage
          .waitFor({
            state: 'visible',
            timeout: E2E_CONFIG.slowActionTimeoutMs,
          })
          .then(() => 'rpc-timeout' as const),
        okButton
          .waitFor({
            state: 'visible',
            timeout: E2E_CONFIG.slowActionTimeoutMs,
          })
          .then(() => 'dialog' as const),
        wallet.page
          .waitForURL(/#\/home/, { timeout: E2E_CONFIG.slowActionTimeoutMs })
          .then(() => 'home' as const),
      ]);
      if (outcome === 'rpc-timeout') {
        throw new Error(
          'Visual fixture infrastructure RPC timed out after preflight; account creation was not retried'
        );
      }
      if (outcome === 'dialog') {
        await okButton.click();
        await wallet.page.waitForURL(/#\/home/, { timeout: 30_000 });
      }
      if (outcome !== 'unavailable') {
        smartAccountCreated = true;
        // Smart-account creation lands with the new account active; switch
        // back to Account 1 so home/send baselines use the HD account.
        await wallet.ensureOnHome();
        await wallet.page.locator('#general-settings-button').click();
        await wallet.page
          .getByText(/^Account 1 \(/)
          .first()
          .click();
        await wallet.page.waitForTimeout(2500);
      }
    }
    await wallet.ensureOnHome();
    expect(
      smartAccountCreated,
      'The funded visual fixture must have its local smart-account record'
    ).toBe(true);
    await expect(
      wallet.page.getByText('0xfFC8...AD23822ca1A50C', { exact: true }),
      'Visual baselines require the same deterministic QA account identity'
    ).toBeVisible();
    await expect(
      wallet.page.locator('#activity-panel-list'),
      'Funded-state goldens require a confirmed synthetic history row'
    ).toBeVisible({ timeout: 60_000 });
  });

  test.afterEach(() => {
    expect(routes?.deniedWrites ?? []).toEqual([]);
    expect(
      routes?.deniedUnknown.filter((request) => request.startsWith('rpc:')) ??
        [],
      'Every requested fixture RPC must have an explicit supported response'
    ).toEqual([]);
  });

  registerVisualSummaryHooks(test, () => wallet);

  test.afterAll(async ({}, info) => {
    try {
      await info.attach('offline-visual-network-evidence', {
        contentType: 'application/json',
        body: Buffer.from(
          JSON.stringify(
            {
              scope:
                'Synthetic network reads; no public-chain acceptance claimed',
              reads: routes?.reads,
              deniedWrites: routes?.deniedWrites,
              deniedUnknown: routes?.deniedUnknown,
              blockedByLaunchProxy: server?.blocked,
            },
            null,
            2
          )
        ),
      });
    } finally {
      await server?.close();
      if (previousConfig) Object.assign(E2E_CONFIG, previousConfig);
    }
  });

  test('home', async () => {
    await wallet.ensureOnHome();
    await settle();
    await expect(wallet.page).toHaveScreenshot(['home.png'], {
      mask: commonMasks(),
    });
  });

  test('settings menu', async () => {
    expect(smartAccountCreated).toBe(true);
    await wallet.ensureOnHome();
    await wallet.page.locator('#general-settings-button').click();
    await settle(600);
    await expect(wallet.page).toHaveScreenshot(['settings-menu.png'], {
      mask: commonMasks(),
    });
    await wallet.page.keyboard.press('Escape');
  });

  test('receive', async () => {
    await wallet.gotoRoute('#/receive');
    await expect(wallet.page.locator('#qr-code')).toBeVisible({
      timeout: 30_000,
    });
    // The header buttons stay disabled until the page fully settles; wait for
    // the copy button so the capture never races the loading state.
    await expect(wallet.page.locator('#copy-address-receive-btn')).toBeVisible({
      timeout: 30_000,
    });
    await settle(1200);
    await expect(wallet.page).toHaveScreenshot(['receive.png'], {
      mask: commonMasks(),
    });
  });

  test('send form', async () => {
    await wallet.ensureOnHome();
    await wallet.page.locator('#send-btn').click();
    await expect(wallet.page).toHaveURL(/send\/eth/, { timeout: 30_000 });
    const nextButton = wallet.page.locator('#send-eth-next-btn');
    // The first render is briefly enabled before the mount effect starts fee
    // initialization. Observe that transition before waiting for the durable
    // ready state so the screenshot cannot capture the loading spinner.
    await expect(nextButton)
      .toBeDisabled({ timeout: 5_000 })
      .catch(() => undefined);
    await expect(nextButton).toBeEnabled({
      timeout: E2E_CONFIG.slowActionTimeoutMs,
    });
    await settle();
    await expect(wallet.page).toHaveScreenshot(['send-eth.png'], {
      mask: commonMasks(),
    });
  });

  test('send confirm', async () => {
    await wallet.ensureOnHome();
    await wallet.page.locator('#send-btn').click();
    await expect(wallet.page).toHaveURL(/send\/eth/, { timeout: 30_000 });
    await wallet.page
      .getByPlaceholder(/receiver/i)
      .first()
      .fill(SELF_ADDRESS);
    await wallet.page
      .getByPlaceholder(/amount/i)
      .first()
      .fill('0.0001');
    await wallet.page.waitForTimeout(2000);
    await expect(
      wallet.page.getByText(/insufficient funds/i),
      'The synthetic fixture must cover the send amount and the current fee'
    ).toHaveCount(0);
    await wallet.page.getByRole('button', { name: /next/i }).first().click();
    await expect(wallet.page).toHaveURL(/send\/confirm/, { timeout: 30_000 });
    // Background fee estimation can outlast a fixed settle delay. Capture
    // the resolved fee layout only; never click Confirm in this visual walk.
    await settle(3000);
    await expect(
      wallet.page.getByText('Calculating...', { exact: true })
    ).toHaveCount(0, { timeout: E2E_CONFIG.slowActionTimeoutMs });
    await expect(
      wallet.page.getByRole('button', { name: 'Confirm', exact: true })
    ).toBeEnabled({ timeout: E2E_CONFIG.slowActionTimeoutMs });
    await expect(wallet.page).toHaveScreenshot(['send-confirm.png'], {
      mask: [...commonMasks(), wallet.page.getByText(/gwei/i)],
    });
    // Leave without submitting.
    await wallet.gotoRoute('#/home');
  });

  test('activity list', async () => {
    await wallet.gotoRoute('#/home?tab=activity');
    await wallet.ensureOnHome();
    await expect(wallet.page.locator('#activity-panel-list')).toBeVisible({
      timeout: 60_000,
    });
    await settle();
    await expect(wallet.page).toHaveScreenshot(['activity.png'], {
      mask: commonMasks(),
    });
  });

  test('tx details', async () => {
    await wallet.gotoRoute('#/home?tab=activity');
    await wallet.ensureOnHome();
    // Rows are not clickable as a whole; the drill-down affordance is the
    // detail arrow (cursor-pointer svg) rendered on confirmed rows.
    const detailArrow = wallet.page
      .locator('#activity-panel-list svg.cursor-pointer')
      .first();
    await expect(
      detailArrow,
      'Transaction-details golden requires a confirmed synthetic history row'
    ).toBeVisible({ timeout: 30_000 });
    await detailArrow.click();
    await expect(wallet.page).toHaveURL(/home\/details/, { timeout: 30_000 });
    await expect(wallet.page.locator('#details-view-content')).toBeVisible({
      timeout: 30_000,
    });
    await settle();
    // The whole detail list is chain data; baseline covers page chrome,
    // header and layout shell.
    await expect(wallet.page).toHaveScreenshot(['tx-details.png'], {
      mask: [...commonMasks(), wallet.page.locator('#details-view-content')],
    });
  });

  test('manage accounts', async () => {
    expect(smartAccountCreated).toBe(true);
    await wallet.gotoRoute('#/settings/manage-accounts');
    await expect(wallet.page.getByText(/^Account 1 \(/).first()).toBeVisible({
      timeout: 30_000,
    });
    await settle(600);
    const currentCapture = test
      .info()
      .outputPath('manage-accounts-current.png');
    await wallet.page.screenshot({
      animations: 'disabled',
      mask: commonMasks(),
      path: currentCapture,
    });
    await test.info().attach('manage-accounts-current', {
      contentType: 'image/png',
      path: currentCapture,
    });
    await expect(wallet.page).toHaveScreenshot(['manage-accounts.png'], {
      mask: commonMasks(),
    });
  });

  test('edit account', async () => {
    await wallet.gotoRoute('#/settings/manage-accounts');
    const account1Row = wallet.page
      .locator('li', { hasText: /Account 1 \(/ })
      .first();
    await expect(account1Row).toBeVisible({ timeout: 30_000 });
    await account1Row.locator('button').first().click();
    await expect(wallet.page).toHaveURL(/settings\/edit-account/, {
      timeout: 30_000,
    });
    await settle(600);
    await expect(wallet.page).toHaveScreenshot(['edit-account.png'], {
      mask: commonMasks(),
    });
  });

  test('custom rpc', async () => {
    await wallet.gotoRoute('#/settings/networks/custom-rpc');
    await settle();
    await expect(wallet.page).toHaveScreenshot(['custom-rpc.png'], {
      mask: commonMasks(),
    });
  });
});
