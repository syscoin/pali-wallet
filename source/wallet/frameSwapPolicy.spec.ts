import {
  AbiCoder,
  Interface,
  MaxUint256,
  ZeroAddress,
  getAddress,
  solidityPacked,
  toBeHex,
} from 'ethers';

import {
  assertMandatorySwapCalls,
  assertSwapWindow,
} from './frameSwapPolicy.mjs';

const permit = getAddress('0x000000000022D473030F116dDEE9F6B43aC78BA3');
const [sender, token, output, router, other] = [11, 22, 33, 44, 55].map((n) =>
  getAddress('0x' + String(n).repeat(20))
);
const timed = 'execute(bytes,bytes[],uint256)';
const open = 'execute(bytes,bytes[])';
const routes = new Interface(['function ' + timed, 'function ' + open]);
const erc20 = new Interface(['function approve(address,uint256)']);
const allowances = new Interface([
  'function approve(address,address,uint160,uint48)',
  'function lockdown((address,address)[])',
]);
const coder = AbiCoder.defaultAbiCoder();
const now = BigInt(1790000100);
const end = now + BigInt(120);
const call = (target: string, data: string, value = BigInt(0)) => ({
  kind: 'execute' as const,
  target,
  data,
  value,
});
const approval = (amount: number, spender = permit) =>
  call(token, erc20.encodeFunctionData('approve', [spender, amount]));
const grant = (
  amount: number,
  expiration: bigint | number,
  t = token,
  spender = router
) =>
  call(
    permit,
    allowances.encodeFunctionData('approve', [t, spender, amount, expiration])
  );
const revoke = grant(0, 0);
const clear = approval(0);
const v2 = (
  recipient = sender,
  amount: number | bigint = 42,
  minimum = 1,
  payer = true,
  path = [token, output]
) =>
  coder.encode(
    ['address', 'uint256', 'uint256', 'address[]', 'bool', 'uint256[]'],
    [recipient, amount, minimum, path, payer, []]
  );
const execute = (
  commands = '0x08',
  inputs = [v2()],
  deadline: bigint | null = end
) =>
  call(
    router,
    deadline === null
      ? routes.encodeFunctionData(open, [commands, inputs])
      : routes.encodeFunctionData(timed, [commands, inputs, deadline])
  );
const batch = [approval(42), grant(42, end), execute(), revoke, clear];

it('requires one mandatory V2 or V3 exact-input command on both execute overloads', () => {
  for (const deadline of [end, null]) {
    const route = (commands: string, inputs = [v2()]) =>
      assertMandatorySwapCalls([execute(commands, inputs, deadline)], sender);
    expect(() => route('0x08')).not.toThrow();
    for (const command of [
      '0x88',
      '0x80',
      '0x48',
      '0x21',
      '0xa1',
      '0x0a',
      '0x03',
      '0x01',
      '0x09',
    ])
      expect(() => route(command)).toThrow(/Universal Router/);
    const plan = coder.encode(['bytes', 'bytes[]'], ['0x88', [v2()]]);
    expect(() => route('0x21', [plan])).toThrow(/Universal Router/);
    expect(() => route('0x0808', [v2(), v2()])).toThrow(/Universal Router/);
    expect(() => route('0x08', [v2(), v2()])).toThrow(/Universal Router/);
    expect(() => route('0x08', [])).toThrow(/Universal Router/);
    const path = solidityPacked(
      ['address', 'uint24', 'address'],
      [token, 500, output]
    );
    const curve = (p: string, prices: number[]) =>
      coder.encode(
        ['address', 'uint256', 'uint256', 'bytes', 'bool', 'uint256[]'],
        [toBeHex(1, 20), 42, 1, p, true, prices]
      );
    expect(() => route('0x00', [curve(path, [1])])).not.toThrow();
    expect(() => route('0x00', [curve(path, [1, 2])])).toThrow(
      /Universal Router/
    );
    expect(() => route('0x00', [curve(path + '00', [])])).toThrow(
      /Universal Router/
    );
  }
});

