import { expect, test } from '@playwright/test';
import { utils as sys } from 'syscoinjs-lib';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import { focusRingContrast } from '../harness/focusRingGeometry';
import {
  bitcoinHdIdentifiers,
  bitcoinHdRead,
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import {
  createUtxoFixture,
  installUtxoFixtureRoutes,
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

test('WIF import keeps every address type reachable in narrow windows without importing a key', async ({}, info) => {
  test.setTimeout(120_000);
  const before = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'ImportLayoutSynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch('account-import-edge', {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    const routes = await installUtxoFixtureRoutes(
      wallet.context,
      createUtxoFixture(),
      server.url
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.ensureOnHome();
    await wallet.switchNetwork('Syscoin Testnet', 'UTXO');
    const page = wallet.page;
    await wallet.gotoRoute('#/settings/account/import');
    // Public fixture material only. Never import or broadcast with this key.
    const hd = new sys.HDSigner(UTXO_FIXTURE_SEED, '', true);
    const wif = hd.deriveKeypair("m/84'/1'/0'/0/0").toWIF();
    await page.locator('#import-account-identifier').fill(wif);
    const choices = ['SegWit (P2WPKH)', 'Legacy (P2PKH)', 'Taproot (P2TR)'];
    for (const viewport of [
      { width: 320, height: 360 },
      { width: 400, height: 480 },
    ]) {
      await page.setViewportSize(viewport);
      for (const name of choices) {
        const choice = page.getByRole('radio', { name });
        await expect(choice).toBeVisible();
        const label = choice.locator('..');
        await label.scrollIntoViewIfNeeded();
        const box = (await label.boundingBox())!;
        expect
          .soft(box.x, `${name} starts within the viewport`)
          .toBeGreaterThanOrEqual(0);
        expect
          .soft(box.x + box.width, `${name} ends within the viewport`)
          .toBeLessThanOrEqual(viewport.width);
        expect
          .soft(
            await label.evaluate(
              (element) => element.scrollWidth <= element.clientWidth
            ),
            `${name} text is not clipped`
          )
          .toBe(true);
        await choice.click();
        await expect(choice).toBeChecked();
      }
      await info.attach(
        `import-address-types-${viewport.width}x${viewport.height}`,
        {
          body: await page.screenshot({
            animations: 'disabled',
            mask: [page.locator('input[type=text]')],
          }),
          contentType: 'image/png',
        }
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth)
      ).toBe(viewport.width);
    }
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.locator('#import-account-identifier')).toHaveCount(0);
    expect(routes.deniedWrites).toEqual([]);
    status = info.errors.length === 0 ? 'passed' : 'failed';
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
});

test('public XPUB copy is a keyboard control in the private-key view at narrow heights', async ({}, info) => {
  test.setTimeout(120_000);
  const before = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  const fixture = bitcoinHdIdentifiers();
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'PublicXpubSynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch('public-xpub-keyboard-edge', {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    const routes = await installIsolatedVaultRoutes(
      wallet.context,
      createIsolatedVaultFixture(),
      server.url,
      bitcoinHdRead()
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.ensureOnHome();
    await wallet.switchNetwork('Syscoin Testnet', 'UTXO');
    await wallet.gotoRoute('#/settings/account/private-key');
    await expect(
      wallet.page.getByText(en.settings.phraseDerivedPaymentBackup, {
        exact: true,
      })
    ).toBeVisible();
    await expect(
      wallet.page.getByText(en.settings.yourXpub, { exact: true })
    ).toHaveCount(0);
    await expect(
      wallet.page.getByText(en.settings.yourPrivateKey, { exact: true })
    ).toHaveCount(0);
    await expect(wallet.page.locator('input[type=password]')).toHaveCount(0);
    await wallet.gotoRoute('#/home');
    await wallet.switchNetwork('Bitcoin', 'UTXO');
    await wallet.gotoRoute('#/settings/account/private-key');
    const page = wallet.page;
    await expect(
      page.getByText(en.settings.yourXpub, { exact: true })
    ).toBeVisible();
    await page.evaluate(() => {
      (window as any).__publicCopies = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) =>
            (window as any).__publicCopies.push(value),
        },
      });
    });
    const copy = page.getByRole('button', {
      name: `${en.buttons.copy} ${en.settings.yourXpub}`,
      exact: true,
    });
    // A semantic button must exist; click-only cards are not keyboard controls.
    expect(await copy.count()).toBe(1);
    for (const viewport of [
      { width: 320, height: 360 },
      { width: 400, height: 480 },
    ]) {
      // Each viewport checks a fresh copy action. Let the previous notification
      // finish naturally so the wallet's intentional toast dedup is not raced.
      await expect(page.locator('.Toastify__toast')).toHaveCount(0, {
        timeout: 10_000,
      });
      await page.setViewportSize(viewport);
      await page.locator('input[type=password]').click();
      for (let step = 0; step < 20; step++) {
        await page.keyboard.press('Shift+Tab');
        if (
          await copy.evaluate((element) => element === document.activeElement)
        )
          break;
      }
      await expect(copy).toBeFocused();
      const box = (await copy.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await page.keyboard.press('Enter');
      await expect(
        page.getByText(en.settings.successfullyCopied, { exact: true })
      ).toBeVisible();
      await info.attach(
        `public-xpub-copy-${viewport.width}x${viewport.height}`,
        {
          body: await page.screenshot({
            animations: 'allow',
            mask: [page.locator('input')],
          }),
          contentType: 'image/png',
        }
      );
    }
    expect(await page.evaluate(() => (window as any).__publicCopies)).toEqual([
      fixture.xpub,
      fixture.xpub,
    ]);
    await expect(
      page.getByText(en.settings.successfullyCopied, { exact: true })
    ).toBeHidden({ timeout: 10_000 });
    await page.evaluate(() => {
      (navigator.clipboard as any).writeText = async () => {
        throw new Error('Synthetic clipboard permission refusal');
      };
    });
    await copy.click();
    await expect(
      page.getByText(en.transactions.copyFailed, { exact: true })
    ).toBeVisible();
    expect(
      await page
        .getByText(en.settings.successfullyCopied, { exact: true })
        .count()
    ).toBe(0);
    expect(routes.deniedWrites).toEqual([]);
    status = info.errors.length === 0 ? 'passed' : 'failed';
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
});

