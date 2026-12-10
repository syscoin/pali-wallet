import { networkSelectionReceiptFixture } from './networkSelectionReceiptFixture.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { isSupportedSyscoinNetwork } from '../../../source/shared/syscoinNetworkPolicy.ts';
import { createNativeNetworkView } from '../src/custody/networkView.ts';
import { UTXO_NETWORKS } from '../src/core/utxoNetworks.ts';
import { createNativeNetwork, NATIVE_NETWORKS } from '../src/custody/networkContext.ts';
import type { NativeWalletCatalogueSnapshot } from '../src/custody/walletCatalogue.ts';
import type { CustodySnapshot } from '../src/custody/types.ts';
import type { NativeNetworkSelectionProof } from '../src/custody/accounts.ts';

const address = '0x52908400098527886E0F7030069857D2E4169EE7';
const legacyAccount = { id: 'hd:60:0', index: 0, type: 'HDAccount', slip44: 60, label: 'Legacy', address, legacyEvmWalletKey: true } as const;
function fixture(utxoSendAvailable = false, removeUtxoNetwork?: (id: string, context: number, revision: number, signal: AbortSignal) => Promise<void>) {
  let state: CustodySnapshot = { phase: 'ready', revision: 12, presence: 'existing', backup: 'confirmed', account: { network: 'syscoin-nevm', address }, error: null };
  let catalogue: NativeWalletCatalogueSnapshot | null = Object.freeze<NativeWalletCatalogueSnapshot>({ revision: 3, accounts: [legacyAccount], networks: NATIVE_NETWORKS, utxoNetworks: UTXO_NETWORKS, active: { accountId: 'hd:60:0', networkId: 'syscoin-nevm' } });
  const listeners = new Set<(value: CustodySnapshot) => void>();
  const requests: unknown[][] = [];
  let cancels = 0;
  const authority = {
    getSnapshot: () => state,
    getCatalogue: () => catalogue,
    subscribe(listener: (value: CustodySnapshot) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async selectNetwork(...args: [string, number, number, (proof: NativeNetworkSelectionProof) => void]) { requests.push(args.slice(0, 3)); const target = NATIVE_NETWORKS.find(network => network.id === args[0]) ?? UTXO_NETWORKS.find(network => network.id === args[0]); if (!target) throw new Error('Invalid fixture selection'); const receipt = networkSelectionReceiptFixture(target, { accountId: 'hd:60:0', address, networkId: target.id }, args[1], args[2], () => {}); args[3](receipt); return receipt; },
    cancelAccountOperation() { cancels++; },
    ...(removeUtxoNetwork && { removeUtxoNetwork }),
  };
  const view = createNativeNetworkView(authority, { utxoSendAvailable, fetch: async () => { throw Error('Unexpected HTTP in projection fixture'); } });
  return { view, requests, listeners, cancels: () => cancels,
    set(next: CustodySnapshot, nextCatalogue: NativeWalletCatalogueSnapshot | null) {
      state = next; catalogue = nextCatalogue;
      for (const listener of listeners) listener(state);
    } };
}

test('network projection is stable, frozen, public-only and projects all saved EVM capabilities', () => {
  const f = fixture(); const first = f.view.getSnapshot()!;
  assert.equal(f.view.getSnapshot(), first);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.networks), true);
  assert.equal(first.selectedId, 'syscoin-nevm');
  assert.equal(first.revision, 3);
  const activeEvm = NATIVE_NETWORKS.filter(isSupportedSyscoinNetwork);
  const activeUtxo = UTXO_NETWORKS.filter(isSupportedSyscoinNetwork);
  assert.equal(first.networks.length, activeEvm.length + activeUtxo.length);
  assert.deepEqual(first.networks.filter(network => network.canSign).map(network => network.id), activeEvm.map((network) => network.id));
  assert.deepEqual(first.networks.filter((network) => !network.canSign).map((network) => network.id), activeUtxo.map((network) => network.id));
  for (const network of first.networks) {
    assert.equal(Object.isFrozen(network), true);
    assert.deepEqual(Object.keys(network).sort(), network.canSign
      ? ['canSign', 'id', 'name', 'registration', 'symbol', 'testnet']
      : ['canSign', 'id', 'name', 'symbol', 'testnet', 'utxoEndpoint']);
  }
  assert.equal(f.requests.length, 0);
  const capable = fixture(true).view.getSnapshot()!;
  assert.deepEqual(capable.networks.filter(network => !network.registration && network.canSign).map(network => network.id),
    activeUtxo.filter(network => network.decimals === 8).map(network => network.id));
});

