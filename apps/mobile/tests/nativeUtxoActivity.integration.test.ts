import { createTestCredentialPort } from './fixtures/credential.ts';
import { createTestPrivateAuthentication } from './fixtures/privateAuthentication.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { convertExtendedKeyVersion } from '@sidhujag/sysweb3-keyring/cjs/utils/derivation-paths.js';
import { utils } from 'syscoinjs-lib';
import { createUtxoActivityReader, UtxoActivity } from '../src/core/utxoActivity.ts';
import { exactUtxoResponseFetch } from '../src/core/utxoReadSession.ts';
import { getUtxoNetwork } from '../src/core/utxoNetworks.ts';
import { NativeCustodyAuthority } from '../src/custody/authority.ts';
import { createKeyringRuntimeFactory, type KeyringRuntime } from '../src/custody/keyringRuntime.ts';
import { loadNativeKeyringSdk } from '../src/custody/keyringSdk.ts';
import { utxoInputOutpoints } from '../../../source/utils/utxoAcknowledgedInputs.ts';
import { UtxoSignedRecords } from '../../../source/wallet/utxoSignedRecords.ts';
import { createNativeUtxoActivity } from '../src/custody/utxoActivity.ts';
import { SqliteWalletStorage } from '../src/storage/sqlite.ts';
import { deferred, metadata } from './publicWatchFixtures.ts';
import { digest, INSTALLATION, nodeConnection } from './storageHelpers.ts';

const credentialPort = createTestCredentialPort();

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const TXID = 'a'.repeat(64), BLOCK = 'b'.repeat(64);
const statusPath = '/api/v2/', genesisPath = '/api/v2/block-index/0';

