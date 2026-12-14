import { expect, test, type Locator, type Page } from '@playwright/test';
import { getNetworkConfig } from '@sidhujag/sysweb3-network';
import { createHash } from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { utils as sys } from 'syscoinjs-lib';

import en from '../../source/assets/locales/en.json';
import { E2E_CONFIG } from '../harness/config';
import {
  createIsolatedVaultFixture,
  networkRequestKey,
  observedHistoryCancellation,
  installIsolatedVaultRoutes,
} from '../harness/isolatedVaultFixture';
import { PaliWallet, REGISTERED_RPC } from '../harness/pali';
import { verifyExecutingWorker } from '../harness/runtimeIdentity';
import { extensionEvidence } from '../harness/testDappConformance';
import { UTXO_FIXTURE_SEED } from '../harness/utxoFixture';
import { isOfflineWalletReleaseAbort } from '../harness/walletReleaseFixture';

// Both permitted NEVM networks use the Syscoin icon.
// Registration and switching use the ordinary UI. Only exact synthetic HTTP
// reads are served; no controller/store/runtime response or DOM is replaced.
const IDS = [57, 5700] as const;
const PUBLIC_NETWORK_FIELDS = [
  'kind',
  'chainId',
  'slip44',
  'url',
  'label',
  'currency',
  'explorer',
  'apiUrl',
  'key',
  'default',
  'coingeckoId',
  'coingeckoPlatformId',
];
const BLACKLIST_FEEDS = new Map<string, unknown>([
  [
    'https://raw.githubusercontent.com/MyEtherWallet/ethereum-lists/master/src/addresses/addresses-darklist.json',
    [],
  ],
  [
    'https://raw.githubusercontent.com/MyEtherWallet/ethereum-lists/master/src/urls/urls-darklist.json',
    [],
  ],
  [
    'https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/master/src/config.json',
    { blacklist: [], whitelist: [], fuzzylist: [] },
  ],
  [
    'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/address.json',
    [],
  ],
  [
    'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/domains.json',
    [],
  ],
]);

