import { createTestCredentialPort } from './fixtures/credential.ts';
import { bindTestRequestAuthentication } from './fixtures/privateAuthentication.ts';
import { signingFixtureHost } from './unsupportedDappPorts.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadNativeKeyringSdk } from '../src/custody/keyringSdk.ts';
import { ACCOUNT_SELECTION_KEY, createPublicAccountStorage, PUBLIC_ACCOUNTS_KEY } from '../src/core/publicAccountStorage.ts';
import { NativeCustodyAuthority } from '../src/custody/authority.ts';
import { createKeyringRuntimeFactory, type KeyringRuntime } from '../src/custody/keyringRuntime.ts';
import { NativeWalletRemoval } from '../src/custody/walletRemoval.ts';
import { createNativePrivateAuthenticationScope } from '../src/custody/privateAuthentication.ts';
import { operationAuthenticationCancellation, isOperationAuthenticationCancellation } from '../src/core/operationAuthentication.ts';
import { captureNativeCredentialReference, type NativeCredentialPort, type NativeCredentialReference } from '../src/custody/credentialVault.ts';
import { NativeControllerLifecycle } from '../src/custody/nativeControllerLifecycle.ts';
import { NativeConnectionsController } from '../src/connections/controller.ts';
import type { WalletConnectTransport } from '../src/connections/walletConnect.ts';
import type { OpenWalletStorage } from '../src/storage/types.ts';
import { openWalletStorage, type NativeStoragePorts } from '../src/storage/coordinator.ts';
import { digest, INSTALLATION, nodeConnection, type SqlHook } from './storageHelpers.ts';

const credentialPort = createTestCredentialPort();
const sdk = await loadNativeKeyringSdk();

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const NATIVE_HINT = JSON.stringify({ kind: 'hd', id: 'hd:60:0' });
const WATCH_HINT = JSON.stringify({ kind: 'watch', id: 'independent-watch' });
const current = () => undefined;

function pause() {
  let enter!: () => void, release!: () => void;
  const reached = new Promise<void>((resolve) => { enter = resolve; });
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { reached, release, async hold() { enter(); await wait; } };
}

