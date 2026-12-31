import { webcrypto } from 'crypto';

import { runSentryJob } from '../../../apps/mobile/modules/pali-sentry-crypto/runner';

import {
  readNativeExecutionCode,
  readNativeExecutionTiming,
} from './nativeExecutionDiagnostic';

const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
beforeAll(() =>
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: webcrypto,
  })
);
afterAll(() => {
  if (originalCrypto)
    Object.defineProperty(globalThis, 'crypto', originalCrypto);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const options = () => ({ assertCurrent: jest.fn() });
function setup() {
  const pending = deferred<string>();
  const disposed = deferred<void>();
  const context = {
    runSentry: jest.fn<Promise<string>, [string, string]>(
      () => pending.promise
    ),
    close: jest.fn(),
    dispose: jest.fn(() => disposed.promise),
    addListener: jest.fn<
      { remove(): void },
      ['progress', (json: string) => void]
    >(() => ({ remove: jest.fn() })),
  };
  return {
    native: { createHost: jest.fn(() => context) },
    context,
    pending,
    disposed,
  };
}
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

it('refuses already cancelled work before creating a native resource', async () => {
  const host = setup();
  const abort = new AbortController();
  abort.abort();
  await expect(
    runSentryJob(
      host.native,
      { type: 'validateVote', request: {} },
      {
        ...options(),
        signal: abort.signal,
      }
    )
  ).rejects.toThrow('SENTRY_EXECUTION_CANCELLED');
  expect(host.native.createHost).not.toHaveBeenCalled();
});

it('revokes after a wallet scope change without waiting for a worker response', async () => {
  jest.useFakeTimers();
  const host = setup();
  const scope = options();
  const task = runSentryJob(
    host.native,
    { type: 'validateVote', request: {} },
    scope
  );
  scope.assertCurrent.mockImplementation(() => {
    throw new Error('changed');
  });
  jest.advanceTimersByTime(250);
  expect(host.context.close).toHaveBeenCalledTimes(1);
  await flush();
  host.disposed.resolve();
  await expect(task).rejects.toThrow('SENTRY_EXECUTION_CANCELLED');
  jest.useRealTimers();
});

it.each([
  () => Promise.resolve(),
  () => Promise.reject(new Error('private')),
  () => true,
])(
  'rejects asynchronous and non-void guards before creating a native host',
  async (assertCurrent) => {
    const host = setup();
    await expect(
      runSentryJob(
        host.native,
        { type: 'validateVote', request: {} },
        { assertCurrent }
      )
    ).rejects.toThrow('guard must be synchronous');
    expect(host.native.createHost).not.toHaveBeenCalled();
    expect(host.context.runSentry).not.toHaveBeenCalled();
  }
);

it('holds global SDK admission through acknowledged disposal', async () => {
  const host = setup();
  const job = {
    type: 'import' as const,
    role: 'voting' as const,
    scheme: 'secp256k1' as const,
    secretKey: '02'.padStart(64, '0'),
  };
  const task = runSentryJob(host.native, job, options());
  const [id, json] = host.context.runSentry.mock.calls[0];
  expect(JSON.parse(json)).toEqual({ version: 1, kind: 'sentry', job });
  host.context.addListener.mock.calls[0][1](
    JSON.stringify({ version: 1, kind: 'sentry', id, type: 'sdk-start' })
  );
  expect(host.context.close).not.toHaveBeenCalled();
  const key = {
    role: job.role,
    scheme: job.scheme,
    secretKey: job.secretKey,
    publicKey:
      '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
  };
  host.pending.resolve(
    JSON.stringify({
      version: 1,
      kind: 'sentry',
      id,
      type: 'success',
      result: key,
    })
  );
  await flush();
  await expect(
    runSentryJob(host.native, { type: 'validateVote', request: {} }, options())
  ).rejects.toThrow('SENTRY_EXECUTION_BUSY');
  host.disposed.resolve();
  await expect(task).resolves.toEqual(key);
});

it('refuses an untagged result for a Sentry job and drains retirement', async () => {
  const host = setup();
  const task = runSentryJob(
    host.native,
    { type: 'validateVote', request: {} },
    options()
  );
  const id = host.context.runSentry.mock.calls[0][0];
  host.pending.resolve(
    JSON.stringify({
      version: 1,
      id,
      type: 'success',
    })
  );
  await flush();
  host.disposed.resolve();
  await expect(task).rejects.toThrow('SENTRY_EXECUTION_FAILED');
});

it.each([
  ['ERR_PALI_NATIVE_READINESS_TIMEOUT', 'readiness-timeout'],
  ['ERR_PALI_NATIVE_JOB_TIMEOUT', 'job-timeout'],
  ['ERR_PALI_NATIVE_SDK_JOB_TIMEOUT', 'sdk-job-timeout'],
  ['ERR_PALI_NATIVE_PROCESS_TERMINATED', 'process-terminated'],
  ['ERR_PALI_NATIVE_FOREGROUND_LOST', 'foreground-lost'],
  ['ERR_PALI_NATIVE_INVOCATION_FAILED', 'invocation-failed'],
  ['ERR_PALI_NATIVE_NAVIGATION_FAILED', 'navigation-failed'],
])(
  'retains %s through a failed native execution and acknowledged disposal',
  async (code, expected) => {
    const host = setup();
    const task = runSentryJob(
      host.native,
      { type: 'validateVote', request: {} },
      options()
    );
    const outcome = task.catch((error) => error);
    host.pending.reject(Object.assign(Error('private native input'), { code }));
    await flush();
    await flush();
    expect(host.context.dispose).toHaveBeenCalledTimes(1);
    await expect(
      runSentryJob(
        host.native,
        { type: 'validateVote', request: {} },
        options()
      )
    ).rejects.toThrow('SENTRY_EXECUTION_BUSY');
    host.disposed.resolve();
    const error = await outcome;
    expect(error.message).toBe('SENTRY_EXECUTION_FAILED');
    expect(readNativeExecutionCode(error)).toBe(expected);
    expect(error).not.toHaveProperty('code');
    expect(error).not.toHaveProperty('cause');
  }
);

it('keeps unknown native code getters inert and refuses the result', async () => {
  const host = setup(),
    getter = jest.fn(() => {
      throw Error('private getter');
    });
  const task = runSentryJob(
    host.native,
    { type: 'validateVote', request: {} },
    options()
  );
  const outcome = task.catch((error) => error);
  host.pending.reject(
    Object.defineProperty(Error('private input'), 'code', { get: getter })
  );
  await flush();
  await flush();
  host.disposed.resolve();
  const error = await outcome;
  expect(error.message).toBe('SENTRY_EXECUTION_FAILED');
  expect(readNativeExecutionCode(error)).toBeUndefined();
  expect(getter).not.toHaveBeenCalled();
});

it.each([false, true])(
  'classifies the unchanged JS watchdog using only its owned observed SDK entry (%s)',
  async (observed) => {
    jest.useFakeTimers();
    const host = setup();
    try {
      const task = runSentryJob(
        host.native,
        { type: 'validateVote', request: {} },
        options()
      );
      const outcome = task.catch((error) => error);
      const id = host.context.runSentry.mock.calls[0][0];
      const listener = host.context.addListener.mock.calls[0][1];
      const entry = JSON.stringify({
        version: 1,
        kind: 'sentry',
        id,
        type: 'sdk-start',
      });
      jest.advanceTimersByTime(119000);
      if (observed) listener(entry);
      expect(host.context.close).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1000);
      // A late native event cannot upgrade a timeout that already revoked its owner.
      if (!observed) listener(entry);
      await flush();
      expect(host.context.close).toHaveBeenCalled();
      await expect(
        runSentryJob(
          host.native,
          { type: 'validateVote', request: {} },
          options()
        )
      ).rejects.toThrow('SENTRY_EXECUTION_BUSY');
      host.disposed.resolve();
      const error = await outcome;
      expect(error.message).toBe('SENTRY_EXECUTION_CANCELLED');
      expect(readNativeExecutionCode(error)).toBe(
        observed ? 'sdk-job-timeout' : 'job-timeout'
      );
    } finally {
      jest.useRealTimers();
    }
  }
);

it.each(['wrong-id', 'wrong-kind', 'extra', 'duplicate'])(
  'refuses %s SDK-entry evidence without classifying it or publishing progress',
  async (fault) => {
    const host = setup();
    const task = runSentryJob(
      host.native,
      { type: 'validateVote', request: {} },
      options()
    );
    const outcome = task.catch((error) => error);
    const id = host.context.runSentry.mock.calls[0][0];
    const listener = host.context.addListener.mock.calls[0][1];
    const entry = { version: 1, kind: 'sentry', id, type: 'sdk-start' };
    if (fault === 'duplicate') listener(JSON.stringify(entry));
    listener(
      JSON.stringify(
        fault === 'wrong-id'
          ? { ...entry, id: '00000000-0000-4000-8000-000000000002' }
          : fault === 'wrong-kind'
          ? { ...entry, kind: 'unknown' }
          : fault === 'extra'
          ? { ...entry, secret: 'private marker' }
          : entry
      )
    );
    await flush();
    expect(host.context.close).toHaveBeenCalled();
    host.disposed.resolve();
    const error = await outcome;
    expect(error.message).toBe('SENTRY_EXECUTION_FAILED');
    expect(readNativeExecutionCode(error)).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain('private marker');
  }
);

it.each([
  ['error', 'worker-error'],
  ['sdk-start', 'invalid-reply'],
  ['disposed', 'invalid-reply'],
  ['bad-json', 'invalid-reply'],
  ['extra-data', 'invalid-reply'],
  ['wrong-id', 'invalid-reply'],
  ['bad-result', 'invalid-reply'],
])(
  'classifies %s on the terminal channel only after validation',
  async (kind, expected) => {
    const host = setup();
    const task = runSentryJob(
      host.native,
      { type: 'deriveFourShrincsPaymentKeys', secretKey: '01'.repeat(192) },
      options()
    );
    const outcome = task.catch((error) => error);
    const id = host.context.runSentry.mock.calls[0][0];
    const envelope = { version: 1, kind: 'sentry', id };
    host.context.addListener.mock.calls[0][1](
      JSON.stringify({ ...envelope, type: 'sdk-start' })
    );
    let reply = JSON.stringify({ ...envelope, type: kind });
    if (kind === 'bad-json') reply = 'private marker';
    if (kind === 'extra-data')
      reply = JSON.stringify({
        ...envelope,
        type: 'error',
        detail: 'private marker',
      });
    if (kind === 'wrong-id')
      reply = JSON.stringify({ ...envelope, type: 'error', id: 'wrong' });
    if (kind === 'bad-result')
      reply = JSON.stringify({
        ...envelope,
        type: 'success',
        result: { publicKey: 'private marker' },
      });
    host.pending.resolve(reply);
    await flush();
    host.disposed.resolve();
    const error = await outcome;
    expect(error.message).toBe('SENTRY_EXECUTION_FAILED');
    expect(readNativeExecutionCode(error)).toBe(expected);
    expect(readNativeExecutionTiming(error)?.sdkStartedAfterMs).toEqual(
      expect.any(Number)
    );
    expect(error).not.toHaveProperty('cause');
    expect(JSON.stringify(error)).not.toContain('private marker');
    expect(host.context.dispose).toHaveBeenCalledTimes(1);
  }
);

it.each([null, 100, 110000])(
  'records SDK start at %s ms without extending the original deadline',
  async (sdkDelay) => {
    jest.useFakeTimers();
    let now = 5;
    const clock = jest.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const host = setup();
      const outcome = runSentryJob(
        host.native,
        { type: 'validateVote', request: {} },
        options()
      ).catch((error) => error);
      if (sdkDelay !== null) {
        now = 5 + sdkDelay;
        host.context.addListener.mock.calls[0][1](
          JSON.stringify({
            version: 1,
            kind: 'sentry',
            id: host.context.runSentry.mock.calls[0][0],
            type: 'sdk-start',
          })
        );
      }
      now = 120005;
      jest.advanceTimersByTime(120000);
      await flush();
      host.disposed.resolve();
      const error = await outcome;
      expect(readNativeExecutionCode(error)).toBe(
        sdkDelay === null ? 'job-timeout' : 'sdk-job-timeout'
      );
      expect(readNativeExecutionTiming(error)).toEqual({
        elapsedMs: 120000,
        sdkStartedAfterMs: sdkDelay,
      });
      expect(host.context.close).toHaveBeenCalled();
    } finally {
      clock.mockRestore();
      jest.useRealTimers();
    }
  }
);

