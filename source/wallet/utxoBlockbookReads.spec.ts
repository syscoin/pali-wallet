import {
  classifyUtxoQuoteFundingError,
  UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED,
} from '../shared/utxoSendErrors';

import { createOwnedUtxoBlockbookRead } from './utxoBlockbookReads';

const url = 'https://blockbook.invalid';
const funding = `${url}/api/v2/utxo/selected-address`;
const raw = (hex: string) => `${url}/api/v2/tx/${hex.repeat(64)}`;
const scope = {
  address: 'selected-address',
  kind: 'wallet',
  url,
  xpub: 'selected-xpub',
} as const;

const reply = (source: string, body: string, status = 200) => {
  const response = new Response(body, { status });
  Object.defineProperty(response, 'url', { value: source });
  return response;
};

it('binds asset metadata to one canonical GUID and a 64 KiB response', async () => {
  const { signal } = new AbortController();
  const endpoint = `${url}/api/v2/asset/123456?details=basic`;
  const fetch = jest.fn(async (source: string) => reply(source, '{}'));
  const read = createOwnedUtxoBlockbookRead(
    { kind: 'asset', assetGuid: '123456', url },
    signal,
    () => undefined,
    fetch
  );
  for (const wrong of [
    funding,
    raw('a'),
    `${url}/api/v2/estimatefee/1`,
    endpoint.replace('123456', '123457'),
    endpoint.replace('basic', 'tokens'),
  ]) {
    await expect(read.fetch(wrong, { method: 'GET', signal })).rejects.toThrow(
      'route'
    );
  }
  expect(fetch).not.toHaveBeenCalled();
  await expect(
    read.fetch(endpoint, { method: 'GET', signal })
  ).resolves.toBeDefined();
  fetch.mockResolvedValueOnce(reply(endpoint, 'x'.repeat(64 * 1024 + 1)));
  await expect(
    read.fetch(endpoint, { method: 'GET', signal })
  ).rejects.toMatchObject({ name: 'ResponseSizeLimitError' });
  expect(() =>
    createOwnedUtxoBlockbookRead(
      { kind: 'asset', assetGuid: '0123456', url },
      signal,
      () => undefined,
      fetch
    )
  ).toThrow('Invalid owned Blockbook asset');
});

it('admits only a captured GET with its exact account and signal', async () => {
  const { signal } = new AbortController();
  const fetch = jest.fn(async (request: string) => reply(request, '[]'));
  const read = createOwnedUtxoBlockbookRead(
    scope,
    signal,
    () => undefined,
    fetch
  );
  const options = { method: 'GET', signal };

  await expect(read.fetch(`${funding}-other`, options)).rejects.toThrow(
    'route'
  );
  await expect(
    read.fetch(funding, { ...options, method: 'POST' })
  ).rejects.toThrow('request');
  await expect(read.fetch(funding, { method: 'GET' })).rejects.toThrow(
    'request'
  );
  await expect(
    read.fetch(`https://other.invalid${new URL(funding).pathname}`, options)
  ).rejects.toThrow('endpoint');
  expect(fetch).not.toHaveBeenCalled();
  const response = await read.fetch(funding, options);
  await expect(response.json()).resolves.toEqual([]);
  expect(fetch).toHaveBeenCalledWith(
    funding,
    expect.objectContaining({
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
    })
  );
});

