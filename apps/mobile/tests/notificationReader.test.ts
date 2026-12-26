import assert from 'node:assert/strict';
import { Transaction } from 'bitcoinjs-lib';
import { paymentSuccessorScript } from '@sidhujag/sysweb3-keyring/cjs/payment-successor.js';
import { paymentSuccessorWatch } from '../src/custody/paymentSuccessorWatch.ts';
import type { UtxoCompactStore } from '../../../source/wallet/utxoCompactSuccessor.ts';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { notificationCapabilities } from '../src/notifications/capabilities.ts';
import { nativeNotificationChoices } from '../src/notifications/choices.ts';
import type { NativeNotificationScope } from '../src/notifications/types.ts';
import { createNativeNetwork, getNativeNetwork } from '../src/custody/networkContext.ts';
import { getUtxoNetwork, utxoRegistrationData } from '../src/core/utxoNetworks.ts';
import { parseUtxoPublicIdentifier } from '../src/core/utxoIdentifier.ts';
import { createGuardianRecoveryFixture, GUARDIAN_FIXTURE_ACCOUNT } from './native-watch-ui/guardianRecoveryFixture.ts';
import { GUARDIAN_FIXTURE_RUNTIME } from './guardianRecoveryRuntime.ts';
import { NativeNotificationCoordinator, NOTIFICATION_LIMITS, emptyNotificationDocument } from '../src/notifications/coordinator.ts';

// Node selects the web test adapter; Metro retains its native platform resolution.
const readerUrl = new URL('../src/notifications/reader.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, next) {
  return next(context.parentURL === readerUrl && specifier === '../platform/http' ? '../platform/http.ts' : specifier, context);
} });
const { createNotificationReader, normalizeNotificationScope, notificationFactScope } = await import(readerUrl) as typeof import('../src/notifications/reader.ts');
hook.deregister();

const scope = (network = getNativeNetwork('ethereum'), guardian = false): NativeNotificationScope => ({
  id: 'watch:one', accountId: 'watch:one', accountType: 'watch', accountAddress: GUARDIAN_FIXTURE_ACCOUNT, network, guardian,
});
const custom = createNativeNetwork({ ...getNativeNetwork('ethereum'), id: 'custom:ethereum', name: 'Custom Ethereum' });

test('notification coverage matches the exact registered explorer and explicitly selected guardian reader', () => {
  assert.deepEqual(notificationCapabilities(scope()), { transactions: true, guardian: false });
  assert.deepEqual(notificationCapabilities(scope(getNativeNetwork('base'))), { transactions: false, guardian: false });
  assert.deepEqual(notificationCapabilities(scope(custom, true)), { transactions: false, guardian: true });
  const changed = createNativeNetwork({ ...getNativeNetwork('ethereum'), rpcUrl: 'https://different.example/rpc' });
  assert.deepEqual(notificationCapabilities(scope(changed)), { transactions: false, guardian: false });
  assert.deepEqual(notificationCapabilities({ ...scope(), network: getUtxoNetwork('bitcoin') }), { transactions: true, guardian: false });
});