test('send network selection follows the active key record and never borrows another account', () => {
  const f = fixture();
  const state: CustodySnapshot = { phase: 'ready', revision: 13, presence: 'existing', backup: 'confirmed', account: { network: 'syscoin-nevm', address }, error: null };
  const pending = { id: 'hd:60:1', index: 1, type: 'HDAccount', slip44: 60, label: 'PQ', address, paymentProfile: 'shrincs-pending' } as const;
  for (const accountId of [legacyAccount.id, pending.id, 'missing']) {
    f.set(state, { revision: 4, active: { accountId, networkId: 'syscoin-nevm' }, accounts: [legacyAccount, pending], networks: NATIVE_NETWORKS, utxoNetworks: [] });
    const networks = f.view.getSnapshot()!.networks;
    for (const chainId of ['57', '5757']) {
      const projected = networks.find(network => network.registration?.chainId === chainId);
      assert.ok(projected);
      assert.equal(projected.canSign, accountId === legacyAccount.id);
    }
  }
});

test('older saved networks are preserved while Add offers absent bundled networks without remote entries', async () => {
  const custom = createNativeNetwork({ ...NATIVE_NETWORKS[0]!, id: 'custom:123456', chainId: '123456', name: 'Saved custom', rpcUrl: 'https://custom.example', symbol: 'GAS' });
  const saved = Object.freeze({ revision: 7, accounts: [], networks: [...NATIVE_NETWORKS.filter(({ id }) => id !== 'zksys' && id !== 'base'), custom], utxoNetworks: [], active: { accountId: 'hd:60:0', networkId: 'syscoin-nevm' } });
  const before = JSON.stringify(saved);
  let mutations = 0;
  const view = createNativeNetworkView({ getSnapshot: () => ({ phase: 'ready', revision: 4, presence: 'existing', backup: 'confirmed', account: { network: 'syscoin-nevm', address }, error: null }),
    getCatalogue: () => saved, subscribe: () => () => {}, selectNetwork: async () => { throw Error('Unexpected selection'); }, cancelAccountOperation() {}, manageNetwork: async () => { mutations++; } },
    { utxoSendAvailable: false, fetch: async () => Response.json([]) });
  assert(!view.getSnapshot()!.networks.some(({ id }) => id === 'zksys' || id === 'base'));
  const choices = await view.loadCatalogue!();
  assert(choices.some(({ chainId, rpc }) => chainId === 5757 && rpc[0].url === 'https://rpc-zk.syscoin.org'));
  assert(choices.some(({ chainId }) => chainId === 8453));
  assert.equal(JSON.stringify(saved), before);
  assert(!view.getSnapshot()!.networks.some(({ registration }) => registration === custom));
  assert.equal(mutations, 0);
});

test('network selection forwards both captured revisions and teardown removes observation', async () => {
  const f = fixture(); let updates = 0;
  const stop = f.view.subscribe(() => updates++);
  let observed: NativeNetworkSelectionProof | undefined;
  await f.view.select('rollux', f.view.getContextRevision(), f.view.getSnapshot()!.revision, proof => { observed = proof; });
  assert.deepEqual(f.requests, [['rollux', 12, 3]]);
  assert.equal(observed?.target.id, 'rollux');
  f.set({ phase: 'locked', revision: 13, presence: 'existing', backup: 'confirmed', account: null, error: null }, null);
  assert.equal(updates, 1);
  assert.equal(f.view.getSnapshot(), null);
  f.view.cancel(); assert.equal(f.cancels(), 1);
  stop(); assert.equal(f.listeners.size, 0);
});

test('custom UTXO removal is capability-gated and owned by the Settings lifetime', async () => {
  const request = Promise.withResolvers<readonly [string, number, number, AbortSignal]>();
  const finish = Promise.withResolvers<void>();
  const remove = async (id: string, context: number, revision: number, signal: AbortSignal) => {
    request.resolve([id, context, revision, signal]);
    await finish.promise;
  };
  assert.equal(fixture(false, remove).view.removeUtxo, undefined);
  assert.equal(fixture(true).view.removeUtxo, undefined);
  const f = fixture(true, remove);
  const pending = f.view.removeUtxo!('custom:test', 12, 3);
  const [id, context, revision, signal] = await request.promise;
  assert.deepEqual([id, context, revision], ['custom:test', 12, 3]);
  assert.equal(signal.aborted, false);
  f.view.cancel();
  assert.equal(signal.aborted, true);
  finish.resolve();
  await pending;
});

