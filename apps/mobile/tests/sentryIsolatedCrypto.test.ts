import { execute } from './fixtures/sentryWorker.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createHmac, webcrypto } from 'node:crypto';
import { createNativeSentryKeyManagement } from '../src/custody/sentryKeyManagement.ts';
import { readSentrySlot } from '../src/storage/sentryKeyDomain.ts';
import { createSentryKeyVault, type ISentryKeyVaultHost } from '../../../source/wallet/sentryKeyVault.ts';
import { INITIAL_OWNER_RECORD, DERIVED_OWNER_RECORD } from '../../../tests/integration/sentry/coreOwnerBackup.ts';
import { SENTRY_NETWORKS } from '../../../source/shared/sentryNetworks.ts';
import { on, once } from 'node:events';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { URL } from 'node:url';
import { sentryP2MRRoot } from '@sidhujag/sysweb3-sentry/p2mr';
import type { SentryGovernanceVoteRequest, SentryGovernanceVoteResponse } from '@sidhujag/sysweb3-sentry';
import { qualifyNativeSentryIsolated } from '../qualification/native-sentry-isolated.ts';
import { nativeSentryCryptoFixture } from './fixtures/nativeSentryCrypto.ts';
import {
  captureNativeSentryInput,
  readNativeSentryMessage,
  NATIVE_SENTRY_MESSAGE_LIMIT,
} from '../../../source/scripts/sentryCrypto/nativeSentryProtocol.ts';
import type {
  SentryCryptoJob,
} from '../../../source/wallet/sentryCryptoJobs.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const SECRET = '37'.repeat(48);
const PUBLIC = '0e83359ef37bfddd85d09d26b1a9b5eae7ec865fab5e424868270d39ce4030062cb5034f22ed48c404429c3004b2453a';
const VOTING_PUBLIC = '37373737373737373737373737373737fd39ce66498570427be47f136d0d1f13e9353004120334fc3fb4bc4e99d5ce60';
test('isolated regtest SHRINCS accepts the fixed stateless profile', async () => {
  const sequence = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => i)).toString('hex');
  const secretKey = sequence(48);
  const { publicKey } = await execute<{ publicKey: string }>({ type: 'deriveRegtestShrincsPayment', secretKey });
  assert.equal(publicKey, '202122232425262728292a2b2c2d2e2f017bd5a63a0ec4689a6e7ab02a58182b070d7368ea55b5e417bf875eab1a7900');
  const job = { type: 'signRegtestShrincsPayment', secretKey, digest: sequence(32) } as const;
  const { signature } = await execute<{ signature: string }>(job);
  assert.equal(signature.length, 5777 * 2);
  assert.equal(createHash('sha256').update(Buffer.from(signature, 'hex')).digest('hex'),
    '3ef096a87043e7abd848e8f530bf3f8ba86d78c7923a4f5b8bdd94faaf586e0b');
  const verify = { type: 'verifyRegtestShrincsPayment', publicKey, digest: job.digest, signature } as const;
  assert.deepEqual(await execute(verify), { verified: true });
  assert.deepEqual(await execute({ ...verify, domain:'private-zksys' }), { verified: false });
  const zksys=await execute<{signature:string}>({...job, domain:'private-zksys'});
  assert.deepEqual(await execute({...verify,signature:zksys.signature,domain:'private-zksys'}),{verified:true});
  assert.deepEqual(await execute({...verify,signature:zksys.signature}),{verified:false});
  assert.deepEqual(await execute({ ...verify, digest: '00'.repeat(32) }), { verified: false });
  assert.deepEqual(await execute({ ...verify, signature: '00' + signature.slice(2) }), { verified: false });
  assert.throws(() => captureNativeSentryInput(JSON.stringify({ version: 1, kind: 'sentry', job: { ...job, counter: 0 } })));
});