function paymentEnrollment() {
  const network = getUtxoNetwork('syscoin');
  const window = (index: number, receive: string, change: string) =>
    `p2mrw1:${network.genesisHash}:${index}:${index}:${receive.repeat(32)}:${change.repeat(32)}`;
  const identifier = window(0, '11', '22');
  const page = window(1, '33', '44'), next = window(2, '55', '66');
  const initial = { id: 'native:hd:57:0:syscoin', accountId: 'hd:57:0', accountType: 'HDAccount',
    accountAddress: parseUtxoPublicIdentifier(identifier, network).address,
    network: utxoRegistrationData(network), identifier, isAccount: true };
  // Reconcile an existing enrollment against the same public projection as NativeWallet.
  const expanded = nativeNotificationChoices({ revision: 2, networks: [], utxoNetworks: [network],
    accounts: [{ kind: 'utxo', chainId: network.chainId, identifier, isAccount: true, paymentWatchPages: [page],
      account: { id: initial.accountId, type: 'HDAccount', index: 0, slip44: network.slip44,
        label: 'Payments', address: initial.accountAddress, paymentProfile: 'p2mr-hd-v1' } }],
  })[0]!.scope;
  let document = emptyNotificationDocument(), sequence = 0;
  const calls = { transactions: 0, registrations: 0, prunes: 0 };
  const posted: string[] = [], removed: string[] = [];
  let read = async (_scope: NativeNotificationScope) => [] as unknown[];
  const ports: ConstructorParameters<typeof NativeNotificationCoordinator>[0] = {
    store: { initialize: async () => {}, transact: async (action, guard) => {
      calls.transactions++;
      guard(); const copy = structuredClone(document); const output = await action(copy); guard(); document = copy; return output;
    } },
    delivery: { permission: async () => 'granted', backgroundStatus: async () => 'available',
      register: async () => { calls.registrations++; }, unregister: async () => {}, post: async id => { posted.push(id); },
      remove: async id => { removed.push(id); }, prune: async () => { calls.prunes++; } },
    normalize: normalizeNotificationScope, factScope: notificationFactScope,
    read: async value => ({ transactions: await read(value), historyReadSucceeded: true }),
    randomId: () => `pali-alert-${(++sequence).toString(16).padStart(32, '0')}`,
  };
  const coordinator = new NativeNotificationCoordinator(ports);
  return { initial, expanded, page, next, coordinator, posted, removed, calls, get document() { return document; },
    background: new NativeNotificationCoordinator(ports),
    wake: (read: typeof ports.read) => new NativeNotificationCoordinator({ ...ports, read }),
    rows: (fn: typeof read) => { read = fn; },
    reconcile: (...inputs: NativeNotificationScope[]) => coordinator.replaceAccountTypes(['HDAccount'], inputs, () => {}),
  };
}

test('native P2MR alerts follow appended catalogue pages without losing delivery history or enrolling other accounts', async () => {
  const h = paymentEnrollment();
  await h.coordinator.enable([h.initial], () => {}, { requestPermission: false });
  const tx = (byte: string) => ({ txid: byte.repeat(32), netUnits: '10' });
  h.rows(async () => [tx('aa')]);
  await h.coordinator.runForeground();
  const prior = structuredClone(h.document);
  assert.equal(h.posted.length, 1);
  await h.reconcile(h.expanded, { ...h.initial, accountId: 'hd:57:1', id: 'native:hd:57:1:syscoin' });
  assert.deepEqual(h.document.scopes, [{ ...prior.scopes[0], scope: normalizeNotificationScope(h.expanded) }]);
  assert.deepEqual(h.document.events, prior.events);
  assert.equal(await h.coordinator.shouldPresent(h.posted[0]!), true);
  const updated = { ...h.initial, paymentWatchPages: [h.page, h.next] };
  await h.reconcile(updated);
  await h.reconcile(updated);
  h.rows(async value => [tx('aa'), tx('bb'), ...(value.paymentWatchPages?.includes(h.next) ? [tx('cc')] : [])]);
  await h.coordinator.runForeground();
  await h.coordinator.runForeground();
  assert.deepEqual(h.document.events.map(event => event.fact.transactionHash), ['aa', 'bb', 'cc'].map(byte => byte.repeat(32)));
  assert.equal(h.posted.length, 3);
  assert.deepEqual(h.removed, []);
});

