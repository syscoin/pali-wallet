import {
  AbiCoder,
  Interface,
  MaxUint256,
  ZeroHash,
  getAddress,
  solidityPacked,
  toBeHex,
} from 'ethers';

import { type FrameSiteSummary, frameSiteReview } from './frameSiteReview';

const account = getAddress('0x' + 'ab'.repeat(20));
const token = getAddress('0x' + 'cd'.repeat(20));
const other = getAddress('0x' + 'ef'.repeat(20));
const permit = getAddress('0x000000000022D473030F116dDEE9F6B43aC78BA3');
const router = getAddress('0x' + '48'.repeat(20));
const erc = new Interface([
  'function approve(address,uint256)',
  'function setApprovalForAll(address,bool)',
  'function transfer(address,uint256)',
]);
const permissions = new Interface([
  'function approve(address,address,uint160,uint48)',
  'function lockdown((address,address)[])',
]);
const routes = new Interface([
  'function execute(bytes,bytes[],uint256)',
  'function execute(bytes,bytes[])',
]);
const encode = AbiCoder.defaultAbiCoder();
const max160 = (BigInt(1) << BigInt(160)) - BigInt(1);
const call = (target: string, data: string, value = BigInt(0)) => ({
  kind: 'execute' as const,
  target,
  data,
  value,
});
const grant = (amount: bigint, expiration: bigint | number) =>
  permissions.encodeFunctionData('approve', [
    token,
    router,
    amount,
    expiration,
  ]);
const summary = (action: FrameSiteSummary['action']): FrameSiteSummary => ({
  action,
  chainId: BigInt(5757),
  expectedFeeAsset: 'SYS',
  maxFee: BigInt(123),
  maxGas: BigInt(456),
  nonce: BigInt(1),
  rotation: BigInt(2),
  sender: account,
  signingHash: ZeroHash,
  tip: BigInt(0),
});
const origin = 'https://wallet.example';
function review(
  calls: ReturnType<typeof call>[],
  prior?: Parameters<typeof frameSiteReview>[2]
) {
  const value = calls.reduce((sum, entry) => sum + entry.value, BigInt(0));
  const view = frameSiteReview(
    origin,
    summary({ kind: 'batch', calls, value }),
    prior
  );
  const fields = Object.fromEntries(
    view.rows.map(({ label, value: text }) => [label, text])
  );
  expect(Object.keys(fields)).toHaveLength(view.rows.length);
  return { ...view, fields };
}
it('shows the ordered token, Permit2, swap and revoke instructions without trusting the targets', () => {
  const input = encode.encode(
    ['address', 'uint256', 'uint256', 'address[]', 'bool', 'uint256[]'],
    [account, 42, 39, [token, other], true, [100]]
  );
  const swap = routes.encodeFunctionData('execute(bytes,bytes[],uint256)', [
    '0x08',
    [input],
    1790000120,
  ]);
  const calls = [
    call(token, erc.encodeFunctionData('approve', [permit, 42])),
    call(permit, grant(BigInt(42), 1790000340)),
    call(router, swap),
    call(
      permit,
      permissions.encodeFunctionData('lockdown', [
        [
          [token, router],
          [other, router],
        ],
      ])
    ),
    call(token, erc.encodeFunctionData('approve', [permit, 0])),
  ];
  const { title, button, description, rows, fields } = review(calls);
  expect(title).toMatch(/atomic batch/i);
  expect(button).toMatch(/approve/i);
  expect(description).toMatch(/rotate/i);
  expect(description).toMatch(/restores prior allowances/i);
  expect(fields['1. Return check']).toBe('Requires true. Empty returns fail.');
  expect(fields['5. Return check']).toBe(fields['1. Return check']);
  expect(
    rows.filter((r) => r.label.startsWith('Call ')).map((r) => r.value)
  ).toEqual(calls.map((c) => c.target));
  expect(
    rows.filter((r) => r.label.endsWith('Call data')).map((r) => r.value)
  ).toEqual(calls.map((c) => c.data));
  expect(
    rows
      .filter(({ label }) => label.endsWith('Return check'))
      .map(({ label }) => label)
  ).toEqual(['1. Return check', '5. Return check']);
  expect(fields).toMatchObject({
    '1. Token contract': token,
    '1. Spender or operator': permit,
    '1. Raw amount or token ID': '42',
    '2. Token': token,
    '2. Spender': router,
    '2. Allowance in base units': '42',
    '2. Allowance expires': expect.stringContaining('1790000340'),
    '2. Contract type': expect.stringMatching(/Unverified/),
    '3. Contract type': expect.stringMatching(/Unverified/),
    '3. Payer': account + ' (account via Permit2)',
    '3. Recipient': account,
    '3. Input in base units': '42',
    '3. Minimum output in base units': '39',
    '3. Swap deadline': expect.stringContaining('1790000120'),
    '3. Token path': token + ' → ' + other,
    '4. Revoke token 1': token,
    '4. Revoke token 2': other,
    '4. Revoke spender 2': router,
    '5. If ERC-20': expect.stringMatching(/Revoke.*NFT/),
  });
});
it('puts fees and sender before the complete raw payload even on replacement', () => {
  const calls = [
    call(token, '0x' + 'ab'.repeat(16 * 1024)),
    call(other, '0x1234'),
  ];
  for (const prior of [undefined, { id: ZeroHash, maxFee: BigInt(17) }]) {
    const { rows } = review(calls, prior);
    const firstData = rows.length - calls.length;
    expect(rows.slice(firstData).map((r) => r.value)).toEqual(
      calls.map((c) => c.data)
    );
    const labels = rows.slice(0, firstData).map((r) => r.label);
    expect(labels).toContain('Maximum fee');
    expect(labels).toContain('From');
    if (prior) expect(labels).toContain('Earlier maximum fee');
  }
});