async function fixture(withSlhCache = false) {
  const directory = await mkdtemp(path.join(tmpdir(), 'pali-native-wallet-removal-'));
  const file = path.join(directory, 'wallet.sqlite');
  let exists = false, held = false, key: string | null = null;
  let opens = 0, unlocks = 0, now = 0, active = true, removalCommits = 0, secretReads = 0, privateAccesses = 0;
  type Prompt = Readonly<{ confirm(): void; cancel(): void; signal: AbortSignal }>;
  let automaticAuthorization = true;
  let prompt: Prompt | null = null;
  let promptEvent = Promise.withResolvers<Prompt>();
  const authenticationScopes: ReturnType<typeof createNativePrivateAuthenticationScope>[] = [];
  const authorizationOwners: AbortSignal[] = [];
  let authorizationGate: ReturnType<typeof pause> | undefined;
  let droppingRemovalAck: 'before' | 'after' | undefined, loseHintAck = false;
  let pauseUnlock: ReturnType<typeof pause> | undefined, afterRemovalCommit: SqlHook | undefined;
  const purgedNamespaces: string[] = [];
  let purgeFailure = false, pausePurge: ReturnType<typeof pause> | undefined;
  let credentialFailure: 'before' | 'after' | undefined;
  const removedCredentials: NativeCredentialReference[] = [];
  const credentials: NativeCredentialPort = { ...credentialPort,
    async withSecret(reference, owner, consume) { secretReads++; return credentialPort.withSecret(reference, owner, consume); },
    async authorize(reference, owner) {
      unlocks++; authorizationOwners.push(owner.signal);
      const gate = pauseUnlock ?? authorizationGate; pauseUnlock = undefined; authorizationGate = undefined;
      if (gate) await gate.hold();
      if (!automaticAuthorization) {
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(Object.assign(Error('CREDENTIAL_CANCELLED'), { code: 'CREDENTIAL_CANCELLED' }));
          const shown: Prompt = { signal: owner.signal, confirm: resolve, cancel: () => reject(operationAuthenticationCancellation()) };
          prompt = shown;
          const event = promptEvent; promptEvent = Promise.withResolvers<Prompt>(); event.resolve(shown);
          owner.signal.addEventListener('abort', abort, { once: true });
          if (owner.signal.aborted) abort();
        }).finally(() => { prompt = null; });
      }
      await credentialPort.authorize(reference, owner);
    },
    async remove(record) {
      removedCredentials.push(record);
      if (credentialFailure === 'before') throw Error('Protected credential deletion failed');
      await credentialPort.remove(record);
      if (credentialFailure === 'after') throw Error('Protected credential deletion acknowledgement lost');
    },
  };
  let beforeSnapshot: (check: () => void) => Promise<void> = async () => undefined;
  let reopenedIdentity: string | undefined;
  const rings: InstanceType<typeof sdk.HostKeyring>[] = [];
  const statements: string[] = [];
  class ObservedRing extends sdk.HostKeyring {
    constructor(...options: ConstructorParameters<typeof sdk.HostKeyring>) {
      super(...options); rings.push(this);
      const createAccess = this.createPrivateRecordAccess.bind(this);
      this.createPrivateRecordAccess = (...args: Parameters<typeof createAccess>) => { privateAccesses++; return createAccess(...args); };
    }
  }
  const ports: NativeStoragePorts = {
    digest,
    randomBytes: (size) => new Uint8Array(size).fill(0xa1),
    policy: {
      async acquire() { assert.equal(held, false); held = true; return { token: 'fixture', directory, databaseExists: exists }; },
      async inspect() { assert.equal(held, true); return { databaseExists: exists }; },
      async createDatabase() { await writeFile(file, '', { flag: 'wx' }); exists = true; },
      async protect() { assert.equal(held, true); },
      async release() { assert.equal(held, true); held = false; },
    },
    keyStore: { async get() { return key; }, async set(value) { key = value; } },
    async openDatabase() {
      opens++;
      let deleting = false;
      return nodeConnection(file, {
        before(kind, sql) {
          statements.push(sql);
          if (kind === 'run' && sql.startsWith('DELETE FROM evm_signed_records')) deleting = true;
          if (kind === 'exec' && sql === 'COMMIT' && deleting) {
            removalCommits++;
            if (droppingRemovalAck === 'before') throw new Error('Fixture did not dispatch COMMIT');
          }
        },
        async after(kind, sql) {
          if (kind === 'exec' && sql === 'ROLLBACK') deleting = false;
          if (kind === 'exec' && sql === 'COMMIT' && deleting) {
            deleting = false;
            await afterRemovalCommit?.(kind, sql);
            if (droppingRemovalAck === 'after') throw new Error('Fixture lost COMMIT acknowledgement');
          }
        },
      }).connection;
    },
  };
  const underlyingStorage = await openWalletStorage(ports);
  const storage = underlyingStorage;
  const factory = createKeyringRuntimeFactory({ isAuthenticationActive: owner => prompt?.signal === owner && !owner.aborted, credentialPort: credentials,
    slhExecution: withSlhCache ? {
    open() { throw Error('No signing context belongs to this removal fixture'); },
    async purgePublicCache(namespace, guard) {
      guard(); assert.equal(owner.getSnapshot().phase, 'disposed'); assert.equal(rings.some(ring => ring.isUnlocked()), false);
      purgedNamespaces.push(namespace);
      await pausePurge?.hold(); guard();
      if (purgeFailure) throw Error('public cache purge failed');
    },
  } : null, readEvmRetirement: null,
    ensureCryptoReady: async () => undefined,
    loadSdk: async () => ({ ...sdk, HostKeyring: ObservedRing }),
    openStorage: async () => storage,
  });
  const runtime = await factory.open() as KeyringRuntime;
  const owner = new NativeCustodyAuthority({ open: async () => runtime });
  await owner.initialize();
  await owner.importPhrase(PHRASE);
  const initialPin = (await storage.credential.read())!;
  const values = new Map([
    [ACCOUNT_SELECTION_KEY, NATIVE_HINT],
    [PUBLIC_ACCOUNTS_KEY, 'independent watch records fixture bytes'],
  ]);
  const selections = createPublicAccountStorage({
    async get(key) { return values.get(key) ?? null; },
    async set(key, value) {
      values.set(key, value);
      if (loseHintAck) { loseHintAck = false; throw new Error('Fixture lost hint write acknowledgement'); }
    },
  });
  const removal = new NativeWalletRemoval({
    owner,
    bindAuthentication: bindTestRequestAuthentication,
    source: () => ({ runtime, storage }),
    async reopen(installation) { reopenedIdentity = installation; return openWalletStorage(ports, installation); },
    assertActive() { if (!active) throw new Error('CANCELLED'); },
    monotonicMilliseconds: () => now,
    clearNativeSelection: selections.clearNativeSelection,
    beforeSnapshot: (check) => beforeSnapshot(check),
  });
  return {
    owner, runtime, storage, removal, values, statements, ports, file, initialPin, credentials, removedCredentials,
    authorize(guard = current, signal = new AbortController().signal) {
      const authentication = createNativePrivateAuthenticationScope(); authenticationScopes.push(authentication);
      return removal.authorize(signal, authentication, guard);
    },
    async refuse() {
      credentialPort.refuseNext(operationAuthenticationCancellation());
      const authentication = createNativePrivateAuthenticationScope(); authenticationScopes.push(authentication);
      await assert.rejects(removal.authorize(new AbortController().signal, authentication, current), isOperationAuthenticationCancellation);
    },
    setAutomaticAuthorization(value: boolean) { automaticAuthorization = value; },
    nextPrompt: () => promptEvent.promise,
    get prompt() { return prompt; },
    get secretReads() { return secretReads; },
    get privateAccesses() { return privateAccesses; },
    authorizationOwners,
    holdAuthorization() { return authorizationGate = pause(); },
    failCredentialRemoval(value: 'before' | 'after' | undefined) { credentialFailure = value; },
    async reopenRuntime() {
      return await createKeyringRuntimeFactory({ isAuthenticationActive: () => false, credentialPort: credentials,
        slhExecution: null, readEvmRetirement: null,
        ensureCryptoReady: async () => undefined, loadSdk: async () => sdk,
        openStorage: () => openWalletStorage(ports),
      }).open() as KeyringRuntime;
    },
    purgedNamespaces, failPurge() { purgeFailure = true; }, holdPurge() { return pausePurge = pause(); },
    holdRetirement() {
      const gate = pause(), original = runtime.storage.retireForRemoval!.bind(runtime.storage);
      runtime.storage.retireForRemoval = remove => original(async () => { await gate.hold(); return remove(); });
      return gate;
    },
    get key() { return key; }, set key(value) { key = value; },
    get opens() { return opens; }, get unlocks() { return unlocks; }, get removalCommits() { return removalCommits; },
    get held() { return held; }, get reopenedIdentity() { return reopenedIdentity; },
    get unlocked() { return rings.some((ring) => ring.isUnlocked()); },
    advance(value: number) { now = value; }, hide() { active = false; },
    beforeSnapshot(callback: (check: () => void) => Promise<void>) { beforeSnapshot = callback; },
    holdUnlock() { return pauseUnlock = pause(); },
    holdCommit() { const gate = pause(); afterRemovalCommit = () => gate.hold(); return gate; },
    loseRemovalAck(when: 'before' | 'after') { droppingRemovalAck = when; },
    loseHintAck() { loseHintAck = true; },
    async close() {
      authenticationScopes.forEach(scope => scope.retire());
      await removal.dispose().catch(() => undefined);
      try { await owner.dispose(); } finally { await rm(directory, { recursive: true, force: true }); }
    },
  };
}

