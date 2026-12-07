import {
  eraseNativeSentryInput,
  readNativeSentryMessage,
} from './nativeSentryProtocol.ts';
import type { SentryCryptoJob } from '../../wallet/sentryCryptoJobs.ts';
export function startSentryCryptoWorker(
  makeWorker: () => Worker,
  id: string,
  job: SentryCryptoJob,
  respond: (message: any) => void
) {
  const error = { version: 1, kind: 'sentry', id, type: 'error' };
  let worker: Worker | undefined;
  let active = true;
  let retired = false;
  const finish = (message?: unknown) => {
    if (!active) return retired;
    active = false;
    clearTimeout(timeout);
    try {
      worker?.terminate();
      retired = true;
    } catch {
      // The native watchdog closes the document if worker retirement fails.
      return false;
    }
    if (message) respond(message);
    return true;
  };
  const timeout = setTimeout(() => finish(error), 120000);
  let sdkStarted = false;
  try {
    worker = makeWorker();
    worker.onmessage = (event) => {
      if (!active) return;
      if (event.data?.type !== 'sdk-start') {
        finish(event.data);
        return;
      }
      try {
        const message = readNativeSentryMessage(
          JSON.stringify(event.data),
          id,
          job
        );
        if (sdkStarted) throw new Error();
        sdkStarted = true;
        respond(message);
      } catch {
        finish(error);
      }
    };
    worker.onerror = () => finish(error);
    worker.postMessage({ version: 1, kind: 'sentry', id, job });
  } catch {
    finish(error);
  } finally {
    eraseNativeSentryInput(job);
  }
  return Object.freeze({ cancel: () => finish() });
}
