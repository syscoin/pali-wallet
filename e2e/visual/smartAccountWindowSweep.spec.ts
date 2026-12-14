import { expect, test, type Locator, type Page } from '@playwright/test';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import webpack from 'webpack';

import de from '../../source/assets/locales/de.json';
import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import { dismissRejectedApproval } from '../harness/dismissRejectedApproval';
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

async function exposed(locator: Locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let node = element.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node),
        b = node.getBoundingClientRect();
      if (/auto|hidden|scroll|clip/.test(style.overflowX)) {
        clip.left = Math.max(clip.left, b.left + node.clientLeft);
        clip.right = Math.min(
          clip.right,
          b.left + node.clientLeft + node.clientWidth
        );
      }
      if (/auto|hidden|scroll|clip/.test(style.overflowY)) {
        clip.top = Math.max(clip.top, b.top + node.clientTop);
        clip.bottom = Math.min(
          clip.bottom,
          b.top + node.clientTop + node.clientHeight
        );
      }
    }
    return (
      box.width > 0 &&
      box.height > 0 &&
      box.left >= clip.left - 0.5 &&
      box.right <= clip.right + 0.5 &&
      box.top >= clip.top - 0.5 &&
      box.bottom <= clip.bottom + 0.5 &&
      [
        [box.left + 2, box.top + box.height / 2],
        [box.right - 2, box.top + box.height / 2],
        [box.left + box.width / 2, box.top + 2],
        [box.left + box.width / 2, box.bottom - 2],
      ].every(([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return hit && (hit === element || element.contains(hit));
      })
    );
  });
}

async function assertNoHorizontalClip(page: Page, label: string) {
  const overflows = await page.evaluate(() => {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    const roots = dialogs.length
      ? dialogs
      : [
          ...document.querySelectorAll(
            '[data-navigation-scroll], #app-root, .page-content > div'
          ),
        ];
    return roots
      .filter((node) => {
        const style = getComputedStyle(node),
          b = node.getBoundingClientRect();
        return (
          style.display !== 'none' &&
          b.width > 0 &&
          b.height > 0 &&
          (b.left < -0.5 ||
            b.right > innerWidth + 0.5 ||
            // The outer layout includes intentionally hidden dropdown layers;
            // only the visible page or dialog is a content-overflow boundary.
            (node.getAttribute('data-navigation-scroll') !== 'wallet-layout' &&
              node.id !== 'app-root' &&
              node.scrollWidth > node.clientWidth + 1))
        );
      })
      .map((node) => ({
        tag: node.tagName,
        id: node.id,
        scroll: node.getAttribute('data-navigation-scroll'),
        width: node.clientWidth,
        scrollWidth: node.scrollWidth,
        bounds: node.getBoundingClientRect().toJSON(),
      }));
  });
  expect.soft(overflows, `${label}: no horizontal clipping`).toEqual([]);
}