test('OS refusal can retry removal without opening software secrets or retiring producers', async () => {
  const f = await fixture();
  try {
    let retired = 0;
    f.beforeSnapshot(async check => { check(); retired++; });
    const owner = f.owner.getSnapshot(), secrets = f.secretReads, privateAccesses = f.privateAccesses;
    await f.refuse();
    assert.equal(retired, 0); assert.equal(f.owner.getSnapshot(), owner); assert.equal(f.removalCommits, 0);
    const ticket = await f.authorize();
    assert.deepEqual(Reflect.ownKeys(ticket), []); assert.equal(retired, 1);
    assert.equal(f.secretReads, secrets); assert.equal(f.privateAccesses, privateAccesses);
    assert.equal(f.unlocked, false); assert.equal(f.removalCommits, 0);
  } finally { await f.close(); }
});

test('explicit shared-prompt Cancel preserves the wallet and does not retire producers', async () => {
  const f = await fixture();
  try {
    f.setAutomaticAuthorization(false);
    let retired = 0;
    f.beforeSnapshot(async check => { check(); retired++; });
    const before = await f.storage.recovery!.readSnapshot(), owner = f.owner.getSnapshot();
    const secrets = f.secretReads, privateAccesses = f.privateAccesses;
    const shown = f.nextPrompt(), pending = f.authorize();
    const rejection = assert.rejects(pending, isOperationAuthenticationCancellation);
    (await shown).cancel();
    await rejection;
    assert.equal(f.prompt, null);
    assert.equal(f.owner.getSnapshot(), owner);
    assert.equal(f.removal.requiresControllerReopen(), false);
    assert.equal(retired, 0);
    assert.equal(f.removalCommits, 0);
    assert.equal(f.secretReads, secrets);
    assert.equal(f.privateAccesses, privateAccesses);
    assert.deepEqual(await f.storage.recovery!.readSnapshot(), before);
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
    f.setAutomaticAuthorization(true);
    assert.deepEqual(Reflect.ownKeys(await f.authorize()), []);
  } finally { await f.close(); }
});

test('OS-authorized removal uses the protected credential without reading its secret without releasing software secrets', async () => {
  const f = await fixture();
  try {
        f.setAutomaticAuthorization(false);
    const secrets = f.secretReads, privateAccesses = f.privateAccesses, reads = f.authorizationOwners.length;
    const shown = f.nextPrompt(), pending = f.authorize();
    const prompt = await shown;
    prompt.confirm();
    const ticket = await pending;
    assert.deepEqual(Reflect.ownKeys(ticket), []);
    assert.equal(f.authorizationOwners.length, reads + 1);
    assert.ok(f.authorizationOwners.at(-1) instanceof AbortSignal);
    assert.equal(f.secretReads, secrets);
    assert.equal(f.privateAccesses, privateAccesses);
    assert.equal(f.unlocked, false);
    assert.equal(f.removalCommits, 0);
    assert.equal(await f.removal.confirm(ticket, current), 'wallet-records-removed');
  } finally { await f.close(); }
});

