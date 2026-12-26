import { webcrypto } from 'crypto';

import { AsyncMutex } from 'utils/asyncMutex';

import { SentryVoteController } from './sentryVotes';

const mockLoadKey = jest.fn();
const mockCrypto = jest.fn();
jest.mock('utils/sentry/keyStore', () => ({
  getSentryVaultId: async () => 'synthetic-vault',
  loadSentryKey: (...args: unknown[]) => mockLoadKey(...args),
}));
jest.mock('utils/sentry/workerClient', () => ({
  runSentryCrypto: (...args: unknown[]) => mockCrypto(...args),
}));
jest.mock(
  '@sidhujag/sysweb3-sentry',
  () => ({
    isSentryOwnerDraft: () => false,
    validateSentryGovernanceVoteRequest: (value: any) => {
      if (value.version !== 1) throw new Error('Invalid request');
      return structuredClone(value);
    },
    reviewSentryGovernanceVote: (request: any, context: any) => {
      if (
        request.chain.genesisHash !== context.chain.genesisHash ||
        context.chain.era !== 'legacy-v3'
      )
        throw new Error('Wrong network');
      if (request.proposalHash !== context.proposalHash)
        throw new Error('Wrong proposal');
      if (Math.abs(request.timestamp - context.now) > 3600)
        throw new Error('Stale vote');
      if (context.nodes.length !== request.nodes.length)
        throw new Error('Missing node');
      return { request };
    },
    governanceVotingKeyIds: async (publicKey: string) => ({
      compressed: publicKey.slice(2, 42),
      uncompressed: '22'.repeat(20),
    }),
  }),
  { virtual: true }
);

const genesis =
  '0000066e1a6b9cfeac8295dce0cc8d9170690a74bc4878cf8a0b412554f5c222';
const key = {
  role: 'voting',
  scheme: 'secp256k1',
  publicKey: '02' + '11'.repeat(32),
  secretKey: 'c7'.repeat(32),
};
let scope: any;
let request: any;
let context: any;
let settings: any;
let readJson: jest.Mock;
let getSeed: jest.Mock;
let controller: SentryVoteController;

beforeEach(() => {
  Object.defineProperty(global, 'crypto', {
    value: webcrypto,
    configurable: true,
  });
  jest.clearAllMocks();
  scope = {
    identity: 'session-one',
    rootPublicIdentity: 'test-xpub',
    network: { chainId: 5700, kind: 'syscoin', url: 'https://blockbook.test' },
  };
  request = {
    version: 1,
    chain: { genesisHash: genesis, era: 'legacy-v3' },
    proposalHash: '9a'.repeat(32),
    signal: 'funding',
    outcome: 'yes',
    timestamp: Math.floor(Date.now() / 1000),
    nodes: [
      {
        proTxHash: 'a1'.repeat(32),
        collateralOutpoint: { txid: 'b1'.repeat(32), vout: 1 },
      },
      {
        proTxHash: 'a2'.repeat(32),
        collateralOutpoint: { txid: 'b2'.repeat(32), vout: 2 },
      },
    ],
  };
  context = {
    chain: request.chain,
    proposalHash: request.proposalHash,
    proposal: { name: 'Verified proposal', url: 'https://proposal.test' },
    now: request.timestamp,
    nodes: request.nodes.map((node: any) => ({
      ...node,
      votingKeyId: '11'.repeat(20),
      valid: true,
    })),
  };
  settings = {
    network: 'testnet',
    serviceUrl: 'https://trusted.test',
    keys: [{ ...key, id: 'key-one', label: 'Voting key', network: 'testnet' }],
  };
  readJson = jest.fn(async () => structuredClone(context));
  getSeed = jest.fn(async () => 'private-synthetic-seed');
  mockLoadKey.mockImplementation(async () => ({ ...key }));
  mockCrypto.mockImplementation(async (job, assertCurrent) => {
    assertCurrent();
    if (job.type === 'validateVote') {
      if (job.request.version !== 1) throw new Error('Invalid request');
      return structuredClone(job.request);
    }
    if (job.type === 'reviewVote') {
      const { request: req, context: ctx } = job;
      if (
        req.chain.genesisHash !== ctx.chain.genesisHash ||
        ctx.chain.era !== 'legacy-v3'
      )
        throw new Error('Wrong network');
      if (req.proposalHash !== ctx.proposalHash)
        throw new Error('Wrong proposal');
      if (Math.abs(req.timestamp - ctx.now) > 3600)
        throw new Error('Stale vote');
      if (ctx.nodes.length !== req.nodes.length)
        throw new Error('Missing node');
      return { request: req };
    }
    if (job.type === 'votingIdentities')
      return job.publicKeys.map((publicKey: string) => ({
        publicKey,
        compressed: publicKey.slice(2, 42),
        uncompressed: '22'.repeat(20),
      }));
    return {
      proTxHash: job.proTxHash,
      collateralOutpoint: request.nodes.find(
        (node: any) => node.proTxHash === job.proTxHash
      ).collateralOutpoint,
      voteSig: 'c2lnbmF0dXJl',
      signatureHash: '55'.repeat(32),
      voteHash: '66'.repeat(32),
    };
  });
  const mutex = new AsyncMutex();
  controller = new SentryVoteController({
    captureScope: () => scope,
    captureApprovalScope: () => ({
      ...scope,
      assertRequestCurrent: () => undefined,
    }),
    getSeed,
    getSettings: async () => settings,
    hasWalletAuthority: async () => false,
    resolveWalletAuthority: async () => undefined,
    readJson,
    runExclusive: (job) => mutex.runExclusive(job),
  });
});

