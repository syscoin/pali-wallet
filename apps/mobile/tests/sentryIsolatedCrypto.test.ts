import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { createNativeSentryKeyManagement } from '../src/custody/sentryKeyManagement.ts';
import { createSentryKeyVault, type ISentryKeyVaultHost, type ISentryKeyStore } from '../../../source/wallet/sentryKeyVault.ts';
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
} from '../../../source/scripts/privacyProver/nativeSentryProtocol.ts';
import type {
  SentryCryptoJob,
  SentryCryptoResult,
} from '../../../source/wallet/sentryCryptoJobs.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const SECRET = '37'.repeat(48) + 'df7468cb62f0ff4e6ec27cbe18019216';
const PUBLIC = '37'.repeat(16) + 'df7468cb62f0ff4e6ec27cbe18019216';
async function execute<T extends SentryCryptoResult>(
  job: SentryCryptoJob
): Promise<T> {
  const worker = new Worker(
    new URL('./sentryCryptoWorkerThread.mjs', import.meta.url)
  );
  try {
    assert.deepEqual((await once(worker, 'message'))[0], { type: 'ready' });
    let sdkStarted = false;
    const result = new Promise<T>((resolve, reject) => {
      worker.on('error', reject);
      worker.on('message', (message) => {
        if (message.type === 'started') return;
        try {
          const value = readNativeSentryMessage(
            JSON.stringify(message),
            ID,
            job
          );
          if (value.type === 'sdk-start') {
            assert.equal(sdkStarted, false);
            sdkStarted = true;
            return;
          }
          if (value.type !== 'success')
            throw new Error('SENTRY_EXECUTION_FAILED');
          assert.equal(sdkStarted, true);
          resolve(value.result as T);
        } catch (error) {
          reject(error);
        }
      });
    });
    worker.postMessage({ version: 1, kind: 'sentry', id: ID, job });
    return await result;
  } finally {
    await worker.terminate();
  }
}

