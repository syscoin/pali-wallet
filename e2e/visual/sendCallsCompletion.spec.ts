// Batch signing is retired. A prior bundle must stay queryable by its origin.
import { expect, test, type BrowserContext } from '@playwright/test';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import {
  createIsolatedVaultFixture,
  installIsolatedVaultRoutes,
  isolatedVaultEvmResult,
} from '../harness/isolatedVaultFixture';
import { PaliWallet } from '../harness/pali';
import {
  approve,
  extensionEvidence,
  providerRequest,
  settle,
  startRequest,
} from '../harness/testDappConformance';
import {
  startUtxoFixtureServer,
  UTXO_FIXTURE_SEED,
} from '../harness/utxoFixture';

const RPC = 'https://rpc.tanenbaum.io';
const CHAIN = 5700;
const HEX_CHAIN = '0x1644';
const TARGETS = [`0x${'44'.repeat(20)}`, `0x${'55'.repeat(20)}`];
const CALLS = TARGETS.map((to, index) => ({
  to,
  value: `0x${index + 1}`,
  data: '0x',
}));
type Scenario = 'partial' | 'all-success' | 'pre-send-rejection';
const STORAGE = 'pali-sendcalls-bundles';
async function installCallsRpc(
  context: BrowserContext,
  from: string,
  scenario: Scenario
) {
  const txs = CALLS.slice(
    0,
    scenario === 'partial' ? 1 : scenario === 'all-success' ? 2 : 0
  ).map((call, index) => ({
    from,
    to: call.to,
    hash: '0x' + (index === 0 ? 'ab' : 'cd').repeat(32),
    index,
  }));
  const reads: string[] = [];
  const denied: string[] = [];
  const blockHash = '0x' + 'ef'.repeat(32);
  let mined = false;
  await context.route(RPC + '/', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const payload = request.postDataJSON();
    const entries = Array.isArray(payload) ? payload : [payload];
    const replies = entries.map(({ jsonrpc, id, method, params }) => {
      if (jsonrpc !== '2.0' || !Array.isArray(params)) return undefined;
      reads.push(method);
      let result = isolatedVaultEvmResult(method);
      if (method === 'eth_getTransactionReceipt') {
        const tx = txs.find((t) => t.hash === params[0]);
        if (!tx || params.length !== 1) return undefined;
        result = !mined
          ? null
          : {
              transactionHash: tx.hash,
              transactionIndex: '0x' + tx.index,
              blockHash,
              blockNumber: '0x2',
              from: tx.from,
              to: tx.to,
              cumulativeGasUsed: tx.index === 0 ? '0x5208' : '0xa410',
              gasUsed: '0x5208',
              effectiveGasPrice: '0x3b9aca00',
              logs: [],
              logsBloom: '0x' + '00'.repeat(256),
              status: '0x1',
              type: '0x2',
            };
      } else if (
        method === 'eth_getBlockByNumber' &&
        mined &&
        (params[0] === '0x2' || params[0] === 'latest')
      ) {
        result = { ...(result as object), hash: blockHash, number: '0x2' };
      } else if (method === 'eth_blockNumber' && mined) result = '0x2';
      if (result === undefined) return undefined;
      return { jsonrpc, id, result };
    });
    if (!entries.length || replies.includes(undefined)) {
      denied.push(...entries.map(({ method }) => method));
      return route.fallback();
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(Array.isArray(payload) ? replies : replies[0]),
    });
  });
  return {
    txHashes: txs.map((tx) => tx.hash),
    reads,
    denied,
    mine: () => {
      mined = true;
    },
  };
}