it('rejects nonliteral inputs, redirection, zero minimums and router-balance swaps', () => {
  for (const bytes of [
    v2(other),
    v2(toBeHex(2, 20)),
    v2(ZeroAddress),
    v2(sender, 42, 0),
    v2(sender, 42, 1, false),
    v2(sender, 42, 1, true, [token]),
    v2(sender, 42, 1, true, [ZeroAddress, output]),
    ...[
      0,
      (BigInt(1) << BigInt(128)) - BigInt(1),
      (BigInt(1) << BigInt(160)) - BigInt(1),
      BigInt(1) << BigInt(255),
      MaxUint256,
    ].map((n) => v2(sender, n)),
  ])
    expect(() =>
      assertMandatorySwapCalls([execute('0x08', [bytes])], sender)
    ).toThrow(/Universal Router/);
  expect(() =>
    assertMandatorySwapCalls([execute(), execute()], sender)
  ).toThrow(/Universal Router/);
});

it('checks the exact token, spender, amounts, action order and both revocations', () => {
  expect(() => assertMandatorySwapCalls(batch, sender)).not.toThrow();
  const unrelated = call(other, '0x1234');
  expect(() =>
    assertMandatorySwapCalls([unrelated, ...batch, unrelated], sender)
  ).not.toThrow();
  expect(() =>
    assertMandatorySwapCalls([approval(42), grant(90, 0), unrelated], sender)
  ).not.toThrow();
  const replace = (i: number, changed: ReturnType<typeof call>) =>
    batch.map((c, j) => (i === j ? changed : c));
  for (const calls of [
    ...[0, 1, 3, 4].map((i) => batch.filter((_, j) => j !== i)),
    ...batch.map((c, i) => replace(i, { ...c, value: BigInt(1) })),
    ...batch.map((c, i) => replace(i, { ...c, target: other })),
    ...batch.map((c, i) => replace(i, { ...c, data: c.data + '00' })),
    replace(0, approval(41)),
    replace(0, approval(42, other)),
    replace(1, grant(43, end)),
    replace(1, grant(42, end, other)),
    replace(1, grant(42, end, token, other)),
    replace(1, grant(42, end - BigInt(1))),
    replace(2, execute('0x08', [v2()], null)),
    replace(2, execute('0x08', [v2(sender, 41)])),
    replace(3, grant(1, 0)),
    replace(3, grant(0, end)),
    replace(3, grant(0, 0, output)),
    replace(3, grant(0, 0, token, other)),
    replace(
      3,
      call(
        permit,
        allowances.encodeFunctionData('lockdown', [[[output, router]]])
      )
    ),
    replace(4, approval(1)),
    replace(4, approval(0, other)),
    [batch[1], batch[0], ...batch.slice(2)],
    [batch[0], batch[1], unrelated, ...batch.slice(2)],
    [...batch, approval(42)],
  ])
    expect(() => assertMandatorySwapCalls(calls, sender)).toThrow(
      /Universal Router/
    );
});

it('uses the observed chain time when signing while leaving structural replay deterministic', () => {
  expect(() => assertSwapWindow(batch, sender, now)).not.toThrow();
  expect(() => assertSwapWindow(batch, sender, end)).toThrow(/deadline/);
  expect(() => assertSwapWindow(batch, sender, undefined)).toThrow(/deadline/);
  for (const seconds of [0, 1800]) {
    const bounded = [
      approval(42),
      grant(42, seconds ? now + BigInt(seconds) : 0),
      ...batch.slice(2),
    ];
    expect(() => assertSwapWindow(bounded, sender, now)).not.toThrow();
  }
  const distant = now + BigInt(1801);
  expect(() =>
    assertSwapWindow([execute('0x08', [v2()], distant)], sender, now)
  ).toThrow(/deadline/);
  const calls = [approval(42), grant(42, distant), ...batch.slice(2)];
  expect(() => assertSwapWindow(calls, sender, now)).toThrow(/deadline/);
  expect(() =>
    assertSwapWindow([call(other, '0x1234')], sender, undefined)
  ).not.toThrow();
});
