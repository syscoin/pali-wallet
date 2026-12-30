import { normalizeDappCallsRequest } from './dappCalls.ts';
import { projectDappCapabilities } from './dappCapabilities.ts';
import { normalizeFrameBatch } from './frameBatch.ts';
import { isSiteRequest } from './frameSite.ts';
import { canReviewEvmDappRequest } from './syscoinNetworkPolicy.ts';

const sender = '0x' + '11'.repeat(20);
const to = '0x' + '22'.repeat(20);
const call = { to, value: '0x1', data: '0x12' };
const batch = {
  version: '2.0.0',
  chainId: '0x39',
  from: sender,
  atomicRequired: true,
  calls: [call],
};
const parse = (fields: object = {}) =>
  normalizeFrameBatch([{ ...batch, ...fields }], 57, sender);

it('preserves call order and takes an immutable snapshot of the selected account', () => {
  const calls = [{ ...call }, { to, data: '0x5678' }];
  const req = parse({ calls, from: undefined, id: '0x0123' });
  calls[0].data = '0x34';
  expect(req.requests).toEqual([
    { from: sender, ...call },
    { from: sender, to, data: '0x5678', value: '0x0' },
  ]);
  expect(Object.isFrozen(req.requests)).toBe(true);
  expect(Object.isFrozen(req.requests[0])).toBe(true);
  expect(req.id).toBe('0x0123');
  expect(parse({ version: '1.0', chainId: undefined }).version).toBe('1.0');
  expect(parse({ calls: Array(8).fill(call) }).requests).toHaveLength(8);
});

it.each([57, 5700, 5757])(
  'checks the v2 wire format before the host normalizes Frame calls on %i',
  (chainId) => {
    const valid = {
      ...batch,
      chainId: '0x' + chainId.toString(16),
      atomicRequired: false,
      id: '0xaB3',
    };
    const normalized = normalizeDappCallsRequest(valid);
    expect(normalizeFrameBatch([normalized], chainId, sender)).toEqual({
      requests: [{ from: sender, ...call }],
      version: '2.0.0',
      id: valid.id,
    });
    for (const fields of [
      { chainId },
      { chainId: String(chainId) },
      { chainId: '0x0' + chainId.toString(16) },
      { chainId: '0X' + chainId.toString(16) },
      { atomicRequired: undefined },
      { atomicRequired: 0 },
      { from: sender.toUpperCase() },
      { calls: [{ to, value: '1' }] },
      { calls: [{ to, value: 1 }] },
      { calls: [{ to, data: '0Xab' }] },
      { calls: [{ to: to.toUpperCase() }] },
    ])
      expect(() => normalizeDappCallsRequest({ ...valid, ...fields })).toThrow(
        expect.objectContaining({ code: -32602 })
      );
  }
);

it('preserves legacy request defaults and optional capabilities at both levels', () => {
  const capabilities = { future: { optional: true } };
  expect(
    parse({
      version: '1.0',
      atomicRequired: undefined,
      chainId: undefined,
      capabilities,
      calls: [{ to, value: 1, capabilities }],
    })
  ).toMatchObject({
    version: '1.0',
    requests: [{ from: sender, to, value: '0x1', data: '0x' }],
  });
});

it('reports distinct RPC errors for Frame parameters, authority, capabilities and size', () => {
  const large = { to, data: '0x' + 'ab'.repeat(12288) };
  expect(parse({ calls: [large, large] }).requests).toHaveLength(2);
  const cases: [number, object][] = [
    [-32602, { chainId: undefined }],
    [-32602, { calls: [{ to: sender }] }],
    [-32602, { calls: [{ data: '0x01' }] }],
    [-32602, { calls: [{ to, data: '0xbb456cb8' }] }],
    [4100, { from: to }],
    [5700, { capabilities: { paymaster: {} } }],
    [
      5700,
      { calls: [{ to, capabilities: { paymaster: { optional: false } } }] },
    ],
    [5710, { chainId: '0x1' }],
    [5710, { chainId: '0x1644' }],
    [5740, { calls: Array(9).fill(call) }],
    [5740, { calls: Array(51).fill(call) }],
    [5740, { calls: [{ to, data: '0x' + '00'.repeat(24577) }] }],
    [5740, { calls: [large, large, call] }],
    [5740, { calls: [call, { to, value: '0x' + 'ff'.repeat(32) }] }],
  ];
  for (const [code, fields] of cases)
    expect(() => parse(fields)).toThrow(expect.objectContaining({ code }));
  expect(() => normalizeFrameBatch([batch, batch], 57, sender)).toThrow(
    expect.objectContaining({ code: -32602 })
  );
});

it('rejects invalid identities, bridge calls, policy targets and oversized batches', () => {
  const large = '0x' + 'ab'.repeat(12289);
  for (const patch of [
    { from: to },
    { chainId: undefined },
    { chainId: '0x1' },
    { version: '9.0' },
    { calls: [] },
    { calls: Array(9).fill(call) },
    { calls: [call, { to: sender }] },
    { calls: [call, { to: null }] },
    { calls: [call, { to, gasPrice: '0x1' }] },
    { calls: [call, { to, data: '0xbb456cb8' }] },
    { calls: [call, { to, data: '0x9fa3c328' }] },
    { calls: [call, { ...call, value: '0x' + 'ff'.repeat(32) }] },
    {
      calls: [
        { to, data: large },
        { to, data: large },
      ],
    },
    { calls: [{ to, capabilities: { paymaster: {} } }] },
  ])
    expect(() => parse(patch)).toThrow();
  expect(() => normalizeFrameBatch([batch, batch], 57, sender)).toThrow();
});

it('offers atomic support only when granted by the active host', () => {
  const chain = {
    chainId: 57,
    frameSupported: true,
    atomicSupported: true,
    batchSupported: true,
  };
  const active = projectDappCapabilities({}, { accountAddress: sender, chain });
  expect(active).toEqual({
    '0x39': {
      atomic: { status: 'supported' },
      paliFrame: { type: '0x6', supported: true },
    },
  });
  expect(
    projectDappCapabilities(
      { chains: ['0x1'] },
      { accountAddress: sender, chain }
    )
  ).toEqual({});
  expect(
    projectDappCapabilities(
      {},
      { accountAddress: sender, chain: { ...chain, batchSupported: false } }
    )['0x39'].atomic
  ).toBeUndefined();
  expect(isSiteRequest('wallet_sendCalls')).toBe(true);
  expect(
    canReviewEvmDappRequest(
      'wallet_sendCalls',
      { chainId: 57, kind: 'ethereum', slip44: 60 },
      'HDAccount'
    )
  ).toBe(false);
});
