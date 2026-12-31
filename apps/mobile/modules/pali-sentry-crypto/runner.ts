import { assertSynchronousEvmFeeGuard } from '../../../../source/shared/evmFeeGuard.ts';
import {
  captureNativeSentryInput,
  eraseNativeSentryInput,
  readNativeSentryMessage,
} from '../../../../source/scripts/sentryCrypto/nativeSentryProtocol.ts';
import type {
  SentryCryptoJob,
  SentryCryptoResult,
} from '../../../../source/wallet/sentryCryptoJobs.ts';
import { nativeBridgeExecutionError, nativeExecutionError, recordNativeExecutionTiming } from '../../../../source/scripts/sentryCrypto/nativeExecutionDiagnostic.ts';

type SentryJobOptions = Readonly<{ assertCurrent(): void; signal?: AbortSignal }>;

interface NativeSentryContext {
  runSentry(id: string, input: string): Promise<string>;
  close(): void;
  dispose(): Promise<void>;
  addListener(
    event: 'progress',
    listener: (json: string) => void
  ): { remove(): void };
}
export interface NativeSentryModule {
  readonly isIosSimulator?: boolean;
  createHost(): NativeSentryContext;
}
let active = false;
let retirementFailed = false;

/** No waiting queue retains private inputs. Both JS and native hold admission through disposal. */
export async function runSentryJob<T extends SentryCryptoResult>(
  native: NativeSentryModule,
  original: SentryCryptoJob,
  options: SentryJobOptions
): Promise<T> {
  const assertCurrent = () =>
    assertSynchronousEvmFeeGuard(options.assertCurrent);
  assertCurrent();
  if (options.signal?.aborted)
    throw new Error('SENTRY_EXECUTION_CANCELLED');
  if (active) throw new Error('SENTRY_EXECUTION_BUSY');
  if (retirementFailed) throw new Error('SENTRY_EXECUTION_UNAVAILABLE');
  active = true;
  let context: NativeSentryContext | undefined;
  let subscription: { remove(): void } | undefined;
  let job: SentryCryptoJob | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let revoked = false;
  let sdkStarted = false;
  let nativeStartedAt: number | undefined, sdkStartedAt: number | undefined;
  let revocationError = new Error('SENTRY_EXECUTION_CANCELLED');
  let result: T;
  let rejectRevoked: (error: Error) => void = () => undefined;
  const cancellation = new Promise<never>((_resolve, reject) => {
    rejectRevoked = reject;
  });
  // Attach a handler before any synchronous native callback can revoke authority.
  void cancellation.catch(() => undefined);
  const revoke = (error: Error) => {
    if (revoked) return;
    revoked = true;
    revocationError = error;
    try {
      context?.close();
    } catch {
      retirementFailed = true;
    }
    rejectRevoked(revocationError);
  };
  const externalAbort = () =>
    revoke(new Error('SENTRY_EXECUTION_CANCELLED'));
  try {
    job = captureNativeSentryInput(JSON.stringify({ version: 1, kind: 'sentry', job: original }));
    const id = crypto.randomUUID();
    assertCurrent();
    if (options.signal?.aborted)
      throw new Error('SENTRY_EXECUTION_CANCELLED');
    try { nativeStartedAt = performance.now(); } catch { /* Diagnostic only. */ }
    context = native.createHost();
    options.signal?.addEventListener('abort', externalAbort, { once: true });
    if (options.signal?.aborted) externalAbort();
    const check = () => {
      if (revoked) throw revocationError;
      assertCurrent();
    };
    subscription = context.addListener('progress', (json) => {
      try {
        check();
        const message = readNativeSentryMessage(json, id, job!);
        if (message.type !== 'sdk-start' || sdkStarted)
          throw new Error('SENTRY_EXECUTION_FAILED');
        sdkStarted = true;
        try { sdkStartedAt = performance.now(); } catch { /* Diagnostic only. */ }
      } catch {
        revoke(new Error('SENTRY_EXECUTION_FAILED'));
      }
    });
    poll = setInterval(() => {
      try {
        check();
      } catch {
        revoke(new Error('SENTRY_EXECUTION_CANCELLED'));
      }
    }, 250);
    timer = setTimeout(() => revoke(nativeExecutionError('SENTRY_EXECUTION_CANCELLED', { nativeExecutionCode: sdkStarted ? 'sdk-job-timeout' : 'job-timeout' })), 120000);
    check();
    const pending = context.runSentry(id, JSON.stringify({ version: 1, kind: 'sentry', job })).catch(error => {
      throw nativeBridgeExecutionError('SENTRY_EXECUTION_FAILED', error);
    });
    eraseNativeSentryInput(job);
    const json = await Promise.race([pending, cancellation]);
    check();
    let message: ReturnType<typeof readNativeSentryMessage>;
    try {
      message = readNativeSentryMessage(json, id, job);
    } catch {
      throw nativeExecutionError('SENTRY_EXECUTION_FAILED', { nativeExecutionCode: 'invalid-reply' });
    }
    if (message.type !== 'success')
      throw nativeExecutionError('SENTRY_EXECUTION_FAILED', {
        nativeExecutionCode: message.type === 'error' ? 'worker-error' : 'invalid-reply',
      });
    result = message.result as T;
  } catch (error) {
    if (revoked) throw recordNativeExecutionTiming(revocationError, nativeStartedAt, sdkStartedAt);
    throw recordNativeExecutionTiming(nativeExecutionError('SENTRY_EXECUTION_FAILED', error), nativeStartedAt, sdkStartedAt);
  } finally {
    clearTimeout(timer);
    clearInterval(poll);
    revoked = true;
    options.signal?.removeEventListener('abort', externalAbort);
    try {
      subscription?.remove();
    } catch {
      /* Authority is already revoked. */
    }
    eraseNativeSentryInput(job);
    try {
      try {
        context?.close();
      } finally {
        await context?.dispose();
      }
    } catch (error) {
      retirementFailed = true;
      throw recordNativeExecutionTiming(
        nativeBridgeExecutionError('SENTRY_EXECUTION_UNAVAILABLE', error),
        nativeStartedAt,
        sdkStartedAt
      );
    } finally {
      active = false;
    }
  }
  assertCurrent();
  if (options.signal?.aborted)
    throw new Error('SENTRY_EXECUTION_CANCELLED');
  return result;
}
