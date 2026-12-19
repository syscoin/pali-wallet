import { createSentryWorker } from '../../scripts/sentry/createWorker';
import { cancelSLHDSAWorkerInOffscreen } from '../slhDsa/offscreenClient';

import { runBackgroundPaymentWorker } from './backgroundPaymentWorker';
import { runSentryCrypto, type SentryCryptoJob } from './workerClient';

jest.mock('../../scripts/sentry/createWorker', () => ({
  createSentryWorker: jest.fn(),
}));
let mockFirefox = true;
jest.mock('utils/approvalClient', () => ({
  get FIREFOX_EVENT_PAGE() {
    return mockFirefox;
  },
}));

const original = global.chrome;
const sendMessage = jest.fn();
const worker = {
  terminate: jest.fn(),
  postMessage: jest.fn(),
} as unknown as Worker;
const job: SentryCryptoJob = { type: 'votingIdentities', publicKeys: [] };
const run = (type: SentryCryptoJob['type'], check = jest.fn()) =>
  runSentryCrypto({ type } as SentryCryptoJob, check);

beforeEach(() => {
  mockFirefox = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.mocked(createSentryWorker).mockReturnValue(worker);
  global.chrome = {
    runtime: { getContexts: async () => [], sendMessage },
  } as unknown as typeof chrome;
});
afterEach(() => {
  global.chrome = original;
  jest.useRealTimers();
});

it.each([
  'import',
  'importOwnerMaster',
  'deriveOwner',
  'reviewOperation',
  'verifyFee',
  'sign',
  'signManagement',
  'validateVote',
  'reviewVote',
  'votingIdentities',
  'signVote',
  'deriveRegtestShrincsPayment',
  'signRegtestShrincsPayment',
  'verifyRegtestShrincsPayment',
] as const)(
  'Firefox delivers %s only through its isolated worker',
  async (type) => {
    const result = run(type);
    await jest.advanceTimersByTimeAsync(0);
    expect(worker.postMessage).toHaveBeenCalledWith({ job: { type } });
    worker.onmessage!({
      data: { success: true, result: { verified: true } },
    } as MessageEvent);
    await expect(result).resolves.toEqual({ verified: true });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  }
);

it('keeps the private profile worker limited to payments', () => {
  expect(() => runBackgroundPaymentWorker(job, jest.fn())).toThrow(
    'Unsupported'
  );
  expect(createSentryWorker).not.toHaveBeenCalled();
});

it('Firefox keeps unsupported jobs and private Guardian signing outside this worker', async () => {
  await expect(run('signGuardianFrame')).rejects.toThrow(
    'Wallet custody required'
  );
  await expect(run('unknown' as SentryCryptoJob['type'])).rejects.toThrow(
    'Unsupported'
  );
  expect(createSentryWorker).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
});

it('a lock retires both pending starts and active jobs across wallet sessions', async () => {
  const pending = run('deriveOwner');
  await cancelSLHDSAWorkerInOffscreen();
  await expect(pending).rejects.toThrow(/session changed/);
  expect(createSentryWorker).not.toHaveBeenCalled();
  const active = run('signManagement');
  await jest.advanceTimersByTimeAsync(0);
  await expect(run('signVote')).rejects.toThrow(/in progress/);
  await cancelSLHDSAWorkerInOffscreen();
  await expect(active).rejects.toThrow(/session changed/);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('a changed session rejects even a successful response', async () => {
  const check = jest.fn();
  const pending = run('signVote', check);
  await jest.advanceTimersByTimeAsync(0);
  check.mockImplementation(() => {
    throw new Error('retired');
  });
  worker.onmessage!({
    data: { success: true, result: { verified: true } },
  } as MessageEvent);
  await expect(pending).rejects.toThrow('retired');
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it('terminates a stale approval without waiting for a response', async () => {
  const check = jest.fn();
  const retired = expect(run('sign', check)).rejects.toThrow('retired');
  await jest.advanceTimersByTimeAsync(0);
  check.mockImplementation(() => {
    throw new Error('retired');
  });
  await jest.advanceTimersByTimeAsync(250);
  await retired;
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it('keeps worker transport errors out of the wallet', async () => {
  jest.mocked(worker.postMessage).mockImplementationOnce(() => {
    throw new Error('private detail');
  });
  await expect(run('import')).rejects.toThrow('Sentry signing failed');
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('times out a worker that never replies', async () => {
  const pending = expect(run('reviewOperation')).rejects.toThrow(/timed out/);
  await jest.advanceTimersByTimeAsync(150000);
  await pending;
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('keeps Chrome work on its existing offscreen path', async () => {
  mockFirefox = false;
  const createDocument = jest.fn().mockResolvedValue(undefined);
  global.chrome.offscreen = {
    createDocument,
  } as unknown as typeof chrome.offscreen;
  sendMessage.mockResolvedValue({ success: true, result: [] });
  await expect(runSentryCrypto(job, jest.fn())).resolves.toEqual([]);
  expect(createDocument).toHaveBeenCalledTimes(1);
  expect(sendMessage).toHaveBeenCalledWith({ type: 'PALI_SENTRY_CRYPTO', job });
  expect(createSentryWorker).not.toHaveBeenCalled();
});