// The existing registration fixture's local endpoint boundary, extended only
// with owner-bound ordinary account reads so each real switch can finish.
async function startRegistrationFixture(owner: string) {
  let origin = '';
  const reads: Array<{ chainId: number; method: string; path: string }> = [];
  const forbidden: string[] = [];
  const blocked: string[] = [];
  const rpcResult = (chainId: number, call: any): unknown | undefined => {
    if (call?.jsonrpc !== '2.0' || !Array.isArray(call.params))
      return undefined;
    const params = call.params;
    const ownAccountRead =
      params.length === 2 &&
      typeof params[0] === 'string' &&
      params[0].toLowerCase() === owner.toLowerCase() &&
      ['latest', 'pending'].includes(params[1]);
    switch (call.method) {
      case 'eth_chainId':
        return params.length === 0 ? `0x${chainId.toString(16)}` : undefined;
      case 'net_version':
        return params.length === 0 ? String(chainId) : undefined;
      case 'eth_blockNumber':
        return params.length === 0 ? '0x1' : undefined;
      case 'eth_gasPrice':
      case 'eth_maxPriorityFeePerGas':
        return params.length === 0 ? '0x3b9aca00' : undefined;
      case 'eth_getBalance':
      case 'eth_getTransactionCount':
        return ownAccountRead ? '0x0' : undefined;
      case 'eth_getCode':
        return ownAccountRead ? '0x' : undefined;
      case 'eth_getBlockByNumber':
        return params.length === 2 &&
          ['latest', '0x0', '0x1'].includes(params[0]) &&
          (params[1] === false ||
            (params[1] === true && ['0x0', '0x1'].includes(params[0])))
          ? {
              number: params[0] === '0x0' ? '0x0' : '0x1',
              hash: '0x' + (params[0] === '0x0' ? '11' : '12').repeat(32),
              parentHash: '0x' + (params[0] === '0x0' ? '00' : '11').repeat(32),
              nonce: '0x0000000000000000',
              timestamp: '0x1',
              difficulty: '0x0',
              gasLimit: '0x1c9c380',
              gasUsed: '0x0',
              miner: '0x' + '00'.repeat(20),
              extraData: '0x',
              transactions: [],
              baseFeePerGas: '0x3b9aca00',
            }
          : undefined;
      default:
        return undefined;
    }
  };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', origin || 'http://127.0.0.1');
    const chainId =
      url.origin === origin &&
      !url.username &&
      !url.password &&
      !url.hash &&
      [1, ...IDS].find((id) => url.pathname === `/rpc-${id}`);
    const headers = {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (
      request.method === 'GET' &&
      url.origin === origin &&
      url.pathname === '/' &&
      !url.search &&
      !url.username &&
      !url.password &&
      !url.hash
    ) {
      response.writeHead(200, headers).end('{}');
      return;
    }
    if (chainId && request.method === 'OPTIONS' && !url.search) {
      response.writeHead(204, headers).end();
      return;
    }
    if (!chainId || request.method !== 'POST' || url.search) {
      if (
        request.method === 'GET' &&
        url.origin === 'http://clients2.google.com' &&
        url.pathname === '/time/1/current' &&
        !url.username &&
        !url.password &&
        !url.hash &&
        [...url.searchParams.keys()].every((key) =>
          ['cup2key', 'cup2hreq'].includes(key)
        )
      )
        blocked.push(`chromium-time-service ${request.url}`);
      else forbidden.push(`${request.method} ${url.href}`);
      response.writeHead(403, headers).end('{}');
      return;
    }
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 65536) request.destroy();
    });
    request.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const calls = Array.isArray(payload) ? payload : [payload];
        const replies = calls.map((call: any) => {
          const result = rpcResult(chainId, call);
          if (result === undefined) {
            forbidden.push(String(call?.method));
            return {
              jsonrpc: '2.0',
              id: call?.id,
              error: {
                code: -32601,
                message: 'Read-only owner-scoped fixture',
              },
            };
          }
          reads.push({ chainId, method: call.method, path: url.pathname });
          return { jsonrpc: '2.0', id: call.id, result };
        });
        response
          .writeHead(200, headers)
          .end(JSON.stringify(Array.isArray(payload) ? replies : replies[0]));
      } catch {
        forbidden.push('Malformed JSON body');
        response.writeHead(400, headers).end('{}');
      }
    });
  });
  server.on('connect', (_request, socket) => {
    blocked.push('CONNECT');
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE')
        server.emit('error', error);
      socket.destroy();
    });
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing fixture port');
  origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    reads,
    forbidden,
    blocked,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

const publicState = (page: Page) =>
  page.evaluate(async (fields) => {
    const current = await chrome.runtime.sendMessage({
      type: 'getCurrentState',
    });
    const key = 'state-vault-' + current.vaultGlobal.activeSlip44;
    const saved = await chrome.storage.local.get(['state', key]);
    const project = (network: any) =>
      network
        ? Object.fromEntries(
            fields.map((field) => [field, network[field] ?? null])
          )
        : null;
    const networks = (value: any) =>
      Object.fromEntries(
        ['syscoin', 'ethereum'].map((family) => [
          family,
          Object.fromEntries(
            Object.entries(value?.vaultGlobal?.networks?.[family] || {}).map(
              ([id, network]) => [id, project(network)]
            )
          ),
        ])
      );
    const account = (vault: any) => {
      const ref = vault?.activeAccount;
      const entry = ref && vault?.accounts?.[ref.type]?.[ref.id];
      return ref && entry
        ? { id: ref.id, type: ref.type, address: entry.address }
        : null;
    };
    return {
      live: networks(current),
      saved: networks(saved.state),
      active: project(current.vault.activeNetwork),
      savedActive: project(saved[key]?.activeNetwork),
      activeSlip44: current.vaultGlobal.activeSlip44,
      account: account(current.vault),
      savedAccount: account(saved[key]),
      grants: Object.keys(current.dapp?.dapps || {}).sort(),
      savedGrants: Object.keys(saved.state?.dapp?.dapps || {}).sort(),
      readiness: {
        networkStatus: current.vaultGlobal.networkStatus,
        postLoading: current.vaultGlobal.isPostNetworkSwitchLoading,
        switchingAccount: current.vaultGlobal.isSwitchingAccount,
      },
    };
  }, PUBLIC_NETWORK_FIELDS);