test('only the isolated Guardian job spends the reserved zkSYS slot on its expected key', async () => {
  const secretKey = createHash('sha384').update('Pali mobile Guardian slot vector').digest('hex');
  const domain = 'private-zksys';
  const { publicKey } = await execute<{ publicKey: string }>({
    type: 'deriveRegtestShrincsPayment', secretKey, domain,
  });
  const digest = '45'.repeat(32);
  const job = {
    type: 'signGuardianFrame', secretKey, digest, reservedSlot: 0, expectedPublicKey: publicKey,
  } as const;
  const run = nativeSentryCryptoFixture({ ready: async () => undefined, isolated: () => execute });
  const { signature } = await run<{ signature: string }>(job, () => undefined);
  assert.match(signature, /^fe[0-9a-f]{1094}$/);
  const verify = { type: 'verifyRegtestShrincsPayment', digest, publicKey, signature } as const;
  assert.deepEqual(await execute({ ...verify, domain }), { verified: true });
  assert.deepEqual(await execute(verify), { verified: false });
  await assert.rejects(execute({ ...job, expectedPublicKey: '00'.repeat(48) }));
  for (const changes of [{ reservedSlot: 1 }, { domain }, { type: 'signRegtestShrincsPayment', domain }])
    assert.throws(() => captureNativeSentryInput(JSON.stringify({
      version: 1, kind: 'sentry', job: { ...job, ...changes },
    })));
});

test('exact production SDK worker performs real SHRINCS key validation, service and management signatures off the caller thread', async () => {
  let ticks = 0;
  const heartbeat = setInterval(() => ticks++, 5);
  const observed: string[] = [];
  try {
    const run: import('../../../source/wallet/sentryCryptoJobs.ts').RunSentryCrypto =
      async (job, check) => {
        check();
        const result = await execute(job);
        check();
        return result as never;
      };
    const executor = nativeSentryCryptoFixture({ ready: async () => undefined, isolated: () => run });
    assert.equal(
      await qualifyNativeSentryIsolated(new AbortController().signal, executor,
        (step, phase) => observed.push(`${step}:${phase}`)),
      executor
    );
    assert.deepEqual(observed, ['operator-import', 'service-sign', 'service-verify', 'owner-sign', 'owner-verify']
      .flatMap(step => [`${step}:started`, `${step}:completed`]));
    assert(
      ticks > 10,
      'caller event loop remains live while the actual SHRINCS work executes'
    );
  } finally {
    clearInterval(heartbeat);
  }
});

test('isolated qualification requires its observer before starting native work', async () => {
  let calls = 0;
  const executeNothing = async () => { calls++; throw new Error('must not execute'); };
  await assert.rejects(
    // @ts-expect-error Deliberately exercise a missing required observer at runtime.
    qualifyNativeSentryIsolated(new AbortController().signal, executeNothing),
    /SENTRY_ISOLATED_DIAGNOSTIC_REQUIRED/
  );
  assert.equal(calls, 0);
});

test('a failed isolated call leaves the exact started step without a completion label', async () => {
  const observed: string[] = [];
  await assert.rejects(qualifyNativeSentryIsolated(new AbortController().signal,
    async () => { throw new Error('SENTRY_EXECUTION_FAILED'); },
    (step, phase) => observed.push(`${step}:${phase}`)), /SENTRY_EXECUTION_FAILED/);
  assert.deepEqual(observed, ['operator-import:started']);
});

