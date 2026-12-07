import type { RunSentryCrypto } from '../../../../source/wallet/sentryCryptoJobs.ts';
import { assertSynchronousEvmFeeGuard } from '../../../../source/shared/evmFeeGuard.ts';
import { nativeExecutionError } from '../../../../source/scripts/sentryCrypto/nativeExecutionDiagnostic.ts';

/** Only the fixed pinned SDK dispatcher runs in the same isolated asset host. */
export const runNativeSentryCrypto: RunSentryCrypto = async (
  job,
  assertCurrent
) => {
  const check = () => assertSynchronousEvmFeeGuard(assertCurrent);
  check();
  try {
    const { requireNativeModule } = await import('expo-modules-core');
    const { runSentryJob } = await import('./runner');
    check();
    return await runSentryJob(requireNativeModule('PaliSentryCrypto'), job, {
      assertCurrent: check,
    });
  } catch (error) {
    check();
    throw nativeExecutionError('SENTRY_EXECUTION_FAILED', error);
  }
};
