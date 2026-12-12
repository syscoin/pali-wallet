import type {
  SentryCryptoJob,
  SentryCryptoResult,
} from '../../wallet/sentryCryptoJobs';

let active: Worker | undefined;

/** Background pages can own a dedicated worker directly. MV3 uses its offscreen document. */
export function runBackgroundPaymentWorker<T extends SentryCryptoResult>(
  job: SentryCryptoJob,
  assertCurrent: () => void
): Promise<T> {
  assertCurrent();
  if (
    job.type !== 'signPayment' &&
    job.type !== 'deriveRegtestShrincsPayment' &&
    job.type !== 'signRegtestShrincsPayment' &&
    job.type !== 'verifyRegtestShrincsPayment'
  )
    throw new Error('Expected a P2MR payment job');
  if (active) throw new Error('A P2MR payment signature is in progress');
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL('../../scripts/sentry/worker.ts', import.meta.url)
    );
    active = worker;
    const finish = () => {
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
      () => cancel(new Error('P2MR payment signing timed out')),
      150000
    );
    worker.onmessage = ({ data }) => {
      finish();
      try {
        assertCurrent();
        if (!data?.success || !data.result)
          throw new Error('P2MR payment signing failed');
        resolve(data.result);
      } catch (error) {
        reject(error);
      }
    };
    worker.onerror = worker.onmessageerror = () =>
      cancel(new Error('P2MR payment signing failed'));
    try {
      worker.postMessage({ job });
    } catch (error) {
      cancel(error);
    }
  });
}