test('isolated protocol refuses untagged proof payloads, arbitrary jobs, extra authority fields and wrong-domain results', () => {
  const job: SentryCryptoJob = {
    type: 'import',
    role: 'operator', genesisHash: SENTRY_NETWORKS.mainnet.genesisHash,
    scheme: 'shrincs-sha256',
    secretKey: SECRET,
  };
  for (const value of [
    { version: 1, job },
    {
      version: 1,
      kind: 'sentry',
      job: { ...job, type: 'eval', script: 'private' },
    },
    {
      version: 1,
      kind: 'sentry',
      job: { ...job, workerUrl: 'https://outside.test' },
    },
    { version: true, kind: 'sentry', job },
    { version: 1, kind: 'proof', job },
  ])
    assert.throws(
      () => captureNativeSentryInput(JSON.stringify(value)),
      /SENTRY_EXECUTION_FAILED/
    );
  assert.throws(
    () => captureNativeSentryInput(' '.repeat(NATIVE_SENTRY_MESSAGE_LIMIT + 1)),
    /SENTRY_EXECUTION_FAILED/
  );
  for (const value of [
    { version: 1, id: ID, type: 'success', result: {} },
    { version: 1, kind: 'sentry', id: ID, type: 'error', error: SECRET },
    {
      version: 1,
      kind: 'sentry',
      id: ID,
      type: 'success',
      result: {
        role: 'owner',
        scheme: 'shrincs-sha256',
        secretKey: SECRET,
        publicKey: PUBLIC,
      },
    },
  ])
    assert.throws(
      () => readNativeSentryMessage(JSON.stringify(value), ID, job),
      /SENTRY_EXECUTION_FAILED/
    );
});

test('the worker budgets separate historical collateral only for management review', () => {
  const context = {
    chain: { genesisHash: '11'.repeat(32), era: 'pq-v4' },
    previousTransactions: ['00'.repeat(1_150_000)],
    registeredCollateralTransactionHex: '00'.repeat(950_000),
  };
  const envelope = (operation: string) => JSON.stringify({
    version: 1, kind: 'sentry', job: { type: 'reviewOperation', context, request: { operation } },
  });
  assert(envelope('updateRegistrar').length > NATIVE_SENTRY_MESSAGE_LIMIT);
  assert.equal(captureNativeSentryInput(envelope('updateRegistrar')).type, 'reviewOperation');
  assert.throws(() => captureNativeSentryInput(envelope('updateService')), /SENTRY_EXECUTION_FAILED/);
});

test('worker errors redact an invalid SHRINCS credential', async () => {
  await assert.rejects(
    execute({
      type: 'import',
      role: 'operator', genesisHash: SENTRY_NETWORKS.mainnet.genesisHash,
      scheme: 'shrincs-sha256',
      secretKey: '00'.repeat(48),
    }),
    { message: 'SENTRY_EXECUTION_FAILED' }
  );
});

test('termination drains a real SHRINCS worker before its held result is published', async () => {
  // First prove that the held result is real and publishable, then terminate
  // the same actual SDK job at that boundary. This does not claim mid-hash cancellation.
  for (const release of [true, false]) {
    const publicationGate = new SharedArrayBuffer(4);
    const worker = new Worker(
      new URL('./sentryCryptoWorkerThread.mjs', import.meta.url),
      { workerData: { publicationGate } }
    );
    const job: SentryCryptoJob = {
      type: 'import',
      role: 'operator', genesisHash: SENTRY_NETWORKS.mainnet.genesisHash,
      scheme: 'shrincs-sha256',
      secretKey: SECRET,
    };
    try {
      assert.deepEqual((await once(worker, 'message'))[0], { type: 'ready' });
      const messages = on(worker, 'message', { close: ['exit'] });
      worker.postMessage({ version: 1, kind: 'sentry', id: ID, job });
      let sdkStarted = false, held = false;
      for await (const [message] of messages) {
        if (message.type === 'started') continue;
        if (message.type === 'publication-held') {
          held = true;
          break;
        }
        const value = readNativeSentryMessage(JSON.stringify(message), ID, job);
        assert.equal(value.type, 'sdk-start');
        assert.equal(sdkStarted, false);
        sdkStarted = true;
      }
      assert.equal(sdkStarted, true);
      assert.equal(held, true);
      if (release) {
        const delivered = once(worker, 'message');
        Atomics.store(new Int32Array(publicationGate), 0, 1);
        Atomics.notify(new Int32Array(publicationGate), 0);
        const value = readNativeSentryMessage(JSON.stringify((await delivered)[0]), ID, job);
        assert(value.type === 'success');
        assert.deepEqual(value.result, { role: 'operator', scheme: 'shrincs-sha256', secretKey: SECRET, publicKey: PUBLIC });
      } else {
        const terminal: string[] = [];
        worker.on('message', (message) => {
          const value = readNativeSentryMessage(JSON.stringify(message), ID, job);
          if (value.type !== 'sdk-start') terminal.push(value.type);
        });
        await worker.terminate();
        assert.deepEqual(terminal, []);
      }
    } finally {
      await worker.terminate();
    }
  }
});


