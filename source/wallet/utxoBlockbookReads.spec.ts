import {
  boundCollateralP2MRRoot,
  sentryColdKeyCommitment,
  sentryCollateralRootFromCommitment,
  sentryP2MRAddress,
} from '@sidhujag/sysweb3-sentry/p2mr';

import { REGTEST_SHRINCS_GENESIS } from '../shared/p2mrPaymentAddress';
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

const receiveRoot = '11'.repeat(32);
const changeRoot = '22'.repeat(32);
const receiveAddress = sentryP2MRAddress(receiveRoot, 'bcrt');
const changeAddress = sentryP2MRAddress(changeRoot, 'bcrt');
const coldCommitment = sentryColdKeyCommitment(
  REGTEST_SHRINCS_GENESIS,
  '33'.repeat(32)
);
const boundAddress = sentryP2MRAddress(
  boundCollateralP2MRRoot(
    REGTEST_SHRINCS_GENESIS,
    coldCommitment,
    '44'.repeat(32)
  ),
  'bcrt'
);
const unboundAddress = sentryP2MRAddress(
  sentryCollateralRootFromCommitment(REGTEST_SHRINCS_GENESIS, coldCommitment),
  'bcrt'
);
const paymentDescriptor = `p2mrw1:${REGTEST_SHRINCS_GENESIS}:3:9:${receiveRoot}:${changeRoot}`;
const utxo = (tag: string, address?: string, path?: string) => ({
  txid: tag.repeat(64),
  vout: 0,
  value: '10000000000000', // A normal payment can also be exactly 100,000 SYS.
  ...(address && { address }),
  ...(path && { path }),
});
const outpoint = ({ txid, vout }: ReturnType<typeof utxo>) => `${txid}:${vout}`;

it('filters bound and rolled-over collateral out of restored payment funding and confirmation', async () => {
  const { signal } = new AbortController();
  const paymentPath = `${url}/api/v2/utxo/${encodeURIComponent(
    paymentDescriptor
  )}`;
  const receive = utxo('a', receiveAddress, 'p2mr/0/3');
  const change = utxo('b', changeAddress, 'p2mr/1/9');
  const bound = utxo('c', boundAddress, 'p2mr/0/3');
  const rolledOver = utxo('d', unboundAddress, 'p2mr/1/9');
  const rows = [bound, receive, rolledOver, change];
  const fetch = jest.fn(async (source: string) =>
    reply(source, JSON.stringify(rows))
  );
  // Fresh reader: no saved reservations, no node link and no role from Blockbook.
  const read = createOwnedUtxoBlockbookRead(
    { ...scope, address: receiveAddress, xpub: paymentDescriptor },
    signal,
    () => undefined,
    fetch
  );

  const result = await read.fetch(paymentPath, { method: 'GET', signal });
  await expect(result.json()).resolves.toEqual([receive, change]);
  expect(read.quotedNativeValue(outpoint(bound))).toBe(BigInt(0));
  expect(read.quotedNativeValue(outpoint(receive))).toBe(BigInt(receive.value));
  await expect(
    read.assertReviewedInputsAvailable([outpoint(receive), outpoint(change)])
  ).resolves.toBeUndefined();
  await expect(
    read.assertReviewedInputsAvailable([outpoint(rolledOver)])
  ).rejects.toMatchObject({ code: 'UTXO_REVIEW_FUNDING_CHANGED' });
});

it('keeps the Blockbook funding envelope and ordinary coins but drops P2MR rows on a classical account', async () => {
  const { signal } = new AbortController();
  const ordinary = utxo('a', 'ordinary-address');
  const body = { utxos: [utxo('b', boundAddress), ordinary], assets: [] };
  const read = createOwnedUtxoBlockbookRead(
    scope,
    signal,
    () => undefined,
    async (source) => reply(String(source), JSON.stringify(body))
  );
  const result = await read.fetch(funding, { method: 'GET', signal });
  await expect(result.json()).resolves.toEqual({ ...body, utxos: [ordinary] });
});

it('preserves addressless single-payment reads while excluding foreign P2MR candidates', async () => {
  const { signal } = new AbortController();
  const implicit = utxo('a');
  const explicit = utxo('b', receiveAddress);
  const read = createOwnedUtxoBlockbookRead(
    { ...scope, address: receiveAddress, xpub: receiveAddress },
    signal,
    () => undefined,
    async (source) =>
      reply(
        String(source),
        JSON.stringify([implicit, utxo('c', boundAddress), explicit])
      )
  );
  const result = await read.fetch(`${url}/api/v2/utxo/${receiveAddress}`, {
    method: 'GET',
    signal,
  });
  await expect(result.json()).resolves.toEqual([implicit, explicit]);
});

it('still rejects a mismatched payment path before the builder can use it', async () => {
  const { signal } = new AbortController();
  const read = createOwnedUtxoBlockbookRead(
    { ...scope, address: receiveAddress, xpub: paymentDescriptor },
    signal,
    () => undefined,
    async (source) =>
      reply(
        String(source),
        JSON.stringify([utxo('a', receiveAddress, 'p2mr/0/4')])
      )
  );
  await expect(
    read.fetch(`${url}/api/v2/utxo/${encodeURIComponent(paymentDescriptor)}`, {
      method: 'GET',
      signal,
    })
  ).rejects.toMatchObject({ code: 'UTXO_FUNDING_UNAVAILABLE' });
});