test('locking while the shared removal prompt is pending clears it before any producer or secret access', async () => {
  const f = await fixture();
  try {
    f.setAutomaticAuthorization(false);
    let retired = 0;
    f.beforeSnapshot(async check => { check(); retired++; });
    const secrets = f.secretReads, privateAccesses = f.privateAccesses;
    const shown = f.nextPrompt(), pending = f.authorize();
    const rejection = assert.rejects(pending, { code: 'CANCELLED' });
    await shown;
    f.owner.lock();
    await rejection;
    assert.equal(f.prompt, null);
    assert.equal(f.owner.getSnapshot().phase, 'locked');
    assert.equal(retired, 0);
    assert.equal(f.removal.requiresControllerReopen(), false);
    assert.equal(f.secretReads, secrets);
    assert.equal(f.privateAccesses, privateAccesses);
    assert.equal(f.removalCommits, 0);
  } finally { await f.close(); }
});

test('aborting a held OS removal proof cannot issue a ticket or retire producers', async () => {
  const f = await fixture();
  let gate: ReturnType<typeof pause> | undefined;
  try {
        f.setAutomaticAuthorization(true);
    let retired = 0;
    f.beforeSnapshot(async check => { check(); retired++; });
    const secrets = f.secretReads, privateAccesses = f.privateAccesses;
    gate = f.holdAuthorization();
    const lifetime = new AbortController(), pending = f.authorize(current, lifetime.signal);
    const rejection = assert.rejects(pending, { code: 'CANCELLED' });
    await gate.reached;
    lifetime.abort();
    gate.release();
    await rejection;
    assert.equal(f.prompt, null);
    assert.equal(retired, 0);
    assert.equal(f.removal.requiresControllerReopen(), false);
    assert.equal(f.secretReads, secrets);
    assert.equal(f.privateAccesses, privateAccesses);
    assert.equal(f.removalCommits, 0);
  } finally { gate?.release(); await f.close(); }
});

test('failed Frame history cleanup blocks removal success and resumes on cold reopen', async () => {
  const f = await fixture();
  let reopened: KeyringRuntime | undefined, attempts = 0;
  try {
    f.ports.clearRemovedWalletHistory = async () => {
      assert.equal(f.owner.getSnapshot().phase, 'disposed');
      assert.equal(f.held, true);
      assert.equal(f.removalCommits, 1);
      if (++attempts === 1) throw Error('History unavailable');
    };
    const ticket = await f.authorize();
    assert.equal(attempts, 0);
    await assert.rejects(f.removal.confirm(ticket, current), { code: 'REOPEN_REQUIRED' });
    assert.equal(f.removal.hasVerifiedRemoval(), false);
    assert.equal(attempts, 1);
    assert.deepEqual(f.removedCredentials, []);
    reopened = await f.reopenRuntime();
    assert.equal(attempts, 2);
    assert.equal((await reopened.storage.readState()).presence, 'empty');
    assert.deepEqual(f.removedCredentials, [f.initialPin]);
  } finally { await reopened?.storage.close(); await f.close(); }
});

test('real SDK authorization issues an empty one-use ticket and only explicit confirmation removes records', async () => {
  const f = await fixture();
  try {
    const owner = f.owner.getSnapshot(), key = f.key;
    const unlocks = f.unlocks;
    const ticket = await f.authorize();
    assert.ok(Object.isFrozen(ticket));
    assert.deepEqual(Reflect.ownKeys(ticket), []);
    assert.equal(f.unlocks, unlocks + 1);
    assert.equal(f.removalCommits, 0);
    assert.equal(f.owner.getSnapshot(), owner);
    await assert.rejects(f.removal.confirm({ ...ticket }, current), { code: 'STATE_CHANGED' });
    f.loseHintAck();
    const removal = f.removal.confirm(ticket, current);
    await assert.rejects(f.removal.confirm(ticket, current), { code: 'STATE_CHANGED' });
    assert.equal(await removal, 'wallet-records-removed');
    assert.equal(f.removal.hasVerifiedRemoval(), true);
    assert.equal(f.reopenedIdentity, INSTALLATION);
    assert.equal(f.opens, 2);
    assert.equal(f.held, false);
    assert.equal(f.owner.getSnapshot().phase, 'disposed');
    assert.equal(f.unlocked, false);
    assert.equal(f.key, key);
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), 'null');
    assert.equal(f.values.get(PUBLIC_ACCOUNTS_KEY), 'independent watch records fixture bytes');
    assert.equal(f.removalCommits, 1);
    assert.deepEqual(f.removedCredentials, [f.initialPin]);
    assert.equal(await f.credentials.readPublic(f.initialPin, current), null);
  } finally { await f.close(); }
});