test('network verification and persistence share one detached registration snapshot', async () => {
  const { createNativeNetwork } = await import('../src/custody/networkContext.ts');
  const original = createNativeNetwork({ id: 'custom:4444', name: 'Custom', kind: 'evm', chainId: '4444', slip44: 60, rpcUrl: 'https://first.example', symbol: 'T', decimals: 18, testnet: true });
  const mutable = { ...original };
  let finish!: () => void, started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const held = new Promise<void>((resolve) => { finish = resolve; });
  const state: CustodySnapshot = { phase: 'ready', revision: 1, presence: 'existing', backup: 'confirmed', account: { network: 'syscoin-nevm', address }, error: null };
  const catalogue = { revision: 1, accounts: [], networks: NATIVE_NETWORKS, utxoNetworks: UTXO_NETWORKS, active: { accountId: 'hd:60:0', networkId: 'syscoin-nevm' } };
  const saved: unknown[] = [];
  const view = createNativeNetworkView({ getSnapshot: () => state, getCatalogue: () => catalogue, subscribe: () => () => undefined,
    selectNetwork: async () => { throw new Error('Selection is outside this read-only fixture'); }, cancelAccountOperation: () => undefined,
    manageNetwork: async (request) => { saved.push(request); } }, { utxoSendAvailable: false, fetch: async (url, init) => {
      assert.equal(url, original.rpcUrl); const request = JSON.parse(String(init.body)); started(); await held;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: '0x115c' }), { headers: { 'content-type': 'application/json' } });
    } });
  const pending = view.save!(mutable, 1, 1); await entered;
  Object.assign(mutable, createNativeNetwork({ ...original, chainId: '5555', rpcUrl: 'https://second.example' }));
  finish(); await pending;
  assert.deepEqual(saved, [{ kind: 'save-network', registration: original }]);
});

test('long padded network text reaches the verified endpoint unchanged and stale or wrong-chain replies never save', async () => {
  const { createNativeNetwork } = await import('../src/custody/networkContext.ts');
  const registration = createNativeNetwork({ id: 'custom:31337', name: `  ${'network '.repeat(12)}  `,
    symbol: ` ${'x'.repeat(32)} `, kind: 'evm', chainId: '31337', rpcUrl: 'https://rpc.example/long', slip44: 60, decimals: 18, testnet: true });
  for (const mode of ['healthy', 'wrong-chain', 'stale-context', 'stale-catalogue'] as const) {
    let revision = 1, catalogueRevision = 1;
    const saved: unknown[] = [], urls: string[] = [];
    const view = createNativeNetworkView({
      getSnapshot: () => ({ phase: 'ready', revision, presence: 'existing', backup: 'confirmed', account: { network: 'syscoin-nevm', address }, error: null }),
      getCatalogue: () => ({ revision: catalogueRevision, accounts: [], networks: NATIVE_NETWORKS, utxoNetworks: UTXO_NETWORKS, active: { accountId: 'hd:60:0', networkId: 'syscoin-nevm' } }),
      subscribe: () => () => undefined, selectNetwork: async () => { throw new Error('Selection is outside this read-only fixture'); }, cancelAccountOperation: () => undefined,
      manageNetwork: async (request) => { saved.push(request); },
    }, { utxoSendAvailable: false, fetch: async (url, init) => {
      urls.push(url); const request = JSON.parse(String(init.body));
      assert.equal(request.method, 'eth_chainId');
      if (mode === 'stale-context') revision++;
      if (mode === 'stale-catalogue') catalogueRevision++;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: mode === 'wrong-chain' ? '0x1' : '0x7a69' }), { headers: { 'content-type': 'application/json' } });
    } });
    if (mode === 'healthy') {
      await view.save!(registration, 1, 1);
      assert.deepEqual(saved, [{ kind: 'save-network', registration }]);
    } else {
      await assert.rejects(view.save!(registration, 1, 1));
      assert.deepEqual(saved, []);
    }
    assert.deepEqual(urls, [registration.rpcUrl]);
  }
});