test('a page append updates settings in one transaction and only revocation prunes notices', async () => {
  const h = paymentEnrollment();
  await h.coordinator.enable([h.initial], () => {}, { requestPermission: false });
  const snapshot = h.coordinator.getSnapshot(), before = { ...h.calls };
  const update = (scope: NativeNotificationScope) =>
    h.coordinator.replaceAccountTypes(['HDAccount'], [scope], () => {}, 'payment-page');
  await update(h.expanded);
  assert.deepEqual(h.calls, { ...before, transactions: before.transactions + 1 });
  assert.notEqual(h.coordinator.getSnapshot(), snapshot);
  assert.deepEqual(h.document.scopes[0]?.scope.paymentWatchPages, [h.page]);
  await update(h.initial);
  assert.deepEqual(h.coordinator.getSnapshot().enabledScopeIds, []);
  assert.equal(h.calls.prunes, before.prunes + 1);
});

test('appending payment windows never opts a disabled account back in', async () => {
  const h = paymentEnrollment();
  await h.coordinator.enable([h.initial], () => {}, { requestPermission: false });
  await h.coordinator.disableScope(h.initial.id);
  await h.coordinator.replaceAccountTypes(['HDAccount'], [h.expanded], () => {}, 'payment-page');
  assert.deepEqual(h.document.scopes, []);
  assert.deepEqual(h.coordinator.getSnapshot().enabledScopeIds, []);
});

test('catalogue replacement never extends a changed P2MR identity or modified page history', async () => {
  for (const mutation of ['owner', 'endpoint', 'identifier', 'address', 'shrink', 'replace', 'duplicate'] as const) {
    const h = paymentEnrollment();
    await h.coordinator.enable([h.expanded], () => {}, { requestPermission: false });
    const changed = { ...h.initial, paymentWatchPages: [h.page, h.next] };
    if (mutation === 'owner') changed.accountId = 'hd:57:1';
    if (mutation === 'endpoint') changed.network = { ...changed.network, endpoint: 'https://other.example' };
    if (mutation === 'identifier') changed.identifier = changed.identifier.replace('22'.repeat(32), '77'.repeat(32));
    if (mutation === 'address') {
      changed.identifier = changed.identifier.replace('11'.repeat(32), '88'.repeat(32));
      changed.accountAddress = parseUtxoPublicIdentifier(changed.identifier, getUtxoNetwork('syscoin')).address;
      assert.notEqual(changed.accountAddress, h.initial.accountAddress);
    }
    if (mutation === 'shrink') changed.paymentWatchPages = [];
    if (mutation === 'replace') changed.paymentWatchPages = [h.next];
    if (mutation === 'duplicate') changed.paymentWatchPages = [h.page, h.page];
    await h.reconcile(changed);
    assert.deepEqual(h.coordinator.getSnapshot().enabledScopeIds, [], mutation);
  }
});

test('a background read of the previous P2MR windows cannot update an expanded enrollment', async () => {
  const h = paymentEnrollment();
  await h.coordinator.enable([h.initial], () => {}, { requestPermission: false });
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  h.rows(async () => { started.resolve(); await release.promise; return [{ txid: 'ab'.repeat(32), netUnits: '10' }]; });
  const poll = h.background.runForeground();
  await started.promise;
  await h.reconcile(h.expanded);
  release.resolve();
  await poll;
  assert.deepEqual(h.posted, []);
  assert.deepEqual(h.document.scopes[0]?.baseline?.transactions, []);
  await h.coordinator.runForeground();
  assert.equal(h.posted.length, 1);
});