it('a retired listener cannot classify a successor SDK job', async () => {
  jest.useFakeTimers();
  try {
    const first = setup();
    const abort = new AbortController();
    const cancelled = runSentryJob(
      first.native,
      { type: 'validateVote', request: {} },
      { ...options(), signal: abort.signal }
    ).catch((error) => error);
    const oldId = first.context.runSentry.mock.calls[0][0];
    const oldListener = first.context.addListener.mock.calls[0][1];
    abort.abort();
    await flush();
    first.disposed.resolve();
    expect((await cancelled).message).toBe('SENTRY_EXECUTION_CANCELLED');
    const successor = setup();
    const outcome = runSentryJob(
      successor.native,
      { type: 'validateVote', request: {} },
      options()
    ).catch((error) => error);
    oldListener(
      JSON.stringify({
        version: 1,
        kind: 'sentry',
        id: oldId,
        type: 'sdk-start',
      })
    );
    expect(successor.context.close).not.toHaveBeenCalled();
    jest.advanceTimersByTime(120000);
    await flush();
    successor.disposed.resolve();
    expect(readNativeExecutionCode(await outcome)).toBe('job-timeout');
  } finally {
    jest.useRealTimers();
  }
});

it.each([
  ['ERR_PALI_NATIVE_DISPOSAL_TIMEOUT', 'disposal-timeout'],
  ['ERR_PALI_NATIVE_DOCUMENT_TIMEOUT', 'document-timeout'],
  ['ERR_PALI_NATIVE_DRAIN_TIMEOUT', 'drain-timeout'],
])(
  'retains %s while poisoning its isolated admission',
  async (code, expected) => {
    let isolated!: typeof import('../../../apps/mobile/modules/pali-sentry-crypto/runner');
    let timing!: typeof readNativeExecutionTiming;
    jest.isolateModules(() => {
      timing = jest.requireActual(
        './nativeExecutionDiagnostic'
      ).readNativeExecutionTiming;
      isolated = jest.requireActual(
        '../../../apps/mobile/modules/pali-sentry-crypto/runner'
      );
    });
    const host = setup();
    host.context.dispose.mockImplementation(async () => {
      throw Object.assign(Error('private input'), {
        code,
      });
    });
    const outcome = isolated
      .runSentryJob(
        host.native,
        { type: 'validateVote', request: {} },
        options()
      )
      .catch((error) => error);
    host.context.addListener.mock.calls[0][1](
      JSON.stringify({
        version: 1,
        kind: 'sentry',
        id: host.context.runSentry.mock.calls[0][0],
        type: 'sdk-start',
      })
    );
    host.pending.resolve('malformed private native error');
    const error = await outcome;
    expect(error.message).toBe('SENTRY_EXECUTION_UNAVAILABLE');
    expect(readNativeExecutionCode(error)).toBe(expected);
    expect(timing(error)).toEqual({
      elapsedMs: expect.any(Number),
      sdkStartedAfterMs: expect.any(Number),
    });
    await expect(
      isolated.runSentryJob(
        host.native,
        { type: 'validateVote', request: {} },
        options()
      )
    ).rejects.toThrow('SENTRY_EXECUTION_UNAVAILABLE');
  }
);

it('poisons subsequent admission when document retirement cannot be established', async () => {
  const host = setup();
  host.context.dispose.mockImplementation(async () => {
    throw new Error('private');
  });
  const task = runSentryJob(
    host.native,
    { type: 'validateVote', request: {} },
    options()
  );
  host.pending.resolve('malformed private native error');
  await expect(task).rejects.toThrow('SENTRY_EXECUTION_UNAVAILABLE');
  await expect(
    runSentryJob(host.native, { type: 'validateVote', request: {} }, options())
  ).rejects.toThrow('SENTRY_EXECUTION_UNAVAILABLE');
});
