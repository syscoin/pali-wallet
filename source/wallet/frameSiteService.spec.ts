import { webcrypto } from 'crypto';
import {
  AbiCoder,
  ZeroAddress,
  concat,
  getAddress,
  id,
  keccak256,
  parseEther,
  toQuantity,
} from 'ethers';

import { frameSiteCall, frameSiteNetwork } from '../shared/frameSite';

import { decodeFrameTransaction, frameTransactionId } from './eip8141Frame.mjs';
import { fixture, network } from './frameRpc.fixture';
import { openFrameSite } from './frameSiteService';
import { decodeBatchCalls } from './nativeFrameCallRequest.mjs';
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
    if (chainId === 5757) expect(signed.tip).toBe(BigInt(0));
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

it.each([57, 5700, 5757] as const)(
  'retains the signed fee for an eligible site retry after a base fee change on %s',
  async (chainId) => {
    const { state, review, broadcasts, jobs } = await setup(chainId);
    const head = (height: number, baseFee: number) => {
      state.block = {
        hash: id('block ' + height),
        number: toQuantity(height),
        timestamp: toQuantity(10 + height),
        baseFeePerGas: toQuantity(baseFee),
      };
    };
    const maxFee = (view: {
      rows: readonly { label: string; value: string }[];
    }) => view.rows.find((row) => row.label === 'Maximum fee')!.value;
    const call = { data: '0x12345678', value: '0x0' };
    head(1, 1000000000);
    const first = await review(call);
    const previousFee = (view: typeof first.view) =>
      view.rows.find((r) => r.label === 'Earlier maximum fee')?.value;
    expect(previousFee(first.view)).toBeUndefined();
    state.lost = true;
    await expect(first.confirm()).rejects.toThrow();
    expect(broadcasts).toHaveLength(1);
    state.lost = false;

    head(2, 4000000000);
    const underpriced = await review(call);
    expect(underpriced.view.button).toBe('Replace');
    expect(previousFee(underpriced.view)).toBe(maxFee(first.view));
    expect(maxFee(underpriced.view)).not.toBe(maxFee(first.view));
    underpriced.close();

    head(3, 100000000);
    const balance = state.balance;
    state.balance = toQuantity(
      decodeFrameTransaction(broadcasts[0]).maxFee / BigInt(2)
    );
    const affordable = await review(call);
    expect(affordable.view.button).toBe('Replace');
    expect(previousFee(affordable.view)).toBe(maxFee(first.view));
    expect(maxFee(affordable.view)).not.toBe(maxFee(first.view));
    affordable.close();
    state.balance = balance;

    head(4, 1100000000);
    const changed = await review({ ...call, data: '0x12345679' });
    expect(changed.view.button).toBe('Replace');
    expect(previousFee(changed.view)).toBe(maxFee(first.view));
    expect(maxFee(changed.view)).not.toBe(maxFee(first.view));
    changed.close();
    const retry = await review(call);
    expect(retry.view.button).toBe('Resubmit');
    expect(previousFee(retry.view)).toBeUndefined();
    expect(maxFee(retry.view)).toBe(maxFee(first.view));
    const idBefore = frameTransactionId(decodeFrameTransaction(broadcasts[0]));
    await expect(retry.confirm()).resolves.toBe(idBefore);
    expect(broadcasts).toEqual([broadcasts[0], broadcasts[0]]);
    expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(1);
  },
  40000
);

