import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import { extensionEvidence } from '../harness/testDappConformance';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

const ORIGINAL_HASH = '0x' + 'ad'.repeat(32);
const CURRENT_HASH = '0x' + 'be'.repeat(32);
const MAINNET_RPC = 'https://rpc.syscoin.org';
const MAINNET_EXPLORER = 'https://explorer.syscoin.org';
const CLAIM_ORIGIN = 'https://chains.tools';
async function tabTo(page: Page, target: Locator) {
  for (let index = 0; index < 32; index++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement))
      break;
  }
  await expect(target).toBeFocused();
}

async function exposed(page: Page, target: Locator) {
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const viewport = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  expect(
    await target.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [
        [bounds.left + 2, bounds.top + bounds.height / 2],
        [bounds.right - 2, bounds.top + bounds.height / 2],
        [bounds.left + bounds.width / 2, bounds.top + 2],
        [bounds.left + bounds.width / 2, bounds.bottom - 2],
      ].every(([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return !!hit && (hit === element || element.contains(hit));
      });
    })
  ).toBe(true);
  return box;
}

const state = (page: Page) =>
  page.evaluate(async () => {
    const current = await chrome.runtime.sendMessage({
      type: 'getCurrentState',
    });
    const { activeAccount, activeNetwork, accounts } = current.vault;
    return {
      chainId: activeNetwork.chainId,
      kind: activeNetwork.kind,
      url: activeNetwork.url,
      address: accounts[activeAccount.type][activeAccount.id].address,
      status: current.vaultGlobal.networkStatus,
      loading: current.vaultGlobal.isPostNetworkSwitchLoading,
      switching: current.vaultGlobal.isSwitchingAccount,
    };
  });

// The second ordinary app document uses the same actual menu as PaliWallet.
// Do not assign wallet.page or call a controller mutation from evaluate().
async function switchOther(
  page: Page,
  label: string,
  group: 'EVM' | 'UTXO',
  chainId: number
) {
  const header = page
    .getByRole('button')
    .filter({ hasText: /UTXO|EVM/ })
    .first();
  await expect(header).toBeEnabled();
  await header.click();
  const menu = page.getByRole('menu');
  const section = menu
    .getByRole('menuitem', { name: new RegExp(`${group} Networks`, 'i') })
    .first();
  if ((await section.getAttribute('aria-expanded')) !== 'true')
    await section.click();
  await menu.getByRole('menuitem', { name: label, exact: true }).click();
  const faucetTitle = en.faucet.firstAccessTitle
    .replace('{{token}}', chainId === 57 ? 'SYS' : 'TSYS')
    .replace('{{network}}', label);
  const prompt = page.getByRole('dialog', { name: faucetTitle, exact: true });
  let previouslyReady = false;
  await expect
    .poll(async () => {
      const current = await state(page);
      if (
        current.chainId !== chainId ||
        current.kind !== (group === 'EVM' ? 'ethereum' : 'syscoin') ||
        current.status !== 'idle' ||
        current.loading ||
        current.switching
      ) {
        previouslyReady = false;
        return false;
      }
      if (await prompt.isVisible()) {
        await prompt
          .getByRole('button', { name: en.buttons.close, exact: true })
          .click();
        previouslyReady = false;
        return false;
      }
      const ready =
        (await header.isVisible()) &&
        (await page.locator('#home-balance').isVisible());
      const settled = ready && previouslyReady;
      previouslyReady = ready;
      return settled;
    })
    .toBe(true);
}