it('leaves ambiguous NFT approvals and mismatched grant pairs unchecked', () => {
  const approve = (spender: string, n: number) =>
    call(token, erc.encodeFunctionData('approve', [spender, n]));
  const standalone = approve(router, 42);
  const clear = approve(router, 0);
  for (const calls of [
    [standalone],
    [clear, call(router, '0x'), standalone],
    [standalone, call(other, '0x'), clear],
    [standalone, call(router, '0x'), approve(other, 0)],
    [standalone, call(router, '0x'), { ...clear, target: other }],
  ])
    expect(
      review(calls).rows.some(({ label }) => label.endsWith('Return check'))
    ).toBe(false);
});

it('names dangerous allowances and distinguishes zero approval from zero expiry', () => {
  const { fields } = review([
    call(token, erc.encodeFunctionData('approve', [permit, MaxUint256])),
    call(permit, grant(max160, 0)),
    call(permit, grant(BigInt(0), (BigInt(1) << BigInt(48)) - BigInt(1))),
    call(other, erc.encodeFunctionData('setApprovalForAll', [router, false])),
  ]);
  expect(fields['1. If ERC-20']).toMatch(/maximum/);
  expect(fields['2. Allowance in base units']).toBe(max160 + ' (unlimited)');
  expect(fields['2. Allowance expires']).toMatch(/current block/);
  expect(fields['3. Allowance in base units']).toBe('0 (revoke)');
  expect(fields['3. Allowance expires']).toBe('281474976710655 Unix seconds');
  expect(fields['4. All assets']).toBe('Revoke');
});
it('shows the caller, minimum, fee and missing deadline for a standalone V3 swap', () => {
  const path = solidityPacked(
    ['address', 'uint24', 'address'],
    [token, 3000, other]
  );
  const input = encode.encode(
    ['address', 'uint256', 'uint256', 'bytes', 'bool'],
    [toBeHex(1, 20), 42, 12, path, true]
  );
  const swap = routes.encodeFunctionData('execute(bytes,bytes[])', [
    '0x00',
    [input],
  ]);
  const { fields } = review([call(router, swap)]);
  expect(fields).toMatchObject({
    '1. Recipient': account + ' (caller)',
    '1. Payer': account + ' (account via Permit2)',
    '1. Swap deadline': 'No deadline',
    '1. Minimum output in base units': '12',
    '1. Token path': token + ' → ' + other,
    '1. Pool fees in millionths': '3000',
  });
});
it('keeps opaque calls and the native amount of each call visible during replacement', () => {
  const calls = [
    call(token, '0x', BigInt(4)),
    call(other, '0x12345678', BigInt(5)),
  ];
  const { fields, title } = review(calls, { id: ZeroHash, maxFee: BigInt(17) });
  expect(fields).toMatchObject({
    '1. Call data': '0x',
    '2. Call data': '0x12345678',
    '2. Contract call': expect.stringMatching(/cannot describe/),
    '1. Value': '0.000000000000000004 SYS',
    '2. Value': '0.000000000000000005 SYS',
    'Total native value': '0.000000000000000009 SYS',
    'Earlier transaction': ZeroHash,
  });
  expect(title).toMatch(/Replace/);
  expect(() =>
    frameSiteReview(origin, summary({ kind: 'batch', calls, value: BigInt(5) }))
  ).toThrow(/batch value/i);
});
it('rejects incomplete or noncanonical approvals in any position', () => {
  const raw = grant(BigInt(42), 400);
  for (const data of [
    raw + '00',
    raw.slice(0, 10),
    raw.slice(0, 138) + 'ff' + raw.slice(140),
    permissions.encodeFunctionData('lockdown', [[[token, router]]]) + '00',
    erc.encodeFunctionData('approve', [permit, 42]) + '00',
  ])
    expect(() => review([call(permit, '0x'), call(other, data)])).toThrow(
      /approval/i
    );
});
it('rejects redirected or optional commands and noncanonical swaps before review', () => {
  const input = encode.encode(
    ['address', 'uint256', 'uint256', 'address[]', 'bool'],
    [account, 42, 1, [token, other], true]
  );
  const execute = (commands: string, inputs: string[]) =>
    routes.encodeFunctionData('execute(bytes,bytes[])', [commands, inputs]);
  for (const data of [
    execute('0x88', [input]),
    execute('0x0805', [input, input]),
    execute('0x08', [input + '00']),
    execute('0x08', [input]) + '00',
  ]) {
    expect(() => review([call(router, data)])).toThrow(/Universal Router/);
  }
});
it('also shows unverified Permit2 parameters for a single call', () => {
  const action = call(permit, grant(BigInt(1), 1790000120));
  const view = frameSiteReview(origin, summary(action));
  expect(view.rows).toEqual(
    expect.arrayContaining([
      { label: 'To', value: permit },
      { label: 'Call data', value: action.data },
      { label: 'Spender', value: router },
    ])
  );
});

