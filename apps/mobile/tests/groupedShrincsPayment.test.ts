import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captureNativeSentryInput,
  readNativeSentryMessage,
} from '../../../source/scripts/sentryCrypto/nativeSentryProtocol.ts';
import { execute } from './fixtures/sentryWorker.ts';
import { nativeSentryCryptoFixture } from './fixtures/nativeSentryCrypto.ts';

const ID = '00000000-0000-4000-8000-000000000001';

test('mobile public payment groups stay isolated, ordered and derive-only', async () => {
  const seeds = ['11', '22', '33', '44'].map(byte => byte.repeat(48));
  const job = { type: 'deriveFourShrincsPaymentKeys' as const, secretKey: seeds.join('') };
  const run = nativeSentryCryptoFixture({ ready: async () => {}, isolated: () => execute });
  const keys: string[] = [];
  for (const secretKey of seeds)
    keys.push((await execute<{ publicKey: string }>({ type: 'deriveRegtestShrincsPayment', secretKey })).publicKey);
  assert.deepEqual(await run(job, () => {}), { publicKey: keys.join('') });
  for (const extra of [{ secretKey: seeds[0] }, { digest: '00'.repeat(32) }, { domain: 'private-zksys' }])
    assert.throws(() => captureNativeSentryInput(JSON.stringify({ version: 1, kind: 'sentry', job: { ...job, ...extra } })));
  assert.throws(() => readNativeSentryMessage(JSON.stringify({
    version: 1, kind: 'sentry', id: ID, type: 'success', result: { publicKey: keys[0] },
  }), ID, job));
});
