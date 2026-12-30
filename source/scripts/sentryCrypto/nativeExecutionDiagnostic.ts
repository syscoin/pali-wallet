/** Internal, fixed first-party failure evidence. Never library messages or caller data. */
export const NATIVE_EXECUTION_CODES = Object.freeze([
  'readiness-timeout',
  'job-timeout',
  'sdk-job-timeout',
  'disposal-timeout',
  'process-terminated',
  'foreground-lost',
  'invocation-failed',
  'navigation-failed',
  'document-timeout',
  'drain-timeout',
  'worker-error',
  'invalid-reply',
] as const);
export type NativeExecutionCode = (typeof NATIVE_EXECUTION_CODES)[number];
export type NativeExecutionTiming = Readonly<{
  elapsedMs: number;
  sdkStartedAfterMs: number | null;
}>;
const timings = new WeakMap<object, NativeExecutionTiming>();

/** Only first-party runner observations enter this map; exception fields are not read. */
export function readNativeExecutionTiming(
  error: unknown
): NativeExecutionTiming | undefined {
  return error !== null &&
    (typeof error === 'object' || typeof error === 'function')
    ? timings.get(error)
    : undefined;
}

export function recordNativeExecutionTiming(
  error: Error,
  startedAt: number | undefined,
  sdkStartedAt: number | undefined
): Error {
  timings.delete(error);
  try {
    const now = performance.now();
    if (
      startedAt === undefined ||
      !Number.isFinite(startedAt) ||
      !Number.isFinite(now) ||
      now < startedAt ||
      now - startedAt > 300000 ||
      (sdkStartedAt !== undefined &&
        (!Number.isFinite(sdkStartedAt) ||
          sdkStartedAt < startedAt ||
          sdkStartedAt > now))
    )
      return error;
    timings.set(
      error,
      Object.freeze({
        elapsedMs: Math.floor(now - startedAt),
        sdkStartedAfterMs:
          sdkStartedAt === undefined
            ? null
            : Math.floor(sdkStartedAt - startedAt),
      })
    );
  } catch {
    /* Diagnostic clocks cannot replace the original failure. */
  }
  return error;
}

function ownData(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  try {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property && 'value' in property ? property.value : undefined;
  } catch {
    return undefined;
  }
}

export function readNativeExecutionCode(
  error: unknown
): NativeExecutionCode | undefined {
  const code = ownData(error, 'nativeExecutionCode');
  return NATIVE_EXECUTION_CODES.find((value) => value === code);
}

type PublicFailure =
  | 'SENTRY_EXECUTION_FAILED'
  | 'SENTRY_EXECUTION_UNAVAILABLE'
  | 'SENTRY_EXECUTION_CANCELLED';

export function nativeExecutionError(
  message: PublicFailure,
  failure: unknown
): Error {
  const error = new Error(message);
  const code = readNativeExecutionCode(failure);
  if (code)
    Object.defineProperty(error, 'nativeExecutionCode', { value: code });
  const timing = readNativeExecutionTiming(failure);
  if (timing) timings.set(error, timing);
  return error;
}

const bridgeCodes = new Map<string, NativeExecutionCode>([
  ['ERR_PALI_NATIVE_READINESS_TIMEOUT', 'readiness-timeout'],
  ['ERR_PALI_NATIVE_JOB_TIMEOUT', 'job-timeout'],
  ['ERR_PALI_NATIVE_SDK_JOB_TIMEOUT', 'sdk-job-timeout'],
  ['ERR_PALI_NATIVE_DISPOSAL_TIMEOUT', 'disposal-timeout'],
  ['ERR_PALI_NATIVE_PROCESS_TERMINATED', 'process-terminated'],
  ['ERR_PALI_NATIVE_FOREGROUND_LOST', 'foreground-lost'],
  ['ERR_PALI_NATIVE_INVOCATION_FAILED', 'invocation-failed'],
  ['ERR_PALI_NATIVE_NAVIGATION_FAILED', 'navigation-failed'],
  ['ERR_PALI_NATIVE_DOCUMENT_TIMEOUT', 'document-timeout'],
  ['ERR_PALI_NATIVE_DRAIN_TIMEOUT', 'drain-timeout'],
]);

/** Only the native module boundary may translate these exact Expo rejection codes. */
export function nativeBridgeExecutionError(
  message: PublicFailure,
  failure: unknown
): Error {
  const code = ownData(failure, 'code');
  const nativeExecutionCode =
    typeof code === 'string' ? bridgeCodes.get(code) : undefined;
  return nativeExecutionError(message, { nativeExecutionCode });
}