test('isolated Sentry validates a pinned PQ vote and returns the funding envelope', async () => {
  const chain = { era: 'pq-v4' as const, genesisHash: SENTRY_NETWORKS.mainnet.genesisHash };
  const signingBlock = { height: 1805, hash: '12345678'.repeat(8) };
  const node = { proTxHash: '33'.repeat(32), collateralOutpoint: { txid: '44'.repeat(32), vout: 1 } };
  const request: SentryGovernanceVoteRequest = {
    version: 1, chain, signingBlock, proposalHash: '22'.repeat(32), nodes: [node],
    signal: 'funding', outcome: 'yes', timestamp: 1700000000,
  };
  const context = { chain, signingBlock, now: request.timestamp, proposalHash: request.proposalHash,
    nodes: [{ ...node, valid: true as const, votingKeyVersion: 4, votingKeyActivatedHeight: 1700, ownerEnrolledHeight: 1650, ownerCommitment: '23'.repeat(32),
      votingKeyId: sentryP2MRRoot(chain.genesisHash, 'voting', VOTING_PUBLIC) }] };
  assert.deepEqual(await execute({ type: 'validateVote', request }), request);
  await assert.rejects(execute({ type: 'validateVote', request: { ...request,
    nodes: [{ ...node, ownerCommitment: '23'.repeat(32) }] } }));

  const result = await execute<SentryGovernanceVoteResponse>({ type: 'signVote', request, context,
    proTxHash: node.proTxHash, key: { role: 'voting', scheme: 'shrincs-sha256',
      publicKey: VOTING_PUBLIC, secretKey: SECRET } });
  const envelope = Buffer.from(result.voteSig, 'base64');
  assert.equal(envelope.length, 5900);
  assert.equal(envelope[0], 2);
  assert.equal(envelope[1], 1);
  assert.equal(envelope[74], 0xc4);
  assert.equal(envelope.subarray(75, 123).toString('hex'), VOTING_PUBLIC);
});

test('isolated owner master is network-bound and derives a separate successor', async () => {
  const genesisHash = SENTRY_NETWORKS.mainnet.genesisHash;
  const master = '55'.repeat(32) + Buffer.from(genesisHash, 'hex').reverse().toString('hex');
  const added = await execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>({
    type: 'importOwnerMaster', scheme: 'shrincs-sha256', secretKey: master, genesisHash,
  });
  assert.equal(added.ownerMaster, true);
  assert.equal(added.secretKey, master);
  await assert.rejects(execute({ type: 'importOwnerMaster', scheme: 'shrincs-sha256', secretKey: master, genesisHash: '22'.repeat(32) }));
  await assert.rejects(execute({ type: 'importOwnerMaster', scheme: 'shrincs-sha256', secretKey: master.slice(0, -2), genesisHash }));
  await assert.rejects(execute({ type: 'importOwnerMaster', scheme: 'shrincs-sha256', secretKey: '55'.repeat(32) + genesisHash, genesisHash }));
  const next = await execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>({
    type: 'deriveOwner', scheme: 'shrincs-sha256', secretKey: master, path: { proTxHash: '33'.repeat(32), keyVersion: 2, nonce: '66'.repeat(32) },
  });
  assert.notEqual(next.publicKey, added.publicKey);
  assert.equal(next.ownerMaster, undefined);
});

function withChecksum(hex: string) {
  const hash = (data: Uint8Array) => createHash('sha256').update(data).digest();
  return 'syspqkey2:' + hex + hash(hash(Buffer.from(hex, 'hex'))).subarray(0, 4).toString('hex');
}