test('P2MR alerts keep direct payments before change discovery and include verified successors after refresh', async t => {
  const network = getUtxoNetwork('syscoin');
  const identifier = `p2mrw1:${network.genesisHash}:0:0:${'11'.repeat(32)}:${'22'.repeat(32)}`;
  const { address } = parseUtxoPublicIdentifier(identifier, network);
  const enrollment = { id: 'public-window', accountId: 'hd:57:0', accountType: 'HDAccount', accountAddress: address,
    network: utxoRegistrationData(network), identifier, isAccount: true };
  assert.equal(normalizeNotificationScope(enrollment).identifier, identifier);
  assert.throws(() => normalizeNotificationScope({ ...enrollment, identifier: identifier.replace('11'.repeat(32), '33'.repeat(32)) }));
  const page = `p2mrw1:${network.genesisHash}:1:1:${'33'.repeat(32)}:${'44'.repeat(32)}`;
  const pages = [page];
  const enrolled = normalizeNotificationScope({ ...enrollment, paymentWatchPages: pages });
  pages.length = 0;
  const saved = normalizeNotificationScope(JSON.parse(JSON.stringify(enrolled)));
  assert.deepEqual(saved.paymentWatchPages, [page]);
  assert(Object.isFrozen(saved.paymentWatchPages));
  assert.throws(() => normalizeNotificationScope({ ...saved, paymentWatchPages: [page.replace(network.genesisHash, '00'.repeat(32))] }));
  assert.throws(() => normalizeNotificationScope({ ...saved, paymentWatchPages: ['not a public window'] }));
  assert.throws(() => normalizeNotificationScope({ ...saved, isAccount: false, identifier: address }));
  assert.throws(() => normalizeNotificationScope({ ...scope(), paymentWatchPages: [page] }));

  const script = '5220' + '55'.repeat(32);
  const change = parseUtxoPublicIdentifier(identifier.replace('11'.repeat(32), script.slice(4)), network).address;
  const parent = new Transaction();
  parent.version = 2;
  parent.addInput(Buffer.alloc(32, 1), 0);
  parent.addOutput(Buffer.from('5220' + '33'.repeat(32), 'hex'), 50n);
  parent.addOutput(Buffer.from(script, 'hex'), 50n);
  parent.addOutput(paymentSuccessorScript(1, '77'.repeat(16)), 0n);
  const parents = new Map([[parent.getId(), parent.toHex()]]);
  const records = new Map<string, string>();
  const store: UtxoCompactStore = { async update(key, decide) {
    const next = decide(records.get(key));
    if (next === undefined) return false;
    assert.equal(records.size, 0);
    records.set(key, next);
    return true;
  } };
  const watch = paymentSuccessorWatch(store, network.genesisHash, identifier, network.addressNetwork.bech32);
  const calls: string[] = [], txid = parent.getId(), refund = 'ba'.repeat(32), tip = 'cd'.repeat(32);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const { pathname: path, searchParams } = new URL(url);
    const reply = (body: unknown) => Object.defineProperty(Response.json(body), 'url', { value: url });
    if (path === '/api/v2/') return reply({ blockbook: { coin: network.blockbookCoin, network: network.symbol,
      decimals: 8, initialSync: false, inSync: true, inSyncMempool: true, bestHeight: 200 },
      backend: { chain: 'main', blocks: 200, bestBlockHash: tip, p2mr: { genesisHash: network.genesisHash, nextBlockHeight: 201,
        preparationActive: true, shrincsPaymentActive: true, paymentSignatureSuite: 'shrincs-sha256-v1' } } });
    if (path === '/api/v2/block-index/0') return reply({ blockHash: network.genesisHash });
    if (path === '/api/v2/block-index/200') return reply({ blockHash: tip });
    if (path.startsWith('/api/v2/tx/')) {
      const id = path.split('/').at(-1)!;
      return reply({ txid: id, hex: parents.get(id) });
    }
    if (path === '/api/v2/utxo/' + change) return reply([]);
    assert(path.startsWith('/api/v2/xpub/') || path === '/api/v2/address/' + change);
    const descriptor = decodeURIComponent(path.split('/').at(-1)!);
    if (searchParams.get('details') === 'txids') {
      const txids = descriptor === page ? [...parents.keys()].reverse() : [];
      return reply({ address: descriptor, txs: txids.length, unconfirmedTxs: 0, page: 1, totalPages: 1, txids });
    }
    calls.push(descriptor);
    const transactions = descriptor !== page && descriptor !== change ? [] : [{ txid: descriptor === change ? refund : txid,
      blockHeight: 200, blockHash: tip, confirmations: 1, blockTime: 1700000000,
      addressValueIn: '0', addressValueOut: '50', valueIn: '101', value: '100', fees: '1' }];
    return reply({ address: descriptor, txs: transactions.length, unconfirmedTxs: 0, page: 1,
      totalPages: 1, itemsOnPage: 20, transactions });
  });
  const reader = createNotificationReader(store);
  const read = (current = saved) => reader(current, null, new AbortController().signal, () => {});
  const locked: UtxoCompactStore = { async update() { throw Error('Watch store unavailable'); } };
  const cold = await createNotificationReader(locked)(saved, null, new AbortController().signal, () => {});
  assert.deepEqual(calls, [identifier, page]);
  assert.deepEqual(cold.transactions.map(row => 'txid' in row && row.txid), [txid]);
  const strict = paymentSuccessorWatch(locked, network.genesisHash, identifier, network.addressNetwork.bech32);
  await assert.rejects(strict.lookup(parent.toHex(), 1, () => {}), /Watch store unavailable/);
  calls.length = 0;
  const direct = await read();
  assert.deepEqual(calls, [identifier, page]);
  assert.deepEqual(direct.transactions.map(row => 'txid' in row && row.txid), [txid]);
  assert.equal(records.size, 0);
  await assert.rejects(watch.lookup(parent.toHex(), 1, () => {}), /Refresh SYS change history/);
  calls.length = 0;
  await watch.remember({ genesisHash: network.genesisHash, txid: parent.getId(), vout: 1, publicKey: '66'.repeat(48), script }, () => {});
  // A full slice of newer uncached markers must not hide the verified refund.
  for (let i = 1; i <= 32; ++i) {
    const newer = parent.clone();
    newer.locktime = i;
    parents.set(newer.getId(), newer.toHex());
  }
  assert.deepEqual((await read()).transactions.map(row => 'txid' in row && row.txid), [txid]);
  assert.deepEqual(calls, [identifier, page]);
  // A full polling rotation visits every other enrollment before this one resumes.
  for (let i = 1; i < NOTIFICATION_LIMITS.scopes; i++) {
    const other = identifier.replace('11'.repeat(32), i.toString(16).padStart(64, '0'));
    const accountAddress = parseUtxoPublicIdentifier(other, network).address;
    const otherScope = normalizeNotificationScope({ ...enrollment, id: 'scope:' + i, accountId: 'hd:57:' + i, identifier: other, accountAddress });
    assert.deepEqual((await read(otherScope)).transactions, []);
  }
  calls.length = 0;
  const result = await read();
  assert.deepEqual(calls, [identifier, page, change]);
  assert.deepEqual(result.transactions.map(row => 'txid' in row && row.txid).sort(), [txid, refund].sort());
  calls.length = 0;
  const independent = await createNotificationReader(locked)(saved, null, new AbortController().signal, () => {});
  assert.deepEqual(calls, [identifier, page]);
  assert.deepEqual(independent.transactions.map(row => 'txid' in row && row.txid), [txid]);

  // A headless task can start in a new JS runtime on every poll.
  const h = paymentEnrollment();
  const wake = (watchStore = store) => h.wake(createNotificationReader(watchStore));
  calls.length = 0;
  await h.coordinator.enable([saved], () => {}, { requestPermission: false });
  await wake().runForeground();
  assert.deepEqual(calls, [identifier, page]);
  assert.deepEqual(h.document.events.map(event => event.fact.transactionHash), [txid]);
  const progress = h.document.scopes[0]!.changeScan!;
  for (const value of [identifier, page, change, script]) assert(!progress.includes(value));
  calls.length = 0;
  await wake().runForeground();
  assert.deepEqual(calls, [identifier, page, change]);
  assert.deepEqual(h.document.events.map(event => event.fact.transactionHash), [txid, refund]);
  assert.equal(h.posted.length, 2);
  calls.length = 0;
  await wake(locked).runForeground();
  assert.deepEqual(calls, [identifier, page]);
  assert.equal(h.posted.length, 2);

  // Re-enrollment cannot resume a stale or damaged scan.
  await h.coordinator.disableScope(saved.id);
  await h.coordinator.enable([saved], () => {}, { requestPermission: false });
  for (const stale of [progress, 'corrupt']) {
    h.document.scopes[0]!.changeScan = stale;
    calls.length = 0;
    await wake().runForeground();
    assert.deepEqual(calls, [identifier, page]);
    assert.notEqual(h.document.scopes[0]!.changeScan, stale);
  }
  calls.length = 0;
  await wake().runForeground();
  assert.deepEqual(calls, [identifier, page, change]);
});

