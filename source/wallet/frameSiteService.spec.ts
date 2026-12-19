import { webcrypto } from 'crypto';
import {
  AbiCoder,
  ZeroAddress,
  concat,
  getAddress,
  id,
  parseEther,
  toQuantity,
} from 'ethers';

import { frameSiteCall, frameSiteNetwork } from '../shared/frameSite';

import { decodeFrameTransaction, frameTransactionId } from './eip8141Frame.mjs';
import { fixture, network } from './frameRpc.fixture';
import { openFrameSite } from './frameSiteService';
import { localPaymentLock } from './privateReceiptJournal';

const to = getAddress('0x' + 'ab'.repeat(20));
const value = toQuantity(parseEther('1'));
async function setup(chainId: 57 | 5757 | 5700) {
  const { options, state, broadcasts, jobs, rotate } = fixture(chainId);
  state.balance = toQuantity(parseEther('100'));
  const owner = { ...options, network: network(chainId) };
  const connect = await openFrameSite(owner);
  expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
  const sender = await connect.confirm();
  expect(sender).not.toEqual(owner.address);
  const slots = new Map<string, string>();
  const journal = {
    crypto: webcrypto as unknown as Crypto,
    lock: localPaymentLock(),
    read: jest.fn(async (key: string) => slots.get(key) ?? null),
    write: jest.fn(async (key: string, record: string) => {
      slots.set(key, record);
    }),
  };
  const tx = { from: sender, to, value, chainId: toQuantity(chainId) };
  const review = (fields: object = {}) =>
    openFrameSite({
      ...owner,
      transaction: {
        sender,
        params: [{ ...tx, ...fields }],
        journal,
        onBroadcast: options.onBroadcast,
      },
    });
  return {
    owner,
    sender,
    tx,
    review,
    journal,
    state,
    slots,
    broadcasts,
    jobs,
    rotate,
  };
}

afterEach(() => jest.restoreAllMocks());

it.each([57, 5700, 5757] as const)(
  'review and send a site call only from the registered Frame on %s',
  async (chainId) => {
    const { owner, sender, review, state, jobs, broadcasts, slots, rotate } =
      await setup(chainId);
    const data =
      '0x' +
      id('transfer(address,uint256)').slice(2, 10) +
      '00'.repeat(12) +
      '23'.repeat(20) +
      '0'.repeat(63) +
      '1';
    const draft = await review({ data, value: '0x0' });
    expect(draft.view.rows).toEqual(
      expect.arrayContaining([
        { label: 'From', value: sender },
        { label: 'To', value: to },
        { label: 'Call data', value: data },
        { label: 'Amount in base units', value: '1' },
      ])
    );
    expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
    const hash = await draft.confirm();
    await expect(draft.confirm()).rejects.toThrow(/already/);
    expect(broadcasts).toHaveLength(1);
    const signed = decodeFrameTransaction(broadcasts[0]);
    expect(frameTransactionId(signed)).toBe(hash);
    expect(signed.chainId).toEqual(BigInt(chainId));
    expect(getAddress(signed.sender)).toEqual(sender);
    expect(signed.frames[0].data.slice(2 + 112 * 2, 2 + 113 * 2)).toBe('ff');
    expect(signed.frames.at(-1)).toMatchObject({
      mode: 2,
      target: to.toLowerCase(),
      data,
      value: BigInt(0),
    });
    expect(owner.onBroadcast).toHaveBeenCalledWith(hash);
    expect([...slots.values()].join('')).not.toContain(broadcasts[0].slice(2));
    expect(slots.size).toBe(1);
    expect(jobs.filter((job) => job.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
    ]);
    state.pending = true;
    await expect(review()).rejects.toThrow(/pending/i);
    state.pending = false;
    await rotate();
    const next = await review();
    await next.confirm();
    const successor = decodeFrameTransaction(broadcasts[1]);
    expect(successor.nonce).toBe(BigInt(2));
    expect(getAddress(successor.sender)).toBe(sender);
    expect(successor.frames.at(-1)?.value).toBe(parseEther('1'));
  },
  40000
);

it.each([57, 5757] as const)(
  'deduplicates simultaneous approvals and resumes identical signed bytes after a lost reply on %s',
  async (chainId) => {
    const { state, review, broadcasts, jobs } = await setup(chainId);
    const first = await review(),
      later = await review();
    state.lost = true;
    const results = await Promise.allSettled([
      first.confirm(),
      later.confirm(),
    ]);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    expect(broadcasts).toHaveLength(1);
    state.lost = false;
    const retry = await review();
    expect(retry.view.title).toMatch(/Resubmit/);
    const repeatedId = await retry.confirm();
    expect(repeatedId).toBe(
      frameTransactionId(decodeFrameTransaction(broadcasts[0]))
    );
    expect(broadcasts).toEqual([broadcasts[0], broadcasts[0]]);
    expect(jobs.filter((job) => job.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
    ]);
  },
  40000
);

