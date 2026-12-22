import {
  scopedPublicShrincsGenesis,
  readPaymentWindowBalance,
  paymentWindowSnapshot,
  PAYMENT_WINDOW_SUMMARY_QUERY,
} from '../shared/p2mrPaymentAddress';
import { SENTRY_NETWORKS } from '../shared/sentryNetworks';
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

it.each([
  ['main', '0000022642db0346b6e01c2a397471f4f12e65d4f4251ec96c1f85367a61a7ab'],
  ['test', '0000066e1a6b9cfeac8295dce0cc8d9170690a74bc4878cf8a0b412554f5c222'],
])(
  'requires the next-block SHRINCS suite and the indexed tip on %s',
  async (chain, genesisHash) => {
    const bestBlockHash = '1'.repeat(64);
    const good = {
      blockbook: { inSync: true, bestHeight: 2 },
      backend: {
        chain,
        blocks: 2,
        bestBlockHash,
        p2mr: {
          genesisHash,
          nextBlockHeight: 3,
          preparationActive: true,
          shrincsPaymentActive: true,
          paymentSignatureSuite: 'shrincs-sha256-v1',
        },
      },
    };
    const fetchStatus = (snapshot: unknown, indexedHash = bestBlockHash) =>
      createOwnedUtxoBlockbookRead(
        { kind: 'status', url },
        new AbortController().signal,
        () => undefined,
        jest.fn(async (source: string) => {
          if (source === url + '/api/v2/')
            return reply(source, JSON.stringify(snapshot));
          if (source === url + '/api/v2/block-index/2')
            return reply(source, JSON.stringify({ blockHash: indexedHash }));
          throw Error('Unexpected Blockbook request');
        })
      );
    await expect(
      fetchStatus(good).getPublicShrincsPaymentStatus(genesisHash)
    ).resolves.toMatchObject(good.backend);
    await expect(
      fetchStatus(good, '2'.repeat(64)).getP2MRPaymentActive(genesisHash)
    ).resolves.toBe(false);
    for (const next of [
      { paymentSignatureSuite: undefined },
      { paymentSignatureSuite: 'different-profile' },
      { shrincsPaymentActive: false },
      { nextBlockHeight: 2 },
    ]) {
      const bad = {
        ...good,
        backend: { ...good.backend, p2mr: { ...good.backend.p2mr, ...next } },
      };
      await expect(
        fetchStatus(bad).getP2MRPaymentActive(genesisHash)
      ).resolves.toBe(false);
    }
    const id = chain === 'main' ? 57 : 5700;
    const owner = {
      ...good,
      backend: {
        ...good.backend,
        p2mr: { ...good.backend.p2mr, shrincsOwnerActive: true },
      },
    };
    await expect(
      fetchStatus(good).getShrincsOwnerAndPaymentActive(id)
    ).resolves.toBe(false);
    await expect(
      fetchStatus(owner).getShrincsOwnerAndPaymentActive(id)
    ).resolves.toBe(true);
    await expect(
      fetchStatus(owner, 'e'.repeat(64)).getShrincsOwnerAndPaymentActive(id)
    ).resolves.toBe(false);
    await expect(
      fetchStatus(owner).getShrincsOwnerAndPaymentActive(31337)
    ).resolves.toBe(false);
    for (const next of [{ bestHeight: 1 }, { inSync: false }]) {
      await expect(
        fetchStatus({
          ...good,
          blockbook: { ...good.blockbook, ...next },
        }).getP2MRPaymentActive(genesisHash)
      ).resolves.toBe(false);
    }
    await expect(
      fetchStatus({
        ...good,
        backend: { ...good.backend, chain: 'regtest' },
      }).getP2MRPaymentActive(genesisHash)
    ).resolves.toBe(false);
  }
);