test('isolated Sentry authenticates portable Core owner exports including retired addresses', async () => {
  const genesisHash = SENTRY_NETWORKS.testnet.genesisHash;
  const master = INITIAL_OWNER_RECORD.slice(120, -8);
  const base = INITIAL_OWNER_RECORD.slice(10, -8);
  const derived = DERIVED_OWNER_RECORD.slice(10, -8);
  const load = (secretKey: string, network: string = genesisHash) =>
    execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>(
      { type: 'importOwnerMaster', scheme: 'shrincs-sha256', secretKey, genesisHash: network });
  for (const record of [INITIAL_OWNER_RECORD, DERIVED_OWNER_RECORD, 'syspqkey2:' + INITIAL_OWNER_RECORD.slice(10).toUpperCase()]) {
    const key = await load(record);
    assert.equal(key.secretKey, master);
    assert.equal(key.publicKey, base.slice(14, 110));
    assert.equal(key.ownerMaster, true);
  }
  await assert.rejects(load(INITIAL_OWNER_RECORD, SENTRY_NETWORKS.mainnet.genesisHash));
  await assert.rejects(load(INITIAL_OWNER_RECORD.slice(0, -8) + '00000000'));
  await assert.rejects(load(INITIAL_OWNER_RECORD + 'ff'));
  for (const offset of [0, 4, 5, 6, 7, 55, 119, 151, 183, 187, 218]) {
    const bytes = Buffer.from(derived, 'hex');
    bytes[offset]! ^= 1;
    await assert.rejects(load(withChecksum(bytes.toString('hex'))));
  }
});

test('isolated SHRINCS restore keeps the verified Core derivation separate from the master', async () => {
  const vector = JSON.parse(readFileSync(new URL('../../../scripts/shrincs-dev/sentry-owner-core-vector.json', import.meta.url), 'utf8'));
  const { backup, retiredPathAndChecksum, opening } = vector;
  const restored = await execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>({
    type: 'importOwnerMaster', scheme: 'shrincs-sha256', genesisHash: SENTRY_NETWORKS.testnet.genesisHash,
    secretKey: backup.slice(0, -8) + retiredPathAndChecksum,
  });
  assert.equal(restored.publicKey, opening);
  assert.equal(restored.secretKey, backup.slice(120, -8));
  assert.equal(restored.initialOwnerOpened, true);
  assert.equal(restored.ownerBackupPath, retiredPathAndChecksum.slice(0, -8));
});