test('exact production SDK worker performs real SHAKE key validation, service and management signatures off the caller thread', async () => {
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
      'caller event loop remains live while the actual SHAKE work executes'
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
    role: 'operator',
    scheme: 'slh-dsa-shake-128s',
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
        scheme: 'slh-dsa-shake-128s',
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

test('worker errors redact an inconsistent complete raw SHAKE key', async () => {
  await assert.rejects(
    execute({
      type: 'import',
      role: 'operator',
      scheme: 'slh-dsa-shake-128s',
      secretKey: SECRET.slice(0, -2) + '00',
    }),
    { message: 'SENTRY_EXECUTION_FAILED' }
  );
});

test('termination drains a real SHAKE worker before its held result is published', async () => {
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
      role: 'operator',
      scheme: 'slh-dsa-shake-128s',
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
        assert.deepEqual(value.result, { role: 'operator', scheme: 'slh-dsa-shake-128s', secretKey: SECRET, publicKey: PUBLIC });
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
  const chain = { era: 'pq-v4' as const, genesisHash: '11'.repeat(32) };
  const signingBlock = { height: 1805, hash: '12345678'.repeat(8) };
  const node = { proTxHash: '33'.repeat(32), collateralOutpoint: { txid: '44'.repeat(32), vout: 1 } };
  const request: SentryGovernanceVoteRequest = {
    version: 1, chain, signingBlock, proposalHash: '22'.repeat(32), nodes: [node],
    signal: 'funding', outcome: 'yes', timestamp: 1700000000,
  };
  const context = { chain, signingBlock, now: request.timestamp, proposalHash: request.proposalHash,
    nodes: [{ ...node, valid: true as const, votingKeyVersion: 4, votingKeyActivatedHeight: 1700, ownerEnrolledHeight: 1650,
      votingKeyId: sentryP2MRRoot(chain.genesisHash, 'voting', PUBLIC) }] };
  assert.deepEqual(await execute({ type: 'validateVote', request }), request);
  const result = await execute<SentryGovernanceVoteResponse>({ type: 'signVote', request, context,
    proTxHash: node.proTxHash, key: { role: 'voting', scheme: 'slh-dsa-shake-128s',
      publicKey: PUBLIC, secretKey: SECRET } });
  const envelope = Buffer.from(result.voteSig, 'base64');
  assert.equal(envelope.length, 7963);
  assert.equal(envelope[0], 1);
  assert.equal(envelope[1], 1);
  assert.equal(envelope[74], 0xc2);
  assert.equal(envelope.subarray(75, 107).toString('hex'), PUBLIC);
});

test('isolated owner master is network-bound and derives a separate successor', async () => {
  const genesisHash = '01234567'.repeat(8);
  const master = '55'.repeat(32) + Buffer.from(genesisHash, 'hex').reverse().toString('hex');
  const added = await execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>({
    type: 'importOwnerMaster', secretKey: master, genesisHash,
  });
  assert.equal(added.ownerMaster, true);
  assert.equal(added.secretKey, master);
  await assert.rejects(execute({ type: 'importOwnerMaster', secretKey: master, genesisHash: '22'.repeat(32) }));
  await assert.rejects(execute({ type: 'importOwnerMaster', secretKey: master.slice(0, -2), genesisHash }));
  await assert.rejects(execute({ type: 'importOwnerMaster', secretKey: '55'.repeat(32) + genesisHash, genesisHash }));
  const next = await execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>({
    type: 'deriveOwner', secretKey: master, path: { proTxHash: '33'.repeat(32), keyVersion: 2, nonce: '66'.repeat(32) },
  });
  assert.notEqual(next.publicKey, added.publicKey);
  assert.equal(next.ownerMaster, undefined);
});

test('isolated Sentry authenticates portable Core owner exports including retired addresses', async () => {
  const genesisHash = SENTRY_NETWORKS.testnet.genesisHash;
  const master = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join('') +
    Buffer.from(genesisHash, 'hex').reverse().toString('hex');
  const base = INITIAL_OWNER_RECORD.slice(10, -8);
  const derived = DERIVED_OWNER_RECORD.slice(10, -8);
  const withChecksum = (hex: string) => {
    const hash = (data: Uint8Array) => createHash('sha256').update(data).digest();
    return 'syspqkey1:' + hex + hash(hash(Buffer.from(hex, 'hex'))).subarray(0, 4).toString('hex');
  };
  const load = (secretKey: string, network: string = genesisHash) =>
    execute<import('../../../source/wallet/sentryKeyVault.ts').SentryAuthorityKey>(
      { type: 'importOwnerMaster', secretKey, genesisHash: network });
  for (const record of [INITIAL_OWNER_RECORD, withChecksum(base + '01'), DERIVED_OWNER_RECORD,
    withChecksum(derived.slice(0, -2)), 'syspqkey1:' + INITIAL_OWNER_RECORD.slice(10).toUpperCase()]) {
    const key = await load(record);
    assert.equal(key.secretKey, master);
    assert.equal(key.publicKey, base.slice(14, 78));
    assert.equal(key.ownerMaster, true);
  }
  await assert.rejects(load(INITIAL_OWNER_RECORD, SENTRY_NETWORKS.mainnet.genesisHash));
  await assert.rejects(load(INITIAL_OWNER_RECORD.slice(0, -8) + '00000000'));
  await assert.rejects(load(INITIAL_OWNER_RECORD + 'ff'));
  for (const offset of [0, 4, 5, 6, 7, 39, 103, 135, 167, 171, 203]) {
    const bytes = Buffer.from(derived, 'hex');
    bytes[offset]! ^= 1;
    await assert.rejects(load(withChecksum(bytes.toString('hex'))));
  }
});

test('native import stores the canonical owner master from a Core record after approval', async () => {
  const seed = 'synthetic Pali encryption passphrase';
  const vaultId = 'ab'.repeat(32);
  let stored: ISentryKeyStore | undefined;
  const host: ISentryKeyVaultHost = {
    crypto: () => webcrypto as unknown as Crypto,
    read: async () => stored,
    write: async (_key, expected, value, check) => {
      check();
      assert.equal(stored, expected);
      stored = value;
    },
  };
  const manager = createNativeSentryKeyManagement({
    assertCurrent() {}, async authenticate() {}, derivePublicKey: async () => assert.fail('wrong signer'),
    lifetime: new AbortController().signal, network: 'testnet', readSeed: async () => seed,
    run: async operation => operation(), runCrypto: async (job, check) => { check(); return execute(job); },
    vaultHost: host, vaultId, readSettings: async () => undefined, writeSettings: async () => {},
  });
  try {
    const preview = await manager.prepareImport('Delegated node | ' + DERIVED_OWNER_RECORD, 'owner', 'slh-dsa-shake-128s', true);
    assert.equal(preview.keys[0]?.ownerMaster, true);
    assert.equal(stored, undefined);
    const [added] = await manager.confirmImport(preview);
    const key = await createSentryKeyVault(host).loadSentryKey({
      id: added!.id, vaultId, network: 'testnet', seed, assertCurrent() {},
    });
    assert.equal(key.secretKey, INITIAL_OWNER_RECORD.slice(10 + 78, 10 + 206));
    assert.equal(key.publicKey, INITIAL_OWNER_RECORD.slice(10 + 14, 10 + 78));
  } finally {
    manager.dispose();
  }
});