it('keeps transfer recipients and authority changes distinct in the same batch', () => {
  const { fields } = review([
    call(token, erc.encodeFunctionData('transfer', [other, 8])),
    call(token, erc.encodeFunctionData('setApprovalForAll', [router, true])),
  ]);
  expect(fields).toMatchObject({
    '1. Recipient': other,
    '1. Amount in base units': '8',
    '2. Spender or operator': router,
    '2. All assets': 'Allow',
  });
});

const safe721 = 'safeTransferFrom(address,address,uint256)';
const safe721Data = 'safeTransferFrom(address,address,uint256,bytes)';
const safe1155 = 'safeTransferFrom(address,address,uint256,uint256,bytes)';
const multi1155 =
  'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)';
const nft = new Interface(
  [
    safe721,
    safe721Data,
    safe1155,
    multi1155,
    'transferFrom(address,address,uint256)',
  ].map((method) => 'function ' + method)
);

it.each([
  {
    method: safe721,
    args: [MaxUint256],
    standard: 'ERC-721',
    fields: { 'Token ID': String(MaxUint256), Amount: '1' },
  },
  {
    method: safe721Data,
    args: [0, '0xcafe'],
    standard: 'ERC-721',
    fields: { 'Token ID': '0', Amount: '1', 'Receiver data': '2 bytes' },
  },
  {
    method: safe1155,
    args: [17, MaxUint256, '0x'],
    standard: 'ERC-1155',
    fields: {
      'Token ID': '17',
      Amount: String(MaxUint256),
      'Receiver data': '0 bytes',
    },
  },
  {
    method: multi1155,
    args: [[18, 18], [9, 3], '0xcafe'],
    standard: 'ERC-1155',
    fields: {
      'Token ID 1': '18',
      'Amount 1': '9',
      'Token ID 2': '18',
      'Amount 2': '3',
    },
  },
])(
  'shows $method in both single and atomic reviews',
  ({ method, args, standard, fields }) => {
    const data = nft.encodeFunctionData(method, [router, other, ...args]);
    const action = call(token, data);
    const single = frameSiteReview(origin, summary(action));
    const batch = review([call(permit, '0x'), action]);
    const expected = {
      'Token contract': token,
      'Requested method': method,
      'Contract type': expect.stringContaining('Unverified ' + standard),
      'Token sender': router,
      Recipient: other,
      'Call data': data,
      ...fields,
    };
    for (const [label, value] of Object.entries(expected)) {
      expect(single.rows).toContainEqual({ label, value });
      expect(batch.fields['2. ' + label]).toEqual(value);
    }
    expect(single.rows).toContainEqual({ label: 'From', value: account });
  }
);

it('warns without showing a partial NFT list or guessing the transfer standard', () => {
  const many = Array.from({ length: 17 }, (_, index) => index);
  const multi = (ids: number[], amounts: number[]) =>
    nft.encodeFunctionData(multi1155, [account, other, ids, amounts, '0x']);
  const limit = many.slice(0, 16);
  const full = review([call(token, multi(limit, limit))]);
  expect(full.fields['1. Token ID 16']).toBe('15');
  const extra =
    nft.encodeFunctionData(safe721Data, [account, other, 5, '0x']) + '00';
  for (const data of [
    extra,
    multi([1, 2], [3]),
    multi([], []),
    multi(many, many),
    multi([1], [2]).slice(0, 10),
    nft.encodeFunctionData('transferFrom', [account, other, 1]),
  ]) {
    const single = frameSiteReview(origin, summary(call(token, data)));
    expect(single.rows).toContainEqual({ label: 'Call data', value: data });
    expect(single.rows).toContainEqual({
      label: 'Contract call',
      value: expect.stringMatching(/before approving/),
    });
    const { fields } = review([call(token, data)]);
    expect(fields['1. Call data']).toBe(data);
    expect(fields['1. Contract call']).toMatch(/before approving/);
    expect(fields['1. Token ID 1']).toBeUndefined();
    expect(fields['1. Token ID']).toBeUndefined();
    expect(fields['1. Recipient']).toBeUndefined();
  }
});