test('native Core owner import never restores compact signing after approval and reopen', async (t) => {
  // Exercise the production compare-and-swap journal with a disposable native slot.
  const slots = new Map<string, string>();
  const previousRequire = Object.getOwnPropertyDescriptor(globalThis, 'require');
  Object.defineProperty(globalThis, 'require', { configurable: true, value: (module: string) => {
    assert.equal(module, 'expo-modules-core');
    return { requireNativeModule(name: string) {
      assert.equal(name, 'PaliSentryCrypto');
      return {
        async readCompactSlot(key: string) { return slots.get(key) ?? null; },
        async compareCompactSlot(key: string, old: string | null, value: string) {
          if ((slots.get(key) ?? null) !== old) return false;
          slots.set(key, value);
          return true;
        },
      };
    } };
  } });
  t.after(() => {
    if (previousRequire) Object.defineProperty(globalThis, 'require', previousRequire);
    else Reflect.deleteProperty(globalThis, 'require');
  });
  const seed = 'synthetic Pali encryption passphrase';
  const vaultId = 'ab'.repeat(32);
  const network = 'testnet';
  const request = { intent: '52'.repeat(32), nonce: '54'.repeat(32) };
  const assertCurrent = () => {};
  const initialPayload = INITIAL_OWNER_RECORD.slice('syspqkey2:'.length, -8);
  for (const [name, record] of [['initial owner', INITIAL_OWNER_RECORD], ['retired owner', DERIVED_OWNER_RECORD]] as const) {
    await t.test(name, async () => {
      let slot: string | undefined;
      const read = () => slot === undefined ? undefined : readSentrySlot(slot, network, vaultId);
      const host: ISentryKeyVaultHost = {
        crypto: () => webcrypto as unknown as Crypto,
        read: async () => read(),
        write: async (_key, expected, value, check) => {
          check();
          assert.deepEqual(read(), expected);
          slot = JSON.stringify(value);
        },
      };
      const openManager = () => createNativeSentryKeyManagement({
        assertCurrent, async authenticate() {}, derivePublicKey: async () => assert.fail('wrong signer'),
        lifetime: new AbortController().signal, network, readSeed: async () => seed,
        run: async operation => operation(), runCrypto: async (job, check) => { check(); return execute(job); },
        vaultHost: host, vaultId, readSettings: async () => undefined, writeSettings: async () => {},
      });

      const manager = openManager();
      try {
        const preview = await manager.prepareImport('Delegated node | ' + record, 'owner', 'shrincs-sha256', true);
        assert.equal(preview.keys[0]?.ownerMaster, true);
        assert.equal(Object.hasOwn(preview.keys[0]!, 'initialOwnerOpened'), false);
        assert.equal(slot, undefined);
        await manager.confirmImport(preview);
      } finally {
        manager.dispose();
      }

      const reopened = openManager();
      try {
        const keys = await reopened.list();
        assert.equal(keys.length, 1);
        const vault = createSentryKeyVault(host);
        const key = await vault.loadSentryKey({ id: keys[0]!.id, vaultId, network, seed, assertCurrent });
        assert.equal(key.secretKey, initialPayload.slice(110, 238));
        assert.equal(key.publicKey, initialPayload.slice(14, 110));
        const claim = () => vault.ownerDisclosure(vaultId, network, key.publicKey, request, true, assertCurrent);
        const before = slot;
        await assert.rejects(claim(), /disclosed its live key/);
        assert.equal(slot, before);
      } finally {
        reopened.dispose();
      }
    });
  }
});

test('a Core voting backup imports only the role seed for its selected network', async () => {
  const genesisHash = SENTRY_NETWORKS.testnet.genesisHash;
  const genesis = Buffer.from(genesisHash, 'hex').reverse();
  const master = Buffer.alloc(32, 0x53);
  const seed = createHmac('sha512', master).update('SYS_WALLET_SHRINCS_VOTE_V1').update(genesis).digest().subarray(0,48);
  const job = { type: 'import', role: 'voting', scheme: 'shrincs-sha256', genesisHash } as const;
  const key = await execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>({ ...job, secretKey: seed.toString('hex') });
  const secretKey = withChecksum('5350514b020201' + key.publicKey + master.toString('hex') + genesis.toString('hex'));
  assert.deepEqual(await execute({ ...job, secretKey }), key);
  await assert.rejects(execute({ ...job, secretKey, role: 'operator' }));
  await assert.rejects(execute({ ...job, secretKey, genesisHash: SENTRY_NETWORKS.mainnet.genesisHash }));
  await assert.rejects(execute({ ...job, secretKey: secretKey.slice(0, -8) + '00000000' }));
});