it('requires explicit wallet-authority ports even for stored-key-only hosts', () => {
  expect(
    () =>
      new SentryVoteController({
        captureScope: () => scope,
        captureApprovalScope: () => ({
          ...scope,
          assertRequestCurrent: () => undefined,
        }),
        getSeed,
        getSettings: async () => settings,
        readJson,
        runExclusive: async (run: () => Promise<unknown>) => run(),
      } as never)
  ).toThrow('ports are required');
  expect(mockCrypto).not.toHaveBeenCalled();
});

it('signs only the reviewed batch and never returns key material', async () => {
  const signingKeys: (typeof key)[] = [];
  const execute = mockCrypto.getMockImplementation()!;
  mockCrypto.mockImplementation((job, guard) => {
    if (job.type === 'signVote') signingKeys.push({ ...job.key });
    return execute(job, guard);
  });
  const id = await controller.prepare(request, 'https://dapp.test', {
    assertCurrent: () => undefined,
    signal: new AbortController().signal,
  });
  expect(controller.getApproval(id).nodes).toHaveLength(2);
  expect(readJson.mock.calls[0][0]).toMatch(
    /^https:\/\/trusted\.test\/api\/sentry\/v1\/voting-context\?/
  );
  expect(getSeed).not.toHaveBeenCalled();
  const result = await controller.sign({ id, password: 'synthetic-password' });
  expect(result.votes.map((vote) => vote.proTxHash)).toEqual(
    request.nodes.map((node: any) => node.proTxHash)
  );
  const signedCalls = mockCrypto.mock.calls.filter(
    ([job]) => job.type === 'signVote'
  );
  expect(signedCalls).toHaveLength(2);
  expect(signingKeys).toEqual([key, key]);
  for (const [job] of signedCalls) expect(job.key.secretKey).toBe('');
  expect(getSeed).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toContain(key.secretKey);
  expect(JSON.stringify(result)).not.toContain('private-synthetic-seed');
  expect(() => controller.getApproval(id)).toThrow('expired');
});

it('uses the wallet clock instead of a service-controlled timestamp', async () => {
  context.now += 86400;
  await expect(
    controller.prepare(request, 'https://dapp.test', {
      assertCurrent: () => undefined,
      signal: new AbortController().signal,
    })
  ).resolves.toEqual(expect.any(String));
});

it('rejects wrong networks before contacting any service', async () => {
  request.chain.genesisHash = '77'.repeat(32);
  await expect(
    controller.prepare(request, 'https://dapp.test', {
      assertCurrent: () => undefined,
      signal: new AbortController().signal,
    })
  ).rejects.toThrow('Switch');
  expect(readJson).not.toHaveBeenCalled();
});

