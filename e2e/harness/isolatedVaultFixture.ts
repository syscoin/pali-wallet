import { getNetworkConfig } from '@sidhujag/sysweb3-network';
import { HDNodeWallet } from 'ethers';
import { utils as sys } from 'syscoinjs-lib';

import { getBitcoinMainnetNetwork } from '../../source/utils/defaultNetworks';

import { createSptFixture, sptFixtureRead } from './sptFixture';
import { UTXO_FIXTURE_SEED } from './utxoFixture';
import type { BrowserContext, Request } from '@playwright/test';

// Entirely synthetic read data. These are not observed balances or live assets.
export function createIsolatedVaultFixture() {
  const utxo = createSptFixture();
  const hd = new sys.HDSigner(UTXO_FIXTURE_SEED, '', true);
  hd.createAccountAtIndex(1, 84);
  const key = hd.deriveKeypair("m/84'/1'/1'/0/0");
  const secondAddress = sys.bitcoinjs.payments.p2wpkh({
    pubkey: key.publicKey,
    network: sys.syscoinNetworks.testnet,
  }).address!;
  return {
    utxo,
    secondUtxo: { address: secondAddress, xpub: hd.getAccountXpub() },
    watchAddress: utxo.recipientAddress,
    evmAddresses: [0, 1].map(
      (index) =>
        HDNodeWallet.fromPhrase(
          UTXO_FIXTURE_SEED,
          undefined,
          `m/44'/60'/0'/0/${index}`
        ).address
    ),
  };
}

type Fixture = ReturnType<typeof createIsolatedVaultFixture>;

function emptyUtxoRead(fixture: Fixture, text: string, method: string) {
  const url = new URL(text);
  if (
    method !== 'GET' ||
    ![
      'https://blockbook-dev.syscoin.org',
      'https://explorer-blockbook-dev.syscoin.org',
    ].includes(url.origin)
  )
    return undefined;
  const match = url.pathname.match(/^\/api\/v2\/(xpub|address|utxo)\/(.+)$/);
  if (!match) return undefined;
  const identifier = decodeURIComponent(match[2]);
  if (
    ![
      fixture.secondUtxo.address,
      fixture.secondUtxo.xpub,
      fixture.watchAddress,
    ].includes(identifier)
  )
    return undefined;
  return emptyAccountRead(match[1], identifier);
}

// Bitcoin retains a live HD slot 0 on the release profile. A newly onboarded
// Syscoin HD account has no address until SHRINCS activates.
export function bitcoinHdIdentifiers() {
  const btc = getNetworkConfig(0, 'btc');
  const hd = new sys.HDSigner(
    UTXO_FIXTURE_SEED,
    '',
    false,
    btc.networks,
    0,
    btc.types.zPubType,
    84
  );
  return {
    xpub: hd.getAccountXpub(),
    address: sys.bitcoinjs.payments.p2wpkh({
      pubkey: hd.deriveKeypair("m/84'/0'/0'/0/0").publicKey,
      network: btc.networks.mainnet,
    }).address!,
  };
}

export function bitcoinHdRead() {
  const origin = new URL(getBitcoinMainnetNetwork().url).origin;
  const ids = Object.values(bitcoinHdIdentifiers());
  return (url: URL) => {
    if (url.origin !== origin) return undefined;
    if (/^\/api\/v2\/?$/.test(url.pathname))
      return {
        blockbook: { coin: 'Bitcoin', inSync: true, bestHeight: 1 },
        backend: { chain: 'main', blocks: 1 },
      };
    const match = url.pathname.match(/^\/api\/v2\/(xpub|address|utxo)\/(.+)$/);
    if (!match || !ids.includes(decodeURIComponent(match[2]))) return undefined;
    return emptyAccountRead(match[1], decodeURIComponent(match[2]));
  };
}

function emptyAccountRead(kind: string, identifier: string) {
  if (kind === 'utxo') return [];
  return {
    address: identifier,
    balance: '0',
    unconfirmedBalance: '0',
    totalReceived: '0',
    totalSent: '0',
    txs: 0,
    unconfirmedTxs: 0,
    usedTokens: 0,
    tokens: [],
    tokensAsset: [],
  };
}

export function isolatedVaultEvmResult(method: string): unknown | undefined {
  switch (method) {
    case 'eth_chainId':
      return '0x1644';
    case 'net_version':
      return '5700';
    case 'eth_blockNumber':
      return '0x1';
    case 'eth_getBalance':
    case 'eth_getTransactionCount':
      return '0x0';
    case 'eth_gasPrice':
    case 'eth_maxPriorityFeePerGas':
      return '0x3b9aca00';
    case 'eth_getCode':
    case 'eth_call':
      return '0x';
    case 'eth_getLogs':
      return [];
    case 'eth_getBlockByNumber':
      return {
        number: '0x1',
        hash: '0x' + '12'.repeat(32),
        parentHash: '0x' + '11'.repeat(32),
        nonce: '0x0000000000000000',
        timestamp: '0x1',
        difficulty: '0x0',
        gasLimit: '0x1c9c380',
        gasUsed: '0x0',
        miner: '0x' + '00'.repeat(20),
        extraData: '0x',
        transactions: [],
        baseFeePerGas: '0x3b9aca00',
      };
    default:
      return undefined;
  }
}