test('Core cold backup stays network-bound and encrypted after a mobile Sentry restart', async () => {
  const { sentryKeyPublicIdentity } = await import('../../../source/shared/sentryKeyIdentity.ts');
  const { shrincsCollateralOpening, sentryP2MRAddress } = await import('@sidhujag/sysweb3-sentry/p2mr');
  const seed = 'synthetic cold test wallet';
  const vaultId = 'ac'.repeat(32);
  const network = 'testnet';
  const assertCurrent = () => {};
  const genesisHash = SENTRY_NETWORKS[network].genesisHash;
  const genesis = Buffer.from(genesisHash, 'hex').reverse();
  const master = Buffer.alloc(32, 0x27);
  const secret = createHmac('sha512', master).update('SYS_WALLET_SHRINCS_COLD_V1').update(genesis).digest().subarray(0, 48).toString('hex');
  const job = { type: 'import', role: 'collateral', scheme: 'shrincs-sha256', genesisHash } as const;
  const raw = await execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>({ ...job, secretKey: secret });
  for (const binding of [undefined, '37'.repeat(32)]) {
    const secretKey = withChecksum('5350514b020204' + raw.publicKey + master.toString('hex') + genesis.toString('hex') + (binding || ''));
    const imported = await execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>({ ...job, secretKey });
    assert.equal(imported.bootstrapOwnerRoot, binding);
    assert.equal(imported.secretKey, secret);
    await assert.rejects(execute({ ...job, secretKey, role: 'voting' }));
    await assert.rejects(execute({ ...job, secretKey, genesisHash: SENTRY_NETWORKS.mainnet.genesisHash }));
    await assert.rejects(execute({ ...job, secretKey: secretKey.slice(0, -8) + '00000000' }));
    const digest = 'b2'.repeat(32);
    const collateralAddress = sentryKeyPublicIdentity({ ...imported, network });
    const cold = {type: 'signColdCollateral', network, digest, collateralAddress, key:imported} as const;
    const { signature } = await execute<{signature:string}>(cold);
    assert.equal(signature.length, 11554);
    const verify = {type:'verifyColdCollateral',publicKey:imported.publicKey,digest,signature} as const;
    assert.deepEqual(await execute(verify), {verified:true});
    assert.deepEqual(await execute({...verify,digest:'c3'.repeat(32)}), {verified:false});
    await assert.rejects(execute({...cold,network:'mainnet'}));
    await assert.rejects(execute({...cold,key:{...imported,role:'voting'}}));
    let slot: string | undefined;
    const read = () => slot === undefined ? undefined : readSentrySlot(slot, network, vaultId);
    const host: ISentryKeyVaultHost = {
      crypto: () => webcrypto as unknown as Crypto,
      read: async () => read(),
      write: async (_key, expected, value, check) => {
        check();
        assert.deepEqual(read(), expected);
        slot = JSON.stringify(value);
      },
    };
    const openManager = () => createNativeSentryKeyManagement({
      assertCurrent, async authenticate() {}, derivePublicKey: async () => assert.fail('wrong signer'),
      lifetime: new AbortController().signal, network, readSeed: async () => seed,
      run: async operation => operation(), runCrypto: async (job, check) => { check(); return execute(job); },
      vaultHost: host, vaultId, readSettings: async () => undefined, writeSettings: async () => {},
    });

    const manager = openManager();
    const preview = await manager.prepareImport('Sentry | ' + secretKey, job.role, job.scheme);
    const root = shrincsCollateralOpening(genesisHash, raw.publicKey, binding).root;
    assert.equal(sentryKeyPublicIdentity({ ...preview.keys[0]!, network }), sentryP2MRAddress(root, 'tsys'));
    assert(!JSON.stringify(preview).includes(secret));
    assert.equal(slot, undefined);
    await manager.confirmImport(preview);
    manager.dispose();
    assert(!String(slot).includes(secret));
    assert(!String(slot).includes(master.toString('hex')));
    const reopened = openManager();
    try {
      const [summary] = await reopened.list();
      assert.equal(summary!.bootstrapOwnerRoot, binding);
      assert.equal(sentryKeyPublicIdentity(summary!), sentryP2MRAddress(root, 'tsys'));
      const load = () => createSentryKeyVault(host).loadSentryKey({ id: summary!.id, vaultId, network, seed, assertCurrent });
      assert.deepEqual(await load(), imported);
      const altered = JSON.parse(String(slot));
      altered.keys[0].summary.bootstrapOwnerRoot = 'c5'.repeat(32);
      slot = JSON.stringify(altered);
      await assert.rejects(load());
    } finally {
      reopened.dispose();
    }
  }
});