async function runFaucetScope(
  viewport: { height: number; width: number },
  info: TestInfo
) {
  test.setTimeout(120_000);
  expect(info.config.workers).toBe(1);
  expect(process.env.PALI_TEST_DAPP_REVISION).toMatch(/^[a-f0-9]{40}$/);
  expect(path.isAbsolute(E2E_CONFIG.extensionPath)).toBe(true);
  expect(E2E_CONFIG.extensionPath).toBe(
    process.env.PALI_TEST_DAPP_EXTENSION_PATH
  );
  const previous = { ...E2E_CONFIG };
  const runtime = extensionEvidence();
  expect(runtime.artifactSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(runtime.bundleHashes).toEqual({
    background: expect.stringMatching(/^[a-f0-9]{64}$/),
    external: expect.stringMatching(/^[a-f0-9]{64}$/),
    inpage: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  const testSourceSha256 = createHash('sha256')
    .update(fs.readFileSync(__filename))
    .digest('hex');
  let server: Awaited<ReturnType<typeof startUtxoFixtureServer>> | undefined;
  let wallet: PaliWallet | undefined;
  let routes:
    | Awaited<ReturnType<typeof installIsolatedVaultRoutes>>
    | undefined;
  let other: Page | undefined;
  let status: 'passed' | 'failed' = 'failed';
  const observations: Record<string, unknown> = {};
  const claims: Array<{ address: string; networkKey: string }> = [];
  const releases: Array<(success: boolean) => Promise<void>> = [];
  const deniedClaims: string[] = [];
  const deniedMainnet: unknown[] = [];
  const mainnetReads: string[] = [];
  const mainnetHeadReads: Array<{
    hash: string;
    number: string;
    params: unknown[];
  }> = [];
  const deniedMainnetExplorer: string[] = [];
  const mainnetExplorerReads: Array<{
    action: string;
    address: string;
    status: number;
  }> = [];
  try {
    server = await startUtxoFixtureServer();
    Object.assign(E2E_CONFIG, {
      seedPhrase: UTXO_FIXTURE_SEED,
      password: 'FaucetScopeSyntheticOnly!2026',
      rpcUrl: server.url,
    });
    wallet = await PaliWallet.launch(`faucet-request-scope-${viewport.width}`, {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    const fixture = createIsolatedVaultFixture();
    routes = await installIsolatedVaultRoutes(
      wallet.context,
      fixture,
      server.url
    );
    // Exact additional ordinary Syscoin NEVM endpoint. Every value is synthetic;
    // the launch proxy continues to deny all unhandled public traffic.
    await wallet.context.route(MAINNET_RPC + '/**', async (route) => {
      let payload: any;
      try {
        payload = route.request().postDataJSON();
      } catch {
        payload = null;
      }
      const calls = Array.isArray(payload) ? payload : [payload];
      const replies = calls.map((call) => {
        if (
          route.request().method() !== 'POST' ||
          call?.jsonrpc !== '2.0' ||
          !Array.isArray(call.params)
        )
          return undefined;
        let result: unknown;
        switch (call.method) {
          case 'eth_chainId':
            result = '0x39';
            break;
          case 'net_version':
            result = '57';
            break;
          case 'eth_blockNumber':
            result = '0x1';
            break;
          case 'eth_gasPrice':
          case 'eth_maxPriorityFeePerGas':
            result = '0x3b9aca00';
            break;
          case 'eth_getBalance':
          case 'eth_getTransactionCount':
            if (
              !fixture.evmAddresses.some(
                (address) =>
                  address.toLowerCase() === String(call.params[0]).toLowerCase()
              )
            )
              return undefined;
            result = '0x0';
            break;
          case 'eth_getCode':
            if (!/^0x[0-9a-f]{40}$/i.test(String(call.params[0])))
              return undefined;
            result = '0x';
            break;
          case 'eth_getLogs':
            result = [];
            break;
          case 'eth_getBlockByNumber': {
            if (
              !['latest', '0x0', '0x1'].includes(call.params[0]) ||
              typeof call.params[1] !== 'boolean'
            )
              return undefined;
            const genesis = call.params[0] === '0x0';
            const block = {
              number: genesis ? '0x0' : '0x1',
              hash: '0x' + (genesis ? '30' : '31').repeat(32),
              parentHash: '0x' + (genesis ? '00' : '30').repeat(32),
              nonce: '0x0000000000000000',
              timestamp: genesis ? '0x0' : '0x1',
              difficulty: '0x0',
              gasLimit: '0x1c9c380',
              gasUsed: '0x0',
              miner: '0x' + '00'.repeat(20),
              extraData: '0x',
              transactions: [],
              baseFeePerGas: '0x3b9aca00',
            };
            result = block;
            if (call.params[0] === 'latest' && call.params[1] === false)
              mainnetHeadReads.push({
                params: call.params,
                number: block.number,
                hash: block.hash,
              });
            break;
          }
          default:
            return undefined;
        }
        mainnetReads.push(call.method);
        return { jsonrpc: '2.0', id: call.id, result };
      });
      if (!calls.length || replies.some((reply) => reply === undefined)) {
        deniedMainnet.push(payload);
        return route.abort('blockedbyclient');
      }
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(Array.isArray(payload) ? replies : replies[0]),
      });
    });
    // Ordinary Syscoin NEVM history uses its configured explorer before RPC scanning.
    // An unavailable explorer is not a successful empty history; explicitly
    // serve only the healthy, empty account feeds needed by this fixture.
    await wallet.context.route(MAINNET_EXPLORER + '/**', async (route) => {
      const url = new URL(route.request().url());
      const action = url.searchParams.get('action') || '';
      const address = fixture.evmAddresses.find(
        (owner) =>
          owner.toLowerCase() === url.searchParams.get('address')?.toLowerCase()
      );
      const pending = action === 'pendingtxlist';
      const paged =
        url.searchParams.has('page') || url.searchParams.has('offset');
      const expectedKeys = pending
        ? ['action', 'address', 'module']
        : paged
        ? ['action', 'address', 'module', 'offset', 'page', 'sort']
        : ['action', 'address', 'module', 'sort'];
      if (
        route.request().method() !== 'GET' ||
        url.origin !== MAINNET_EXPLORER ||
        url.pathname !== '/api' ||
        url.searchParams.get('module') !== 'account' ||
        !['txlist', 'tokentx', 'pendingtxlist'].includes(action) ||
        !address ||
        [...url.searchParams.keys()].sort().join(',') !==
          expectedKeys.join(',') ||
        (!pending && url.searchParams.get('sort') !== 'desc') ||
        (paged &&
          (url.searchParams.get('page') !== '1' ||
            url.searchParams.get('offset') !== '30'))
      ) {
        deniedMainnetExplorer.push(url.href);
        return route.abort('blockedbyclient');
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ status: '1', message: 'OK', result: [] }),
      });
      mainnetExplorerReads.push({ action, address, status: 200 });
    });
    // Never forwards a faucet request: this handler owns each exact GET and
    // resolves it only with a locally authored response after the UI action.
    await wallet.context.route(
      CLAIM_ORIGIN + '/api/faucet/claim?*',
      async (route) => {
        const url = new URL(route.request().url());
        const networkKey = url.searchParams.get('networkKey') || '';
        const address = url.searchParams.get('walletAddress') || '';
        if (
          route.request().method() !== 'GET' ||
          [...url.searchParams.keys()].sort().join(',') !==
            'networkKey,walletAddress' ||
          !['nevm-testnet', 'nevm-mainnet'].includes(networkKey) ||
          !fixture.evmAddresses.includes(address)
        ) {
          deniedClaims.push(route.request().url());
          return route.abort('blockedbyclient');
        }
        const index = claims.length;
        claims.push({ networkKey, address });
        let resolve!: (success: boolean) => void;
        const response = new Promise<boolean>((done) => {
          resolve = done;
        });
        let completed!: () => void;
        const completion = new Promise<void>((done) => {
          completed = done;
        });
        releases.push(async (success) => {
          resolve(success);
          await completion;
        });
        const success = await response;
        try {
          await route.fulfill({
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify({
              data: {
                status: success,
                hash: index === 0 ? ORIGINAL_HASH : CURRENT_HASH,
                message: 'Synthetic cancelled response',
              },
            }),
          });
        } finally {
          completed();
        }
      }
    );

    await wallet.step(
      'faucet-scope: onboard and enter the eligible faucet through its normal Home action',
      async () => {
        await wallet!.importSeedAndCreatePassword();
        await wallet!.switchNetwork('Syscoin NEVM Testnet', 'EVM');
        const before = await state(wallet!.page);
        expect(before).toMatchObject({
          chainId: 5700,
          kind: 'ethereum',
          status: 'idle',
        });
        expect(fixture.evmAddresses).toContain(before.address);
        await wallet!.page
          .getByText(en.faucet.grabTextTwo.replace('{{token}}', 'TSYS'), {
            exact: true,
          })
          .click();
        await expect(wallet!.page).toHaveURL(/#\/faucet$/);
        await expect(
          wallet!.page.getByRole('button', {
            name: en.faucet.requestNow,
            exact: true,
          })
        ).toBeEnabled();
        await expect(
          wallet!.page.getByRole('button', {
            name: en.buttons.copy,
            exact: true,
          })
        ).toHaveCount(0);
        observations.initial = before;
        await wallet!.page.evaluate((hash) => {
          const observed = { oldHashSeen: false };
          (window as any).__faucetDomObservation = observed;
          const observe = () => {
            if (document.body.textContent?.includes(hash))
              observed.oldHashSeen = true;
          };
          new MutationObserver(observe).observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        }, ORIGINAL_HASH);
      }
    );
    await wallet.step(
      'faucet-scope: start one synthetic request and open a second ordinary wallet document',
      async (capture) => {
        await wallet!.page
          .getByRole('button', { name: en.faucet.requestNow, exact: true })
          .click();
        await expect.poll(() => claims.length).toBe(1);
        expect(claims[0]).toEqual({
          networkKey: 'nevm-testnet',
          address: (observations.initial as any).address,
        });
        await expect(
          wallet!.page.getByText(en.faucet.pleaseWait, { exact: true })
        ).toBeVisible();
        other = await wallet!.context.newPage();
        await other.goto(wallet!.appUrl('#/home'));
        await expect(other.locator('#home-balance')).toBeVisible();
        await expect(wallet!.page).toHaveURL(/#\/faucet$/);
        await capture(other);
      }
    );
    await wallet.step(
      'faucet-scope: change the selected network using only the second document menu',
      async (capture) => {
        await switchOther(other!, 'Syscoin NEVM', 'EVM', 57);
        await expect
          .poll(() => state(wallet!.page))
          .toMatchObject({ chainId: 57, kind: 'ethereum', status: 'idle' });
        await expect(wallet!.page).toHaveURL(/#\/faucet$/);
        await expect(
          wallet!.page.getByRole('button', {
            name: en.faucet.requestNow,
            exact: true,
          })
        ).toBeEnabled();
        observations.afterSwitch = await state(wallet!.page);
        const address = (observations.afterSwitch as any).address;
        // Observe the actual first healthy history read and finite RPC scan.
        // No direct controller refresh, fabricated head read or sleep is used.
        await expect
          .poll(() => mainnetExplorerReads)
          .toEqual(
            expect.arrayContaining(
              ['txlist', 'tokentx', 'pendingtxlist'].map((action) => ({
                action,
                address,
                status: 200,
              }))
            )
          );
        await expect
          .poll(() => mainnetReads)
          .toEqual(
            expect.arrayContaining([
              'eth_getBalance',
              'eth_getTransactionCount',
              'eth_getBlockByNumber',
            ])
          );
        expect(mainnetHeadReads).toContainEqual({
          params: ['latest', false],
          number: '0x1',
          hash: '0x' + '31'.repeat(32),
        });
        observations.mainnetHistory = {
          address,
          explorerReads: mainnetExplorerReads.slice(),
          rpcReads: mainnetReads.slice(),
          headReads: mainnetHeadReads.slice(),
        };
        await capture(other!);
      }
    );
    await wallet.step(
      'faucet-scope: retire the old response and complete a healthy current-network request',
      async () => {
        await releases[0](true);
        await wallet!.page
          .getByRole('button', { name: en.faucet.requestNow, exact: true })
          .click();
        await expect.poll(() => claims.length).toBe(2);
        expect(claims[1]).toEqual({
          networkKey: 'nevm-mainnet',
          address: (observations.afterSwitch as any).address,
        });
        await releases[1](true);
        await expect(
          wallet!.page.getByText(CURRENT_HASH, { exact: true })
        ).toBeVisible();
        await expect(
          wallet!.page.getByText(
            'Some $SYS has just been sent to your Syscoin NEVM wallet.',
            { exact: true }
          )
        ).toBeVisible();
        await expect(
          wallet!.page.getByText(ORIGINAL_HASH, { exact: true })
        ).toHaveCount(0);
        observations.dom = await wallet!.page.evaluate(
          () => (window as any).__faucetDomObservation
        );
        expect(observations.dom).toEqual({ oldHashSeen: false });
      }
    );
    // Observe only this synthetic public hash at the clipboard boundary. An
    // accepted write calls the real native method within the user gesture;
    // only completion delivery is held. Refusal deliberately never writes.
    await wallet.page.evaluate((hash) => {
      const descriptor = Object.getOwnPropertyDescriptor(
        navigator.clipboard,
        'writeText'
      );
      const original = navigator.clipboard.writeText.bind(navigator.clipboard);
      const writes: Array<{
        failed: boolean;
        nativeCompleted: boolean;
        settled: boolean;
        text: string;
      }> = [];
      let next: 'accept' | 'refuse' | undefined;
      let held:
        | {
            outcome: 'accept' | 'refuse';
            reject: (error: Error) => void;
            resolve: () => void;
          }
        | undefined;
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async (text: string) => {
          if (text !== hash) throw new Error('Unexpected non-fixture copy');
          const entry = {
            text,
            nativeCompleted: false,
            settled: false,
            failed: false,
          };
          writes.push(entry);
          const outcome = next;
          next = undefined;
          const gate = outcome
            ? new Promise<void>((resolve, reject) => {
                held = { outcome, resolve, reject };
              })
            : undefined;
          try {
            if (outcome !== 'refuse') {
              await original(text);
              entry.nativeCompleted = true;
            }
            if (gate) await gate;
          } catch (error) {
            entry.failed = true;
            throw error;
          } finally {
            entry.settled = true;
          }
        },
      });
      (window as any).__faucetCopy = {
        snapshot: () => ({ writes, held: !!held }),
        hold: (outcome: 'accept' | 'refuse') => {
          if (held) throw new Error('A clipboard completion is already held');
          next = outcome;
        },
        release: () => {
          if (!held) throw new Error('No clipboard completion is held');
          const pending = held;
          held = undefined;
          if (pending.outcome === 'accept') pending.resolve();
          else pending.reject(new Error('Synthetic native clipboard refusal'));
        },
        restore: () => {
          if (descriptor)
            Object.defineProperty(navigator.clipboard, 'writeText', descriptor);
          else delete (navigator.clipboard as any).writeText;
          held?.resolve();
          held = undefined;
        },
      };
    }, CURRENT_HASH);
    const page = wallet.page;
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate((title) => {
      const inspect = (target: Element) => {
        const style = getComputedStyle(target);
        const animation = target
          .getAnimations()
          .find(
            (candidate) =>
              candidate instanceof CSSAnimation &&
              candidate.animationName === 'slideIn'
          );
        return {
          connected: target.isConnected,
          reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
          name: style.animationName,
          duration: style.animationDuration,
          easing: style.animationTimingFunction,
          transform: style.transform,
          transition: style.transitionProperty,
          playState: animation?.playState ?? null,
          currentTime:
            typeof animation?.currentTime === 'number'
              ? animation.currentTime
              : null,
        };
      };
      const samples: Array<{
        initial: ReturnType<typeof inspect>;
        progressed: ReturnType<typeof inspect> | null;
      }> = [];
      const seen = new WeakSet<Element>();
      const observer = new MutationObserver(() => {
        const dialog = Array.from(
          document.querySelectorAll('[role="dialog"]')
        ).find((node) =>
          Array.from(node.querySelectorAll('h2')).some(
            (heading) => heading.textContent === title
          )
        );
        const target = dialog?.querySelector(
          '.relative.flex.w-full.justify-center'
        );
        if (!target || seen.has(target)) return;
        seen.add(target);
        // Capture the inserted sheet before its 200ms entrance can finish.
        const sample = { initial: inspect(target), progressed: null } as {
          initial: ReturnType<typeof inspect>;
          progressed: ReturnType<typeof inspect> | null;
        };
        samples.push(sample);
        setTimeout(() => {
          sample.progressed = inspect(target);
        }, 80);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      (window as any).__faucetSheetMotion = {
        snapshot: () => samples,
        stop: () => observer.disconnect(),
      };
    }, en.settings.successfullyCopied);
    const copy = page.getByRole('button', {
      name: en.buttons.copy,
      exact: true,
    });
    const copied = page.getByRole('dialog', {
      name: en.settings.successfullyCopied,
      exact: true,
    });
    const copyFailure = page.getByText(en.transactions.copyFailed, {
      exact: true,
    });
    const clipboard = () =>
      page.evaluate(() => (window as any).__faucetCopy.snapshot());
    let checkedSheetOpenings = 0;
    const waitForCopied = async (dismissal: 'close' | 'escape' = 'close') => {
      await expect(copied).toBeVisible();
      await expect(page).toHaveURL(/#\/faucet$/);
      expect(claims).toHaveLength(2);
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as any).__faucetSheetMotion.snapshot().length
          )
        )
        .toBe(checkedSheetOpenings + 1);
      await expect
        .poll(() =>
          page.evaluate(() =>
            Boolean(
              (window as any).__faucetSheetMotion.snapshot().at(-1)?.progressed
            )
          )
        )
        .toBe(true);
      const motion = await page.evaluate(() =>
        (window as any).__faucetSheetMotion.snapshot().at(-1)
      );
      checkedSheetOpenings++;
      expect(motion.initial.connected).toBe(true);
      expect(motion.progressed.connected).toBe(true);
      if (motion.initial.reduced) {
        expect(motion.initial.name).toBe('none');
        expect(motion.initial.playState).toBeNull();
        expect(motion.initial.currentTime).toBeNull();
        expect(motion.initial.transition).toBe('none');
        expect(motion.progressed.name).toBe('none');
        expect(motion.progressed.transform).toBe(motion.initial.transform);
      } else {
        expect(motion.initial.name).toBe('slideIn');
        expect(motion.initial.duration).toBe('0.2s');
        expect(motion.initial.easing).toBe('ease-in-out');
        expect(motion.initial.playState).toBe('running');
        expect(motion.initial.currentTime).not.toBeNull();
        expect(motion.initial.currentTime).toBeGreaterThanOrEqual(0);
        expect(motion.initial.currentTime).toBeLessThan(200);
        expect(motion.progressed.transform).not.toBe(motion.initial.transform);
      }
      observations[`copy-sheet-motion-${checkedSheetOpenings}`] = motion;
      await info.attach(`copy-sheet-motion-${checkedSheetOpenings}`, {
        body: JSON.stringify(motion, null, 2),
        contentType: 'application/json',
      });
      await page.keyboard.press('Tab');
      expect(
        await copied.evaluate((element) =>
          element.contains(document.activeElement)
        )
      ).toBe(true);
      await page.keyboard.press('Shift+Tab');
      expect(
        await copied.evaluate((element) =>
          element.contains(document.activeElement)
        )
      ).toBe(true);
      // The existing status modal auto-dismisses. Its header Close must not
      // activate the underlying faucet's distinct navigation action.
      if (dismissal === 'escape') await page.keyboard.press('Escape');
      else
        await copied
          .getByRole('button', { name: en.buttons.close, exact: true })
          .click();
      await expect(page).toHaveURL(/#\/faucet$/);
      await expect(copied).toHaveCount(0);
      await expect(copy).toHaveText(CURRENT_HASH);
      await expect(copy).toBeFocused();
    };
    await page.setViewportSize(viewport);
    await wallet.step(
      `faucet copy: native Tab and Enter waits for accepted completion at ${viewport.width}x${viewport.height}`,
      async (capture) => {
        await expect(copy).toHaveAttribute('type', 'button');
        await expect(copy).toHaveText(CURRENT_HASH);
        await tabTo(page, copy);
        await capture(page);
        const targetBox = await exposed(page, copy);
        const cardBox = await exposed(page, copy.locator('..'));
        const glyphLayout = await copy.evaluate((element) => {
          const own = element.getBoundingClientRect();
          let left = Math.max(0, own.left),
            top = Math.max(0, own.top);
          let right = Math.min(innerWidth, own.right),
            bottom = Math.min(innerHeight, own.bottom);
          for (
            let parent = element.parentElement;
            parent;
            parent = parent.parentElement
          ) {
            const style = getComputedStyle(parent),
              box = parent.getBoundingClientRect();
            if (/auto|scroll|hidden|clip/.test(style.overflowX)) {
              left = Math.max(left, box.left + parent.clientLeft);
              right = Math.min(
                right,
                box.left + parent.clientLeft + parent.clientWidth
              );
            }
            if (/auto|scroll|hidden|clip/.test(style.overflowY)) {
              top = Math.max(top, box.top + parent.clientTop);
              bottom = Math.min(
                bottom,
                box.top + parent.clientTop + parent.clientHeight
              );
            }
          }
          const nodes = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT
          );
          const glyphs = [];
          while (nodes.nextNode()) {
            const text = nodes.currentNode;
            for (
              let offset = 0;
              offset < (text.textContent || '').length;
              offset++
            ) {
              const range = document.createRange();
              range.setStart(text, offset);
              range.setEnd(text, offset + 1);
              for (const rect of Array.from(range.getClientRects())) {
                const hit = document.elementFromPoint(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2
                );
                glyphs.push({
                  x: rect.x,
                  y: rect.y,
                  width: rect.width,
                  height: rect.height,
                  visible:
                    rect.width > 0 &&
                    rect.height > 0 &&
                    rect.left >= left - 0.5 &&
                    rect.right <= right + 0.5 &&
                    rect.top >= top - 0.5 &&
                    rect.bottom <= bottom + 0.5 &&
                    !!hit &&
                    (hit === element || element.contains(hit)),
                });
              }
            }
          }
          return {
            text: element.textContent,
            clip: { left, top, right, bottom },
            glyphs,
            lines: new Set(glyphs.map((glyph) => Math.round(glyph.y))).size,
          };
        });
        expect(glyphLayout.text).toBe(CURRENT_HASH);
        expect(glyphLayout.glyphs).toHaveLength(CURRENT_HASH.length);
        expect(glyphLayout.glyphs.every((glyph) => glyph.visible)).toBe(true);
        expect(glyphLayout.lines).toBeGreaterThan(1);
        await info.attach(`faucet-full-hash-glyphs-${viewport.width}`, {
          body: JSON.stringify(glyphLayout, null, 2),
          contentType: 'application/json',
        });
        await capture(page);
        const before = (await clipboard()).writes.length;
        await page.evaluate(() => (window as any).__faucetCopy.hold('accept'));
        await page.keyboard.press('Enter');
        await expect
          .poll(async () => {
            const current = await clipboard();
            return {
              held: current.held,
              count: current.writes.length,
              last: current.writes.at(-1),
            };
          })
          .toEqual({
            held: true,
            count: before + 1,
            last: {
              text: CURRENT_HASH,
              nativeCompleted: true,
              settled: false,
              failed: false,
            },
          });
        await expect(copied).toHaveCount(0);
        await expect(copyFailure).toHaveCount(0);
        await page.evaluate(() => (window as any).__faucetCopy.release());
        await waitForCopied();
        observations[`copy-enter-${viewport.width}`] = {
          viewport,
          targetBox,
          cardBox,
          clipboard: await clipboard(),
        };
      }
    );
    await wallet.step(
      `faucet copy: native Space and pointer retain exact-hash copying at ${viewport.width}x${viewport.height}`,
      async (capture) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        let before = (await clipboard()).writes.length;
        await tabTo(page, copy);
        await exposed(page, copy);
        await page.keyboard.press('Space');
        await waitForCopied();
        expect((await clipboard()).writes).toHaveLength(before + 1);
        before += 1;
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await copy.scrollIntoViewIfNeeded();
        await exposed(page, copy);
        await copy.click();
        await waitForCopied('escape');
        expect((await clipboard()).writes).toHaveLength(before + 1);
        await capture(page);
      }
    );
    await wallet.step(
      `faucet copy: pending refusal has no success and remains retryable at ${viewport.width}x${viewport.height}`,
      async (capture) => {
        await page.evaluate(() => (window as any).__faucetCopy.hold('refuse'));
        await tabTo(page, copy);
        await exposed(page, copy);
        await page.keyboard.press('Enter');
        await expect.poll(clipboard).toMatchObject({ held: true });
        expect((await clipboard()).writes.at(-1)).toEqual({
          text: CURRENT_HASH,
          nativeCompleted: false,
          settled: false,
          failed: false,
        });
        await expect(copied).toHaveCount(0);
        await page.evaluate(() => (window as any).__faucetCopy.release());
        await expect(copyFailure).toBeVisible();
        await expect(copied).toHaveCount(0);
        await expect(copy).toBeEnabled();
        await capture(page);
        observations[`copy-refusal-${viewport.width}`] = await clipboard();
        await expect(copyFailure).toBeHidden();
        await tabTo(page, copy);
        await page.keyboard.press('Space');
        await waitForCopied();
        expect((await clipboard()).writes.at(-1)).toEqual({
          text: CURRENT_HASH,
          nativeCompleted: true,
          settled: true,
          failed: false,
        });
      }
    );
    await wallet.step(
      'faucet copy: main Close still returns Home and a fresh failed claim shows only error feedback',
      async (capture) => {
        observations.clipboard = await clipboard();
        expect(observations.clipboard).toEqual({
          held: false,
          writes: [
            ...Array.from({ length: 3 }, () => ({
              text: CURRENT_HASH,
              nativeCompleted: true,
              settled: true,
              failed: false,
            })),
            {
              text: CURRENT_HASH,
              nativeCompleted: false,
              settled: true,
              failed: true,
            },
            {
              text: CURRENT_HASH,
              nativeCompleted: true,
              settled: true,
              failed: false,
            },
          ],
        });
        const mainClose = page
          .locator('[data-page-action-footer]')
          .getByRole('button', { name: en.faucet.Close, exact: true });
        await tabTo(page, mainClose);
        await exposed(page, mainClose);
        await page.keyboard.press('Space');
        await expect(page).toHaveURL(/#\/home(?:\?.*)?$/);
        await page
          .getByRole('button', {
            name: en.faucet.grabTextTwo.replace('{{token}}', 'SYS'),
            exact: true,
          })
          .click();
        await expect(page).toHaveURL(/#\/faucet$/);
        await expect(copy).toHaveCount(0);
        await page
          .getByRole('button', { name: en.faucet.requestNow, exact: true })
          .click();
        await expect.poll(() => claims.length).toBe(3);
        expect(claims[2]).toEqual(claims[1]);
        await releases[2](false);
        await expect(
          page.getByText('Synthetic cancelled response', { exact: true })
        ).toBeVisible();
        await expect(copy).toHaveCount(0);
        await expect(copied).toHaveCount(0);
        await expect(
          page
            .locator('[data-page-action-footer]')
            .getByRole('button', { name: en.faucet.grabTokens, exact: true })
        ).toBeEnabled();
        await capture(page);
      }
    );
    await wallet.step(
      'faucet-scope: a normal UTXO switch removes unsupported faucet actions',
      async (capture) => {
        await switchOther(other!, 'Syscoin Testnet', 'UTXO', 5700);
        await expect(wallet!.page).toHaveURL(/#\/home(?:\?.*)?$/);
        await expect(
          wallet!.page.getByRole('button', {
            name: en.faucet.requestNow,
            exact: true,
          })
        ).toHaveCount(0);
        await expect(
          wallet!.page.getByText(CURRENT_HASH, { exact: true })
        ).toHaveCount(0);
        expect(claims).toHaveLength(3);
        observations.unsupported = await state(wallet!.page);
        expect(observations.unsupported).toMatchObject({
          chainId: 5700,
          kind: 'syscoin',
          status: 'idle',
        });
        await capture(other!);
      }
    );
    await wallet.step(
      'faucet-scope: retain exact public-target and unchanged-runtime evidence',
      async () => {
        expect(deniedClaims).toEqual([]);
        expect(deniedMainnet).toEqual([]);
        expect(deniedMainnetExplorer).toEqual([]);
        expect(routes!.deniedWrites).toEqual([]);
        // The configured static provider need not request eth_chainId. The
        // selected chain/address and both exact claim targets are asserted
        // above. Balance/nonce reads and the first healthy empty-history RPC
        // scan are observed above; block scanning is not a per-claim promise.
        expect(mainnetReads).toEqual(
          expect.arrayContaining([
            'eth_getBalance',
            'eth_getTransactionCount',
            'eth_getBlockByNumber',
          ])
        );
        expect(mainnetExplorerReads).toEqual(
          expect.arrayContaining(
            ['txlist', 'tokentx', 'pendingtxlist'].map((action) => ({
              action,
              address: (observations.afterSwitch as any).address,
              status: 200,
            }))
          )
        );
        expect(
          mainnetExplorerReads.every(
            (read) =>
              read.address === (observations.afterSwitch as any).address &&
              read.status === 200
          )
        ).toBe(true);
        expect(extensionEvidence()).toEqual(runtime);
        expect(
          createHash('sha256').update(fs.readFileSync(__filename)).digest('hex')
        ).toBe(testSourceSha256);
      }
    );
    status = info.errors.length ? 'failed' : 'passed';
  } finally {
    try {
      await info.attach('faucet-request-scope-evidence', {
        contentType: 'application/json',
        body: JSON.stringify(
          {
            runtime,
            testSourceSha256,
            status,
            syntheticResponsesOnly: true,
            faucetRequestsForwarded: false,
            controllerMutationsInjected: false,
            controllerResultsReplaced: false,
            chromeApisReplaced: false,
            clipboardBoundary:
              'Public synthetic hash only. Accepted writes call native writeText; only their completion is held. Refusal is injected at that boundary without a native write. No clipboard reads.',
            observations,
            claims,
            deniedClaims,
            mainnetReads,
            mainnetHeadReads,
            deniedMainnet,
            mainnetExplorerReads,
            deniedMainnetExplorer,
            deniedWrites: routes?.deniedWrites,
            proxyBlocked: server?.blocked,
          },
          null,
          2
        ),
      });
    } catch (error) {
      status = 'failed';
      throw error;
    } finally {
      try {
        await Promise.all(
          releases.map((release) => release(false).catch(() => undefined))
        );
      } finally {
        try {
          if (wallet && !wallet.page.isClosed())
            await wallet.page
              .evaluate(() => {
                (window as any).__faucetSheetMotion?.stop();
                (window as any).__faucetCopy?.restore();
              })
              .catch(() => undefined);
          await wallet?.dispose(status);
        } finally {
          try {
            await server?.close();
          } finally {
            Object.assign(E2E_CONFIG, previous);
          }
        }
      }
    }
  }
}

// Each viewport owns a fresh document and clipboard feedback state. Captures
// finish CSS animations, so a hidden toast alone cannot delimit its dedup window.
for (const viewport of [
  { width: 400, height: 620 },
  { width: 320, height: 360 },
]) {
  test(`faucet feedback and eligibility follow a network switch in another normal wallet document at ${viewport.width}x${viewport.height}`, async ({}, info) => {
    await runFaucetScope(viewport, info);
  });
}
