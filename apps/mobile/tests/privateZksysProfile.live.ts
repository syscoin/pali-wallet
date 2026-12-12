// Invoked by the private app journey against a fresh local operator node.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import {
  pairPrivateProfile,
  unlockPrivateProfile,
} from '../../../source/wallet/privateZksysProfile.ts';
import type {
  SentryCryptoJob,
  SentryCryptoResult,
} from '../../../source/wallet/sentryCryptoJobs.ts';
import { execute } from './fixtures/sentryWorker.ts';
import { createSentryCryptoExecutor } from '../src/crypto/sentryCryptoExecutor.ts';
const data = JSON.parse(readFileSync(0, 'utf8'));
const run = createSentryCryptoExecutor(
  async () => {
    throw Error('An isolated mobile worker was required');
  },
  async <T extends SentryCryptoResult>(
    job: SentryCryptoJob,
    current: () => void
  ) => {
    current();
    const result = await execute<T>(job);
    current();
    return result;
  }
);
const host = {
  crypto: webcrypto as unknown as Crypto,
  fetch,
  run,
  current() {},
};
const account = await unlockPrivateProfile(host, data.password, data.backup);
try {
  assert.equal(account.sender, data.genesis.sender);
  const independentlyPaired = pairPrivateProfile(
    host,
    account,
    JSON.stringify(data.genesis),
    data.port,
    data.key
  );
  const racingHost = {
    ...host,
    fetch: async (input: RequestInfo | URL, options?: RequestInit) => {
      const response = await fetch(input, options);
      if (
        JSON.parse(String(options?.body)).method === 'zks_sendPrivatePayment' &&
        response.ok
      ) {
        const successor = await independentlyPaired.review(
          data.recipient,
          '104'
        );
        assert.equal(successor.summary.rotation, 3);
        const receipt = await successor.confirm();
        assert.equal(receipt.rotation, 4);
        assert.equal(receipt.success, true);
        console.log(JSON.stringify(receipt));
      }
      return response;
    },
  };
  const operator = pairPrivateProfile(
    racingHost,
    account,
    JSON.stringify(data.genesis),
    data.port,
    data.key
  );
  const review = await operator.review(data.recipient, '103');
  assert.equal(review.summary.rotation, 2);
  assert.equal(review.summary.signatureBytes,5777);
  const receipt = await review.confirm();
  assert.equal(receipt.rotation, 3);
  assert.equal(receipt.success, true);
  console.log(JSON.stringify(receipt));
} finally {
  account.close();
}