test('a network without transaction coverage cannot turn a resolved absent guardian read into success', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw Error('Unexpected HTTP'); });
  await assert.rejects(createNotificationReader()(scope(getNativeNetwork('base')), null, new AbortController().signal, () => {}), /observations unavailable/);
  assert.equal(requests, 0);
});

test('failed transaction history without a requested guardian observation rejects', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(createNotificationReader()(scope(), null, new AbortController().signal, () => {}), /observations unavailable/);
});

test('guardian-only coverage returns an actual anchored observation with transaction history disabled', async t => {
  const rpc = createGuardianRecoveryFixture(); rpc.select('healthy', GUARDIAN_FIXTURE_RUNTIME);
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const result = await rpc.fetch(input, init); assert(result, 'Only the existing guardian RPC is expected'); return result;
  });
  const result = await createNotificationReader()(scope(custom, true), null, new AbortController().signal, () => {});
  assert.equal(result.historyReadSucceeded, false); assert.deepEqual(result.transactions, []);
  assert('guardianObservation' in result);
  assert.equal(result.guardianObservation?.account, GUARDIAN_FIXTURE_ACCOUNT);
  assert.equal(result.guardianObservation?.observedBlock.number, 32);
  assert.equal(rpc.methods().length, 11);
});

for (const mode of ['unsupported', 'eoa'] as const) test(`guardian-only ${mode} is unavailable without an actual observation`, async t => {
  const rpc = createGuardianRecoveryFixture(); rpc.select(mode, GUARDIAN_FIXTURE_RUNTIME);
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const result = await rpc.fetch(input, init); assert(result); return result;
  });
  await assert.rejects(createNotificationReader()(scope(custom, true), null, new AbortController().signal, () => {}), /observations unavailable/);
});