async function visibleIdentity(target: Locator) {
  return {
    ariaSnapshot: await target.ariaSnapshot(),
    dom: await target.evaluate((element) => ({
      text: (element as HTMLElement).innerText,
      title: element.getAttribute('title'),
      label: element.getAttribute('aria-label'),
      description: element.getAttribute('aria-description'),
      describedBy: element.getAttribute('aria-describedby'),
      labelledBy: element.getAttribute('aria-labelledby'),
      descendantCues: Array.from(
        element.querySelectorAll(
          '[title], [aria-label], [aria-description], [aria-describedby], [aria-labelledby], img, svg title, svg desc'
        )
      ).map((node) => ({
        tag: node.tagName,
        text: node.textContent,
        title: node.getAttribute('title'),
        label: node.getAttribute('aria-label'),
        description: node.getAttribute('aria-description'),
        alt: node.getAttribute('alt'),
      })),
      glyphs: Array.from(element.querySelectorAll('svg')).map(
        (svg) => svg.outerHTML
      ),
    })),
  };
}
const readableIdentity = (
  value: Awaited<ReturnType<typeof visibleIdentity>>
) => ({
  ariaSnapshot: value.ariaSnapshot,
  text: value.dom.text,
  title: value.dom.title,
  label: value.dom.label,
  description: value.dom.description,
  descendantCues: value.dom.descendantCues,
  glyphs: value.dom.glyphs,
});
const geometry = (target: Locator) =>
  target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let node = element.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node),
        bounds = node.getBoundingClientRect();
      if (/auto|hidden|scroll|clip/.test(style.overflowX)) {
        clip.left = Math.max(clip.left, bounds.left + node.clientLeft);
        clip.right = Math.min(
          clip.right,
          bounds.left + node.clientLeft + node.clientWidth
        );
      }
      if (/auto|hidden|scroll|clip/.test(style.overflowY)) {
        clip.top = Math.max(clip.top, bounds.top + node.clientTop);
        clip.bottom = Math.min(
          clip.bottom,
          bounds.top + node.clientTop + node.clientHeight
        );
      }
    }
    return {
      bounds: box.toJSON(),
      clip,
      contained:
        box.width > 0 &&
        box.height > 0 &&
        box.left >= clip.left - 0.5 &&
        box.right <= clip.right + 0.5 &&
        box.top >= clip.top - 0.5 &&
        box.bottom <= clip.bottom + 0.5,
      hitPoints: [0.25, 0.5, 0.75].map((fraction) => {
        const hit = document.elementFromPoint(
          box.left + box.width * fraction,
          box.top + box.height / 2
        );
        return Boolean(hit && (element === hit || element.contains(hit)));
      }),
    };
  });