it('will only read public HD payment windows on the captured network', async () => {
  const main =
    '0000022642db0346b6e01c2a397471f4f12e65d4f4251ec96c1f85367a61a7ab';
  const testnet =
    '0000066e1a6b9cfeac8295dce0cc8d9170690a74bc4878cf8a0b412554f5c222';
  const page = (genesis: string) =>
    ['p2mrw1', genesis, '0', '0', '3'.repeat(64), '4'.repeat(64)].join(':');
  const fetch = jest.fn(async (source: string) => reply(source, '[]'));
  const read = createOwnedUtxoBlockbookRead(
    { ...scope, xpub: page(main), paymentNetwork: 'mainnet' },
    new AbortController().signal,
    () => undefined,
    fetch
  );
  expect(() => read.authorizeP2MRWatchPage(page(testnet))).toThrow();
  expect(read.paymentWatchPages()).toEqual([page(main)]);
  const change = Uint8Array.from(Buffer.from('5220' + '4'.repeat(64), 'hex'));
  expect(read.ownsPaymentScript(change, true)).toBe(true);
  await expect(
    read.fetch(url + '/api/v2/utxo/' + encodeURIComponent(page(testnet)), {
      method: 'GET',
      signal: read.signal,
    })
  ).rejects.toThrow('route');
  expect(fetch).not.toHaveBeenCalled();
  await expect(
    read.fetch(url + '/api/v2/utxo/' + encodeURIComponent(page(main)), {
      method: 'GET',
      signal: read.signal,
    })
  ).resolves.toBeDefined();
});

describe('public SHRINCS payment authority', () => {
  it.each([
    [57, 57, 'mainnet'],
    [5700, 1, 'testnet'],
  ] as const)(
    'binds the release profile to network %i and the owned URL',
    (chainId, slip44, chain) => {
      const selected = { kind: 'syscoin', chainId, slip44, url };
      expect(scopedPublicShrincsGenesis(selected, selected)).toBe(
        SENTRY_NETWORKS[chain].genesisHash
      );
      for (const foreign of [
        { ...selected, url: 'https://different.invalid' },
        { ...selected, kind: 'ethereum' },
        { ...selected, slip44: 2 },
        { ...selected, chainId: chainId === 57 ? 5700 : 57 },
      ])
        expect(() => scopedPublicShrincsGenesis(foreign, selected)).toThrow(
          'SHRINCS payment network changed'
        );
    }
  );
});

it('preserves a pending history scan through an SDK transaction error', () => {
  expect(
    classifyUtxoQuoteFundingError(
      {
        code: 'TRANSACTION_CREATION_FAILED',
        details: { code: 'PAYMENT_HISTORY_PENDING' },
      },
      { pending: [], submitted: new Set() }
    )
  ).toMatchObject({
    code: 'PAYMENT_HISTORY_PENDING',
    transactionNotBroadcast: true,
  });
});