for (const failure of ['before', 'after'] as const) {
  test(`Credential cleanup ${failure} deletion failure persists exact retry across a cold reopen`, async () => {
    const f = await fixture();
    let reopened: KeyringRuntime | undefined;
    try {
      const unrelated = captureNativeCredentialReference({ ...f.initialPin, enrollmentId: 'f'.repeat(32) });
      await f.credentials.stage(unrelated, { secret: `Pali#1:${'1'.repeat(64)}`, publicKey: new Uint8Array(32).fill(2) }, { signal: new AbortController().signal, assertCurrent: current, purpose: 'account-change' });
      f.failCredentialRemoval(failure);
      const ticket = await f.authorize();
      await assert.rejects(f.removal.confirm(ticket, current), { code: 'REOPEN_REQUIRED' });
      assert.equal(f.removal.hasVerifiedRemoval(), false);
      assert.equal(f.removalCommits, 1);
      assert.equal(f.owner.getSnapshot().phase, 'disposed');
      const blocked = await openWalletStorage(f.ports);
      try {
        await assert.rejects(blocked.readState(), { code: 'STORAGE_REOPEN_REQUIRED' });
        await assert.rejects(blocked.keyringStorage.createManyIfAbsent({ vault: 'new-wallet' }), { code: 'STORAGE_REOPEN_REQUIRED' });
      } finally { await blocked.close(); }
      f.failCredentialRemoval(undefined);
      reopened = await f.reopenRuntime();
      assert.deepEqual(await reopened.storage.readState(), { presence: 'empty', backup: 'unconfirmed' });
      assert.deepEqual(f.removedCredentials, [f.initialPin, f.initialPin]);
      assert.equal(await f.credentials.readPublic(f.initialPin, current), null);
      const retained = await f.credentials.readPublic(unrelated, current);
      assert.ok(retained); retained.fill(0);
    } finally { await reopened?.storage.close(); await f.close(); }
  });
}

for (const alteration of ['different-installation', 'new-wallet-row'] as const) {
  test(`Credential cleanup refuses ${alteration} without deleting another credential`, async () => {
    const f = await fixture();
    try {
      f.failCredentialRemoval('before');
      const ticket = await f.authorize();
      await assert.rejects(f.removal.confirm(ticket, current), { code: 'REOPEN_REQUIRED' });
      const { connection } = nodeConnection(f.file);
      try {
        if (alteration === 'different-installation') {
          await connection.runAsync('UPDATE wallet_metadata SET value = ? WHERE key = ?', [
            JSON.stringify({ ...f.initialPin, installationId: '0'.repeat(32) }), 'removed-credential',
          ]);
        } else await connection.runAsync('INSERT INTO keyring_records (key, value) VALUES (?, ?)', ['new-wallet-row', '"retained"']);
      } finally { await connection.closeAsync(); }
      f.failCredentialRemoval(undefined);
      await assert.rejects(f.reopenRuntime(), { code: 'STORAGE_CORRUPT' });
      assert.deepEqual(f.removedCredentials, [f.initialPin]);
      const retained = await f.credentials.readPublic(f.initialPin, current);
      assert.ok(retained); retained.fill(0);
    } finally { await f.close(); }
  });
}

test('OS refusals never charge phrase recovery throttling or delete wallet data', async () => {
  const f = await fixture();
  try {
    const before = await f.storage.recovery!.readSnapshot();
    for (let count = 0; count < 5; count++) await f.refuse();
    assert.deepEqual(await f.storage.recovery!.readSnapshot(), before);
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
    assert.equal(f.removalCommits, 0);
  } finally { await f.close(); }
});