it.each([57, 5700] as const)(
  'keeps exact site gas quotes separate from saved caps on %s',
  async (chainId) => {
    const { state, review, broadcasts, jobs } = await setup(chainId);
    state.block.baseFeePerGas = toQuantity(1000000000);
    const first = await review();
    await first.confirm();
    const exact = { gasPrice: toQuantity(1900000000) };
    const quoted = await review(exact);
    expect(quoted.view.button).toBe('Replace');
    state.block = {
      hash: id('next block'),
      number: '0x2',
      timestamp: '0x8',
      baseFeePerGas: toQuantity(2000000000),
    };
    await expect(quoted.confirm()).rejects.toThrow();
    await expect(review(exact)).rejects.toThrow(/fresh NEVM gas quote/);
    expect(broadcasts).toHaveLength(1);
    expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(1);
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
  refund?: string,
  l2Id = 5757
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
    ? [l2Id, mint, receiver, amount, '0x', 1000000, 800, [], refund ?? receiver]
    : [l2Id, mint, 0, 1000000, 800, refund ?? receiver, router, 0, payload];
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

it.each([
  ['native', 57, 5757, 7, 21250],
  ['registered', 57, 5757, 7, 21250],
  ['native', 5700, 57057, 100000000, 100010000],
  ['registered', 5700, 57057, 100000000, 100010000],
  ['native', 57, 5757, 999990000, 1000000000],
  ['native', 57, 5757, 1000000000, 1000010000],
] as const)(
  'preserves a quoted %s deposit from %i to %i at base %i and price %i',
  async (kind, chain, destination, base, price) => {
    const { state, review, broadcasts } = await setup(chain);
    state.block.baseFeePerGas = toQuantity(base);
    const { request, receiver } = hubDeposit(kind, undefined, destination);
    const draft = await review({ ...request, gasPrice: toQuantity(price) });
    const symbol = chain === 57 ? 'SYS' : 'tSYS';
    expect(draft.view.rows).toEqual(
      expect.arrayContaining([
        { label: 'zkSYS recipient', value: receiver },
        { label: 'Refund recipient', value: receiver },
        {
          label: 'Requested destination',
          value: chain === 57 ? 'zkSYS (5757)' : 'zkSYS Tanenbaum (57057)',
        },
        { label: 'L2 fee budget', value: '0.02 ' + symbol },
        kind === 'native'
          ? { label: 'Deposit amount', value: '1.0 ' + symbol }
          : { label: 'Amount in base units', value: '1200000' },
      ])
    );
    const gas = BigInt(
      draft.view.rows.find((r) => r.label === 'Gas limit')!.value
    );
    const hash = await draft.confirm();
    expect(broadcasts).toHaveLength(1);
    const tx = decodeFrameTransaction(broadcasts[0]);
    expect(frameTransactionId(tx)).toBe(hash);
    expect(tx.chainId).toBe(BigInt(chain));
    expect(tx.tip).toBe(BigInt(Math.min(price, 1000000000)));
    expect(tx.maxFee).toBe(BigInt(price) * gas);
    expect(BigInt(base) + tx.tip >= BigInt(price)).toBe(true);
    expect(tx.frames.at(-1)).toMatchObject({
      target: request.to,
      data: request.data,
      value: BigInt(request.value),
    });
  },
  40000
);

it('refuses an out-of-range or stale sub-gwei deposit before signing', async () => {
  const { state, review, jobs, broadcasts } = await setup(57);
  const { request } = hubDeposit('native');
  state.block.baseFeePerGas = toQuantity(7);
  for (const price of [6, 1000000008]) {
    await expect(
      review({ ...request, gasPrice: toQuantity(price) })
    ).rejects.toThrow(/fresh NEVM gas quote/);
  }
  const draft = await review({ ...request, gasPrice: toQuantity(21250) });
  state.block = {
    ...state.block,
    hash: id('price above quote'),
    number: '0x2',
    baseFeePerGas: toQuantity(21251),
  };
  await expect(draft.confirm()).rejects.toThrow(/fee cap|quote/);
  expect(broadcasts).toHaveLength(0);
  expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
});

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

it.each([
  [57, 57057],
  [5700, 5757],
] as const)(
  'keeps a mismatched deposit from %i to %i on the generic review',
  async (chain, destination) => {
    const { review, jobs } = await setup(chain);
    for (const kind of ['native', 'registered'] as const) {
      const { request } = hubDeposit(kind, undefined, destination);
      const draft = await review(request);
      const labels = draft.view.rows.map((r) => r.label);
      expect(labels).toContain('Contract call');
      expect(labels).not.toContain('zkSYS recipient');
      draft.close();
    }
    expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
  }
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

function withdrawalClaim(
  recipient: string,
  {
    registered = false,
    source = 5757,
    destination = 57,
    extraCall = false,
    sameAsset = true,
  } = {}
) {
  const origin = '0x' + '13'.repeat(20);
  const token = registered
    ? '0x' + '52'.repeat(20)
    : '0x0000000000000000000000000000000000000001';
  const assetId = (address: string) =>
    keccak256(
      coder.encode(
        ['uint256', 'address', 'address'],
        [57, '0x0000000000000000000000000000000000010004', address]
      )
    );
  const sys =
    '0x4bd1efd23883ff41cc94418c2545f141adaf956116e41956eacc78d5a0eecbe9';
  const salt = '0x' + '94'.repeat(32);
  const metadata = concat([
    '0x01',
    coder.encode(
      ['uint256', 'bytes', 'bytes', 'bytes'],
      [57, '0x', '0x', '0x']
    ),
  ]);
  const mint = coder.encode(
    ['address', 'address', 'address', 'uint256', 'bytes'],
    [origin, recipient, token, registered ? 1200000 : parseEther('1'), metadata]
  );
  const asset = sameAsset ? assetId(token) : sys;
  const payload = concat([
    selector('finalizeDeposit(uint256,bytes32,bytes)'),
    coder.encode(['uint256', 'bytes32', 'bytes'], [5757, asset, mint]),
  ]);
  const call = [
    '0x01',
    false,
    '0x' + '29'.repeat(20),
    '0x0000000000000000000000000000000000010003',
    0,
    payload,
  ];
  const encoded = coder.encode(
    [
      '(bytes1,uint256,uint256,bytes32,bytes32,(bytes1,bool,address,address,uint256,bytes)[],(bytes,bytes,bool,bytes32))',
    ],
    [
      [
        '0x01',
        5757,
        destination,
        sys,
        keccak256(concat([origin, salt])),
        extraCall ? [call, call] : [call],
        ['0x', concat(['0x0001000002167d14', origin]), false, salt],
      ],
    ]
  );
  const proof = '(uint256,uint256,uint256,(uint16,address,bytes),bytes32[])';
  const data = concat([
    selector('executeBundle(bytes,' + proof + ')'),
    coder.encode(
      ['bytes', proof],
      [
        encoded,
        [
          source,
          3,
          1,
          [1, '0x000000000000000000000000000000000001000d', '0x'],
          [salt],
        ],
      ]
    ),
  ]);
  return { data, value: '0x0', to };
}

it.each(['recipient', 'separate payer'] as const)(
  'reviews a final SYS claim paid by the %s and signs those exact bytes',
  async (who) => {
    const { review, sender, broadcasts, jobs } = await setup(57);
    const recipient = who === 'recipient' ? sender : '0x' + '47'.repeat(20);
    const tx = withdrawalClaim(recipient);
    const draft = await review(tx);
    expect(draft.view.title).toBe('Review zkSYS withdrawal claim');
    expect(draft.view.rows).toEqual(
      expect.arrayContaining([
        { label: 'Source network', value: 'zkSYS (5757)' },
        { label: 'NEVM recipient', value: getAddress(recipient) },
        { label: 'Claim amount', value: '1.0 SYS' },
        { label: 'Fee payer', value: sender },
        { label: 'Claim handler', value: to },
        {
          label: 'Contract type',
          value: expect.stringContaining('Unverified'),
        },
        { label: 'Call data', value: tx.data },
        { label: 'Maximum fee', value: expect.stringMatching(/ SYS$/) },
      ])
    );
    expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
    await draft.confirm();
    expect(broadcasts).toHaveLength(1);
    expect(decodeFrameTransaction(broadcasts[0]).frames.at(-1)).toMatchObject({
      mode: 2,
      target: to.toLowerCase(),
      data: tx.data,
      value: BigInt(0),
    });
  },
  40000
);

it('shows registered claims in base units and leaves other bundle formats generic', async () => {
  const { review, jobs } = await setup(57);
  const receiver = '0x' + '47'.repeat(20);
  const token = await review(withdrawalClaim(receiver, { registered: true }));
  expect(token.view.rows).toEqual(
    expect.arrayContaining([
      { label: 'Amount in base units', value: '1200000' },
      { label: 'Origin token', value: '0x' + '52'.repeat(20) },
      { label: 'NEVM recipient', value: receiver },
    ])
  );
  expect(token.view.rows.some((r) => r.label === 'Claim amount')).toBe(false);
  token.close();
  const tx = withdrawalClaim(receiver);
  for (const request of [
    withdrawalClaim(receiver, { registered: true, sameAsset: false }),
    withdrawalClaim(receiver, { source: 57057 }),
    withdrawalClaim(receiver, { destination: 5700 }),
    withdrawalClaim(receiver, { extraCall: true }),
    { ...tx, value: '0x1' },
    { ...tx, data: tx.data + '00' },
  ]) {
    const draft = await review(request);
    expect(draft.view.title).toBe('Review site transaction');
    expect(draft.view.rows.some((r) => r.label === 'Contract call')).toBe(true);
    expect(draft.view.rows.some((r) => r.label === 'NEVM recipient')).toBe(
      false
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

async function batchSite(chain: 57 | 5700 | 5757) {
  const f = await setup(chain);
  const { owner, sender, journal, state } = f;
  Object.assign(state.block, { gasLimit: toQuantity(100000000) });
  const token = '0x' + 'aa'.repeat(20);
  const router = '0x' + 'bb'.repeat(20);
  const permit2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
  const tokenApproval = (amount: number) => ({
    to: token,
    data: concat([
      '0x095ea7b3',
      AbiCoder.defaultAbiCoder().encode(
        ['address', 'uint256'],
        [permit2, amount]
      ),
    ]),
  });
  const routerApproval = (amount: number) => ({
    to: permit2,
    data: concat([
      id('approve(address,address,uint160,uint48)').slice(0, 10),
      AbiCoder.defaultAbiCoder().encode(
        ['address', 'address', 'uint160', 'uint48'],
        [token, router, amount, 1234]
      ),
    ]),
  });
  const calls = [
    tokenApproval(42),
    routerApproval(42),
    { to: router, data: '0xaabbccdd' },
    routerApproval(0),
    tokenApproval(0),
  ];
  const prepare = (batchId?: string) =>
    openFrameSite({
      ...owner,
      transaction: {
        sender,
        method: 'wallet_sendCalls',
        journal,
        onBroadcast: owner.onBroadcast,
        params: [
          {
            version: '2.0.0',
            id: batchId,
            chainId: toQuantity(chain),
            from: sender,
            atomicRequired: true,
            calls,
          },
        ],
      },
    });
  return { ...f, calls, prepare };
}

it.each([57, 5700, 5757] as const)(
  'reviews and signs one atomic Frame application group on %s',
  async (chain) => {
    const { owner, calls, prepare, broadcasts, jobs, slots, rotate } =
      await batchSite(chain);
    const session = await prepare('0xabcd');
    const reviewed = calls.slice();
    calls.reverse();
    expect(session.view.title).toMatch(/atomic/i);
    expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
    await expect(session.confirm()).resolves.toBe('0xabcd');
    expect(broadcasts).toHaveLength(1);
    const tx = decodeFrameTransaction(broadcasts[0]);
    expect(tx.frames.map((frame) => frame.mode)).toEqual([
      3, 0, 1, 2, 2, 2, 2, 2, 2,
    ]);
    expect(tx.frames.slice(3).map((frame) => frame.flags)).toEqual([
      0, 4, 4, 4, 4, 0,
    ]);
    expect(
      decodeBatchCalls(tx.frames.slice(4), tx.sender).map((call) => ({
        to: call.target,
        data: call.data,
      }))
    ).toEqual(
      reviewed.map(({ to: target, data }) => ({ to: getAddress(target), data }))
    );
    expect(owner.onBroadcast).toHaveBeenCalledWith(frameTransactionId(tx));
    expect([...slots.values()].join('')).not.toContain(broadcasts[0].slice(2));
    expect(jobs.filter((job) => job.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
    ]);
    await rotate();
    await expect(prepare('0xABCD')).rejects.toMatchObject({ code: 5720 });
    calls.reverse();
    const next = await prepare();
    await expect(next.confirm()).resolves.toMatch(/^0x[0-9a-f]{128}$/);
    expect(
      decodeFrameTransaction(broadcasts[1]).frames.map((frame) => frame.mode)
    ).toEqual([3, 1, 2, 2, 2, 2, 2, 2]);
  },
  40000
);

it.each([57, 5700, 5757] as const)(
  'checks direct token grant and cleanup, leaves the spender call unchecked on %s',
  async (chain) => {
    const { calls, prepare, broadcasts } = await batchSite(chain);
    const spender = calls[2];
    const approve = (n: number) => ({
      to: calls[0].to,
      data: concat([
        '0x095ea7b3',
        coder.encode(['address', 'uint256'], [spender.to, n]),
      ]),
    });
    calls.splice(0, calls.length, approve(42), spender, approve(0));
    const session = await prepare();
    expect(
      session.view.rows
        .filter(({ label }) => label.endsWith('Return check'))
        .map(({ label }) => label)
    ).toEqual(['1. Return check', '3. Return check']);
    await session.confirm();
    const tx = decodeFrameTransaction(broadcasts[0]);
    const group = tx.frames.slice(-3);
    expect(group.map(({ flags }) => flags)).toEqual([4, 4, 0]);
    expect(group.map(({ target }) => target)).toEqual([
      null,
      spender.to.toLowerCase(),
      null,
    ]);
    for (const i of [0, 2]) {
      expect(group[i].data).toBe(
        concat(['0x4e9b1d08', calls[i].to, calls[i].data])
      );
    }
    expect(group[1].data).toBe(spender.data);
  },
  40000
);

it.each([57, 5700] as const)(
  'keeps the site ID available when the final account check stops a signed batch on %i',
  async (chain) => {
    const { owner, state, journal, slots, prepare, broadcasts, jobs } =
      await batchSite(chain);
    const session = await prepare('0x19');
    journal.write.mockImplementationOnce(async (key, sealed) => {
      slots.set(key, sealed);
      state.pending = true;
    });
    await expect(session.confirm()).rejects.toThrow();
    expect(broadcasts).toHaveLength(0);
    expect(owner.onBroadcast).not.toHaveBeenCalled();
    state.pending = false;
    const retry = await prepare('0x19');
    expect(retry.view.button).toBe('Resubmit');
    await expect(retry.confirm()).resolves.toBe('0x19');
    expect(broadcasts).toHaveLength(1);
    expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(1);
  },
  40000
);

it.each([57, 5700, 5757] as const)(
  'releases the site ID after a pre-dispatch cancellation on %i',
  async (chain) => {
    const { owner, prepare, broadcasts, jobs } = await batchSite(chain);
    const session = await prepare('0x1a');
    owner.onBroadcast.mockImplementationOnce(() => {
      throw Error('Permission withdrawn before dispatch');
    });
    await expect(session.confirm()).rejects.toThrow(/withdrawn/);
    expect(broadcasts).toHaveLength(0);
    const retry = await prepare('0x1a');
    await expect(retry.confirm()).resolves.toBe('0x1a');
    expect(broadcasts).toHaveLength(1);
    expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(1);
  },
  40000
);

it.each([57, 5700, 5757] as const)(
  'reserves the app batch ID before dispatch even when RPC loses its reply on %i',
  async (chain) => {
    const { state, prepare, broadcasts, jobs } = await batchSite(chain);
    const session = await prepare('0x17');
    state.lost = true;
    await expect(session.confirm()).rejects.toThrow();
    await expect(prepare('0x17')).rejects.toMatchObject({ code: 5720 });
    expect(broadcasts).toHaveLength(1);
    expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(1);
  }
);

it.each([57, 5700, 5757] as const)(
  'reviews the exact assets before the deployed Frame sends them out on %s',
  async (chain) => {
    const { sender, review, owner, broadcasts, rotate, jobs, journal, state } =
      await setup(chain);
    await rotate();
    Object.assign(state.block, { gasLimit: toQuantity(100000000) });
    const recipient = getAddress('0x' + 'da'.repeat(20));
    const multi = getAddress('0x' + 'be'.repeat(20));
    const transfer = (name: string, types: string[], args: unknown[]) => {
      const inputs = ['address', 'address', ...types, 'bytes'];
      const signature = name + '(' + inputs.join(',') + ')';
      return concat([
        id(signature).slice(0, 10),
        AbiCoder.defaultAbiCoder().encode(inputs, [
          sender,
          recipient,
          ...args,
          '0x1626ba7e',
        ]),
      ]);
    };
    const nft = transfer('safeTransferFrom', ['uint256'], [55]);
    const single = await review({ data: nft, value: '0x0' });
    expect(single.view.rows).toEqual(
      expect.arrayContaining([
        { label: 'Token contract', value: to },
        { label: 'Token sender', value: sender },
        { label: 'Recipient', value: recipient },
        { label: 'Token ID', value: '55' },
        { label: 'Call data', value: nft },
      ])
    );
    single.close();
    const group = transfer(
      'safeBatchTransferFrom',
      ['uint256[]', 'uint256[]'],
      [
        [101, 202],
        [2, 4],
      ]
    );
    const site = await openFrameSite({
      ...owner,
      transaction: {
        sender,
        journal,
        method: 'wallet_sendCalls',
        params: [
          {
            version: '2.0.0',
            chainId: toQuantity(chain),
            atomicRequired: true,
            calls: [
              { to, data: nft },
              { to: multi, data: group },
            ],
          },
        ],
      },
    });

    expect(site.view.rows).toEqual(
      expect.arrayContaining([
        { label: '1. Token ID', value: '55' },
        { label: '2. Token contract', value: multi },
        { label: '2. Recipient', value: recipient },
        { label: '2. Token ID 1', value: '101' },
        { label: '2. Amount 1', value: '2' },
        { label: '2. Token ID 2', value: '202' },
        { label: '2. Amount 2', value: '4' },
        { label: '2. Call data', value: group },
      ])
    );
    expect(jobs.some((job) => job.startsWith('sign'))).toBe(false);
    await site.confirm();
    expect(jobs.filter((job) => job.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
    ]);
    expect(broadcasts).toHaveLength(1);
    const tx = decodeFrameTransaction(broadcasts[0]);
    expect(getAddress(tx.sender)).toBe(sender);
    expect(tx.frames).toMatchObject([
      { mode: 3 },
      { mode: 1 },
      { mode: 2, flags: 0, target: null },
      { mode: 2, flags: 4, target: to.toLowerCase(), data: nft },
      { mode: 2, flags: 0, target: multi.toLowerCase(), data: group },
    ]);
  },
  40000
);

it.each([57, 5700, 5757] as const)(
  'links a signed ordinary replacement to the submitted batch on %i',
  async (chain) => {
    const { prepare, review, broadcasts, slots } = await batchSite(chain);
    await (await prepare('0xab')).confirm();
    const ordinary = await review();
    expect(ordinary.view.button).toBe('Replace');
    const replacement = await ordinary.confirm();
    expect(broadcasts).toHaveLength(2);
    const [batch, next] = broadcasts.map((raw) => decodeFrameTransaction(raw));
    expect(next.nonce).toBe(batch.nonce);
    expect(next.sender).toBe(batch.sender);
    expect(frameTransactionId(next)).toBe(replacement);
    const history = [...slots.values()].find((row) =>
      row.includes(frameTransactionId(batch))
    );
    expect(JSON.parse(history!)[0].alternatives).toEqual([replacement]);
    expect(history).not.toContain(broadcasts[1]);
  },
  40000
);