test('seeded UTXO Activity reuses bounded Blockbook history and retires old rows and details', { timeout: 30_000 }, async (t) => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('Ambient network forbidden'); });
  const directory = await mkdtemp(join(tmpdir(), 'pali-native-utxo-activity-'));
  const connection = nodeConnection(join(directory, 'wallet.sqlite')).connection;
  const { bitcoinjs: bitcoin } = utils;
  const network = getUtxoNetwork('bitcoin');
  const sdk = await loadNativeKeyringSdk();
  let rejectRootAccess = false, allowBalance = false;
  const reconciled: Parameters<UtxoSignedRecords['reconcile']>[1][] = [];
  const cleared: Parameters<UtxoSignedRecords['clearScope']>[1][] = [];
  const reconciliationSessions: Parameters<UtxoSignedRecords['reconcile']>[0][] = [];
  let heldReconciliation: ReturnType<typeof deferred<void>> | undefined, completedReconciliations = 0;
  const waitForReconciliation = async (check: () => boolean) => {
    for (let index = 0; index < 100; index++) {
      if (check()) return;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.fail('Reconciliation did not reach the expected boundary');
  };
  let records!: UtxoSignedRecords;
  const originalReconcile = UtxoSignedRecords.prototype.reconcile;
  const originalClearScope = UtxoSignedRecords.prototype.clearScope;
  t.mock.method(UtxoSignedRecords.prototype, 'clearScope', async function (this: UtxoSignedRecords, ...args: Parameters<UtxoSignedRecords['clearScope']>) {
    cleared.push(args[1]);
    const result = await originalClearScope.apply(this, args);
    assert.deepEqual((await this.fundingExclusions(...args)).outpoints, []);
    return result;
  });
  t.mock.method(UtxoSignedRecords.prototype, 'reconcile', async function (this: UtxoSignedRecords, ...args: Parameters<UtxoSignedRecords['reconcile']>) {
    records = this;
    reconciled.push(args[1]);
    reconciliationSessions.push(args[0]);
    try { await heldReconciliation?.promise; return await originalReconcile.apply(this, args); }
    finally { completedReconciliations++; }
  });
  const calls: string[] = [];
  let held: { detail: ReturnType<typeof deferred<AbortSignal>>; release: ReturnType<typeof deferred<void>> } | undefined;
  const holdNextDetail = () => held = { detail: deferred<AbortSignal>(), release: deferred<void>() };
  let badGenesis = false, disclose = false, historyEmpty = false, historyTxid = TXID;
  const fetch = exactUtxoResponseFetch(async (url, init) => {
    assert.ok(url.startsWith(network.endpoint + '/'));
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    const path = url.slice(network.endpoint.length);
    calls.push(path);
    let body: unknown;
    const tx = { txid: historyTxid, blockHash: BLOCK, blockHeight: 119, confirmations: 5, blockTime: 1700000000,
      value: '2000', fees: '10', addressValueIn: '0', addressValueOut: '2000',
      vin: [{ value: '2010' }], vout: [{ value: '2000', isOwn: true }] };
    if (path === statusPath) body = metadata(network);
    else if (path === genesisPath) body = { blockHash: badGenesis ? 'f'.repeat(64) : network.genesisHash };
    else if (path === `/api/v2/tx/${TXID}`) {
      if (held) {
        const request = held;
        request.detail.resolve(init.signal!);
        await request.release.promise;
      }
      body = tx;
    } else {
      assert.ok(disclose, 'network pin must be verified before identifier lookup');
      const match = /^\/api\/v2\/(?:xpub|address)\/([^?]+)\?details=txsummary&page=1&pageSize=20$/.exec(path);
      assert.ok(match);
      body = { address: match[1], txs: historyEmpty ? 0 : 1, unconfirmedTxs: 0, page: 1, totalPages: 1, itemsOnPage: 20, transactions: historyEmpty ? [] : [tx] };
    }
    const response = Response.json(body);
    Object.defineProperty(response, 'url', { value: url });
    return response;
  });
  const factory = createKeyringRuntimeFactory({ isAuthenticationActive: () => false, credentialPort, privacyServiceSettings: null, passkeys: null, slhExecution: null, readEvmRetirement: null, ensureCryptoReady: async () => undefined,
    loadSdk: async () => ({ ...sdk, HostKeyring: class extends sdk.HostKeyring {
      constructor(...args: ConstructorParameters<typeof sdk.HostKeyring>) {
        super(...args);
        for (const name of ['withSecretOperation', 'getPrivateRecordProfileId', 'encryptPrivateRecord', 'decryptPrivateRecord'] as const) {
          const method = Reflect.get(this, name);
          Object.defineProperty(this, name, { value: (...input: unknown[]) => {
            assert.equal(rejectRootAccess, false, `Public refresh invoked ${name}`);
            return Reflect.apply(method, this, input);
          } });
        }
      }
    } }),
    openStorage: () => SqliteWalletStorage.open(connection, digest, INSTALLATION, true),
    async utxoFetch() { throw Error('Activity does not use signing transport'); },
    async readUtxoBalance() {
      assert(allowBalance, 'Activity does not fetch balances');
      return { kind: 'utxo', networkId: network.id, chainId: network.chainId, genesisHash: network.genesisHash,
        confirmedUnits: '2000', pendingDeltaUnits: '0', unconfirmedTransactions: 0, observedHeight: 120 };
    },
    async readUtxoAccount(...args) { return this.readUtxoBalance!(...args); },
  });
  let runtime: KeyringRuntime | undefined;
  const authority = new NativeCustodyAuthority({ async open() {
    runtime = await factory.open() as KeyringRuntime;
    return runtime;
  } });
  const activity = createNativeUtxoActivity(authority, () => runtime, createUtxoActivityReader({ fetch }));
  const model = new UtxoActivity(activity, () => true);
  const select = (id: string) => authority.manageAccounts({ kind: 'select', id }, authority.getSnapshot().revision, authority.getCatalogue()!.revision);
  const submit = async (privateKey: string, utxoAddressType?: 'p2wpkh') => {
    const input = { privateKey, ...(utxoAddressType && { utxoAddressType }) };
    const expectedAddress = await authority.previewUtxoImport(input, authority.getSnapshot().revision, authority.getCatalogue()!.revision, new AbortController().signal, createTestPrivateAuthentication(() => undefined), () => undefined);
    await authority.importAccount({ ...input, expectedAddress, label: 'Public fixture' },
      authority.getSnapshot().revision, authority.getCatalogue()!.revision, new AbortController().signal, createTestPrivateAuthentication(() => undefined));
    return expectedAddress;
  };
  const settle = async () => {
    for (let i = 0; i < 100 && model.getSnapshot().status === 'loading'; i++)
      await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const readPage = () => activity.readUtxoActivityPage({ page: 1 }, new AbortController().signal);
  try {
    await authority.initialize();
    await authority.importPhrase(PHRASE);
    await runtime!.backup.confirm(await runtime!.backup.fingerprint());
    await authority.refreshAuthenticatedMetadata();
    assert.equal(activity.getUtxoActivityContext(), null);
    await authority.selectNetwork(network.id, authority.getSnapshot().revision, authority.getCatalogue()!.revision, () => {});

    badGenesis = true;
    await assert.rejects(readPage(), { code: 'UNAVAILABLE' });
    assert.deepEqual(calls, [statusPath, genesisPath]);
    badGenesis = false;
    disclose = true;
    const hd = await readPage();
    assert.deepEqual(calls.slice(2, 4), [statusPath, genesisPath]);
    assert.match(calls[4]!, /^\/api\/v2\/xpub\/zpub/);
    assert.equal(hd.context.accountId, 'hd:0:0');
    assert.equal(hd.rows[0]?.netUnits, '2000');
    assert.equal(JSON.stringify(hd).includes('zpub'), false);
    await waitForReconciliation(() => reconciled.length === 1 && completedReconciliations === 1);
    const beforeRefresh = reconciled.length;
    rejectRootAccess = true;
    try {
      const pageGate = heldReconciliation = deferred<void>();
      const refreshed = await readPage();
      assert.equal(refreshed.rows[0]?.txid, TXID, 'A held status pass cannot delay valid history');
      await waitForReconciliation(() => reconciled.length === beforeRefresh + 1);
      assert.equal(reconciled.length, beforeRefresh + 1);
      assert.equal(completedReconciliations, beforeRefresh);
      assert.equal(reconciled.at(-1)?.account.type, 'HDAccount');
      assert.equal(reconciled.at(-1)?.chainId, network.chainId);
      assert.match(reconciled.at(-1)!.account.xpub, /^zpub/);
      heldReconciliation = undefined; pageGate.resolve();
      await waitForReconciliation(() => completedReconciliations === beforeRefresh + 1);
      allowBalance = true;
      const selected = authority.getSnapshot().account!;
      const balanceGate = heldReconciliation = deferred<void>();
      const balance = await runtime!.readUtxoBalance!(network.id, selected.address, new AbortController().signal);
      assert.equal(balance.confirmedUnits, '2000', 'A held status pass cannot delay valid balance');
      await waitForReconciliation(() => reconciled.length === beforeRefresh + 2);
      assert.equal(reconciled.length, beforeRefresh + 2);
      assert.equal(completedReconciliations, beforeRefresh + 1);
      heldReconciliation = undefined; balanceGate.resolve();
      await waitForReconciliation(() => completedReconciliations === beforeRefresh + 2);
      const cancelled = new AbortController(); cancelled.abort();
      await assert.rejects(runtime!.readUtxoBalance!(network.id, selected.address, cancelled.signal));
      assert.equal(reconciled.length, beforeRefresh + 2);
    } finally { rejectRootAccess = false; allowBalance = false; }
    const retiredGate = heldReconciliation = deferred<void>();
    await readPage();
    await waitForReconciliation(() => reconciled.length === beforeRefresh + 3);
    const retiredSession = reconciliationSessions.at(-1)!;
    await authority.selectNetwork('ethereum', authority.getSnapshot().revision, authority.getCatalogue()!.revision, () => {});
    assert.throws(retiredSession.assertCurrent, { name: 'AbortError' });
    heldReconciliation = undefined; retiredGate.resolve();
    await waitForReconciliation(() => completedReconciliations === beforeRefresh + 3);
    await authority.selectNetwork(network.id, authority.getSnapshot().revision, authority.getCatalogue()!.revision, () => {});

    const account = bitcoin.bip32.fromSeed(Buffer.alloc(32, 9), network.addressNetwork).derivePath("m/84'/0'/7'");
    const zprv = convertExtendedKeyVersion(account.toBase58(), '04b2430c');
    const zpub = convertExtendedKeyVersion(account.neutered().toBase58(), network.publicKeyVersion);
    await submit(zprv);
    await assert.rejects(activity.readUtxoActivityDetail({ txid: TXID }, new AbortController().signal));
    const bip84 = await readPage();
    assert.ok(calls.at(-1)?.startsWith(`/api/v2/xpub/${zpub}?`));
    assert.equal(bip84.context.accountId, 'imported:0:0');

    const wif = bitcoin.ECPair.fromPrivateKey(Buffer.alloc(32, 13), { network: network.addressNetwork }).toWIF();
    const address = await submit(wif, 'p2wpkh');
    model.activate();
    await settle();
    assert.equal(model.getSnapshot().status, 'ready');
    assert.ok(calls.at(-1)?.startsWith(`/api/v2/address/${address}?`));

    const switching = holdNextDetail();
    const oldDetail = model.selectDetail(TXID);
    const signal = await Promise.race([switching.detail.promise, oldDetail.then(() => { throw Error('Detail request did not start'); })]);
    await select('hd:0:0');
    assert.ok(signal.aborted);
    switching.release.resolve();
    held = undefined;
    await oldDetail;
    await settle();
    assert.equal(model.getSnapshot().context?.accountId, 'hd:0:0');
    assert.equal(model.getSnapshot().detail, null);
    const beforeDetail = reconciled.length;
    await model.selectDetail(TXID);
    assert.equal(reconciled.length, beforeDetail, 'Opening a detail does not run recovery reconciliation');
    assert.equal(model.getSnapshot().detail?.status, 'ready');
    assert.equal(model.getSnapshot().detail?.readSentryNode, undefined);

    // Leaving Activity for Settings disposes the screen's visible rows.
    model.dispose();
    await readPage();
    const resetting = holdNextDetail();
    const staleDetail = activity.readUtxoActivityDetail({ txid: TXID }, new AbortController().signal);
    const staleRejected = assert.rejects(staleDetail);
    const resetSignal = await resetting.detail.promise;
    historyEmpty = true;
    const beforeReset = calls.length;
    await runtime!.resetActivity(() => undefined, activity.releaseUtxoActivity);
    assert.deepEqual(cleared, reconciled.slice(-1));
    await activity.reset(() => undefined);
    assert.equal(resetSignal.aborted, true);
    assert.deepEqual(calls.slice(beforeReset, beforeReset + 2), [statusPath, genesisPath]);
    assert.match(calls[beforeReset + 2]!, /^\/api\/v2\/xpub\/zpub/);
    resetting.release.resolve();
    held = undefined;
    await staleRejected;
    model.activate();
    await settle();
    assert.equal(model.getSnapshot().status, 'ready');
    assert.deepEqual(model.getSnapshot().rows, []);
    assert.equal(model.getSnapshot().detail, null);

    // An admitted payment remains visible after reopening while the indexer is down.
    const key = bitcoin.ECPair.fromPrivateKey(Buffer.alloc(32, 7));
    const { output } = bitcoin.payments.p2wpkh({ pubkey: key.publicKey });
    const psbt = new bitcoin.Psbt();
    psbt.addInput({ hash: Buffer.alloc(32, 8), index: 0, sequence: 0xfffffffd, witnessUtxo: { script: output, value: 5000n } });
    psbt.addOutput({ script: output, value: 4800n });
    psbt.signInput(0, key).finalizeAllInputs();
    const signed = psbt.extractTransaction(), txid = signed.getId();
    const nextPass = reconciled.length + 1, gate = heldReconciliation = deferred<void>();
    await readPage();
    await waitForReconciliation(() => reconciled.length === nextPass);
    const session = reconciliationSessions.at(-1)!, recordOwner = reconciled.at(-1)!;
    await records.persist(session, {
      txid, owner: recordOwner, feeSatoshis: '200', operation: 'wallet', outpoints: utxoInputOutpoints(signed.ins),
      rawTransaction: signed.toHex(), url: 'https://previous-btc.invalid/api/v2/sendtx/', virtualSize: signed.virtualSize(),
    });
    heldReconciliation = undefined; gate.resolve();
    model.revoke();
    badGenesis = true;
    await model.load();
    assert.equal(model.getSnapshot().status, 'stale');
    assert.deepEqual(model.getSnapshot().rows.map(row => row.txid), [txid]);
    const beforeLocalDetail = calls.length;
    await model.selectDetail(txid);
    const local = model.getSnapshot().detail!;
    assert.equal(local.status, 'ready'); assert.equal(local.row.observedConfirmations, 0);
    assert.equal(local.row.transactionFeeUnits, '200'); assert.equal(local.row.netUnits, null);
    assert.equal(local.row.block, null); assert.equal(calls.length, beforeLocalDetail);
    badGenesis = false; historyEmpty = false; historyTxid = txid;
    await model.load();
    assert.deepEqual(model.getSnapshot().rows.map(row => [row.txid, row.observedConfirmations]), [[txid, 5]]);
    await runtime!.resetActivity(() => undefined, activity.releaseUtxoActivity);
    historyEmpty = true;
    model.revoke();
    await model.load();
    assert.deepEqual(model.getSnapshot().rows, []);

    historyEmpty = false; historyTxid = TXID;
    model.revoke();
    await model.load();
    const locking = holdNextDetail();
    const lockedDetail = model.selectDetail(TXID);
    const lockSignal = await Promise.race([locking.detail.promise, lockedDetail.then(() => { throw Error('Refreshed detail request did not start'); })]);
    authority.lock();
    assert.ok(lockSignal.aborted);
    locking.release.resolve();
    held = undefined;
    await lockedDetail;
    assert.equal(activity.getUtxoActivityContext(), null);
    assert.equal(model.getSnapshot().detail, null);
    const before = calls.length;
    await assert.rejects(readPage());
    assert.equal(calls.length, before);
    assert.equal(calls.some((path) => path.includes(wif) || path.includes(zprv)), false);
  } finally {
    heldReconciliation?.resolve();
    held?.release.resolve();
    model.dispose();
    await authority.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