test('successful transaction history remains usable when guardian coverage is unavailable', async t => {
  t.mock.method(globalThis, 'fetch', async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === 'POST'
    ? new Response(null, { status: 503 }) : Response.json({ status: '1', result: [] }));
  const result = await createNotificationReader()(scope(getNativeNetwork('ethereum'), true), null, new AbortController().signal, () => {});
  assert.equal(result.historyReadSucceeded, true); assert.deepEqual(result.transactions, []);
  assert.equal('guardianObservation' in result ? result.guardianObservation : undefined, undefined);
});

for (const healthy of ['txlist', 'tokentx']) for (const failedBody of ['status', 'invalid-json']) {
  test(`initialized notifications retain ${healthy} while the other feed has ${failedBody}`, async t => {
    let document = emptyNotificationDocument(), sequence = 0, hasEvent = false, failing = false;
    const posted: string[] = [];
    const selected = scope();
    const event = { hash: `0x${'ab'.repeat(32)}`, from: `0x${'22'.repeat(20)}`, to: selected.accountAddress,
      blockNumber: '123', timeStamp: '1700000000', txreceipt_status: '1', value: '7',
      contractAddress: `0x${'33'.repeat(20)}`, tokenSymbol: 'TEST', tokenDecimal: '18' };
    t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
      const feed = new URL(String(url)).searchParams.get('action');
      if (failing && feed !== healthy) return failedBody === 'status' ? new Response(null, { status: 503 }) : new Response('{');
      return Response.json({ status: '1', message: 'OK', result: hasEvent && feed === healthy ? [event] : [] });
    });
    const coordinator = new NativeNotificationCoordinator({
      store: { initialize: async () => {}, transact: async (action, guard) => {
        guard(); const next = structuredClone(document); const output = await action(next); guard(); document = next; return output;
      } },
      delivery: { permission: async () => 'granted', backgroundStatus: async () => 'available',
        register: async () => {}, unregister: async () => {}, post: async id => { posted.push(id); },
        remove: async () => {}, prune: async () => {} },
      normalize: normalizeNotificationScope, factScope: notificationFactScope, read: createNotificationReader(),
      randomId: () => `pali-alert-${(++sequence).toString(16).padStart(32, '0')}`, now: () => 1700000010000,
    });
    await coordinator.load();
    await coordinator.enable([selected], () => {}, { requestPermission: true });
    assert.equal(document.scopes[0]?.baseline?.historyInitialized, true);
    hasEvent = true; failing = true;
    await coordinator.runForeground();
    assert.equal(posted.length, 1);
    assert.equal(document.events[0]?.fact.kind, 'transaction-confirmed');
    failing = false;
    await coordinator.runForeground();
    assert.equal(posted.length, 1);
  });
}