test('long personal signing requests retain accessible actions in narrow and short windows', async ({}, info) => {
  test.setTimeout(240_000);
  const previous = { ...E2E_CONFIG };
  const server = await startUtxoFixtureServer();
  let wallet: PaliWallet | undefined;
  let status: 'passed' | 'failed' = 'failed';
  let page: Page | undefined;
  const errors: string[] = [];
  const directory = path.join(
    E2E_CONFIG.artifactsDir,
    'smart-account-window-sweep'
  );
  fs.mkdirSync(directory, { recursive: true });
  const capture = async (label: string) => {
    const file = path.join(directory, `${label}.png`);
    await page!.mouse.move(0, 0);
    await page!.screenshot({ path: file, animations: 'disabled' });
    await info.attach(label, { path: file, contentType: 'image/png' });
  };
  Object.assign(E2E_CONFIG, {
    ...(process.env.PALI_TEST_DAPP_EXTENSION_PATH
      ? { extensionPath: process.env.PALI_TEST_DAPP_EXTENSION_PATH }
      : {}),
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'SyntheticWindowSweepOnly!2026',
    rpcUrl: server.url,
  });
  try {
    wallet = await PaliWallet.launch('smart-account-window-sweep', {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });

    const fixture = createIsolatedVaultFixture();
    const routes = await installIsolatedVaultRoutes(
      wallet.context,
      fixture,
      server.url
    );
    await wallet.importSeedAndCreatePassword();
    await wallet.switchNetwork('Syscoin NEVM Testnet', 'EVM');
    await wallet.ensureOnHome();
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
    ).toEqual([fixture.evmAddresses[0].toLowerCase()]);
    for (const language of ['en', 'de']) {
      const copy = language === 'de' ? de : en;
      await wallet.page.evaluate(
        (locale) => chrome.storage.local.set({ language: locale }),
        language
      );
      const message = 'Synthetic message for local layout only. '.repeat(32);
      const id = await startRequest(dapp, 'personal_sign', [
        message,
        connected.result[0],
      ]);
      page = await popupFor(wallet.context, dapp, id);
      page.on('pageerror', (error) => errors.push(error.message));
      await expect(page).toHaveURL(/\/external\/tx\/ethSign/);
      const cancelAction = page.getByRole('button', {
        name: copy.buttons.cancel,
        exact: true,
      });
      const confirmAction = page.getByRole('button', {
        name: copy.buttons.confirm,
        exact: true,
      });
      await expect(confirmAction).toBeEnabled();
      for (const viewport of [
        { width: 400, height: 620 },
        { width: 400, height: 360 },
        { width: 320, height: 360 },
        { width: 400, height: 480 },
      ]) {
        const label = `personal-sign-${language}-${viewport.width}x${viewport.height}`;
        await page.setViewportSize(viewport);
        await cancelAction.scrollIntoViewIfNeeded();
        expect.soft(await exposed(cancelAction), `Cancel ${label}`).toBe(true);
        expect
          .soft(await exposed(confirmAction), `Confirm ${label}`)
          .toBe(true);
        await assertNoHorizontalClip(page, label);
        await capture(label);
        const pending = await rpcObservation(dapp, id);
        expect(pending.params).toEqual([message, connected.result[0]]);
        expect(pending.settled).not.toBe(true);
        expect(pending.error).toBeUndefined();
        expect(pending.result).toBeUndefined();
      }
      const cancelled = await dismissRejectedApproval({
        click: () => cancelAction.click(),
        isClosed: () => page!.isClosed(),
        settle: () => settle(dapp, id),
      });
      expect(cancelled.error?.code).toBe(4001);
      expect(cancelled.result).toBeUndefined();
    }
    expect(errors).toEqual([]);
    expect(routes.deniedWrites).toEqual([]);
    if (test.info().errors.length === 0) status = 'passed';
  } finally {
    try {
      await page?.close().catch(() => undefined);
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
          Object.assign(E2E_CONFIG, previous);
        }
      }
    }
  }
});

