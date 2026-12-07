import { SENTRY_CRYPTO_JOB } from './nativeJobId.ts';
import {
  captureNativeSentryInput,
  eraseNativeSentryInput,
  readNativeSentryMessage,
} from './nativeSentryProtocol.ts';
import { startSentryCryptoWorker } from './workerHost';
import type { SentryCryptoJob } from '../../wallet/sentryCryptoJobs.ts';

/** The isolated native document owns one SDK operation for its lifetime. */
export function createNativeSentryPage(
  id: string,
  send: (json: string) => void,
  makeWorker: () => Worker
) {
  if (!SENTRY_CRYPTO_JOB.test(id)) throw new Error('SENTRY_EXECUTION_FAILED');
  let started = false;
  let disposed = false;
  let terminal = false;
  let sentry: SentryCryptoJob | undefined;
  let job: ReturnType<typeof startSentryCryptoWorker> | undefined;
  const emit = (message: object) =>
    send(JSON.stringify({ version: 1, id, ...message }));
  return Object.freeze({
    ready() {
      emit({ type: 'ready' });
    },
    startSentry(requestId: string, json: string) {
      if (disposed || started || requestId !== id) return;
      started = true;
      try {
        sentry = captureNativeSentryInput(json);
        job = startSentryCryptoWorker(makeWorker, id, sentry, (message) => {
          if (disposed || terminal) return;
          try {
            const result = readNativeSentryMessage(
              JSON.stringify(message),
              id,
              sentry!
            );
            if (result.type === 'disposed') throw new Error();
            terminal = result.type !== 'sdk-start';
            send(JSON.stringify(result));
          } catch {
            terminal = true;
            if (job?.cancel()) emit({ kind: 'sentry', type: 'error' });
          }
        });
      } catch {
        terminal = true;
        emit({ kind: 'sentry', type: 'error' });
      }
    },
    cancelSentry(requestId: string) {
      if (requestId !== id || disposed) return;
      disposed = true;
      const retired = job ? job.cancel() : true;
      eraseNativeSentryInput(sentry);
      if (retired) emit({ kind: 'sentry', type: 'disposed' });
    },
  });
}