test('first partial history cannot initialize a notification baseline', async t => {
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => new URL(String(url)).searchParams.get('action') === 'tokentx'
    ? new Response(null, { status: 503 }) : Response.json({ status: '1', result: [] }));
  await assert.rejects(createNotificationReader()(scope(), null, new AbortController().signal, () => {}), /observations unavailable/);
});

test('losing the receipt feed for an unchanged mined token transfer does not post new activity', async t => {
  let document = emptyNotificationDocument(), sequence = 0, failing = false, reads = 0;
  const posted: string[] = [], selected = scope();
  const event = { hash: `0x${'ab'.repeat(32)}`, from: `0x${'22'.repeat(20)}`, to: selected.accountAddress,
    blockNumber: '123', blockHash: `0x${'44'.repeat(32)}`, timeStamp: '1700000000', value: '7',
    contractAddress: `0x${'33'.repeat(20)}`, tokenSymbol: 'TEST', tokenDecimal: '18' };
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
    reads++; const feed = new URL(String(url)).searchParams.get('action');
    if (failing && feed === 'txlist') return new Response(null, { status: 503 });
    return Response.json({ status: '1', message: 'OK', result: [{ ...event, ...(feed === 'txlist' ? { txreceipt_status: '1' } : {}) }] });
  });
  const coordinator = new NativeNotificationCoordinator({
    store: { initialize: async () => {}, transact: async (action, guard) => {
      guard(); const next = structuredClone(document); const output = await action(next); guard(); document = next; return output;
    } },
    delivery: { permission: async () => 'granted', backgroundStatus: async () => 'available',
      register: async () => {}, unregister: async () => {}, post: async id => { posted.push(id); },
      remove: async () => {}, prune: async () => {} },
    normalize: normalizeNotificationScope, factScope: notificationFactScope, read: createNotificationReader(),
    randomId: () => `pali-alert-${(++sequence).toString(16).padStart(32, '0')}`, now: () => 1700000010000,
  });
  await coordinator.load(); await coordinator.enable([selected], () => {}, { requestPermission: true });
  assert.equal(reads, 2); assert.equal(posted.length, 0);
  assert.equal(document.scopes[0]?.baseline?.transactions[0]?.status, 'confirmed');
  failing = true; await coordinator.runForeground();
  assert.equal(reads, 4); assert.equal(posted.length, 0); assert.equal(document.events.length, 0);
  assert.equal(document.scopes[0]?.baseline?.transactions[0]?.status, 'confirmed');
  failing = false; await coordinator.runForeground();
  assert.equal(reads, 6); assert.equal(posted.length, 0);
});
