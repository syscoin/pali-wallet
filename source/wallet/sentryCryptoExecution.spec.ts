import { executeSentryCryptoJob } from './sentryCryptoExecution';
import type { SentryCryptoJob } from './sentryCryptoJobs';

const mockSign = jest.fn();
const mockVerify = jest.fn();
jest.mock('@sidhujag/sysweb3-sentry', () => ({
  isSentryOwnerDraft: () => false,
  signSentryGovernanceVote: (...args: unknown[]) => mockSign(...args),
  verifySentryGovernanceVote: (...args: unknown[]) => mockVerify(...args),
}));
const job = {
  type: 'signVote',
  request: { proposalHash: 'reviewed-proposal' },
  context: { trusted: true },
  proTxHash: 'reviewed-node',
  key: { secretKey: 'private-synthetic-key' },
} as unknown as SentryCryptoJob;
beforeEach(() => {
  jest.clearAllMocks();
  mockSign.mockResolvedValue({ voteSig: 'signature' });
  mockVerify.mockResolvedValue(true);
});

it('does not start SDK work for an asynchronous authority predicate', async () => {
  await expect(
    executeSentryCryptoJob(job, (() =>
      Promise.resolve()) as unknown as () => void)
  ).rejects.toThrow('must be synchronous');
  expect(mockSign).not.toHaveBeenCalled();
});

it('rejects a signature returned after authority was revoked', async () => {
  let finish!: (value: unknown) => void;
  mockSign.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  let current = true;
  const result = executeSentryCryptoJob(job, () => {
    if (!current) throw new Error('CANCELLED');
  });
  current = false;
  finish({ voteSig: 'late-signature' });
  await expect(result).rejects.toThrow('CANCELLED');
  expect(mockVerify).not.toHaveBeenCalled();
});

it('never returns an unverified governance signature', async () => {
  mockVerify.mockResolvedValueOnce(false);
  await expect(executeSentryCryptoJob(job, () => undefined)).rejects.toThrow(
    'Sentry key validation or authorization failed'
  );
});

it('does not disclose SDK exceptions containing private input', async () => {
  mockSign.mockRejectedValueOnce(new Error('Invalid private-synthetic-key'));
  await expect(executeSentryCryptoJob(job, () => undefined)).rejects.toThrow(
    /^Sentry key validation or authorization failed$/
  );
});

it('derives the regtest key and signs using the draft stateless path', async () => {
  const { createHash } = await import('node:crypto');
  const sequence = (n: number) =>
    Buffer.from(Array.from({ length: n }, (_, i) => i)).toString('hex');
  const secretKey = sequence(48);
  await expect(
    executeSentryCryptoJob(
      { type: 'deriveRegtestShrincsPayment', secretKey },
      () => undefined
    )
  ).resolves.toEqual({
    publicKey:
      '202122232425262728292a2b2c2d2e2f017bd5a63a0ec4689a6e7ab02a58182b070d7368ea55b5e417bf875eab1a7900',
  });
  const { signature } = await executeSentryCryptoJob<{ signature: string }>(
    { type: 'signRegtestShrincsPayment', secretKey, digest: sequence(32) },
    () => undefined
  );
  expect(signature.length).toBe(5777 * 2);
  expect(
    createHash('sha256').update(Buffer.from(signature, 'hex')).digest('hex')
  ).toBe('0ae7921f2b372e192921b480008f0f9ccee598ec82b279856be16c4ca222ec27');
});