for (const interruption of ['cancel', 'cancel-during-retirement', 'lock', 'expiry'] as const) {
  test(`${interruption} after removal preparation reopens the retained wallet with usable connections`, async () => {
    const f = await fixture(), held = pause();
    await f.runtime.backup.confirm(await f.runtime.backup.fingerprint());
    await f.owner.refreshAuthenticatedMetadata();
    let created = 0, pairs = 0;
    let nextRuntime: KeyringRuntime | undefined, nextStorage: OpenWalletStorage | undefined;
    const connect = (owner: NativeCustodyAuthority, runtime: () => KeyringRuntime) => new NativeConnectionsController({
    bindAuthentication: bindTestRequestAuthentication,
      async openExternalUrl() { throw Error('Website returns are outside this fixture'); },
      source: owner, activateAccount: (id, revision, guard) => owner.selectConnectionAccount(id, revision, guard), openHost: async () => signingFixtureHost(await runtime().openConnectionHost()), preparePlatform: async () => undefined,
      checkSite: async () => ({ isBlacklisted: false }),
      checkAddress: async () => ({ isBlacklisted: false, severity: 'low' }),
      projectId: 'public-removal-fixture',
      metadata: { name: 'Pali', description: '', url: 'https://paliwallet.com', icons: [] },
      openTransport: async () => {
        const transport: WalletConnectTransport = {
          async pair(_uri, guard, onPairing) {
            guard(); pairs++;
            const pairing = { topic: 'ab'.repeat(32), expiresAt: Date.now() + 60000, async cancel() {} };
            onPairing(pairing); return pairing;
          },
          async updateSessionAccount() { throw Error('Smart creation is outside this fixture'); },
          async pending() { return null; }, async sessions() { return []; }, async close() {},
          async approve() { throw new Error('Unexpected approval'); },
          async reject() { throw new Error('Unexpected rejection'); },
          async respond() { throw new Error('Unexpected response'); },
          async disconnect() { throw new Error('Unexpected disconnect'); },
          async emit() { throw new Error('Unexpected event'); },
        };
        return transport;
      },
    });
    const firstConnections = connect(f.owner, () => f.runtime);
    f.beforeSnapshot(async (guard) => {
      guard(); await firstConnections.dispose();
      if (interruption === 'cancel-during-retirement') await held.hold();
      guard();
    });
    const firstBundle = { authority: f.owner, removal: f.removal, connections: firstConnections,
      keyExport: { dispose() {} }, backup: { dispose() {} }, disposeTokens() {}, disposeTransfers() {},
      disposeConnections: () => firstConnections.dispose() };
    const gate = new NativeControllerLifecycle({
      protect: async () => undefined,
      recovery() { throw new Error('Unexpected recovery'); },
      create() {
        if (++created === 1) return firstBundle;
        assert.equal(created, 2);
        const authority = new NativeCustodyAuthority({ async open() {
          nextStorage = await openWalletStorage(f.ports);
          nextRuntime = await createKeyringRuntimeFactory({ isAuthenticationActive: () => false, credentialPort, slhExecution: null, readEvmRetirement: null,
            ensureCryptoReady: async () => undefined, openStorage: async () => nextStorage!,
          }).open() as KeyringRuntime;
          return nextRuntime;
        } });
        const connections = connect(authority, () => nextRuntime!);
        const removal = new NativeWalletRemoval({ owner: authority, bindAuthentication: bindTestRequestAuthentication,
          source: () => nextRuntime && nextStorage ? { runtime: nextRuntime, storage: nextStorage } : undefined,
          reopen: async (installation) => openWalletStorage(f.ports, installation),
          async clearNativeSelection() { throw new Error('Unexpected wallet deletion'); },
          beforeSnapshot: async (guard) => { guard(); await connections.dispose(); guard(); }, assertActive: current,
        });
        return { authority, removal, connections, keyExport: { dispose() {} }, backup: { dispose() {} },
          disposeTokens() {}, disposeTransfers() {}, disposeConnections: () => connections.dispose() };
      },
    });
    const token = {};
    try {
      await gate.acquire(token, () => true);
      await firstConnections.view.pair('wc:fixture');
      assert.equal(pairs, 1);
      assert.equal(f.removal.requiresControllerReopen(), false);
      await f.refuse();
      assert.equal(f.removal.requiresControllerReopen(), false);
      const authorizing = f.authorize();
      let ticket;
      if (interruption === 'cancel-during-retirement') await held.reached;
      else ticket = await authorizing;
      assert.equal(f.removal.requiresControllerReopen(), true);
      const retained = await f.storage.recovery!.readSnapshot();
      if (interruption === 'lock') f.owner.lock();
      else if (interruption === 'expiry') {
        f.advance(30000);
        await assert.rejects(f.removal.confirm(ticket!, current), { code: 'CANCELLED' });
      } else f.removal.cancel();
      const draining = gate.release(token), opening = gate.acquire(token, () => true);
      if (interruption === 'cancel-during-retirement') {
        const rejected = assert.rejects(authorizing, { code: 'CANCELLED' });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(created, 1);
        held.release(); await rejected;
      }
      await draining;
      const next = await opening;
      assert.ok(next);
      assert.equal(next.authority.getSnapshot().phase, 'ready');
      assert.equal(next.removal.requiresControllerReopen(), false);
      assert.deepEqual(await nextStorage!.recovery!.readSnapshot(), retained);
      assert.equal(f.removalCommits, 0);
      assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
      await next.authority.unlock();
      await next.connections.view.pair('wc:fixture');
      assert.equal(pairs, 2);
      assert.equal(next.authority.getCatalogue()!.active.accountId, 'hd:60:0');
      assert.equal(next.connections.view.getSnapshot().error, null);
      assert.equal(firstConnections.view.getSnapshot().status, 'locked');
    } finally {
      held.release(); await gate.release(token).catch(() => undefined); await f.close();
    }
  });
}

test('authenticated producer cleanup finishes before the exact removal snapshot is sealed', async () => {
  const f = await fixture();
  try {
    const unlocks = f.unlocks;
    let cleanupCalls = 0;
    f.beforeSnapshot(async (check) => {
      check();
      assert.equal(f.unlocks, unlocks + 1);
      assert.equal(f.unlocked, false, 'public cleanup must not retain a software signer');
      cleanupCalls++;
      await f.storage.keyringStorage.set('utf8Error', { hasUtf8Error: false });
      check();
    });
    const ticket = await f.authorize();
    assert.equal(cleanupCalls, 1);
    const snapshot = await f.storage.recovery!.readSnapshot();
    assert.equal(snapshot.records.some(({ key }) => key === 'utf8Error'), true);
    assert.equal(await f.removal.confirm(ticket, current), 'wallet-records-removed');
    assert.equal(f.removalCommits, 1);
  } finally { await f.close(); }
});

