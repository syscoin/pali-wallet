import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { readNativeSentryMessage } from '../../../../source/scripts/privacyProver/nativeSentryProtocol.ts';
import type { SentryCryptoJob, SentryCryptoResult } from '../../../../source/wallet/sentryCryptoJobs.ts';

const ID = '00000000-0000-4000-8000-000000000001';
export async function execute<T extends SentryCryptoResult>(
  job: SentryCryptoJob
): Promise<T> {
  const worker = new Worker(
    new URL('../sentryCryptoWorkerThread.mjs', import.meta.url)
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