test('catalogue is lazy and verified Save rejects unexpected endpoints before reservation', async () => {
  const { createNativeNetwork } = await import('../src/custody/networkContext.ts');
  const { EVM_CHAIN_CATALOGUE_URL } = await import('../../../source/shared/chainCatalogueData.ts');
  const registration = createNativeNetwork({ id: 'custom:31337', name: 'Example', symbol: 'EX', kind: 'evm',
    chainId: '31337', slip44: 60, rpcUrl: 'https://rpc.example', decimals: 18, testnet: true });
  const requests: string[] = [], saved: unknown[] = [];
  let finalUrl = 'https://rpc.example/';
  let redirected = false;
  const view = createNativeNetworkView({
    getSnapshot: () => ({ phase: 'ready', revision: 1, presence: 'existing', backup: 'confirmed', account: { network: 'syscoin-nevm', address }, error: null }),
    getCatalogue: () => ({ revision: 1, accounts: [], networks: NATIVE_NETWORKS, utxoNetworks: UTXO_NETWORKS, active: { accountId: 'hd:60:0', networkId: 'syscoin-nevm' } }),
    subscribe: () => () => undefined, selectNetwork: async () => { throw new Error('Selection is outside this read-only fixture'); }, cancelAccountOperation: () => undefined,
    manageNetwork: async (request) => { saved.push(request); },
  }, { utxoSendAvailable: false, fetch: async (url, init) => {
    requests.push(url);
    assert.equal(init.redirect, 'error');
    if (url === EVM_CHAIN_CATALOGUE_URL) {
      assert.equal(init.body, undefined);
      return Response.json([{ chainId: 31337, name: 'Example',
        nativeCurrency: { symbol: 'EX', decimals: 18 }, rpc: [{ url: registration.rpcUrl }] }]);
    }
    const request = JSON.parse(String(init.body));
    assert.equal(request.method, 'eth_chainId');
    assert.deepEqual(request.params, []);
    return Object.defineProperties(Response.json({ jsonrpc: '2.0', id: request.id, result: '0x7a69' }), {
      url: { value: finalUrl }, redirected: { value: redirected },
    });
  } });
  assert.deepEqual(requests, []);
  const chains = await view.loadCatalogue!();
  assert(chains.some(({ chainId }) => chainId === 31337));
  assert.equal(await view.loadCatalogue!(), chains);
  assert.deepEqual(requests, [EVM_CHAIN_CATALOGUE_URL]);
  assert.deepEqual(saved, []);

  for (const unexpected of ['https://wrong.example/', 'https://rpc.example/changed']) {
    finalUrl = unexpected;
    await assert.rejects(view.save!(registration, 1, 1), { code: 'PROFILE_CHANGED' });
  }
  finalUrl = 'https://rpc.example/';
  redirected = true;
  await assert.rejects(view.save!(registration, 1, 1), { code: 'PROFILE_CHANGED' });
  assert.deepEqual(saved, []);
  redirected = false;
  await view.save!(registration, 1, 1);
  assert.deepEqual(saved, [{ kind: 'save-network', registration }]);
  assert.deepEqual(requests, [EVM_CHAIN_CATALOGUE_URL, ...Array(4).fill(registration.rpcUrl)]);
});

test('network view requires a transport at runtime and never falls back after rejection or cancellation', async () => {
  const registration = NATIVE_NETWORKS[0]!;
  const saved: unknown[] = [];
  const authority = {
    getSnapshot: (): CustodySnapshot => ({ phase: 'ready', revision: 1, presence: 'existing', backup: 'confirmed', account: { network: 'syscoin-nevm', address }, error: null }),
    getCatalogue: () => ({ revision: 1, accounts: [], networks: NATIVE_NETWORKS, utxoNetworks: UTXO_NETWORKS, active: { accountId: 'hd:60:0', networkId: 'syscoin-nevm' } }),
    subscribe: () => () => undefined, selectNetwork: async () => { throw Error('Unexpected selection'); },
    cancelAccountOperation() {}, manageNetwork: async (request: unknown) => { saved.push(request); },
  };
  for (const missing of [undefined, null, false]) {
    assert.throws(() => createNativeNetworkView(authority, { utxoSendAvailable: false, fetch: missing as never }), /HTTP transport is required/);
  }
  const original = globalThis.fetch;
  let ambient = 0;
  globalThis.fetch = async () => { ambient++; throw Error('Ambient HTTP is forbidden'); };
  try {
    for (const mode of ['reject', 'cancel'] as const) {
      const entered = Promise.withResolvers<AbortSignal>(), held = Promise.withResolvers<void>();
      let calls = 0;
      const options = { utxoSendAvailable: false, fetch: async (url: string, init: RequestInit) => {
        calls++;
        assert.equal(url, registration.rpcUrl);
        entered.resolve(init.signal as AbortSignal);
        if (mode === 'reject') throw Error('Configured transport rejected');
        await held.promise;
        const request = JSON.parse(String(init.body));
        return Response.json({ jsonrpc: '2.0', id: request.id, result: '0x1' });
      } };
      const view = createNativeNetworkView(authority, options);
      // The admitted port is retained even if its caller later mutates options.
      options.fetch = globalThis.fetch;
      const pending = view.save!(registration, 1, 1);
      const rejected = assert.rejects(pending);
      const signal = await entered.promise;
      if (mode === 'cancel') { view.cancel(); assert.equal(signal.aborted, true); }
      try { await rejected; }
      finally { held.resolve(); }
      assert.equal(calls, 1);
      assert.equal(ambient, 0);
      assert.deepEqual(saved, []);
    }
  } finally { globalThis.fetch = original; }
});