for (const scenario of [
  'partial',
  'all-success',
  'pre-send-rejection',
] as const) {
  test(`send calls: ${scenario}, batch signing stays disabled and status is scoped`, async ({}, testInfo) => {
    test.setTimeout(150_000);
    const extensionPath = process.env.PALI_TEST_DAPP_EXTENSION_PATH;
    if (
      !extensionPath ||
      !path.isAbsolute(extensionPath) ||
      !/^[a-f0-9]{40}$/i.test(process.env.PALI_TEST_DAPP_REVISION || '')
    )
      throw new Error('Pin an exact immutable extension build and revision');
    const evidence = extensionEvidence();

    const before = { ...E2E_CONFIG };
    const fixture = createIsolatedVaultFixture();
    const server = await startUtxoFixtureServer();
    Object.assign(E2E_CONFIG, {
      extensionPath,
      seedPhrase: UTXO_FIXTURE_SEED,
      password: 'OfflineSyntheticOnly!2026',
      chainId: CHAIN,
      networkLabel: 'Syscoin NEVM Testnet',
      rpcUrl: server.url,
    });
    let wallet: PaliWallet | undefined;
    let routes:
      | Awaited<ReturnType<typeof installIsolatedVaultRoutes>>
      | undefined;
    let rpc: Awaited<ReturnType<typeof installCallsRpc>> | undefined;
    let result: unknown, pendingStatus: unknown, minedStatus: unknown;
    let status: 'passed' | 'failed' = 'failed';
    const bundleId = `0x${(scenario === 'partial'
      ? '61'
      : scenario === 'all-success'
      ? '62'
      : '63'
    ).repeat(32)}`;
    try {
      wallet = await PaliWallet.launch(`send-calls-${scenario}`, {
        offlineHttpProxy: server.url,
      });
      const step = (name: string, run: Parameters<PaliWallet['step']>[1]) =>
        wallet!.step(`${scenario}: ${name}`, run);
      routes = await installIsolatedVaultRoutes(
        wallet.context,
        fixture,
        server.url
      );
      rpc = await installCallsRpc(
        wallet.context,
        fixture.evmAddresses[0],
        scenario
      );
      await step(
        'import disposable wallet and select the existing EVM network through normal UI',
        async () => {
          await wallet!.importSeedAndCreatePassword();
          await wallet!.switchNetwork('Syscoin NEVM Testnet', 'EVM');
          await wallet!.ensureOnHome();
        }
      );
      const dapp = await wallet.context.newPage();
      await step(
        'connect the real local dapp to the synthetic EOA',
        async (capture) => {
          await dapp.goto(server.url);
          await dapp.waitForFunction(() => Boolean((window as any).pali));
          const connected = await approve(
            wallet!.context,
            dapp,
            await startRequest(dapp, 'eth_requestAccounts'),
            capture
          );
          expect(
            connected.result.map((address: string) => address.toLowerCase())
          ).toEqual([fixture.evmAddresses[0].toLowerCase()]);
        }
      );
      const inspectStatus = async (expectedCode: number, state: string) => {
        for (const width of [400, 320]) {
          const opening = wallet!.context.waitForEvent('page');
          const request = await startRequest(dapp, 'wallet_showCallsStatus', [
            bundleId,
          ]);
          const statusPopup = await opening;
          await statusPopup.waitForURL(/\/external\/tx\/calls-status/);
          await statusPopup.setViewportSize({
            width,
            height: width === 320 ? 360 : 620,
          });
          const value = statusPopup.getByText(
            new RegExp(`\\(${expectedCode}\\)$`)
          );
          await expect(value).toBeVisible();
          await expect(
            statusPopup.locator(`[title="${bundleId}"]`)
          ).toBeVisible();
          const statusRow = value.locator('..');
          const geometry = await statusRow.evaluate((row) => {
            const [caption, text] = [...row.querySelectorAll('span')];
            const a = caption.getBoundingClientRect();
            const b = text.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(text);
            const fragments = [...range.getClientRects()].map((rect) => ({
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            }));
            return {
              caption: a.toJSON(),
              value: b.toJSON(),
              fragments,
              gap: b.left - a.right,
              width: innerWidth,
            };
          });
          expect(
            geometry.gap >= 8 || geometry.value.top >= geometry.caption.bottom
          ).toBe(true);
          expect(geometry.fragments.length).toBeGreaterThan(0);
          expect(
            geometry.fragments.every(
              (rect) =>
                rect.left >= geometry.value.left - 1 &&
                rect.right <= geometry.value.right + 1
            )
          ).toBe(true);
          await testInfo.attach(`calls-status-${state}-${width}-layout`, {
            body: JSON.stringify(geometry),
            contentType: 'application/json',
          });
          await testInfo.attach(`calls-status-${state}-${width}-top`, {
            body: await statusPopup.screenshot({ animations: 'disabled' }),
            contentType: 'image/png',
          });
          const close = statusPopup.getByRole('button', {
            name: en.buttons.close,
            exact: true,
          });
          for (let attempt = 0; attempt < 30; attempt++) {
            if (
              await close.evaluate(
                (element) => element === document.activeElement
              )
            )
              break;
            await statusPopup.keyboard.press('Tab');
          }
          await expect(close).toBeFocused();
          await expect(close).toBeInViewport({ ratio: 1 });
          const pane = statusRow.locator('..').locator('..');
          const bounds = await pane.boundingBox();
          expect(bounds).not.toBeNull();
          for (let attempt = 0; attempt < 20; attempt++) {
            const done = await pane.evaluate(
              (element) =>
                element.scrollHeight -
                  element.clientHeight -
                  element.scrollTop <=
                2
            );
            if (done) break;
            await statusPopup.mouse.move(
              bounds!.x + Math.min(bounds!.width / 2, 32),
              Math.max(
                8,
                Math.min(
                  (width === 320 ? 360 : 620) - 8,
                  bounds!.y + bounds!.height / 2
                )
              )
            );
            await statusPopup.mouse.wheel(0, 260);
            await statusPopup.evaluate(
              () =>
                new Promise((resolve) =>
                  requestAnimationFrame(() => requestAnimationFrame(resolve))
                )
            );
          }
          await expect
            .poll(() =>
              pane.evaluate(
                (element) =>
                  element.scrollHeight -
                  element.clientHeight -
                  element.scrollTop
              )
            )
            .toBeLessThanOrEqual(2);
          if (state === 'mined')
            await expect(
              statusPopup.getByText('21000', { exact: true }).last()
            ).toBeInViewport({ ratio: 1 });
          await testInfo.attach(`calls-status-${state}-${width}-receipts`, {
            body: await statusPopup.screenshot({ animations: 'disabled' }),
            contentType: 'image/png',
          });
          const statusResult = await settle(dapp, request);
          expect(statusResult.error).toBeUndefined();
          // The native Close action can retire its page before Playwright
          // receives the click acknowledgement. Require that exact close event;
          // errors on a still-open page or any other click failure remain fatal.
          await Promise.all([
            statusPopup.waitForEvent('close'),
            statusPopup
              .getByRole('button', { name: en.buttons.close, exact: true })
              .click()
              .catch((error: unknown) => {
                if (
                  !statusPopup.isClosed() ||
                  !(error instanceof Error) ||
                  !error.message.includes(
                    'Target page, context or browser has been closed'
                  )
                )
                  throw error;
              }),
          ]);
          expect(wallet!.page.isClosed()).toBe(false);
          await expect.poll(() => statusPopup.isClosed()).toBe(true);
        }
      };
      const pages = new Set(wallet.context.pages());
      const stored = () =>
        wallet!.page.evaluate(
          (key) => chrome.storage.local.get([key]),
          STORAGE
        );
      expect(await stored()).toEqual({});
      const refusal = await settle(
        dapp,
        await startRequest(dapp, 'wallet_sendCalls', [
          {
            version: '2.0.0',
            id: bundleId,
            chainId: HEX_CHAIN,
            from: fixture.evmAddresses[0],
            atomicRequired: false,
            calls: CALLS,
          },
        ])
      );
      result = refusal;
      expect(refusal.error?.code).toBe(4200);
      expect(refusal.result).toBeUndefined();
      expect(await stored()).toEqual({});
      // Simulate a pre-existing public record only, never a signer, grant or accepted write.
      const prior = {
        atomic: false,
        smartAccount: false,
        chainId: CHAIN,
        createdAt: Date.now(),
        txHashes: rpc.txHashes,
        failed: scenario === 'partial',
        submissionStarted: true,
        submissionCompleted: true,
      };
      const record = (origin: string) => ({
        [STORAGE]: { [origin]: { [bundleId]: prior } },
      });
      const update = (value: Record<string, unknown>) =>
        wallet!.page.evaluate((data) => chrome.storage.local.set(data), value);
      if (scenario === 'pre-send-rejection') {
        for (const method of [
          'wallet_getCallsStatus',
          'wallet_showCallsStatus',
        ]) {
          const unknown = await settle(
            dapp,
            await startRequest(dapp, method, [bundleId])
          );
          expect(unknown.error?.code).toBe(5730);
          expect(unknown.result).toBeUndefined();
        }
        expect(await stored()).toEqual({});
      }
      expect(wallet.context.pages().filter((page) => !pages.has(page))).toEqual(
        []
      );
      if (scenario !== 'pre-send-rejection') {
        const unrelated = record('https://unrelated.invalid');
        await update(unrelated);
        const wrong = await settle(
          dapp,
          await startRequest(dapp, 'wallet_getCallsStatus', [bundleId])
        );
        expect(wrong.error?.code).toBe(5730);
        expect(await stored()).toEqual(unrelated);
        const original = record(new URL(server.url).origin);
        await update(original);
        await step(
          'real registry status is pending until the accepted synthetic receipt exists',
          async () => {
            pendingStatus = await providerRequest(
              dapp,
              'wallet_getCallsStatus',
              [bundleId]
            );
            expect(pendingStatus).toMatchObject({
              id: bundleId,
              chainId: HEX_CHAIN,
              atomic: false,
              status: 100,
            });
            await inspectStatus(100, 'pending');
          }
        );
        await step(
          'mined status preserves the same bundle and exactly the admitted hashes',
          async () => {
            rpc!.mine();
            await expect
              .poll(async () => {
                minedStatus = await providerRequest(
                  dapp,
                  'wallet_getCallsStatus',
                  [bundleId]
                );
                return (minedStatus as any).status;
              })
              .toBe(scenario === 'partial' ? 600 : 200);
            expect(minedStatus).toMatchObject({
              id: bundleId,
              chainId: HEX_CHAIN,
              atomic: false,
            });
            expect(
              (minedStatus as any).receipts.map(
                (receipt: any) => receipt.transactionHash
              )
            ).toEqual(rpc!.txHashes);
            await inspectStatus(scenario === 'partial' ? 600 : 200, 'mined');
          }
        );
        expect(await stored()).toEqual(original);
      }
      expect(rpc.denied).toEqual([]);
      expect(routes.deniedWrites).toEqual([]);
      status = 'passed';
    } finally {
      const report = path.join(
        E2E_CONFIG.artifactsDir,
        `send-calls-${scenario}.json`
      );
      fs.mkdirSync(path.dirname(report), { recursive: true });
      fs.writeFileSync(
        report,
        JSON.stringify(
          {
            ...evidence,
            testSourceSha256: createHash('sha256')
              .update(fs.readFileSync(testInfo.file))
              .digest('hex'),
            scenario,
            status,
            simulated: true,
            liveNetworkTested: false,
            bundleId,
            priorHashes: rpc?.txHashes,
            rpcMethods: rpc?.reads,
            deniedRpc: rpc?.denied,
            fixtureReads: routes?.reads,
            fixtureDeniedWrites: routes?.deniedWrites,
            launchProxyDeniedConnections: server.blocked.length,
            result,
            pendingStatus,
            minedStatus,
            limitations:
              'Synthetic historical bundle metadata and receipt reads. The real dapp and wallet decline new batches. No public network or signing requests are forwarded.',
          },
          null,
          2
        )
      );
      await testInfo.attach('send-calls-completion-runtime-evidence', {
        path: report,
        contentType: 'application/json',
      });
      try {
        await wallet?.dispose(status);
      } finally {
        Object.assign(E2E_CONFIG, before);
        await server.close();
      }
    }
  });
}