for (const scenario of [
  {
    name: 'distinct-label-control-400x620',
    labels: ['Syscoin NEVM', 'Testnet control'],
    viewport: { width: 400, height: 620 },
  },
  {
    name: 'same-label-400x620',
    labels: ['Syscoin NEVM', 'Syscoin NEVM'],
    viewport: { width: 400, height: 620 },
  },
  {
    name: 'same-label-320x360',
    labels: ['Syscoin NEVM', 'Syscoin NEVM'],
    viewport: { width: 320, height: 360 },
  },
] as const) {
  test(`header network chooser retains readable exact identity for ${scenario.name}`, async ({}, info) => {
    expect(process.version).toBe('v26.12.1');
    expect(info.config.workers).toBe(1);
    expect(info.retry).toBe(0);
    expect(process.env.PALI_TEST_DAPP_REVISION).toMatch(/^[a-f0-9]{40}$/);
    expect(path.isAbsolute(E2E_CONFIG.extensionPath)).toBe(true);
    expect(E2E_CONFIG.extensionPath).toBe(
      process.env.PALI_TEST_DAPP_EXTENSION_PATH
    );
    const runtime = extensionEvidence();
    expect(runtime.sourceRevision).toBe(process.env.PALI_TEST_DAPP_REVISION);
    const sourceSha256 = createHash('sha256')
      .update(fs.readFileSync(info.file))
      .digest('hex');
    const previous = { ...E2E_CONFIG };
    const fixture = createIsolatedVaultFixture();
    const config = getNetworkConfig(57, 'sys');
    const initialXpub = new sys.HDSigner(
      UTXO_FIXTURE_SEED,
      '',
      false,
      config.networks,
      57,
      config.types.zPubType,
      84
    ).getAccountXpub();
    const emptyInventory = {
      address: initialXpub,
      balance: '0',
      unconfirmedBalance: '0',
      totalReceived: '0',
      totalSent: '0',
      txs: 0,
      unconfirmedTxs: 0,
      usedTokens: 0,
      tokens: [],
      tokensAsset: [],
      transactions: [],
    };
    const auxiliary = new Map<string, unknown>(BLACKLIST_FEEDS);
    const addRead = (url: string, body: unknown) =>
      auxiliary.set(networkRequestKey(new URL(url)), body);
    for (const origin of [
      'https://blockbook.syscoin.org',
      'https://blockbook-dev.syscoin.org',
    ])
      addRead(origin + '/api/v2/tickers/currency', {
        ts: 1,
        rates: { usd: 1 },
      });
    for (const query of [
      'details=tokenBalances&tokens=used',
      'details=txsummary&pageSize=30',
      'details=tokenBalances&tokens=nonzero',
      'details=txs&pageSize=30',
    ])
      addRead(
        'https://blockbook.syscoin.org/api/v2/xpub/' +
          initialXpub +
          '?' +
          query,
        emptyInventory
      );
    addRead('https://api.coingecko.com/api/v3/asset_platforms', []);
    addRead(
      'https://api.coingecko.com/api/v3/simple/price?ids=syscoin&vs_currencies=usd&include_24hr_change=true',
      { syscoin: { usd: 1, ['usd_24h_change']: 0 } }
    );
    const owner = fixture.evmAddresses[0];
    for (const action of ['tokenlist', 'txlist', 'pendingtxlist', 'tokentx']) {
      for (const endpoint of [
        'https://explorer.tanenbaum.io/api',
        'https://explorer.syscoin.org/api',
        'https://api.routescan.io/v2/network/mainnet/evm/1/etherscan/api',
      ]) {
        const url = new URL(endpoint);
        url.searchParams.set('module', 'account');
        url.searchParams.set('action', action);
        url.searchParams.set('address', owner);
        if (action === 'txlist' || action === 'tokentx')
          url.searchParams.set('sort', 'desc');
        addRead(url.href, {
          status: action === 'tokenlist' ? '1' : '0',
          message: action === 'tokenlist' ? 'OK' : 'No transactions found',
          result: [],
        });
      }
    }
    addRead(
      'https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd&include_24hr_change=true',
      { ethereum: { usd: 1, ['usd_24h_change']: 0 } }
    );
    const server = await startRegistrationFixture(owner);
    addRead(
      'https://chainlist.org/rpcs.json',
      IDS.map((chainId, index) => ({
        name: index === 0 ? 'Syscoin NEVM' : 'Syscoin NEVM Testnet',
        chainId,
        networkId: chainId,
        nativeCurrency: {
          name: 'Syscoin',
          symbol: index === 0 ? 'SYS' : 'TSYS',
          decimals: 18,
        },
        rpc: [
          {
            url: REGISTERED_RPC[chainId],
            tracking: 'none',
            isOpenSource: true,
          },
        ],
        explorers: [
          {
            name: 'Synthetic explorer',
            url: `${server.origin}/explorer-${chainId}`,
          },
        ],
      }))
    );
    Object.assign(E2E_CONFIG, {
      seedPhrase: UTXO_FIXTURE_SEED,
      password: 'HeaderNetworkIdentitySynthetic!2026',
      rpcUrl: server.origin,
    });
    const reads: Array<{ method: string; url: string }> = [];
    const unexpectedWalletHttpFailures: Array<{ method: string; url: string }> =
      [];
    const forbiddenRequests: string[] = [],
      pageErrors: string[] = [];
    const observations: Record<string, any> = {
      scenario,
      runtime,
      sourceSha256,
      identities: [],
      switches: [],
    };
    let wallet: PaliWallet | undefined;
    let routes:
      | Awaited<ReturnType<typeof installIsolatedVaultRoutes>>
      | undefined;
    let status: 'passed' | 'failed' = 'failed';
    const evidence = () => ({
      status,
      observations,
      reads,
      rpcReads: server.reads,
      unexpectedWalletHttpFailures,
      forbiddenRequests,
      pageErrors,
      fixtureReads: routes?.reads || [],
      deniedWrites: routes?.deniedWrites || [],
      forbiddenLocalRequests: server.forbidden,
      proxyBlockedConnections: server.blocked.length,
      proxyCountIsPlatformEvidenceOnly: true,
      walletStateReplaced: false,
      controllerResultsReplaced: false,
      runtimeMessagesManufactured: false,
      reduxOrDOMReplaced: false,
      cacheOrAlarmModified: false,
      signingOrBroadcastRequested: false,
      removalConfirmed: true,
      connectionGranted: false,
    });
    try {
      wallet = await PaliWallet.launch(
        `header-network-identity-${scenario.name}`,
        {
          offlineHttpProxy: server.origin,
          // Match the existing registration journey, then inspect and switch
          // at the case's actual narrow/short viewport below.
          viewport: { width: 400, height: 620 },
        }
      );
      const page = wallet.page;
      page.on('pageerror', (error) => pageErrors.push(error.message));
      wallet.context.on('page', (newPage) =>
        newPage.on('pageerror', (error) => pageErrors.push(error.message))
      );
      // Audits precede the first deny handler; auxiliary GETs are installed
      // atomically with it so startup feeds cannot race later route setup.
      wallet.context.on('request', (request) => {
        const url = new URL(request.url());
        if (['http:', 'https:'].includes(url.protocol))
          reads.push({ method: request.method(), url: request.url() });
        if (/\/sendtx(?:\/|$)/i.test(url.pathname))
          forbiddenRequests.push('sendtx');
        try {
          const payload = request.postDataJSON();
          for (const call of Array.isArray(payload) ? payload : [payload])
            if (
              /^(?:eth_send|eth_sign|personal_|wallet_send|sys_sign|sendrawtransaction|anvil_|evm_)/i.test(
                call?.method || ''
              )
            )
              forbiddenRequests.push(call.method);
        } catch {
          /* Ordinary GETs have no JSON body. */
        }
      });
      const releasePage = wallet.page;
      const canceledHistory = observedHistoryCancellation(
        wallet.context,
        owner
      );
      wallet.context.on('requestfailed', (request) => {
        if (
          isOfflineWalletReleaseAbort(request, releasePage) ||
          canceledHistory(request)
        )
          return;
        if (/^https?:/.test(request.url()))
          unexpectedWalletHttpFailures.push({
            method: request.method(),
            url: request.url(),
          });
      });
      routes = await installIsolatedVaultRoutes(
        wallet.context,
        fixture,
        server.origin,
        (url) =>
          !url.username && !url.password && !url.hash
            ? auxiliary.get(networkRequestKey(url))
            : undefined
      );
      await wallet.context.route(`${server.origin}/**`, (route) => {
        const request = route.request(),
          url = new URL(request.url());
        const exactLocal =
          url.origin === server.origin &&
          !url.username &&
          !url.password &&
          !url.hash &&
          !url.search;
        return exactLocal &&
          ((IDS.some((id) => url.pathname === `/rpc-${id}`) &&
            ['POST', 'OPTIONS'].includes(request.method())) ||
            (url.pathname === '/' && request.method() === 'GET'))
          ? route.continue()
          : route.fallback();
      });
      for (const id of [1, ...IDS] as const)
        await wallet.routeRegisteredRpc(server.origin + '/rpc-' + id, id);
      const step: PaliWallet['step'] = (name, action) =>
        wallet!.step(`${scenario.name}: ${name}`, action);
      const trigger = () =>
        page
          .getByRole('button')
          .filter({ hasText: /UTXO|EVM/ })
          .first();
      const openMenu = async () => {
        await expect(page).toHaveURL(/#\/home$/);
        await trigger().click();
        const menu = page.getByRole('menu');
        await expect(menu).toBeVisible();
        await expect(menu).toBeFocused();
        return menu;
      };
      const evmGroup = async () => {
        const menu = await openMenu();
        const toggle = menu.getByRole('menuitem', {
          name: en.networkMenu.evmNetworks,
          exact: true,
        });
        if ((await toggle.getAttribute('aria-expanded')) !== 'true')
          await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        return {
          menu,
          group: menu.getByRole('group', {
            name: en.networkMenu.evmNetworks,
            exact: true,
          }),
        };
      };
      const targetChoice = (group: Locator, index: number) => {
        const matches = group.getByRole('menuitem').filter({
          has: page.getByText(scenario.labels[index], { exact: true }),
        });
        return scenario.labels[0] === scenario.labels[1]
          ? matches.nth(index)
          : matches;
      };
      const assertUnchangedRegistry = async (stable: any) => {
        const current = await publicState(page);
        expect(current.live).toEqual(stable.live);
        expect(current.saved).toEqual(stable.saved);
        expect(current.live).toEqual(current.saved);
        expect(current.account).toEqual(stable.account);
        expect(current.savedAccount).toEqual(stable.account);
        expect(current.grants).toEqual([]);
        expect(current.savedGrants).toEqual([]);
        return current;
      };
      const settleCommittedNetwork = async (expected: any, stable: any) => {
        await expect
          .poll(async () => {
            const current = await publicState(page);
            return {
              active: current.active,
              savedActive: current.savedActive,
              readiness: current.readiness,
              account: current.account,
              savedAccount: current.savedAccount,
              activeSlip44: current.activeSlip44,
              grants: current.grants,
              savedGrants: current.savedGrants,
            };
          })
          .toEqual({
            active: expected,
            savedActive: expected,
            readiness: {
              networkStatus: 'idle',
              postLoading: false,
              switchingAccount: false,
            },
            account: stable.account,
            savedAccount: stable.account,
            activeSlip44: 60,
            grants: [],
            savedGrants: [],
          });
        await expect(page.locator('#home-balance')).toBeVisible();
        await expect(trigger()).toBeVisible();
        return assertUnchangedRegistry(stable);
      };
      const focusChoiceWithKeyboard = async (
        menu: Locator,
        choice: Locator
      ) => {
        const id = await choice.getAttribute('id');
        expect(id).toBeTruthy();
        await page.keyboard.press('Home');
        for (let count = 0; count < 40; count += 1) {
          if ((await menu.getAttribute('aria-activedescendant')) === id) break;
          await page.keyboard.press('ArrowDown');
        }
        await expect(menu).toBeFocused();
        await expect(menu).toHaveAttribute('aria-activedescendant', id!);
      };
      const activateWithKeyboard = async (menu: Locator, choice: Locator) => {
        await focusChoiceWithKeyboard(menu, choice);
        await page.keyboard.press('Enter');
      };
      await step(
        'verify worker and ordinary import on an unrelated active network',
        async () => {
          observations.workerIdentity = await verifyExecutingWorker(
            wallet!.context,
            wallet!.extensionId,
            E2E_CONFIG.extensionPath,
            (value) => {
              observations.workerIdentity = value;
            }
          );
          await wallet!.importSeedAndCreatePassword();
          await wallet!.switchNetwork('Syscoin NEVM Testnet', 'EVM');
          await wallet!.switchNetwork('Syscoin NEVM', 'EVM');
          await wallet!.switchNetwork('Ethereum Mainnet', 'EVM');
          await wallet!.removeInactiveNetwork('Syscoin NEVM Testnet');
          await wallet!.ensureOnHome();
          observations.initial = await publicState(page);
          expect(observations.initial.active).toMatchObject({
            chainId: 1,
            kind: 'ethereum',
            url: REGISTERED_RPC[1],
          });
          expect(observations.initial.account).toEqual({
            id: 0,
            type: 'HDAccount',
            address: owner,
          });
          expect(observations.initial.grants).toEqual([]);
          expect(observations.initial.savedGrants).toEqual([]);
          expect(observations.initial.live.ethereum[57]).toMatchObject({
            label: scenario.labels[0],
            url: REGISTERED_RPC[57],
            default: true,
          });
          expect(observations.initial.live.ethereum[5700]).toBeUndefined();
        }
      );
      await step(
        'ordinary Custom RPC header Close leaves public settings unchanged',
        async () => {
          const before = await publicState(page);
          const menu = await openMenu();
          await menu
            .getByRole('menuitem', {
              name: en.networkMenu.customRpc,
              exact: true,
            })
            .click();
          await expect(page).toHaveURL(/#\/settings\/networks\/custom-rpc$/);
          await page
            .getByRole('button', { name: en.buttons.close, exact: true })
            .click();
          await expect(page).toHaveURL(/#\/home$/);
          expect(await publicState(page)).toEqual(before);
        }
      );
      {
        const index = 1,
          chainId = IDS[index];
        await step(
          `register ${chainId} with normal Custom RPC Save`,
          async () => {
            const menu = await openMenu();
            await menu
              .getByRole('menuitem', {
                name: en.networkMenu.customRpc,
                exact: true,
              })
              .click();
            await expect(page).toHaveURL(/#\/settings\/networks\/custom-rpc$/);
            await page
              .getByRole('combobox', { name: en.settings.label, exact: true })
              .fill(scenario.labels[index]);
            await page.locator('#rpc_symbol').fill('TSYS');
            await page.locator('#rpc_chainId').fill(String(chainId));
            await page
              .locator('#rpc_explorer')
              .fill(`${server.origin}/explorer-${chainId}`);
            await page.locator('#rpc_url').fill(REGISTERED_RPC[chainId]);
            await page.locator('#rpc_url').press('Tab');
            await expect
              .poll(() =>
                server.reads.some(
                  (read) =>
                    read.chainId === chainId && read.method === 'eth_chainId'
                )
              )
              .toBe(true);
            await page
              .getByRole('button', { name: en.buttons.save, exact: true })
              .click();
            await expect(page).toHaveURL(/#\/home$/);
            await expect
              .poll(
                async () =>
                  (
                    await publicState(page)
                  ).saved.ethereum[chainId]?.label
              )
              .toBe(scenario.labels[index]);
            const state = await publicState(page);
            expect(state.live).toEqual(state.saved);
            expect(state.live.ethereum[chainId]).toMatchObject({
              chainId,
              kind: 'ethereum',
              url: REGISTERED_RPC[chainId],
              label: scenario.labels[index],
              currency: 'tsys',
              default: false,
            });
            expect(state.active).toEqual(observations.initial.active);
            observations[`registered-${chainId}`] = state;
          }
        );
      }
      const stable = await publicState(page);
      await step(
        'set the actual chooser viewport without changing wallet identity',
        async () => {
          await page.setViewportSize(scenario.viewport);
          expect(await publicState(page)).toEqual(stable);
        }
      );
      await step(
        'inspect both inactive exact chooser identities and native Escape cancellation',
        async (capture) => {
          const { menu, group } = await evmGroup();
          for (const index of [0, 1]) {
            const choice = targetChoice(group, index);
            await expect(choice).toHaveCount(1);
            await expect(choice).toBeEnabled();
            expect(await choice.getAttribute('aria-current')).not.toBe('true');
            // Native menu navigation exposes the item; never script scrolling
            // to make the geometry or identity observation pass.
            await focusChoiceWithKeyboard(menu, choice);
            const bounds = await geometry(choice);
            expect(bounds.contained).toBe(true);
            expect(bounds.hitPoints).toEqual([true, true, true]);
            observations.identities.push({
              chainId: IDS[index],
              identity: await visibleIdentity(choice),
              geometry: bounds,
            });
          }
          // Capture the actual chooser, not a manager row or a manufactured label.
          await capture(page);
          await page.keyboard.press('Escape');
          await expect(menu).toBeHidden();
          await expect(trigger()).toBeFocused();
          expect(await publicState(page)).toEqual(stable);
          observations.menuEscapeCancelled = true;
        }
      );
      for (const method of ['pointer', 'keyboard'] as const) {
        for (const [index, chainId] of IDS.entries()) {
          await step(
            `${method} selects exact chain ${chainId} and retains public account identity`,
            async (capture) => {
              const { menu, group } = await evmGroup();
              const choice = targetChoice(group, index);
              await expect(choice).toHaveCount(1);
              await expect(choice).toBeEnabled();
              if (method === 'pointer') await choice.click();
              else await activateWithKeyboard(menu, choice);
              await expect(menu).toBeHidden();
              const state = await settleCommittedNetwork(
                stable.live.ethereum[chainId],
                stable
              );
              expect(state.active?.chainId).toBe(chainId);
              expect(state.active?.url).toBe(REGISTERED_RPC[chainId]);
              observations.switches.push({ method, chainId, state });
              await capture(page);
            }
          );
          await step(
            `${method} chain ${chainId}: return normally to the separate active network`,
            async () => {
              const { menu, group } = await evmGroup();
              const original = group.getByRole('menuitem').filter({
                has: page.getByText('Ethereum Mainnet', { exact: true }),
              });
              await expect(original).toHaveCount(1);
              await original.click();
              await expect(menu).toBeHidden();
              await settleCommittedNetwork(stable.active, stable);
            }
          );
        }
      }
      await step(
        'reload and retain exact saved registrations and original active account',
        async () => {
          await page.reload();
          await wallet!.waitAppReady();
          await wallet!.ensureOnHome();
          const state = await settleCommittedNetwork(stable.active, stable);
          expect(state.live.ethereum[57]).toEqual(stable.live.ethereum[57]);
          expect(state.live.ethereum[5700]).toEqual(stable.live.ethereum[5700]);
          observations.afterReload = state;
        }
      );
      await step(
        'complete exact target and strict no-signing runtime HTTP audits',
        async () => {
          observations.finalWorkerIdentity = await verifyExecutingWorker(
            wallet!.context,
            wallet!.extensionId,
            E2E_CONFIG.extensionPath,
            (value) => {
              observations.finalWorkerIdentity = value;
            }
          );
          expect(
            observations.switches.map(
              ({ method, chainId }: any) => `${method}:${chainId}`
            )
          ).toEqual([
            'pointer:57',
            'pointer:5700',
            'keyboard:57',
            'keyboard:5700',
          ]);
          for (const chainId of IDS)
            expect(
              server.reads.some(
                (read) =>
                  read.chainId === chainId && read.method === 'eth_getBalance'
              )
            ).toBe(true);
          await assertUnchangedRegistry(stable);
          expect(routes!.deniedWrites).toEqual([]);
          expect(server.forbidden).toEqual([]);
          expect(forbiddenRequests).toEqual([]);
          expect(unexpectedWalletHttpFailures).toEqual([]);
          expect(pageErrors).toEqual([]);
          expect(extensionEvidence()).toEqual(runtime);
          expect(
            createHash('sha256')
              .update(fs.readFileSync(info.file))
              .digest('hex')
          ).toBe(sourceSha256);
          const identities = observations.identities.map(
            ({ identity }: any) => identity
          );
          observations.distinctCounts = {
            visibleText: new Set(
              identities.map((identity: any) => identity.dom.text)
            ).size,
            accessibleNames: new Set(
              identities.map((identity: any) => identity.ariaSnapshot)
            ).size,
            readableCues: new Set(
              identities.map((identity: any) =>
                JSON.stringify(readableIdentity(identity))
              )
            ).size,
          };
          await info.attach('header-network-identity-before-assertion', {
            contentType: 'application/json',
            body: JSON.stringify(evidence(), null, 2),
          });
        }
      );
      await step(
        'require distinguishable visible and accessible chooser identity after all controls',
        async () => {
          // Index/route/controller correctness is not a user-readable identity cue.
          // Readability follows real switches, Close/Escape, reload and safety
          // controls, so ambiguous labels cannot hide broken interactions.
          expect(observations.distinctCounts).toEqual({
            visibleText: 2,
            accessibleNames: 2,
            readableCues: 2,
          });
        }
      );
      status = info.errors.length ? 'failed' : 'passed';
    } finally {
      try {
        await info.attach('header-network-identity-final', {
          contentType: 'application/json',
          body: JSON.stringify(evidence(), null, 2),
        });
      } finally {
        try {
          await wallet?.dispose(status);
        } finally {
          await server.close();
          Object.assign(E2E_CONFIG, previous);
        }
      }
    }
  });
}