test('cleanup is not invoked for a wrong password and cancellation during cleanup prevents a ticket', async () => {
  const f = await fixture();
  const gate = pause();
  try {
    let cleanupCalls = 0;
    f.beforeSnapshot(async (check) => {
      cleanupCalls++;
      await gate.hold();
      check();
    });
    await f.refuse();
    assert.equal(cleanupCalls, 0);
    f.owner.lock();
    await f.owner.unlock();
    const pending = assert.rejects(f.authorize(), { code: 'CANCELLED' });
    await gate.reached;
    f.owner.lock();
    gate.release();
    await pending;
    assert.equal(cleanupCalls, 1);
    assert.equal(f.removalCommits, 0);
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
  } finally { gate.release(); await f.close(); }
});

test('ticket expiry, wallet A-B-A and asynchronous confirmation guards cannot admit deletion', async () => {
  const f = await fixture();
  try {
    const expired = await f.authorize();
    f.advance(30_000);
    await assert.rejects(f.removal.confirm(expired, current), { code: 'CANCELLED' });
    const obsolete = await f.authorize();
    f.owner.lock();
    await f.owner.unlock();
    await assert.rejects(f.removal.confirm(obsolete, current), { code: 'STATE_CHANGED' });
    const currentTicket = await f.authorize();
    await assert.rejects(f.removal.confirm(currentTicket, async () => undefined), { code: 'CANCELLED' });
    assert.equal(f.owner.getSnapshot().phase, 'ready');
    assert.equal(f.removalCommits, 0);
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
  } finally { await f.close(); }
});

test('late SDK password success after lock cannot authorize or reactivate removal', async () => {
  const f = await fixture();
  const gate = f.holdUnlock();
  try {
    const pending = assert.rejects(f.authorize(), { code: 'CANCELLED' });
    await gate.reached;
    f.owner.lock();
    gate.release();
    await pending;
    assert.equal(f.owner.getSnapshot().phase, 'locked');
    assert.equal(f.unlocked, false);
    assert.equal(f.removalCommits, 0);
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
  } finally { gate.release(); await f.close(); }
});

test('runtime retirement alone invalidates a ticket even before the public authority updates', async () => {
  const f = await fixture();
  try {
    const ticket = await f.authorize();
    await f.runtime.session.lock();
    assert.equal(f.owner.getSnapshot().phase, 'ready');
    await assert.rejects(f.removal.confirm(ticket, current), { code: 'CANCELLED' });
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
    assert.equal(f.removalCommits, 0);
  } finally { await f.close(); }
});

test('an unreadable advisory selection refuses deletion and preserves the existing wallet', async () => {
  const f = await fixture();
  try {
    const ticket = await f.authorize();
    const before = await f.storage.recovery!.readSnapshot();
    f.values.set(ACCOUNT_SELECTION_KEY, 'invalid selection fixture');
    await assert.rejects(f.removal.confirm(ticket, current), { code: 'SELECTION_UNAVAILABLE' });
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), 'invalid selection fixture');
    assert.equal(f.removalCommits, 0);
    const reopened = await openWalletStorage(f.ports, INSTALLATION);
    try { assert.deepEqual(await reopened.recovery!.readSnapshot(), before); } finally { await reopened.close(); }
  } finally { await f.close(); }
});

test('a changed storage generation aborts confirmed deletion and preserves an independent watch hint', async () => {
  const f = await fixture();
  try {
    const ticket = await f.authorize();
    await f.storage.keyringStorage.set('fixture-removal-generation', 'changed');
    await f.storage.keyringStorage.deleteItem('fixture-removal-generation');
    const before = await f.storage.recovery!.readSnapshot();
    f.values.set(ACCOUNT_SELECTION_KEY, WATCH_HINT);
    await assert.rejects(f.removal.confirm(ticket, current), { code: 'STATE_CHANGED' });
    assert.equal(f.removalCommits, 0);
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), WATCH_HINT);
    assert.equal(f.unlocked, false);
    const reopened = await openWalletStorage(f.ports, INSTALLATION);
    try { assert.deepEqual(await reopened.recovery!.readSnapshot(), before); } finally { await reopened.close(); }
  } finally { await f.close(); }
});

for (const when of ['before', 'after'] as const) {
  test(`lost ${when}-COMMIT acknowledgement reconciles the same installation once`, async () => {
    const f = await fixture();
    try {
      f.values.set(ACCOUNT_SELECTION_KEY, WATCH_HINT);
      const ticket = await f.authorize();
      let historyCleared = false;
      f.ports.clearRemovedWalletHistory = async () => { historyCleared = true; };
      f.loseRemovalAck(when);
      assert.equal(await f.removal.confirm(ticket, current), when === 'after' ? 'wallet-records-removed' : 'wallet-records-unchanged');
      assert.equal(f.removal.hasVerifiedRemoval(), when === 'after');
      assert.equal(historyCleared, when === 'after');
      assert.equal(f.reopenedIdentity, INSTALLATION);
      assert.equal(f.opens, 2);
      assert.equal(f.removalCommits, 1);
      assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), WATCH_HINT);
      assert.deepEqual(f.removedCredentials, when === 'after' ? [f.initialPin] : []);
      const retained = await f.credentials.readPublic(f.initialPin, current);
      assert.equal(retained === null, when === 'after');
      retained?.fill(0);
    } finally { await f.close(); }
  });
}

