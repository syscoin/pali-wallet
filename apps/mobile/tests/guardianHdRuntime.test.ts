import assert from 'node:assert/strict';
import test from 'node:test';
import { NativeCustodyAuthority } from '../src/custody/authority.ts';
import { createKeyringRuntimeFactory, type KeyringRuntime } from '../src/custody/keyringRuntime.ts';
import { loadNativeKeyringSdk } from '../src/custody/keyringSdk.ts';
import { SqliteWalletStorage } from '../src/storage/sqlite.ts';
import { createTestCredentialPort } from './fixtures/credential.ts';
import { createTestPrivateAuthentication } from './fixtures/privateAuthentication.ts';
import { digest, INSTALLATION, nodeConnection } from './storageHelpers.ts';
import { execute } from './fixtures/sentryWorker.ts';
import { createSentryCryptoExecutor } from '../src/crypto/sentryCryptoExecutor.ts';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const current = () => undefined;

for (const fresh of [true, false]) test(`Guardian ${fresh ? 'created' : 'restored'} HD wallet is scoped to the zkSYS account and lock session`, async t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('Ambient connection forbidden'); });
  const credentialPort = createTestCredentialPort();
  const sdk = await loadNativeKeyringSdk();
  const connection = nodeConnection(':memory:').connection;
  let reads = 0, workerBusy = false;
  class Observed extends sdk.HostKeyring {
    constructor(...args: ConstructorParameters<typeof sdk.HostKeyring>) {
      super(...args);
      const getSeed = this.getSeed;
      this.getSeed = async password => { reads++; return getSeed(password); };
    }
  }
  let runtime!: KeyringRuntime;
  const rows = new Map<string, string>();
  const factory = createKeyringRuntimeFactory({
    guardianSlotStore: {
      async update(id, decide) {
        const value = decide(rows.get(id));
        if (value === undefined) return false;
        rows.set(id, value);
        return true;
      },
    },
    credentialPort, isAuthenticationActive: () => false, slhExecution: null, readEvmRetirement: null,
    ensureCryptoReady: async () => undefined,
    openStorage: () => SqliteWalletStorage.open(connection, digest, INSTALLATION, true),
    loadSdk: async () => ({ ...sdk, HostKeyring: Observed }),
    runSentryCrypto: createSentryCryptoExecutor(async () => { throw Error('Expected isolated worker'); }, async (job, check) => {
      check();
      assert.equal(job.type, 'deriveRegtestShrincsPayment');
      assert.equal(job.domain, 'private-zksys');
      assert.equal(workerBusy, false);
      workerBusy = true;
      try { return await execute(job); } finally { workerBusy = false; }
    }),
  });
  const owner = new NativeCustodyAuthority({ async open() {
    runtime = await factory.open() as KeyringRuntime;
    return runtime;
  } });
  const select = (id: string) => owner.selectNetwork(id, owner.getSnapshot().revision, owner.getCatalogue()!.revision, current);
  const open = (signal = new AbortController().signal) =>
    runtime.openGuardianHd!(signal, current, createTestPrivateAuthentication(current));
  try {
    await owner.initialize();
    if (fresh) await owner.create(12);
    else await owner.importPhrase(PHRASE);
    assert.equal(rows.size, fresh ? 1 : 0);
    await runtime.backup.confirm(await runtime.backup.fingerprint());
    await owner.refreshAuthenticatedMetadata();
    await assert.rejects(open(), /NOT_READY/);
    assert.equal(reads, 0);
    await select('zksys');
    const before = credentialPort.secretReads;
    const access = await open();
    assert.equal(reads, 1);
    assert.equal(credentialPort.secretReads, before + 1);
    assert.equal(access.primary.id, 'primary');
    assert.deepEqual(await access.accounts.list(), [access.primary]);
    for (const role of ['owner', 'approver', 'guardian']) {
      const opening = await access.accounts.get().guardianOpening(role, 0n, 0n);
      assert.equal(opening.nextSignatureBytes, fresh && role !== 'guardian' ? 548 : 5777);
    }
    const first = access.primary.address;
    access.check();
    await select('syscoin-nevm');
    assert.throws(() => access.check());
    access.close();
    await select('zksys');
    const lifetime = new AbortController();
    credentialPort.beforeRead(async () => lifetime.abort());
    await assert.rejects(open(lifetime.signal));
    assert.equal(reads, 1);
    credentialPort.beforeRead(null);
    const prior = await open();
    await owner.manageAccounts({ kind: 'create-legacy-evm', label: 'Companion' },
      owner.getSnapshot().revision, owner.getCatalogue()!.revision);
    assert.throws(() => prior.check());
    prior.close();
    await owner.manageAccounts({ kind: 'create-legacy-evm', label: 'Second' },
      owner.getSnapshot().revision, owner.getCatalogue()!.revision);
    const again = await open();
    assert.equal(again.primary.label, 'Second');
    assert.notEqual(again.primary.address, first);
    const accounts = await again.accounts.list();
    assert.deepEqual(accounts.map(a => a.id), ['primary', 'hd-0', 'hd-1']);
    assert.equal(accounts[1]!.address, first);
    assert.throws(() => again.accounts.get('hd-3'));
    assert.equal((await again.accounts.get('hd-0').guardianOpening('owner', 0n, 0n)).nextSignatureBytes, fresh ? 548 : 5777);
    rows.clear();
    assert.equal((await again.accounts.get('hd-0').guardianOpening('owner', 1n, 1n)).nextSignatureBytes, 5777);
    await owner.lock();
    assert.throws(() => again.check());
    again.close();
  } finally { await owner.dispose(); }
});