it('aborts transport during a held response and discards late bytes', async () => {
  const controller = new AbortController();
  let finish!: (response: Response) => void;
  const fetch = jest.fn<Promise<Response>, [string, RequestInit]>(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
  );
  const read = createOwnedUtxoBlockbookRead(
    scope,
    controller.signal,
    () => undefined,
    fetch
  );
  const pending = read.fetch(funding, {
    method: 'GET',
    signal: controller.signal,
  });
  const reject = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await reject;
  expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
  const response = reply(funding, '[]');
  const cancel = jest.spyOn(response.body!, 'cancel');
  finish(response);
  await Promise.resolve();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('refuses a different response URL or an oversized response before JSON parsing', async () => {
  const { signal } = new AbortController();
  const fetch = jest
    .fn<Promise<Response>, []>()
    .mockResolvedValueOnce(reply(`${funding}-other`, '[]'))
    .mockResolvedValueOnce(reply(funding, 'x'.repeat(1024 * 1024 + 1)));
  const read = createOwnedUtxoBlockbookRead(
    scope,
    signal,
    () => undefined,
    fetch
  );
  const request = () => read.fetch(funding, { method: 'GET', signal });
  await expect(request()).rejects.toMatchObject({
    code: 'UTXO_FUNDING_UNAVAILABLE',
  });
  await expect(request()).rejects.toMatchObject({
    code: 'UTXO_FUNDING_UNAVAILABLE',
  });
});

it('binds detail reads to one txid and bounds the decoded body', async () => {
  const { signal } = new AbortController();
  const fetch = jest
    .fn(async (request: string) => reply(request, '{"hex":"abc123"}'))
    .mockResolvedValueOnce(reply(raw('a'), 'x'.repeat(1024 * 1024 + 1)));
  const read = createOwnedUtxoBlockbookRead(
    { kind: 'detail', txid: 'a'.repeat(64), url },
    signal,
    () => undefined,
    fetch
  );
  const request = (endpoint: string) =>
    read.fetch(endpoint, { method: 'GET', signal });
  await expect(request(funding)).rejects.toThrow('route');
  await expect(request(`${url}/api/v2/estimatefee/1`)).rejects.toThrow('route');
  await expect(request(raw('b'))).rejects.toThrow('route');
  expect(fetch).not.toHaveBeenCalled();
  await expect(request(raw('a'))).rejects.toMatchObject({
    name: 'ResponseSizeLimitError',
  });
  const response = await request(raw('a'));
  await expect(response.json()).resolves.toEqual({ hex: 'abc123' });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('cancels an in-flight detail body when its wallet operation is retired', async () => {
  const controller = new AbortController();
  let started!: () => void;
  const firstRead = new Promise<void>((resolve) => {
    started = resolve;
  });
  const cancel = jest.fn();
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        cancel,
        pull() {
          started();
          return new Promise<void>((resolve) => {
            controller.signal.addEventListener('abort', () => resolve(), {
              once: true,
            });
          });
        },
      },
      { highWaterMark: 0 }
    )
  );
  Object.defineProperty(response, 'url', { value: raw('a') });
  const fetch = jest.fn<Promise<Response>, [string, RequestInit]>(
    async () => response
  );
  const read = createOwnedUtxoBlockbookRead(
    { kind: 'detail', txid: 'a'.repeat(64), url },
    controller.signal,
    () => undefined,
    fetch
  );
  const pending = read.fetch(raw('a'), {
    method: 'GET',
    signal: controller.signal,
  });
  const rejected = expect(pending).rejects.toMatchObject({
    name: 'AbortError',
  });
  await firstRead;
  controller.abort();
  await rejected;
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
});

it('shares overlapping raw responses and refuses all cache use once authority changes', async () => {
  const { signal } = new AbortController();
  const options = { method: 'GET', signal };
  const endpoint = raw('a');
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>((done) => {
    resolve = done;
  });
  const fetch = jest.fn(() => pending);
  let current = true;
  const read = createOwnedUtxoBlockbookRead(
    scope,
    signal,
    () => {
      if (!current) throw new Error('Revoked');
    },
    fetch
  );
  const first = read.fetch(endpoint, options);
  const second = read.fetch(endpoint, options);
  resolve(reply(endpoint, '{"hex":"abc123"}'));
  const responses = await Promise.all([first, second]);
  await expect(
    Promise.all(responses.map((response) => response.json()))
  ).resolves.toEqual([{ hex: 'abc123' }, { hex: 'abc123' }]);
  const late = read.fetch(endpoint, options);
  current = false;
  await expect(late).rejects.toThrow('Revoked');
  await expect(read.fetch(endpoint, options)).rejects.toThrow('Revoked');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('does not retain failed raw reads or reuse a response across owners', async () => {
  const endpoint = raw('a');
  const fetch = jest
    .fn(async () => reply(endpoint, '{}'))
    .mockResolvedValueOnce(reply(endpoint, '', 500))
    .mockRejectedValueOnce(new Error('Offline'));
  const open = () =>
    createOwnedUtxoBlockbookRead(
      scope,
      new AbortController().signal,
      () => undefined,
      fetch
    );
  const request = (read: ReturnType<typeof open>) =>
    read.fetch(endpoint, { method: 'GET', signal: read.signal });
  const first = open();
  await expect(request(first)).resolves.toHaveProperty('status', 500);
  await expect(request(first)).rejects.toThrow('Blockbook read unavailable');
  await expect(request(first)).resolves.toHaveProperty('status', 200);
  await expect(request(first)).resolves.toHaveProperty('status', 200);
  await expect(request(open())).resolves.toHaveProperty('status', 200);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('continues to charge distinct raw response bodies against the same operation budget', async () => {
  const { signal } = new AbortController();
  const options = { method: 'GET', signal };
  const body = 'x'.repeat(750 * 1024);
  const fetch = jest.fn(async (request: string) => reply(request, body));
  const read = createOwnedUtxoBlockbookRead(
    scope,
    signal,
    () => undefined,
    fetch
  );
  await expect(read.fetch(raw('a'), options)).resolves.toHaveProperty(
    'status',
    200
  );
  await expect(read.fetch(raw('a'), options)).resolves.toHaveProperty(
    'status',
    200
  );
  await expect(read.fetch(raw('b'), options)).resolves.toHaveProperty(
    'status',
    200
  );
  await expect(read.fetch(raw('c'), options)).rejects.toMatchObject({
    name: 'ResponseSizeLimitError',
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([
  ['[]', 'UTXO_REVIEW_FUNDING_CHANGED'],
  ['{}', 'UTXO_FUNDING_UNAVAILABLE'],
  ['{"utxos":[],"assets":[]}', 'UTXO_REVIEW_FUNDING_CHANGED'],
  ['{"utxos":[null]}', 'UTXO_FUNDING_UNAVAILABLE'],
  ['{', 'UTXO_FUNDING_UNAVAILABLE'],
  ['[null]', 'UTXO_FUNDING_UNAVAILABLE'],
])('classifies reviewed funding response %s as %s', async (body, code) => {
  const backend = jest.fn(async (request: string) => reply(request, body));
  const read = createOwnedUtxoBlockbookRead(
    scope,
    new AbortController().signal,
    () => undefined,
    backend
  );
  await expect(
    read.assertReviewedInputsAvailable([`${'a'.repeat(64)}:0`])
  ).rejects.toMatchObject({
    code,
    transactionNotBroadcast: true,
  });
  expect(backend).toHaveBeenCalledTimes(1);
});

it('preserves the Syscoin asset funding envelope and checks its outpoints', async () => {
  const txid = 'a'.repeat(64);
  const body = JSON.stringify({
    utxos: [{ txid, vout: 3, assetInfo: { assetGuid: '42', value: '5' } }],
    assets: [{ assetGuid: '42', decimals: 8 }],
  });
  const backend = jest.fn(async (request: string) => reply(request, body));
  const read = createOwnedUtxoBlockbookRead(
    scope,
    new AbortController().signal,
    () => undefined,
    backend
  );
  const response = await read.fetch(funding, {
    method: 'GET',
    signal: read.signal,
  });
  expect(await response.text()).toBe(body);
  await expect(
    read.assertReviewedInputsAvailable([`${txid}:3`])
  ).resolves.toBeUndefined();
  await expect(
    read.assertReviewedInputsAvailable([`${txid}:2`])
  ).rejects.toMatchObject({
    code: 'UTXO_REVIEW_FUNDING_CHANGED',
  });
});

it('reads usage and balance in one bounded GET for the selected P2MR wallet', async () => {
  const genesis =
    '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194';
  const page = `p2mrw1:${genesis}:0:0:${'11'.repeat(32)}:${'22'.repeat(32)}`;
  const summary = { address: page, balance: '42' };
  const fetch = jest.fn(async (source: string) =>
    reply(source, JSON.stringify(summary))
  );
  const signal = new AbortController().signal;
  const read = createOwnedUtxoBlockbookRead(
    { ...scope, xpub: page },
    signal,
    () => undefined,
    fetch
  );
  await expect(read.readPaymentWindowSummary(page)).resolves.toEqual(summary);
  const path =
    url +
    '/api/v2/xpub/' +
    encodeURIComponent(page) +
    '?details=txids&tokens=used&page=1&pageSize=100';
  expect(fetch.mock.calls.map(([request]) => request)).toEqual([path]);
  const other = createOwnedUtxoBlockbookRead(
    scope,
    signal,
    () => undefined,
    fetch
  );
  await expect(other.readPaymentWindowSummary(page)).rejects.toThrow(
    'P2MR HD wallet'
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('charges all payment summary bytes against one account budget', async () => {
  const genesis =
    '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194';
  const page = (start: number) =>
    `p2mrw1:${genesis}:${start}:${start}:${'11'.repeat(32)}:${'22'.repeat(32)}`;
  let padding = 'x'.repeat(120 * 1024);
  const fetch = jest.fn(async (source: string) => {
    const address = decodeURIComponent(
      new URL(source).pathname.split('/').at(-1)!
    );
    return reply(source, JSON.stringify({ address, tokensAsset: [padding] }));
  });
  const makeRead = () =>
    createOwnedUtxoBlockbookRead(
      { ...scope, xpub: page(0) },
      new AbortController().signal,
      () => undefined,
      fetch
    );
  const read = makeRead();
  for (let index = 0; index < 17; index++) {
    await expect(
      read.readPaymentWindowSummary(page(index * 20))
    ).resolves.toHaveProperty('address', page(index * 20));
  }
  await expect(read.readPaymentWindowSummary(page(340))).rejects.toMatchObject({
    name: 'ResponseSizeLimitError',
  });
  padding = 'x'.repeat(128 * 1024);
  await expect(
    makeRead().readPaymentWindowSummary(page(0))
  ).rejects.toMatchObject({ name: 'ResponseSizeLimitError' });
});

it('shares a payment window deadline without charging time between network reads', async () => {
  const genesis =
    '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194';
  const page = (start: number) =>
    `p2mrw1:${genesis}:${start}:${start}:${'11'.repeat(32)}:${'22'.repeat(32)}`;
  const clock = jest.spyOn(Date, 'now').mockReturnValue(100);
  try {
    const fetch = jest
      .fn()
      .mockImplementationOnce(async (source: string) => {
        clock.mockReturnValue(11100);
        return reply(source, '{}');
      })
      .mockImplementationOnce(async (source: string) => {
        clock.mockReturnValue(25100);
        return reply(source, '{}');
      });
    const read = createOwnedUtxoBlockbookRead(
      { ...scope, xpub: page(0) },
      new AbortController().signal,
      () => undefined,
      fetch
    );
    await read.readPaymentWindowSummary(page(0));
    // A long local derivation happens between requests, not on the network.
    clock.mockReturnValue(24100);
    await expect(read.readPaymentWindowSummary(page(20))).rejects.toThrow(
      'Blockbook payment summary timed out'
    );
    await expect(read.readPaymentWindowSummary(page(40))).rejects.toThrow(
      'Blockbook payment summary timed out'
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});

it('requires the explicit SHRINCS capability on the next regtest block', async () => {
  const genesisHash =
    '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194';
  const p2mr = { genesisHash, nextBlockHeight: 2, preparationActive: true };
  for (const [chain, active, expected] of [
    ['regtest', undefined, false],
    ['regtest', false, false],
    ['test', true, false],
    ['regtest', 'true', false],
    ['regtest', true, true],
  ] as const) {
    const backend = {
      chain,
      blocks: 1,
      p2mr: { ...p2mr, shrincsPaymentActive: active },
    };
    const read = createOwnedUtxoBlockbookRead(
      { kind: 'status', url },
      new AbortController().signal,
      () => undefined,
      jest.fn(async (source: string) =>
        reply(source, JSON.stringify({ backend }))
      )
    );
    await expect(read.getP2MRPaymentActive(genesisHash)).resolves.toBe(
      expected
    );
  }
});

it.each([
  ['mainnet', 'main', '0000022642db0346b6e01c2a397471f4f12e65d4f4251ec96c1f85367a61a7ab'],
  ['testnet', 'test', '0000066e1a6b9cfeac8295dce0cc8d9170690a74bc4878cf8a0b412554f5c222'],
] as const)('projects only the exact owned %s SHRINCS status', async (network, chain, genesisHash) => {
  const rules = {
    genesisHash,
    nextBlockHeight: 20,
    preparationActive: true,
    shrincsPaymentActive: true,
    paymentSignatureSuite: 'shrincs-sha256-v1',
  };
  let backend: unknown = {
    chain, blocks: 19, p2mr: { ...rules, untrusted: 'drop' }, untrusted: 'drop',
  };
  const controller = new AbortController();
  const transport = jest.fn(async (input: string) =>
    reply(input, JSON.stringify({ backend, untrusted: 'drop' }))
  );
  const read = createOwnedUtxoBlockbookRead(
    { ...scope, shrincsPaymentNetwork: network },
    controller.signal,
    () => undefined,
    transport
  );
  await expect(read.readShrincsPaymentStatus!()).resolves.toEqual({
    backend: { chain, blocks: 19, p2mr: rules },
  });
  expect(transport).toHaveBeenLastCalledWith(
    url + '/api/v2/', expect.objectContaining({ method: 'GET', redirect: 'error' })
  );
  for (const contradictory of [
    { chain: 'regtest' },
    { blocks: '19' },
    { blocks: Number.MAX_SAFE_INTEGER },
    { p2mr: { ...rules, nextBlockHeight: 19 } },
    { p2mr: { ...rules, genesisHash: '00'.repeat(32) } },
    { p2mr: { ...rules, preparationActive: false } },
    { p2mr: { ...rules, shrincsPaymentActive: 'true' } },
    { p2mr: { ...rules, paymentSignatureSuite: 'unknown' } },
    { p2mr: undefined },
  ]) {
    backend = { chain, blocks: 19, p2mr: rules, ...contradictory };
    await expect(read.readShrincsPaymentStatus!()).rejects.toThrow(
      'Invalid wallet-owned SHRINCS payment status'
    );
  }
  const unqualified = createOwnedUtxoBlockbookRead(
    scope, controller.signal, () => undefined, transport
  );
  expect(unqualified).not.toHaveProperty('readShrincsPaymentStatus');
  const spent = transport.mock.calls.length;
  controller.abort();
  await expect(read.readShrincsPaymentStatus!()).rejects.toThrow();
  expect(transport).toHaveBeenCalledTimes(spent);
});

it('attributes an ordinary native shortfall only to qualifying reservations in the current quote', async () => {
  const { signal } = new AbortController();
  const txid = '42'.repeat(32);
  const rows = [
    { txid, vout: 0, value: '600' },
    { txid, vout: 1, value: 400 },
    { txid, vout: 2, value: '20000', assetInfo: { assetGuid: '123' } },
    { txid, vout: 3, value: '20000' },
    { txid, vout: 3, value: '20000' },
    { txid, vout: 4, value: '20000' }, // collateral
    { txid, vout: 5, value: '18446744073709551616' },
    { txid, vout: 6, value: '20000' }, // an acknowledged competing spend
    { txid, vout: 7, value: '20000' }, // no matching local reservation
  ];
  const transport = jest.fn(async (source: string) =>
    reply(source, JSON.stringify(rows))
  );
  const read = createOwnedUtxoBlockbookRead(
    scope,
    signal,
    () => undefined,
    transport
  );
  const point = (index: number) => `${txid}:${index}`;
  const earlier = {
    txid: '71'.repeat(32),
    outpoints: Array.from({ length: 7 }, (_, index) => point(index)),
  };
  const journal = { pending: [earlier], submitted: new Set([point(6)]) };
  const fixed = {
    amount: '0.001',
    quotedNativeValue: read.quotedNativeValue,
    collateral: [{ txid, vout: 4 }],
  };
  const shortfall = {
    error: true,
    code: 'INSUFFICIENT_FUNDS',
    shortfall: 0.00001,
  };
  expect(classifyUtxoQuoteFundingError(shortfall, journal, fixed)).toBe(
    shortfall
  );
  await read.fetch(funding, { method: 'GET', signal });
  expect(
    classifyUtxoQuoteFundingError(shortfall, journal, fixed)
  ).toMatchObject({
    code: UTXO_PREVIOUS_SUBMISSION_UNCONFIRMED,
    txid: earlier.txid,
  });
  const tooMuch = { ...shortfall, shortfall: 0.00001001 };
  expect(classifyUtxoQuoteFundingError(tooMuch, journal, fixed)).toBe(tooMuch);
  const outage = { ...shortfall, code: 'UTXO_FUNDING_UNAVAILABLE' };
  expect(classifyUtxoQuoteFundingError(outage, journal, fixed)).toBe(outage);
  // Competing pending spends of the same outpoint must not double its value.
  const overlap = {
    ...journal,
    pending: [
      ...journal.pending,
      { txid: '72'.repeat(32), outpoints: [point(0)] },
    ],
  };
  expect(classifyUtxoQuoteFundingError(tooMuch, overlap, fixed)).toBe(tooMuch);
  expect(
    classifyUtxoQuoteFundingError(shortfall, overlap, fixed)
  ).not.toHaveProperty('txid');
  expect(transport).toHaveBeenCalledTimes(1);
});