test('a lost protected installation during reconciliation never provisions or reports a clean result', async () => {
  const f = await fixture();
  const gate = f.holdCommit();
  try {
    const ticket = await f.authorize();
    const confirmation = assert.rejects(f.removal.confirm(ticket, current), { code: 'REOPEN_REQUIRED' });
    await gate.reached;
    f.key = null;
    gate.release();
    await confirmation;
    assert.equal(f.key, null);
    assert.equal(f.opens, 1);
    assert.equal(f.removalCommits, 1);
    assert.equal(f.removal.hasVerifiedRemoval(), false);
    await assert.rejects(f.removal.dispose(), { code: 'REOPEN_REQUIRED' });
  } finally { gate.release(); await f.close(); }
});

test('cancelling after dispatch still drains and verifies removal without replay', async () => {
  const f = await fixture();
  const gate = f.holdCommit();
  try {
    const ticket = await f.authorize();
    const confirmation = f.removal.confirm(ticket, current);
    await gate.reached;
    f.hide();
    const disposal = f.removal.dispose();
    assert.equal(f.removal.hasVerifiedRemoval(), false);
    gate.release();
    assert.equal(await confirmation, 'wallet-records-removed');
    await disposal;
    assert.equal(f.removal.hasVerifiedRemoval(), true);
    assert.equal(f.removalCommits, 1);
  } finally { gate.release(); await f.close(); }
});


test('public SLH cache cleanup is confirmation-only and bound to the captured profile after retirement', async () => {
  const f = await fixture(true);
  try {
    const namespace = (await f.storage.recovery!.readIdentity())!.root!.profileId;
    const ticket = await f.authorize();
    assert.deepEqual(f.purgedNamespaces, []);
    assert.equal(await f.removal.confirm(ticket, current), 'wallet-records-removed');
    assert.deepEqual(f.purgedNamespaces, [namespace]);
    assert.equal(f.removalCommits, 1);
  } finally { await f.close(); }
});

test('forged, expired and cancelled removal tickets never purge public SLH caches', async () => {
  const f = await fixture(true);
  try {
    const ticket = await f.authorize();
    await assert.rejects(f.removal.confirm({ ...ticket }, current), { code: 'STATE_CHANGED' });
    f.advance(30000);
    await assert.rejects(f.removal.confirm(ticket, current), { code: 'CANCELLED' });
    const cancelled = await f.authorize();
    f.removal.cancel();
    await assert.rejects(f.removal.confirm(cancelled, current), { code: 'STATE_CHANGED' });
    assert.deepEqual(f.purgedNamespaces, []); assert.equal(f.removalCommits, 0);
  } finally { await f.close(); }
});

test('failed public SLH cache cleanup prevents native selection clearing and SQL deletion', async () => {
  const f = await fixture(true);
  try {
    const ticket = await f.authorize();
    const before = await f.storage.recovery!.readSnapshot();
    f.failPurge();
    await assert.rejects(f.removal.confirm(ticket, current), { code: 'UNAVAILABLE' });
    assert.equal(f.purgedNamespaces.length, 1); assert.equal(f.removalCommits, 0);
    assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
    const reopened = await openWalletStorage(f.ports);
    try { assert.deepEqual(await reopened.recovery!.readSnapshot(), before); } finally { await reopened.close(); }
  } finally { await f.close(); }
});

test('public SLH cache cleanup waits for the existing owner retirement boundary', async () => {
  const f = await fixture(true), drain = f.holdRetirement();
  try {
    const ticket = await f.authorize();
    const removing = f.removal.confirm(ticket, current);
    await drain.reached;
    assert.equal(f.unlocked, false); assert.deepEqual(f.purgedNamespaces, []);
    assert.equal(f.removalCommits, 0);
    drain.release();
    assert.equal(await removing, 'wallet-records-removed');
    assert.equal(f.purgedNamespaces.length, 1);
  } finally { drain.release(); await f.close(); }
});

test('retirement of a removal request during public-cache purge cannot delete SQL records', async () => {
  const f = await fixture(true), purge = f.holdPurge();
  try {
    const ticket = await f.authorize();
    const removing = f.removal.confirm(ticket, current);
    const rejected = assert.rejects(removing, { code: 'CANCELLED' });
    await purge.reached; f.removal.cancel(); purge.release(); await rejected;
    assert.equal(f.removalCommits, 0); assert.equal(f.values.get(ACCOUNT_SELECTION_KEY), NATIVE_HINT);
  } finally { purge.release(); await f.close(); }
});
