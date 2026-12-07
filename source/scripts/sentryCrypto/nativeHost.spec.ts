import { createNativeSentryPage } from './nativeHost';
const id = '00000000-0000-4000-8000-000000000001';
const envelope = (value: object) =>
  JSON.stringify({ version: 1, id, ...value });

function setup() {
  const workers: any[] = [];
  const send = jest.fn();
  const page = createNativeSentryPage(id, send, () => {
    const worker = {
      postMessage: jest.fn(),
      terminate: jest.fn(),
      onmessage: undefined,
      onerror: undefined,
    };
    workers.push(worker);
    return worker as any;
  });
  return { workers, send, page };
}

const sentryJob = () => ({
  type: 'import' as const,
  role: 'voting' as const,
  scheme: 'secp256k1' as const,
  secretKey: '02'.padStart(64, '0'),
});
const sentryResult = () => ({
  role: 'voting',
  scheme: 'secp256k1',
  secretKey: '02'.padStart(64, '0'),
  publicKey:
    '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5',
});
const sentryInput = () =>
  JSON.stringify({ version: 1, kind: 'sentry', job: sentryJob() });

it('uses one fixed SDK worker and retires it before returning a domain-bound result', () => {
  const host = setup();
  host.page.startSentry(id, sentryInput());
  expect(host.workers).toHaveLength(1);
  expect(host.workers[0].postMessage.mock.calls[0][0].job.secretKey).toBe('');
  const key = sentryResult();
  host.send.mockImplementation(() =>
    expect(host.workers[0].terminate).toHaveBeenCalledTimes(1)
  );
  host.workers[0].onmessage({
    data: { version: 1, kind: 'sentry', id, type: 'success', result: key },
  });
  expect(JSON.parse(host.send.mock.calls[0][0])).toEqual({
    version: 1,
    kind: 'sentry',
    id,
    type: 'success',
    result: key,
  });
  host.page.startSentry(id, sentryInput());
  expect(host.workers).toHaveLength(1);
});

it('forwards one exact SDK-entry observation without terminating the job or accepting it as a result', () => {
  const host = setup();
  host.page.startSentry(id, sentryInput());
  const entry = { version: 1, kind: 'sentry', id, type: 'sdk-start' };
  host.workers[0].onmessage({ data: entry });
  expect(host.send).toHaveBeenCalledWith(JSON.stringify(entry));
  expect(host.workers[0].terminate).not.toHaveBeenCalled();
  host.workers[0].onmessage({
    data: {
      version: 1,
      kind: 'sentry',
      id,
      type: 'success',
      result: sentryResult(),
    },
  });
  expect(host.workers[0].terminate).toHaveBeenCalledTimes(1);
  expect(JSON.parse(host.send.mock.calls[1][0]).type).toBe('success');
  host.workers[0].onmessage({ data: entry });
  expect(host.send).toHaveBeenCalledTimes(2);
});

it.each(['duplicate', 'wrong-id', 'wrong-domain', 'extra-field'])(
  'refuses %s SDK-entry observations and retains the fixed error boundary',
  (fault) => {
    const host = setup();
    host.page.startSentry(id, sentryInput());
    const entry = { version: 1, kind: 'sentry', id, type: 'sdk-start' };
    if (fault === 'duplicate') host.workers[0].onmessage({ data: entry });
    const invalid =
      fault === 'wrong-id'
        ? { ...entry, id: 'private' }
        : fault === 'wrong-domain'
        ? { ...entry, kind: 'unknown' }
        : fault === 'extra-field'
        ? { ...entry, secret: 'private' }
        : entry;
    host.workers[0].onmessage({ data: invalid });
    expect(JSON.parse(host.send.mock.calls.at(-1)![0])).toEqual({
      version: 1,
      kind: 'sentry',
      id,
      type: 'error',
    });
    expect(host.workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(host.send.mock.calls)).not.toContain('private');
  }
);

it('SDK-entry evidence does not renew the existing execution deadline', () => {
  jest.useFakeTimers();
  try {
    const host = setup();
    host.page.startSentry(id, sentryInput());
    jest.advanceTimersByTime(119000);
    host.workers[0].onmessage({
      data: { version: 1, kind: 'sentry', id, type: 'sdk-start' },
    });
    expect(host.workers[0].terminate).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(host.workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(JSON.parse(host.send.mock.calls.at(-1)![0])).toEqual({
      version: 1,
      kind: 'sentry',
      id,
      type: 'error',
    });
  } finally {
    jest.useRealTimers();
  }
});

it.each([
  'wrong-domain',
  'private-error',
  'wrong-result',
  'termination-failure',
])(
  'refuses Sentry %s without a success or false disposal acknowledgement',
  (kind) => {
    const host = setup();
    host.page.startSentry(id, sentryInput());
    if (kind === 'termination-failure') {
      host.workers[0].terminate.mockImplementation(() => {
        throw new Error('private');
      });
      host.page.cancelSentry(id);
      expect(host.send).not.toHaveBeenCalled();
      return;
    }
    const key = sentryResult();
    host.workers[0].onmessage({
      data:
        kind === 'wrong-domain'
          ? { version: 1, id, type: 'success', result: key }
          : kind === 'private-error'
          ? { version: 1, kind: 'sentry', id, type: 'error', error: 'private' }
          : {
              version: 1,
              kind: 'sentry',
              id,
              type: 'success',
              result: { ...key, scheme: 'slh-dsa-shake-128s' },
            },
    });
    expect(host.send).toHaveBeenCalledWith(
      envelope({ kind: 'sentry', type: 'error' })
    );
  }
);

it('cancels the Sentry worker, acknowledges its own domain and ignores a late result', () => {
  const host = setup();
  host.page.startSentry(id, sentryInput());
  host.page.cancelSentry(id);
  expect(host.send).toHaveBeenCalledWith(
    envelope({ kind: 'sentry', type: 'disposed' })
  );
  host.workers[0].onmessage({
    data: { version: 1, kind: 'sentry', id, type: 'error' },
  });
  expect(host.send).toHaveBeenCalledTimes(1);
});

it('acknowledges Sentry cancellation before its queued start without starting crypto', () => {
  const host = setup();
  host.page.cancelSentry(id);
  expect(host.send).toHaveBeenCalledWith(
    envelope({ kind: 'sentry', type: 'disposed' })
  );
  host.page.startSentry(id, sentryInput());
  expect(host.workers).toHaveLength(0);
  expect(host.send).toHaveBeenCalledTimes(1);
});