describe.each(['mainnet', 'testnet'] as const)(
  'owned %s balance refresh',
  (paymentNetwork) => {
    const { genesisHash } = SENTRY_NETWORKS[paymentNetwork];
    const page = (index: number) =>
      [
        'p2mrw1',
        genesisHash,
        index,
        index,
        String(index + 1).repeat(64),
        String(index + 4).repeat(64),
      ].join(':');
    const pages = [page(0), page(1)];
    const summary = (address: string) => ({
      address,
      balance: '100',
      unconfirmedBalance: '-2',
      txs: 1,
      unconfirmedTxs: 1,
      txids: ['9'.repeat(64)],
      tokens: [{ name: 'used' }],
    });
    const read = (replyTo: (path: string) => Response, compact = false) => {
      const paymentBalance = paymentWindowSnapshot({ compact });
      const transport = jest.fn(async (source: string) => replyTo(source));
      const controller = new AbortController();
      const reader = createOwnedUtxoBlockbookRead(
        { ...scope, xpub: pages[0], paymentNetwork, paymentBalance },
        controller.signal,
        () => undefined,
        transport
      );
      reader.authorizeP2MRWatchPage(pages[1]);
      const usage = (id: string) =>
        reader
          .fetch(
            url +
              '/api/v2/xpub/' +
              encodeURIComponent(id) +
              '?tokens=used&details=tokens',
            { method: 'GET', signal: controller.signal }
          )
          .then((response) => response.json());
      return { paymentBalance, transport, controller, usage };
    };

    it('shares each window once without carrying pending or confirmed amounts into another poll', async () => {
      for (const units of ['100', '200']) {
        const { usage, paymentBalance, transport } = read((path) => {
          const id = decodeURIComponent(
            new URL(path).pathname.split('/').pop()!
          );
          expect(path.endsWith('?' + PAYMENT_WINDOW_SUMMARY_QUERY)).toBe(true);
          return reply(
            path,
            JSON.stringify({ ...summary(id), balance: units })
          );
        });
        for (const id of pages)
          expect(await usage(id)).toEqual({
            address: id,
            tokens: summary(id).tokens,
          });
        const unexpected = jest.fn();
        const actual = await readPaymentWindowBalance(
          pages,
          unexpected,
          () => undefined,
          paymentNetwork,
          undefined,
          paymentBalance
        );
        expect(actual).toEqual({
          confirmedUnits: String(Number(units) * 2),
          pendingDeltaUnits: '-4',
          unconfirmedTransactions: 1,
        });
        expect(transport).toHaveBeenCalledTimes(2);
        expect(unexpected).not.toHaveBeenCalled();
        expect(paymentBalance.take(pages[0])).toBeUndefined();
      }
    });

    it('discards the entire previous branch even if compact discovery skips all pages', async () => {
      const { usage, paymentBalance } = read(
        (path) =>
          reply(
            path,
            JSON.stringify(
              path.endsWith('/api/v2/')
                ? {
                    backend: {
                      p2mr: { genesisHash },
                      blocks: 2,
                      bestBlockHash: '1'.repeat(64),
                    },
                    blockbook: { inSync: true, bestHeight: 2 },
                  }
                : summary(
                    decodeURIComponent(new URL(path).pathname.split('/').pop()!)
                  )
            )
          ),
        true
      );
      for (const id of pages) await usage(id);
      const reload = jest.fn(async (id: string) => ({
        ...summary(id),
        balance: '50',
      }));
      const actual = await readPaymentWindowBalance(
        pages,
        reload,
        () => undefined,
        paymentNetwork,
        async () => {
          paymentBalance.checkTip({ height: 2, hash: '2'.repeat(64) });
          return { confirmedUnits: '0', pendingDeltaUnits: '0' };
        },
        paymentBalance
      );
      expect(actual.confirmedUnits).toBe('100');
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it.each([400, 404, 405, 501])(
      'retains individual lookups on unsupported summary HTTP %i',
      async (status) => {
        const { usage, paymentBalance, transport } = read((path) =>
          path.endsWith(PAYMENT_WINDOW_SUMMARY_QUERY)
            ? reply(path, '', status)
            : reply(path, JSON.stringify(summary(pages[0])))
        );
        expect(await usage(pages[0])).toEqual(summary(pages[0]));
        expect(paymentBalance.take(pages[0])).toBeUndefined();
        expect(transport).toHaveBeenCalledTimes(2);
      }
    );

    it('queries usage separately if a nonempty history omits it', async () => {
      const { usage, paymentBalance, transport } = read((path) =>
        reply(
          path,
          JSON.stringify({
            ...summary(pages[0]),
            ...(path.endsWith(PAYMENT_WINDOW_SUMMARY_QUERY) && {
              tokens: undefined,
            }),
          })
        )
      );
      expect(await usage(pages[0])).toEqual(summary(pages[0]));
      expect(transport).toHaveBeenCalledTimes(2);
      expect(paymentBalance.take(pages[0])).toMatchObject({ balance: '100' });
    });

    it('rejects mismatched and oversized pages and cancelled reads', async () => {
      for (const body of [
        summary(pages[1]),
        { ...summary(pages[0]), tokens: ['a'.repeat(131072)] },
      ]) {
        const { usage, paymentBalance, transport, controller } = read((path) =>
          reply(path, JSON.stringify(body))
        );
        await expect(usage(pages[0])).rejects.toThrow();
        controller.abort();
        await expect(usage(pages[0])).rejects.toThrow();
        expect(paymentBalance.take(pages[0])).toBeUndefined();
        expect(transport).toHaveBeenCalledTimes(1);
      }
    });
  }
);
