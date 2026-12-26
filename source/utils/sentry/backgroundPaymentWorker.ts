import { createSentryWorker } from '../../scripts/sentry/createWorker';

import type {
  SentryCryptoJob,
  SentryCryptoResult,
} from '../../wallet/sentryCryptoJobs';

let active: Worker | undefined;

const sentryJobs = new Set<SentryCryptoJob['type']>([
  'signColdCollateral',
  'verifyColdCollateral',
  'deriveOwner',
  'importOwnerMaster',
  'import',
  'reviewOperation',
  'verifyFee',
  'sign',
  'signManagement',
  'validateVote',
  'reviewVote',
  'votingIdentities',
  'signVote',
]);

// The separate private profile has payment authority only.
export function runBackgroundPaymentWorker<T extends SentryCryptoResult>(
  job: SentryCryptoJob,
  assertCurrent: () => void
): Promise<T> {
  return runBackgroundSentryWorker<T>(job, assertCurrent);
}

/** The Firefox event page owns the same single-use worker as the Chrome offscreen document. */
export function runBackgroundSentryWorker<T extends SentryCryptoResult>(
  job: SentryCryptoJob,
  assertCurrent: () => void,
  session?: AbortSignal
): Promise<T> {
  assertCurrent();
  const sentry = session && sentryJobs.has(job.type);
  const label = sentry ? 'Sentry' : 'P2MR payment';
  if (
    !sentry &&
    job.type !== 'deriveRegtestShrincsPayment' &&
    job.type !== 'signRegtestShrincsPayment' &&
    job.type !== 'verifyRegtestShrincsPayment'
  )
    throw new Error('Unsupported background signing job');
  const retired = () =>
    new Error('Signing cancelled because the wallet session changed');
  if (session?.aborted) throw retired();
  if (active) throw new Error(`A ${label} signature is in progress`);
  return new Promise((resolve, reject) => {
    const worker = createSentryWorker();
    active = worker;
    const abort = () => cancel(retired());
    const finish = () => {
      session?.removeEventListener('abort', abort);
      if (active === worker) active = undefined;
      clearInterval(poll);
      clearTimeout(timeout);
      worker.terminate();
    };
    const cancel = (error: unknown) => {
      finish();
      reject(error);
    };
    const poll = setInterval(() => {
      try {
        assertCurrent();
      } catch (error) {
        cancel(error);
      }
    }, 250);
    const timeout = setTimeout(
      () => cancel(new Error(`${label} signing timed out`)),
      150000
    );
    session?.addEventListener('abort', abort);
    worker.onmessage = ({ data }) => {
      finish();
      try {
        assertCurrent();
        if (data?.success !== true || !data.result)
          throw new Error(`${label} signing failed`);
        resolve(data.result);
      } catch (error) {
        reject(error);
      }
    };
    worker.onerror = worker.onmessageerror = () =>
      cancel(new Error(`${label} signing failed`));
    try {
      worker.postMessage({ job });
    } catch (error) {
      cancel(sentry ? new Error('Sentry signing failed') : error);
    }
  });
}