it('keeps unregistered profiles, raw envelopes and a different sender out of the Frame call path', () => {
  for (const chainId of [1, 57, 5700, 5757, 57057])
    expect(frameSiteNetwork(network(chainId))).toBeUndefined();
  const from = '0x' + '9a'.repeat(20);
  for (const patch of [
    { from: to },
    { to: from },
    { to: ZeroAddress },
    { chainId: 57 },
    { nonce: '0x1' },
    { type: 2 },
    { frames: [] },
    { gasPrice: 5 },
    { maxPriorityFeePerGas: 2 },
  ])
    expect(() =>
      frameSiteCall([{ from, to, value, ...patch }], 5757, from)
    ).toThrow();
});

it('does not dispatch after the wallet, signing policy or local journal changes', async () => {
  const { owner, state, review, broadcasts, jobs, journal, rotate } =
    await setup(5757);
  await expect(review({ from: owner.address })).rejects.toThrow();
  const cancelled = await review();
  cancelled.close();
  await expect(cancelled.confirm()).rejects.toThrow();
  const prior = await review();
  await rotate();
  await expect(prior.confirm()).rejects.toThrow();
  state.approved = true;
  await expect(review()).rejects.toThrow();
  expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
  state.approved = false;
  const valid = await review();
  journal.write.mockResolvedValue(undefined);
  await expect(valid.confirm()).rejects.toThrow(/saved/);
  expect(broadcasts).toHaveLength(0);
}, 40000);

const coder = AbiCoder.defaultAbiCoder();
const selector = (signature: string) => id(signature).slice(0, 10);

function hubDeposit(
  kind: 'native' | 'unversioned' | 'registered',
  refund?: string
) {
  const receiver = getAddress('0x' + 'ef'.repeat(20));
  const router = getAddress('0x' + 'ce'.repeat(20));
  const token = getAddress('0x' + 'bc'.repeat(20));
  const asset = id('registered token');
  const native = kind === 'native';
  const amount = native ? parseEther('1') : BigInt(1200000);
  const mint = parseEther('0.02') + (native ? amount : BigInt(0));
  const method = native
    ? 'requestL2TransactionDirect'
    : 'requestL2TransactionTwoBridges';
  const tuple = native
    ? '(uint256,uint256,address,uint256,bytes,uint256,uint256,bytes[],address)'
    : '(uint256,uint256,uint256,uint256,uint256,address,address,uint256,bytes)';
  const burn = coder.encode(
    ['uint256', 'address', 'address'],
    [amount, receiver, token]
  );
  const payload =
    kind === 'registered'
      ? concat(['0x01', coder.encode(['bytes32', 'bytes'], [asset, burn])])
      : coder.encode(
          ['address', 'uint256', 'address'],
          [token, amount, receiver]
        );
  const fields = native
    ? [5757, mint, receiver, amount, '0x', 1000000, 800, [], refund ?? receiver]
    : [5757, mint, 0, 1000000, 800, refund ?? receiver, router, 0, payload];
  const data = concat([
    selector(method + '(' + tuple + ')'),
    coder.encode([tuple], [fields]),
  ]);
  return {
    receiver,
    token,
    asset,
    router,
    request: { to: to.toLowerCase(), data, value: toQuantity(mint) },
  };
}

it.each(['native', 'registered'] as const)(
  'reviews the exact %s zkSYS deposit, with separate refund address and fee',
  async (kind) => {
    const { review, broadcasts } = await setup(57);
    const { receiver, token, router, asset, request } = hubDeposit(kind);
    const draft = await review(request);
    expect(draft.view.rows).toEqual(
      expect.arrayContaining([
        { label: 'Requested destination', value: 'zkSYS (5757)' },
        { label: 'zkSYS recipient', value: receiver },
        { label: 'Refund recipient', value: receiver },
        { label: 'L2 fee budget', value: '0.02 SYS' },
        {
          label: 'Contract type',
          value: expect.stringContaining('Unverified'),
        },
        ...(kind === 'native'
          ? [{ label: 'Deposit amount', value: '1.0 SYS' }]
          : [
              { label: 'L1 token', value: token },
              { label: 'Asset router', value: router },
              { label: 'Amount in base units', value: '1200000' },
            ]),
        ...(kind === 'registered' ? [{ label: 'Asset ID', value: asset }] : []),
      ])
    );
    await draft.confirm();
    expect(decodeFrameTransaction(broadcasts[0]).frames.at(-1)).toMatchObject({
      mode: 2,
      target: request.to,
      data: request.data,
      value: BigInt(request.value),
    });
  },
  40000
);