test('late language preference reads preserve keyboard-selected drafts in short windows', async ({}, info) => {
  test.setTimeout(120_000);
  const before = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'LanguageDraftSynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch('language-draft-edge', {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    const routes = await installUtxoFixtureRoutes(
      wallet.context,
      createUtxoFixture(),
      server.url
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.ensureOnHome();
    const page = wallet.page;
    await page.evaluate(() => {
      const original = chrome.storage.local.get.bind(chrome.storage.local);
      (window as any).__languageReads = [];
      (window as any).__restoreLanguageReads = () => {
        chrome.storage.local.get = original;
      };
      chrome.storage.local.get = ((
        keys: unknown,
        callback?: (result: unknown) => void
      ) => {
        if (
          Array.isArray(keys) &&
          keys.length === 1 &&
          keys[0] === 'language' &&
          callback
        ) {
          (window as any).__languageReads.push(callback);
          return;
        }
        return (original as any)(keys, callback);
      }) as typeof chrome.storage.local.get;
    });
    for (const viewport of [
      { width: 320, height: 360 },
      { width: 400, height: 480 },
    ]) {
      await page.setViewportSize(viewport);
      await wallet.gotoRoute('#/settings/languages');
      await expect
        .poll(() => page.evaluate(() => (window as any).__languageReads.length))
        .toBe(1);
      const trigger = page.getByRole('button', {
        name: en.settings.setYourPreferredLanguage,
        exact: true,
      });
      await trigger.click();
      await page.keyboard.type('ger');
      await page.keyboard.press('Enter');
      await expect(trigger).toContainText('Deutsch');
      await page.evaluate(() =>
        (window as any).__languageReads.shift()({ language: 'en' })
      );
      await expect(trigger).toContainText('Deutsch');
      await expect(
        page.getByRole('button', { name: en.buttons.save, exact: true })
      ).toBeEnabled();
      await info.attach(`language-draft-${viewport.width}x${viewport.height}`, {
        body: await page.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
      await wallet.gotoRoute('#/home');
    }
    await page.evaluate(() => (window as any).__restoreLanguageReads());
    expect(routes.deniedWrites).toEqual([]);
    status = info.errors.length === 0 ? 'passed' : 'failed';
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
});

test('About support links and URL copy are named keyboard controls in small windows', async ({}, info) => {
  test.setTimeout(120_000);
  const before = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'SupportLinksSynthetic!2026',
    rpcUrl: server.url,
  });
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  try {
    wallet = await PaliWallet.launch('about-keyboard-edge', {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    const routes = await installUtxoFixtureRoutes(
      wallet.context,
      createUtxoFixture(),
      server.url
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.ensureOnHome();
    await wallet.gotoRoute('#/settings/about');
    const page = wallet.page;
    const supportUrl = 'https://discord.com/invite/syscoin';
    const support = page.getByRole('link', {
      name: en.settings.clickHereSupport,
      exact: true,
    });
    const address = page.getByRole('link', { name: supportUrl, exact: true });
    const copy = page.getByRole('button', {
      name: `${en.buttons.copy} ${en.settings.userSupport}`,
      exact: true,
    });
    const close = page
      .getByRole('button', { name: en.buttons.close, exact: true })
      .filter({ hasText: new RegExp(`^${en.buttons.close}$`) });
    const expectCloseUnobscured = async (control = close) => {
      const result = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hits = [
          [rect.left + 2, rect.top + rect.height / 2],
          [rect.right - 2, rect.top + rect.height / 2],
          [rect.left + rect.width / 2, rect.top + 2],
          [rect.left + rect.width / 2, rect.bottom - 2],
        ].map(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          return {
            clear: !!hit && (element === hit || element.contains(hit)),
            tag: hit?.tagName,
            className: hit?.className,
          };
        });
        return {
          bounds: rect.toJSON(),
          hits,
          clear:
            rect.width > 0 &&
            rect.height > 0 &&
            rect.top >= 0 &&
            rect.bottom <= innerHeight &&
            hits.every((hit) => hit.clear),
        };
      });
      expect(result.clear, JSON.stringify(result)).toBe(true);
    };
    const settleToast = async (message: string) => {
      const toast = page
        .locator('.Toastify__toast')
        .filter({ hasText: message });
      await expect(toast).toBeVisible();
      // Wait for this toast's own entrance animation, not the descendant
      // auto-close progress animation: assert while feedback is still present.
      await toast.evaluate((element) =>
        Promise.all(
          element
            .getAnimations()
            .map((animation) => animation.finished.catch(() => undefined))
        )
      );
      await expect(toast).toBeVisible();
      return toast;
    };
    expect(await support.count()).toBe(1);
    expect(await address.count()).toBe(1);
    expect(await copy.count()).toBe(1);
    await expect(support).toHaveAttribute('href', supportUrl);
    await expect(address).toHaveAttribute('href', supportUrl);
    await page.evaluate(() => {
      (window as any).__supportCopies = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) =>
            (window as any).__supportCopies.push(value),
        },
      });
    });
    for (const viewport of [
      { width: 320, height: 360 },
      { width: 400, height: 480 },
    ]) {
      // Reusing a still-visible toast can mistake its exit animation for the
      // new copy's entrance. Preserve every live-toast check below and start
      // only once the previous viewport's notification has finished.
      await expect(page.locator('.Toastify__toast')).toHaveCount(0, {
        timeout: 10_000,
      });
      await page.setViewportSize(viewport);
      await page
        .getByRole('button', { name: 'Pali API', exact: true })
        .click({ trial: true });
      for (let step = 0; step < 20; step++) {
        await page.keyboard.press('Tab');
        if (
          await copy.evaluate((element) => document.activeElement === element)
        )
          break;
      }
      await expect(copy).toBeFocused();
      expect(await focusRingContrast(copy)).toBeGreaterThanOrEqual(3);
      const box = (await copy.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({
        path: info.outputPath(
          `about-support-${viewport.width}x${viewport.height}.png`
        ),
        animations: 'disabled',
      });
      await page.keyboard.press('Enter');
      const toast = await settleToast(en.settings.linkCopied);
      await expectCloseUnobscured();
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height + 40,
      });
      await expect(toast).toBeVisible();
      await expectCloseUnobscured();
    }
    expect(await page.evaluate(() => (window as any).__supportCopies)).toEqual([
      supportUrl,
      supportUrl,
    ]);
    await expect(page.locator('.Toastify__toast')).toHaveCount(0, {
      timeout: 10_000,
    });
    await page.evaluate(() => {
      (navigator.clipboard as any).writeText = async () => {
        throw new Error('Synthetic clipboard permission refusal');
      };
    });
    await copy.click();
    await settleToast(en.transactions.copyFailed);
    await expectCloseUnobscured();
    await expect(page.locator('.Toastify__toast')).toHaveCount(0, {
      timeout: 10_000,
    });
    await page.evaluate(() => {
      (navigator.clipboard as any).writeText = async () => undefined;
    });
    await page.setViewportSize({ width: 320, height: 360 });
    await copy.click();
    const heldToast = await settleToast(en.settings.linkCopied);
    // Toastify supports pause-on-window-blur. Pause only its dismissal timer
    // while navigating/saving so slow CI does not race the two-second lifetime;
    // entrance animations and actual layout/hit-testing remain unchanged.
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(heldToast.locator('.Toastify__progress-bar')).toHaveCSS(
      'animation-play-state',
      'paused'
    );
    // Navigate normally while the copy notification is alive, then save a
    // disposable preference. The modal footer is in-flow, unlike the page
    // action above, and must be protected without waiting for toast expiry.
    await wallet.gotoRoute('#/settings/currency');
    await page
      .getByRole('button', { name: en.settings.setYourPreferred, exact: true })
      .click();
    const search = page.getByRole('textbox', {
      name: en.settings.searchCurrencies,
      exact: true,
    });
    await search.fill('eur');
    // Use the dropdown's normal keyboard path so the deliberately held toast
    // need not be dismissed just to pass over a temporary option overlay.
    await search.press('Tab');
    await page.keyboard.press('Enter');
    await page
      .getByRole('button', { name: en.buttons.save, exact: true })
      .click();
    const modal = page.getByRole('dialog');
    const action = modal.locator('#got-it-btn');
    await expect(action).toBeVisible();
    const modalToast = await settleToast(en.settings.linkCopied);
    await expectCloseUnobscured(action);
    await page.screenshot({
      path: info.outputPath('modal-footer-with-live-toast-320x360.png'),
      animations: 'allow',
    });
    await expect(modalToast).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await action.click();
    await expect(modal).toBeHidden();
    expect(routes.deniedWrites).toEqual([]);
    status = info.errors.length === 0 ? 'passed' : 'failed';
  } finally {
    try {
      await wallet?.page
        .evaluate(() => window.dispatchEvent(new Event('focus')))
        .catch(() => undefined);
    } catch (error) {
      status = 'failed';
      throw error;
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
});
