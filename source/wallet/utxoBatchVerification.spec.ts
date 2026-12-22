jest.unmock('syscoinjs-lib');

import { utils as syscoinUtils } from 'syscoinjs-lib';

import { SENTRY_NETWORKS } from '../shared/sentryNetworks';
import { resolvePreviousTransactions } from '../utils/syscoinPsbtValues';

import { createOwnedUtxoBlockbookRead } from './utxoBlockbookReads';

const { Psbt, Transaction } = syscoinUtils.bitcoinjs;

function funding(count: number) {
  const psbt = new Psbt({ network: syscoinUtils.syscoinNetworks.testnet });
  const script = Buffer.from('0014' + '11'.repeat(20), 'hex');
  const parents = new Map<string, string>();
  for (let index = 0; index < count; index++) {
    const parent = new Transaction();
    parent.addInput(Buffer.alloc(32, index + 1), 0);
    parent.addOutput(script, BigInt(1000));
    psbt.addInput({
      hash: parent.getHash(),
      index: 0,
      witnessUtxo: { script, value: BigInt(1000) },
    });
    parents.set(parent.getId(), parent.toHex());
  }
  return { psbt, parents };
}

function reply(
  url: string,
  result: unknown,
  status = 200,
  headers?: HeadersInit
) {
  const response = Response.json(result, { status, headers });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

function review(
  name: string,
  count: number,
  handleBatch: (
    rows: { hex: string; txid: string }[],
    url: string
  ) => Response = (transactions, url) => reply(url, { transactions }),
  capability: {
    advertised?: boolean;
    infoResponse?: (url: string) => Response;
    known?: boolean;
    network?: 'mainnet' | 'testnet';
  } = { known: true }
) {
  const url = 'https://' + name + '.invalid';
  const { psbt, parents } = funding(count);
  const controller = new AbortController();
  const pages: string[][] = [];
  const singles: string[] = [];
  const bestBlockHash = '1'.repeat(64);
  const info = jest.fn(() => ({
    blockbook: {
      rawTxBatch: capability.advertised,
      bestHeight: 2,
      inSync: true,
    },
    ...(capability.network && {
      backend: {
        blocks: 2,
        bestBlockHash,
        chain: capability.network === 'mainnet' ? 'main' : 'test',
        p2mr: {
          genesisHash: SENTRY_NETWORKS[capability.network].genesisHash,
          nextBlockHeight: 3,
          preparationActive: true,
          shrincsPaymentActive: true,
          paymentSignatureSuite: 'shrincs-sha256-v1',
        },
      },
    }),
  }));
  const backend = jest.fn(async (endpoint: string, init: RequestInit) => {
    if (endpoint === url + '/api/v2/' || endpoint === url + '/api/v2') {
      expect(init.method).toBe('GET');
      const metadata = info();
      return capability.infoResponse?.(endpoint) ?? reply(endpoint, metadata);
    }
    if (endpoint === url + '/api/v2/block-index/2')
      return reply(endpoint, { blockHash: bestBlockHash });
    if (endpoint === url + '/api/v2/rawtxs') {
      expect(init).toMatchObject({
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
      });
      expect(new Headers(init.headers).get('content-type')).toBe(
        'application/json'
      );
      const { txids } = JSON.parse(String(init.body)) as { txids: string[] };
      pages.push(txids);
      return handleBatch(
        txids.map((txid) => ({ txid, hex: parents.get(txid)! })),
        endpoint
      );
    }
    expect(init.method).toBe('GET');
    const txid = endpoint.slice((url + '/api/v2/tx/').length);
    expect(parents.has(txid)).toBe(true);
    singles.push(txid);
    return reply(endpoint, { hex: parents.get(txid) });
  });
  const read = createOwnedUtxoBlockbookRead(
    {
      kind: 'wallet',
      address: 'test-address',
      xpub: 'test-xpub',
      url,
      rawTxBatch: capability.known,
    },
    controller.signal,
    () => undefined,
    backend
  );
  const fetchParent = async (txid: string) =>
    (
      await read.fetch(url + '/api/v2/tx/' + txid, {
        method: 'GET',
        signal: controller.signal,
      })
    ).json();
  const progress = jest.fn();
  const verify = () =>
    resolvePreviousTransactions(
      psbt,
      fetchParent,
      undefined,
      progress,
      'interactive',
      undefined,
      read.fetchPreviousTransactions
    );
  return {
    parents,
    pages,
    singles,
    info,
    read,
    controller,
    verify,
    progress,
    fetchParent,
  };
}

it('verifies all 65 distinct parents in three requests and reuses their bytes for signing', async () => {
  const subject = review('fragmented', 65);
  const result = await subject.verify();
  const txids = [...subject.parents.keys()];
  expect(result.map((parent) => parent.getId())).toEqual(txids);
  expect(subject.pages).toEqual([
    txids.slice(0, 25),
    txids.slice(25, 50),
    txids.slice(50),
  ]);
  expect(subject.progress).toHaveBeenLastCalledWith(65, 65);
  await expect(subject.fetchParent(txids[0]!)).resolves.toMatchObject({
    hex: subject.parents.get(txids[0]!),
  });
  expect(subject.singles).toEqual([]);
});

it('uses verified single reads for a server without batch support', async () => {
  const subject = review('old-server', 4, undefined, {});
  await subject.verify();
  expect(subject.info).toHaveBeenCalledTimes(1);
  expect(subject.pages).toEqual([]);
  expect(subject.singles.sort()).toEqual([...subject.parents.keys()].sort());
});

it.each(['html', 'error'])(
  'keeps verified single reads available when discovery returns %s',
  async (mode) => {
    const subject = review('legacy-info', 4, undefined, {
      infoResponse: (url) => {
        if (mode === 'error') return reply(url, {}, 500);
        const response = new Response('<html>Indexer</html>');
        Object.defineProperty(response, 'url', { value: url });
        return response;
      },
    });
    await subject.verify();
    expect(subject.info).toHaveBeenCalledTimes(1);
    expect(subject.pages).toEqual([]);
    expect(subject.singles.sort()).toEqual([...subject.parents.keys()].sort());
  }
);

it('stops discovery on an exhausted rate limit without opening parent requests', async () => {
  jest.useFakeTimers();
  try {
    const subject = review('busy-discovery', 4, undefined, {
      infoResponse: (url) => reply(url, {}, 429, { 'Retry-After': '1' }),
    });
    const result = expect(subject.verify()).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(12000);
    await result;
    expect(subject.info).toHaveBeenCalledTimes(4);
    expect(subject.pages).toEqual([]);
    expect(subject.singles).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});

it('discovers support once for all pages of the same review', async () => {
  const subject = review('new-server', 30, undefined, { advertised: true });
  await subject.verify();
  expect(subject.info).toHaveBeenCalledTimes(1);
  expect(subject.pages.map((page) => page.length)).toEqual([25, 5]);
  expect(subject.singles).toEqual([]);
});

it('reads a single parent without a capability probe', async () => {
  const subject = review('single', 1, undefined, {});
  await subject.verify();
  expect(subject.info).not.toHaveBeenCalled();
  expect(subject.pages).toEqual([]);
  expect(subject.singles).toEqual([...subject.parents.keys()]);
});

it('uses single reads for a batch too large to return', async () => {
  const subject = review('large-page', 4, (_, url) => reply(url, {}, 413));
  await subject.verify();
  expect(subject.pages).toHaveLength(1);
  expect(subject.singles.sort()).toEqual([...subject.parents.keys()].sort());
});

it.each([
  'missing row',
  'wrong txid',
  'wrong parent bytes',
  'invalid hex',
  'server error',
])('stops before the next page on %s', async (failure) => {
  const subject = review('invalid', 65, (rows, url) => {
    if (failure === 'server error') return reply(url, {}, 500);
    const first = rows[0]!;
    const second = rows[1]!;
    if (failure === 'missing row') rows.pop();
    if (failure === 'wrong txid') first.txid = second.txid;
    if (failure === 'wrong parent bytes') first.hex = second.hex;
    if (failure === 'invalid hex') first.hex = 'zz';
    return reply(url, { transactions: rows });
  });
  await expect(subject.verify()).rejects.toThrow();
  expect(subject.pages).toHaveLength(1);
  expect(subject.singles).toEqual([]);
});

it('cancels while rate limited without starting another batch or falling back to single reads', async () => {
  jest.useFakeTimers();
  try {
    const subject = review('cancel-throttle', 65, (_, url) =>
      reply(url, {}, 429, { 'Retry-After': '3' })
    );
    const pending = expect(subject.verify()).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(500);
    expect(subject.pages).toHaveLength(1);
    subject.controller.abort();
    await jest.advanceTimersByTimeAsync(10000);
    await pending;
    expect(subject.pages).toHaveLength(1);
    expect(subject.singles).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});

it('retries the same read-only batch after Retry-After and then verifies it', async () => {
  jest.useFakeTimers();
  try {
    let limited = true;
    const subject = review('retry', 4, (transactions, url) => {
      if (limited) {
        limited = false;
        return reply(url, {}, 429, { 'Retry-After': '3' });
      }
      return reply(url, { transactions });
    });
    const pending = subject.verify();
    await jest.advanceTimersByTimeAsync(2999);
    expect(subject.pages).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(subject.pages).toEqual([
      [...subject.parents.keys()],
      [...subject.parents.keys()],
    ]);
    expect(subject.singles).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});

it.each(['mainnet', 'testnet'] as const)(
  'reuses the %s activation read for a 65-parent review',
  async (network) => {
    const subject = review(network, 65, undefined, {
      network,
      advertised: true,
    });
    await subject.read.assertP2MRPaymentActive(
      SENTRY_NETWORKS[network].genesisHash
    );
    const parents = await subject.verify();
    expect(subject.info).toHaveBeenCalledTimes(1);
    expect(subject.pages.map((ids) => ids.length)).toEqual([25, 25, 15]);
    expect(subject.singles).toEqual([]);
    expect(parents.map((parent) => parent.getId())).toEqual([
      ...subject.parents.keys(),
    ]);
  }
);

it.each([404, 405, 501])(
  'supports GET-only proxies returning %s for a batch request',
  async (status) => {
    const subject = review('old-proxy', 4, (_, url) => reply(url, {}, status));
    const parents = await subject.verify();
    expect(subject.pages).toHaveLength(1);
    expect(subject.singles.sort()).toEqual([...subject.parents.keys()].sort());
    expect(parents.map((parent) => parent.getId())).toEqual([
      ...subject.parents.keys(),
    ]);
  }
);