export async function installIsolatedVaultRoutes(
  context: BrowserContext,
  fixture: Fixture,
  localOrigin: string,
  resolveGet?: (url: URL) => unknown | undefined
) {
  const reads: string[] = [],
    deniedWrites: string[] = [];
  await context.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (!['http:', 'https:'].includes(url.protocol)) return route.continue();
    if (
      url.origin === localOrigin &&
      url.pathname === '/' &&
      request.method() === 'GET'
    )
      return route.continue();
    let rpc: any;
    try {
      rpc = request.postDataJSON();
    } catch {
      /* ordinary REST */
    }
    const calls = Array.isArray(rpc) ? rpc : [rpc];
    const isWrite =
      /\/sendtx(?:\/|$)/i.test(url.pathname) ||
      calls.some((call) =>
        /^(?:eth_send|sendrawtransaction|sys_sign|wallet_sendCalls)/i.test(
          call?.method || ''
        )
      );
    if (isWrite) deniedWrites.push('attempted-write');
    // Install exact auxiliary GET replies with this first deny handler so
    // startup reads cannot race a later, separately registered route.
    let body: unknown =
      !isWrite && request.method() === 'GET' ? resolveGet?.(url) : undefined;
    if (body !== undefined) {
      reads.push('synthetic-get:' + url.href);
    } else if (
      request.method() === 'POST' &&
      url.origin === 'https://rpc.tanenbaum.io' &&
      url.pathname === '/'
    ) {
      const replies = calls.map((call) => {
        if (!call || call.jsonrpc !== '2.0' || !Array.isArray(call.params))
          return undefined;
        const result = isolatedVaultEvmResult(call.method);
        if (result === undefined) return undefined;
        return { jsonrpc: '2.0', id: call.id, result };
      });
      if (replies.length && replies.every((reply) => reply !== undefined)) {
        body = Array.isArray(rpc) ? replies : replies[0];
        reads.push(...calls.map((call) => 'synthetic-evm:' + call.method));
      }
    } else {
      body =
        sptFixtureRead(fixture.utxo, request.url(), request.method()) ??
        emptyUtxoRead(fixture, request.url(), request.method());
      if (body !== undefined)
        reads.push(
          'synthetic-blockbook:' + url.pathname.split('/').slice(0, 4).join('/')
        );
    }
    if (body === undefined) return route.abort('blockedbyclient');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(body),
    });
  });
  return { reads, deniedWrites };
}

// Rapid switches cancel stale history bodies. Only accept cancellation after
// the exact offline Routescan fixture already returned a successful response.
export function observedHistoryCancellation(
  context: BrowserContext,
  owner: string
) {
  const served = new WeakSet<Request>();
  context.on('response', (response) => {
    const request = response.request();
    if (response.status() !== 200 || request.method() !== 'GET') return;
    const url = new URL(request.url());
    if (
      url.origin + url.pathname === ETH_EXPLORER &&
      url.searchParams.get('module') === 'account' &&
      ['txlist', 'tokentx'].includes(url.searchParams.get('action') || '') &&
      url.searchParams.get('address')?.toLowerCase() === owner.toLowerCase()
    )
      served.add(request);
  });
  return (request: Request) =>
    request.failure()?.errorText === 'net::ERR_ABORTED' && served.has(request);
}

const ETH_EXPLORER =
  'https://api.routescan.io/v2/network/mainnet/evm/1/etherscan/api';
const NEVM_EXPLORERS = [
  'https://explorer.syscoin.org/api',
  'https://explorer.tanenbaum.io/api',
];

// Independent wire expectations for the first explorer poll. Only confirmed
// feeds are paginated. Routescan does not serve Blockscout's pending feed.
export function initialAccountReads(endpoint: string, owner: string) {
  const actions = ['tokenlist', 'txlist', 'tokentx'];
  if (endpoint !== ETH_EXPLORER) actions.push('pendingtxlist');
  return actions.map((action) => {
    const url = new URL(endpoint);
    url.searchParams.set('module', 'account');
    url.searchParams.set('action', action);
    url.searchParams.set('address', owner);
    if (action === 'txlist' && NEVM_EXPLORERS.includes(endpoint)) {
      url.searchParams.set('frame_transfers', '1');
      url.searchParams.set('frame_candidates', '1');
    }
    if (action === 'txlist' || action === 'tokentx') {
      url.searchParams.set('sort', 'desc');
      url.searchParams.set('page', '1');
      url.searchParams.set('offset', '30');
    }
    return { action, url };
  });
}

// The caller checks the owner. Compare the entire query, including duplicate
// keys, so token and pending feeds cannot pick up the native Frame flags.
export function matchesInitialNevmHistory(url: URL) {
  const endpoint = url.origin + url.pathname;
  const owner = url.searchParams.get('address');
  if (!owner || !NEVM_EXPLORERS.includes(endpoint)) return false;
  const query = new URLSearchParams(url.search);
  query.sort();
  return initialAccountReads(endpoint, owner).some(
    ({ action, url: expected }) => {
      if (action === 'tokenlist') return false;
      expected.searchParams.sort();
      return expected.search === '?' + query.toString();
    }
  );
}

export const networkRequestKey = (url: URL) => {
  const query = new URLSearchParams(url.search);
  const address = query.get('address');
  if (address) query.set('address', address.toLowerCase());
  const refresh = query.getAll('_pali_refresh');
  if (
    url.origin + url.pathname === ETH_EXPLORER &&
    ['txlist', 'tokentx'].includes(query.get('action') || '') &&
    refresh.length === 1 &&
    /^\d+$/.test(refresh[0])
  )
    query.delete('_pali_refresh');
  query.sort();
  return `${url.origin}${url.pathname}${query.size ? `?${query}` : ''}`;
};