it('rejects a mismatched service genesis and unknown proposal', async () => {
  context.chain = { ...context.chain, genesisHash: '77'.repeat(32) };
  await expect(
    controller.prepare(request, 'https://dapp.test', {
      assertCurrent: () => undefined,
      signal: new AbortController().signal,
    })
  ).rejects.toThrow('genesis');
  context.chain = request.chain;
  delete context.proposal;
  await expect(
    controller.prepare(request, 'https://dapp.test', {
      assertCurrent: () => undefined,
      signal: new AbortController().signal,
    })
  ).rejects.toThrow('registered proposal');
});

it('does not treat an operator key as a voting key', async () => {
  settings.keys[0].role = 'operator';
  const id = await controller.prepare(request, 'https://dapp.test', {
    assertCurrent: () => undefined,
    signal: new AbortController().signal,
  });
  expect(controller.getApproval(id).missingVotingKeys).toEqual(
    request.nodes.map((node: any) => node.proTxHash)
  );
  await expect(controller.sign({ id, password: 'synthetic' })).rejects.toThrow(
    'SENTRY_VOTING_KEY_MISSING'
  );
  expect(getSeed).not.toHaveBeenCalled();
  expect(
    mockCrypto.mock.calls.filter(([job]) => job.type === 'signVote')
  ).toHaveLength(0);
});

it('rechecks voting registration and proposal metadata before signing', async () => {
  const id = await controller.prepare(request, 'https://dapp.test', {
    assertCurrent: () => undefined,
    signal: new AbortController().signal,
  });
  context.nodes[0].votingKeyId = '33'.repeat(20);
  await expect(controller.sign({ id, password: 'synthetic' })).rejects.toThrow(
    'changed'
  );
  expect(
    mockCrypto.mock.calls.filter(([job]) => job.type === 'signVote')
  ).toHaveLength(0);
  context.nodes[0].votingKeyId = '11'.repeat(20);
  context.proposal.name = 'Different proposal label';
  await expect(controller.sign({ id, password: 'synthetic' })).rejects.toThrow(
    'changed'
  );
});

it('retires cancelled and old-account approvals without exposing partial signatures', async () => {
  const id = await controller.prepare(request, 'https://dapp.test', {
    assertCurrent: () => undefined,
    signal: new AbortController().signal,
  });
  controller.cancel(id);
  await expect(controller.sign({ id, password: 'synthetic' })).rejects.toThrow(
    'expired'
  );
  const next = await controller.prepare(request, 'https://dapp.test', {
    assertCurrent: () => undefined,
    signal: new AbortController().signal,
  });
  scope = { ...scope, identity: 'new-account' };
  await expect(
    controller.sign({ id: next, password: 'synthetic' })
  ).rejects.toThrow('context changed');
  expect(
    mockCrypto.mock.calls.filter(([job]) => job.type === 'signVote')
  ).toHaveLength(0);
});

it('rejects duplicate clicks and cancellation while cryptography is running', async () => {
  const id = await controller.prepare(request, 'https://dapp.test', {
    assertCurrent: () => undefined,
    signal: new AbortController().signal,
  });
  let release!: () => void;
  const normalCrypto = mockCrypto.getMockImplementation()!;
  mockCrypto.mockImplementation((job, assertCurrent) =>
    job.type === 'signVote'
      ? new Promise((resolve) => {
          release = () => resolve({ proTxHash: request.nodes[0].proTxHash });
        })
      : normalCrypto(job, assertCurrent)
  );
  const signing = controller.sign({ id, password: 'synthetic' });
  while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
  await expect(controller.sign({ id, password: 'synthetic' })).rejects.toThrow(
    'already'
  );
  controller.cancel(id);
  release();
  await expect(signing).rejects.toThrow('expired');
  expect(
    mockCrypto.mock.calls.filter(([job]) => job.type === 'signVote')
  ).toHaveLength(1);
});

it('does not return an invalid generated signature', async () => {
  const id = await controller.prepare(request, 'https://dapp.test', {
    assertCurrent: () => undefined,
    signal: new AbortController().signal,
  });
  mockCrypto.mockRejectedValue(new Error('Generated vote failed verification'));
  await expect(controller.sign({ id, password: 'synthetic' })).rejects.toThrow(
    'failed verification'
  );
});