it('retains the generic review for a different refund, value or call shape', async () => {
  const { review, jobs } = await setup(57);
  const { request } = hubDeposit('registered');
  for (const other of [
    hubDeposit('native', to).request,
    hubDeposit('registered', to).request,
    hubDeposit('unversioned').request,
    { ...request, value: '0x0' },
    { ...request, data: request.data + '00' },
  ]) {
    const draft = await review(other);
    expect(draft.view.rows.map((r) => r.label)).toContain('Contract call');
    expect(draft.view.rows.map((r) => r.label)).not.toContain(
      'zkSYS recipient'
    );
    draft.close();
  }
  expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
}, 40000);

function interopWithdrawal(token: string) {
  const receiver = '0x' + '47'.repeat(20);
  const amount = parseEther('1');
  const asset = '0x' + '72'.repeat(32);
  const native = token === ZeroAddress ? amount : BigInt(0);
  const packed = coder.encode(
    ['uint256', 'address', 'address'],
    [amount, receiver, token]
  );
  const instruction = concat([
    '0x01',
    coder.encode(['bytes32', 'bytes'], [asset, packed]),
  ]);
  const attribute = (signature: string, n: bigint) =>
    concat([selector(signature), coder.encode(['uint256'], [n])]);
  const call = [
    '0x0001000000140000000000000000000000000000000000010003',
    instruction,
    [
      attribute('indirectCall(uint256)', native),
      attribute('interopCallValue(uint256)', BigInt(0)),
    ],
  ];
  return {
    receiver,
    asset,
    request: {
      to: '0x000000000000000000000000000000000001000d',
      value: toQuantity(native),
      data: concat([
        '0x5ef7e104',
        coder.encode(
          ['bytes', 'tuple(bytes,bytes,bytes[])[]', 'bytes[]'],
          [
            '0x00010000013900',
            [call],
            [attribute('interopBundleSalt(bytes32)', BigInt(123))],
          ]
        ),
      ]),
    },
  };
}

it.each([ZeroAddress, '0x' + '52'.repeat(20)])(
  'reviews and signs the same v33 withdrawal for %s',
  async (token) => {
    const { review, broadcasts } = await setup(5757);
    const { receiver, asset, request } = interopWithdrawal(token);
    const draft = await review(request);
    expect(draft.view.rows).toEqual(
      expect.arrayContaining([
        { label: 'NEVM recipient', value: receiver },
        { label: 'Asset ID', value: asset },
        ...(token === ZeroAddress
          ? [{ label: 'Value', value: '1.0 SYS' }]
          : [
              { label: 'L2 token', value: token },
              {
                label: 'Amount in base units',
                value: parseEther('1').toString(),
              },
            ]),
      ])
    );
    await draft.confirm();
    expect(decodeFrameTransaction(broadcasts[0]).frames.at(-1)).toMatchObject({
      mode: 2,
      target: request.to,
      data: request.data,
      value: BigInt(request.value),
    });
  },
  40000
);

it.each([
  [57, 1, 'Ethereum (1)'],
  [5700, 11155111, 'Sepolia (11155111)'],
] as const)(
  'shows the requested transfer destination and exact amount on %d',
  async (cid, domain, networkLabel) => {
    const { review, broadcasts } = await setup(cid);
    const data = concat([
      id('transferRemote(uint32,bytes32,uint256)').slice(0, 10),
      AbiCoder.defaultAbiCoder().encode(
        ['uint32', 'address', 'uint256'],
        [domain, to, parseEther('1')]
      ),
    ]);
    const router = '0x' + 'cd'.repeat(20);
    const call = await review({
      to: router,
      data,
      value: toQuantity(parseEther('1') + BigInt(2)),
    });
    expect(call.view.rows).toEqual(
      expect.arrayContaining([
        { label: 'Recipient', value: to },
        { label: 'Requested destination', value: networkLabel },
        { label: 'Amount in base units', value: parseEther('1').toString() },
        {
          label: 'Value',
          value: '1.000000000000000002 ' + (cid === 57 ? 'SYS' : 'tSYS'),
        },
        { label: 'Call data', value: data },
      ])
    );
    await call.confirm();
    expect(decodeFrameTransaction(broadcasts[0]).frames.at(-1)).toMatchObject({
      target: router,
      data,
      value: parseEther('1') + BigInt(2),
    });
  }
);

it('requires a consistent withdrawal review and shows the approval spender before signing', async () => {
  const { review, jobs } = await setup(5757);
  const { request } = interopWithdrawal(ZeroAddress);
  await expect(review({ ...request, value: '0x0' })).rejects.toThrow(
    /withdrawal/i
  );
  const data = concat([
    '0x095ea7b3',
    coder.encode(['address', 'uint256'], [to, 42]),
  ]);
  const approval = await review({
    data,
    value: '0x0',
    to: '0x' + '52'.repeat(20),
  });
  expect(approval.view.rows).toEqual(
    expect.arrayContaining([
      { label: 'Spender or operator', value: to },
      { label: 'Raw amount or token ID', value: '42' },
    ])
  );
  approval.close();
  expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
}, 40000);
