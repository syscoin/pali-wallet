import { expect, test, type Page } from '@playwright/test';
import path from 'path';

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

const selection = (page: Page) =>
  page.evaluate(async () => {
    const state = await chrome.runtime.sendMessage({ type: 'getCurrentState' });
    const network = state.vault.activeNetwork;
    return {
      chainId: network.chainId,
      kind: network.kind,
      url: network.url,
      label: network.label,
    };
  });
const header = (page: Page, label: string) =>
  page
    .locator('button')
    .filter({ has: page.getByTitle(label, { exact: true }) });

test('the persistent header follows the selected network and retires the preceding image', async ({}, info) => {
  expect(process.env.PALI_TEST_DAPP_REVISION).toMatch(/^[a-f0-9]{40}$/);
  expect(path.isAbsolute(E2E_CONFIG.extensionPath)).toBe(true);
  const previous = { ...E2E_CONFIG };
  const fixture = createIsolatedVaultFixture();
  const server = await startUtxoFixtureServer();
  const imageRequests: string[] = [];
  const rpcReads: string[] = [];
  const deniedWrites: string[] = [];
  const observations: Record<string, unknown> = {};
  let wallet: PaliWallet | undefined;
  let routes:
    | Awaited<ReturnType<typeof installIsolatedVaultRoutes>>
    | undefined;
  let status: 'passed' | 'failed' = 'failed';
  Object.assign(E2E_CONFIG, {
    seedPhrase: UTXO_FIXTURE_SEED,
    password: 'ChainIconSynthetic!2026',
    rpcUrl: server.url,
  });
  try {
    wallet = await PaliWallet.launch('chain-icon-lifecycle', {
      offlineHttpProxy: server.url,
      viewport: { width: 400, height: 620 },
    });
    routes = await installIsolatedVaultRoutes(
      wallet.context,
      fixture,
      server.url
    );
    const rpcs = new Map([
      ['https://ethereum-rpc.publicnode.com/', 1],
      ['https://rpc-zk.syscoin.org/', 5757],
    ]);
    for (const [url, chainId] of rpcs) {
      await wallet.context.route(url, async (route) => {
        const request = route.request();
        if (request.method() === 'OPTIONS')
          return route.fulfill({
            status: 204,
            headers: {
              'access-control-allow-origin': '*',
              'access-control-allow-headers': '*',
            },
          });
        if (request.method() !== 'POST') return route.abort('blockedbyclient');
        const input = request.postDataJSON();
        const calls = Array.isArray(input) ? input : [input];
        const replies = calls.map((call: any) => {
          const params = call?.params;
          let result: unknown;
          if (call?.jsonrpc === '2.0' && Array.isArray(params)) {
            if (
              /^(?:eth_send|eth_sign|personal_|wallet_|sys_sign|sendrawtransaction|anvil_|evm_)/i.test(
                call.method || ''
              )
            ) {
              deniedWrites.push('attempted-write');
            } else if (call.method === 'eth_chainId' && params.length === 0) {
              result = `0x${chainId.toString(16)}`;
            } else if (call.method === 'net_version' && params.length === 0) {
              result = String(chainId);
            } else if (
              call.method === 'eth_blockNumber' &&
              params.length === 0
            ) {
              result = '0x1';
            } else if (
              ['eth_gasPrice', 'eth_maxPriorityFeePerGas'].includes(
                call.method
              ) &&
              params.length === 0
            ) {
              result = '0x3b9aca00';
            } else if (
              ['eth_getBalance', 'eth_getTransactionCount'].includes(
                call.method
              ) &&
              fixture.evmAddresses.some(
                (address) =>
                  address.toLowerCase() === String(params[0]).toLowerCase()
              )
            ) {
              result = '0x0';
            } else if (
              call.method === 'eth_getBlockByNumber' &&
              ['latest', '0x1'].includes(params[0])
            ) {
              result = {
                number: '0x1',
                hash: `0x${'12'.repeat(32)}`,
                parentHash: `0x${'11'.repeat(32)}`,
                nonce: '0x0000000000000000',
                timestamp: '0x1',
                difficulty: '0x0',
                gasLimit: '0x1c9c380',
                gasUsed: '0x0',
                miner: `0x${'00'.repeat(20)}`,
                extraData: '0x',
                transactions: [],
                baseFeePerGas: '0x3b9aca00',
              };
            }
          }
          if (result === undefined)
            return {
              jsonrpc: '2.0',
              id: call?.id ?? null,
              error: { code: -32601, message: 'Read-only chain icon fixture' },
            };
          rpcReads.push(`${chainId}:${call.method}`);
          return { jsonrpc: '2.0', id: call.id, result };
        });
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify(Array.isArray(input) ? replies : replies[0]),
        });
      });
    }
    // Every launch profile has a bundled icon. Remote completion races are
    // covered by ChainIcon.networkLifecycle.spec.tsx for unsupported chains.
    await wallet.context.route(
      /^https:\/\/(?:c1\.)?coinlore\.com\/img\//,
      (route) => {
        imageRequests.push(route.request().url());
        return route.abort('blockedbyclient');
      }
    );
    const page = wallet.page;
    await wallet.importSeedAndCreatePassword();
    await wallet.switchNetwork('Ethereum Mainnet', 'EVM');
    const before = header(page, 'Ethereum Mainnet');
    await expect(before.locator('svg').first()).toBeVisible();
    await expect(before.locator('img')).toHaveCount(0);
    const original = await before.elementHandle();
    await wallet.step(
      'the persistent header replaces the Ethereum SVG with the bundled zkSYS image',
      async () => {
        await wallet!.switchNetwork('zkSYS', 'EVM');
        expect(await selection(page)).toEqual({
          chainId: 5757,
          kind: 'ethereum',
          label: 'zkSYS',
          url: 'https://rpc-zk.syscoin.org',
        });
        const current = header(page, 'zkSYS');
        expect(
          await current.evaluate(
            (element, previousElement) => element === previousElement,
            original
          )
        ).toBe(true);
        await expect(current.locator('svg[viewBox="0 0 100 100"]')).toHaveCount(
          0
        );
        const icon = current.locator('img[alt="Chain 5757"]');
        await expect(icon).toBeVisible();
        const localSrc = await icon.getAttribute('src');
        expect(
          await icon.evaluate((element: HTMLImageElement) => element.src)
        ).toMatch(new RegExp(`^chrome-extension://${wallet!.extensionId}/`));
        await expect
          .poll(() =>
            icon.evaluate(
              (element: HTMLImageElement) =>
                element.complete && element.naturalWidth > 0
            )
          )
          .toBe(true);
        observations.local = {
          selection: await selection(page),
          src: localSrc,
        };
      }
    );
    await wallet.step(
      'an event on the retired image cannot replace the live NEVM icon',
      async () => {
        const previousImage = await header(page, 'zkSYS')
          .locator('img[alt="Chain 5757"]')
          .elementHandle();
        await wallet!.switchNetwork('Syscoin NEVM Testnet', 'EVM');
        const current = header(page, 'Syscoin NEVM Testnet');
        expect(await selection(page)).toEqual({
          chainId: 5700,
          kind: 'ethereum',
          label: 'Syscoin NEVM Testnet',
          url: 'https://rpc.tanenbaum.io',
        });
        const icon = current.locator('svg').first();
        await expect(icon).toBeVisible();
        const identity = await icon.evaluate((node) => node.outerHTML);
        await previousImage!.evaluate((node) =>
          node.dispatchEvent(new Event('error'))
        );
        await expect(current.locator('img')).toHaveCount(0);
        expect(await icon.evaluate((node) => node.outerHTML)).toBe(identity);
        observations.reselected = await selection(page);
      }
    );
    expect(imageRequests).toEqual([]);
    expect(deniedWrites).toEqual([]);
    expect(routes.deniedWrites).toEqual([]);
    status = 'passed';
  } finally {
    try {
      await info.attach('chain-icon-lifecycle-evidence', {
        contentType: 'application/json',
        body: JSON.stringify({
          runtime: extensionEvidence(),
          observations,
          rpcReads,
          imageRequests,
          deniedWrites: [...deniedWrites, ...(routes?.deniedWrites || [])],
          proxyDeniedConnections: server.blocked.length,
          controllerStateReplaced: false,
        }),
      });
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