test('busy signing, device prompts and long diagnostic overlays fit small windows', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const root = E2E_CONFIG.repoRoot;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pali-busy-window-'));
  const output = path.join(directory, 'dist');
  const entry = path.join(directory, 'entry.tsx');
  const screenshots = path.join(E2E_CONFIG.artifactsDir, 'smart-account-busy');
  fs.mkdirSync(screenshots, { recursive: true });
  const inertHooks = path.join(directory, 'hooks.ts');
  fs.writeFileSync(
    inertHooks,
    `
    const forbidden = () => { throw new Error('No wallet actions in component fixture'); };
    export const useUtils = () => ({alert:{info:forbidden},useCopyClipboard:()=>[false,forbidden]});
  `
  );
  fs.writeFileSync(
    entry,
    `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import i18next from 'i18next';
    import {I18nextProvider} from 'react-i18next';
    import en from ${JSON.stringify(
      path.join(root, 'source/assets/locales/en.json')
    )};
    import de from ${JSON.stringify(
      path.join(root, 'source/assets/locales/de.json')
    )};
    import {PqSigningOverlay} from ${JSON.stringify(
      path.join(root, 'source/components/Loading/PqSigningOverlay')
    )};
    import {PqOperationStatus} from ${JSON.stringify(
      path.join(root, 'source/components/Loading/PqOperationStatus')
    )};
    import {PageLoadingOverlay} from ${JSON.stringify(
      path.join(root, 'source/components/Loading/PageLoadingOverlay')
    )};
    import {DeviceWaitingBanner} from ${JSON.stringify(
      path.join(root, 'source/components/DeviceWaitingBanner')
    )};
    import {ConfirmationModal, ErrorModal} from ${JSON.stringify(
      path.join(root, 'source/components/Modal/Modal')
    )};
    import ${JSON.stringify(path.join(root, 'source/assets/styles/index.css'))};
    import ${JSON.stringify(path.join(root, 'source/assets/fonts/index.css'))};
    const query=new URLSearchParams(location.search), locale=query.get('locale')||'en', mode=query.get('mode');
    const copy=locale==='de'?de:en;
    i18next.init({lng:locale,initImmediate:false,resources:{en:{translation:en},de:{translation:de}},interpolation:{escapeValue:false}});
    function Fixture() {
      return <I18nextProvider i18n={i18next}>
      <main className="min-h-screen bg-surface-base p-4 text-content-primary">
        {mode==='confirmation' && <ConfirmationModal show title={copy.buttons.confirm} description={copy.settings.slhDsaSigningOverlayDescription} buttonText={copy.buttons.confirm} onClick={()=>{}} onClose={()=>{}} />}
        {mode==='pq' && <PqSigningOverlay show expectedSeconds={90} title={copy.settings.slhDsaSigningInProgress} subtitle={copy.settings.slhDsaSigningOverlayDescription} />}
        {mode==='setup' && <PqOperationStatus show expectedSeconds={180} startedAt={Date.now()-400000} title={copy.settings.slhDsaSigningInProgress} progressLabel="SHRINCS 95%" progressPercent={95} />}
        {mode==='device' && <DeviceWaitingBanner show account={{isLedgerWallet:true}} />}
        {mode==='loading' && <PageLoadingOverlay isLoading nonBlocking message={copy.settings.slhDsaSigningOverlayDescription} />}
        {mode==='error' && <ErrorModal show title={copy.transactions.signatureFailed} description={copy.transactions.sorryWeCould} log={'Synthetic_Long_Diagnostic_'.repeat(60)} onClose={()=>{}} />}
        {mode==='long-title' && <ErrorModal show title={copy.transactions.signatureFailed + ' — ' + 'Synthetic regional development network '.repeat(12)} description={copy.transactions.sorryWeCould} log="Synthetic fixture only" onClose={()=>{}} />}
      </main>
    </I18nextProvider>;
    }
    createRoot(document.getElementById('root')!).render(<Fixture/>);
  `
  );
  await new Promise<void>((resolve, reject) => {
    const compiler = webpack({
      context: root,
      entry,
      mode: 'production',
      devtool: false,
      optimization: { minimize: false },
      output: { path: output, filename: 'fixture.js' },
      module: {
        rules: [
          {
            test: /\.[jt]sx?$/,
            exclude: /node_modules/,
            use: {
              loader: require.resolve('babel-loader'),
              options: {
                babelrc: false,
                configFile: false,
                presets: [
                  [
                    require.resolve('@babel/preset-env'),
                    { targets: { chrome: '120' } },
                  ],
                  require.resolve('@babel/preset-react'),
                  require.resolve('@babel/preset-typescript'),
                ],
              },
            },
          },
          {
            test: /\.css$/,
            use: [
              require.resolve('style-loader'),
              {
                loader: require.resolve('css-loader'),
                options: { importLoaders: 1 },
              },
              {
                loader: require.resolve('postcss-loader'),
                options: {
                  postcssOptions: {
                    config: path.join(root, 'postcss.config.js'),
                  },
                },
              },
            ],
          },
          {
            test: /\.(svg|png|jpe?g|webp|woff2?|ttf)$/,
            type: 'asset/resource',
          },
        ],
      },
      resolve: {
        alias: {
          'hooks/useUtils$': inertHooks,
          assets: path.join(root, 'source/assets'),
          components: path.join(root, 'source/components'),
          hooks: path.join(root, 'source/hooks'),
          utils: path.join(root, 'source/utils'),
        },
        extensions: ['.tsx', '.ts', '.js', '.json'],
        modules: [path.join(root, 'node_modules'), 'node_modules'],
      },
      resolveLoader: { modules: [path.join(root, 'node_modules')] },
    });
    compiler.run((error, stats) =>
      compiler.close(() =>
        error || stats?.hasErrors()
          ? reject(
              error || new Error(stats?.toString({ all: false, errors: true }))
            )
          : resolve()
      )
    );
  });
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url!, 'http://127.0.0.1').pathname;
    if (request.method !== 'GET') return void response.writeHead(403).end();
    if (pathname === '/') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      return void response.end(
        '<!doctype html><html><body><div id="root"></div><script src="/fixture.js"></script></body></html>'
      );
    }
    const file = path.join(output, path.basename(pathname));
    if (!fs.existsSync(file)) return void response.writeHead(404).end();
    if (pathname.endsWith('.js'))
      response.setHeader('Content-Type', 'text/javascript');
    response.end(fs.readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort('blockedbyclient')
  );
  try {
    for (const locale of ['en', 'de'])
      for (const viewport of [
        { width: 320, height: 360 },
        { width: 400, height: 360 },
        { width: 400, height: 480 },
      ])
        for (const mode of [
          'confirmation',
          'pq',
          'setup',
          'device',
          'loading',
          'error',
          'long-title',
        ]) {
          await page.setViewportSize(viewport);
          await page.goto(`${origin}/?locale=${locale}&mode=${mode}`);
          const label = `${mode}-${locale}-${viewport.width}x${viewport.height}`;
          const target =
            mode === 'pq' ||
            mode === 'error' ||
            mode === 'long-title' ||
            mode === 'confirmation'
              ? page.getByRole('dialog')
              : mode === 'device'
              ? page.getByTestId('device-waiting-banner')
              : mode === 'loading'
              ? page.getByRole('status')
              : page.locator('main > div');
          await expect(target).toBeVisible();
          await page.evaluate(() => document.fonts.ready);
          await assertNoHorizontalClip(page, label);
          const bounds = (await target.boundingBox())!;
          expect.soft(bounds.y, label).toBeGreaterThanOrEqual(0);
          expect
            .soft(bounds.x + bounds.width, label)
            .toBeLessThanOrEqual(viewport.width);
          expect
            .soft(bounds.y + bounds.height, label)
            .toBeLessThanOrEqual(viewport.height);
          if (mode === 'pq') {
            await page.keyboard.press('Escape');
            await expect(target).toBeVisible();
            await expect(target.getByRole('button')).toHaveCount(0);
          }
          if (mode === 'error' || mode === 'long-title') {
            expect
              .soft(await exposed(target.getByRole('button').last()), label)
              .toBe(true);
          }
          if (mode === 'long-title') {
            const title = target.getByRole('heading');
            await expect(title).toHaveAttribute('tabindex', '0');
            await title.focus();
            await page.keyboard.press('PageDown');
            await expect
              .poll(() => title.evaluate((node) => node.scrollTop))
              .toBeGreaterThan(0);
          }
          if (mode === 'confirmation') {
            const actions = target.locator('footer button');
            await expect(actions).toHaveCount(2);
            for (const action of await actions.all()) {
              expect
                .soft(await exposed(action), `${label}: footer action`)
                .toBe(true);
              expect(
                await action.evaluate(
                  (node) =>
                    node.scrollWidth <= node.clientWidth &&
                    node.scrollHeight <= node.clientHeight
                )
              ).toBe(true);
            }
          }
          const file = path.join(screenshots, `${label}.png`);
          await page.screenshot({ animations: 'disabled', path: file });
          await info.attach(label, { path: file, contentType: 'image/png' });
        }
    expect(errors).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
