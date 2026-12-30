import { webcrypto } from 'crypto';
import {
  Interface,
  ZeroHash,
  concat,
  encodeBase64,
  getAddress,
  getBytes,
  id,
  toQuantity,
} from 'ethers';

import {
  encodeFrameTransaction,
  frameTransactionId,
  frameSigningHash,
} from './eip8141Frame.mjs';
import {
  NATIVE_ACCOUNT_FACTORY,
  PRIVATE_SHRINCS_VERIFIER,
} from './eip8141NativeAccount.mjs';
import {
  assertFrameBatchIdAvailable,
  getFrameBatchStatus,
  recordFrameBatch,
  reserveFrameBatch,
} from './frameBatchStatus';
import { fixture, network, origin } from './frameRpc.fixture';
import { frameSiteJournal } from './frameSiteJournal';
import { localPaymentLock } from './privateReceiptJournal';

const sender = '0x' + 'ab'.repeat(20);
const token = '0x' + '12'.repeat(20);
const spender = '0x' + '34'.repeat(20);
const erc20 = new Interface(['function approve(address,uint256)']);
const approve = (value: number, target = token) =>
  concat([
    '0x4e9b1d08',
    target,
    erc20.encodeFunctionData('approve', [spender, value]),
  ]);
const blockHash = id('block');
const log = { address: token, topics: [id('Paid')], data: '0x42' };

function setup(chain: 57 | 5700 | 5757, deployed = true) {
  const { genesis } = fixture(chain);
  const chainId = toQuantity(chain);
  const data = new Map<string, string>();
  const journal = {
    crypto: webcrypto as unknown as Crypto,
    lock: localPaymentLock(),
    read: jest.fn(async (key: string) => data.get(key) ?? null),
    write: jest.fn(async (key: string, value: string) => {
      data.set(key, value);
    }),
  };
  const f = (
    mode: number,
    flags: number,
    target: string | null,
    payload: string
  ) => ({
    mode,
    flags,
    target,
    data: payload,
    value: BigInt(0),
    executionGas: BigInt(500000),
    stateGas: BigInt(0),
  });
  const next = id('next');
  const tx = {
    sender,
    chainId: BigInt(chain),
    nonce: BigInt(deployed ? 2 : 0),
    tip: BigInt(0),
    maxFee: BigInt(30000000),
    frames: [
      f(
        3,
        0,
        PRIVATE_SHRINCS_VERIFIER,
        concat([id('key'), ZeroHash, '0x' + '11'.repeat(596)])
      ),
      ...(deployed ? [] : [f(0, 0, NATIVE_ACCOUNT_FACTORY, '0x01')]),
      f(1, 3, null, concat(['0x' + '23'.repeat(80), next])),
      f(
        2,
        0,
        null,
        concat([id('rotateCommitment(bytes32)').slice(0, 10), next])
      ),
      f(2, 4, null, approve(42)),
      f(2, 4, spender, '0xa2'),
      f(2, 0, null, approve(0)),
    ],
  };
  const hash = frameTransactionId(tx);
  const frameReceipts = tx.frames.map((_, i) => ({
    status: '0x1',
    logs: i === tx.frames.length - 1 ? [log] : [],
  }));
  const receipt = {
    type: '0x6',
    to: null,
    from: sender,
    payer: sender,
    transactionHash: hash,
    blockNumber: '0x3',
    blockHash,
    transactionIndex: '0x0',
    gasUsed: '0x1234',
    status: '0x1',
    logs: [log],
    frameReceipts,
  };
  const rpc = {
    chainId,
    genesis: { number: '0x0', hash: genesis },
    block: {
      number: '0x3',
      hash: blockHash,
      transactions: [hash],
    },
    raw: encodeFrameTransaction(tx),
    receipt: receipt as typeof receipt | null,
  };
  const fetch = jest.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(network(chain).url);
    const body = JSON.parse(init.body as string);
    const reply = (wire: any) => ({
      jsonrpc: '2.0',
      id: wire.id,
      result: new Map<string, unknown>([
        ['eth_chainId', rpc.chainId],
        [
          'eth_getBlockByNumber',
          wire.params[0] === '0x0' ? rpc.genesis : rpc.block,
        ],
        ['eth_getRawTransactionByHash', rpc.raw],
        ['eth_getTransactionReceipt', rpc.receipt],
      ]).get(wire.method),
    });
    return new Response(
      JSON.stringify(Array.isArray(body) ? body.map(reply) : reply(body)),
      { headers: { 'Content-Type': 'application/json' } }
    );
  });
  const options = { journal, origin, sender, network: network(chain) };
  const record = { ...options, hash, appCount: 3, deployed };
  const query = { ...options, id: '0xaBcd', fetch };
  return {
    rpc,
    query,
    record,
    fetch,
    data,
    receipt,
    frameReceipts,
    chainId,
    tx,
  };
}

afterEach(() => {
  jest.restoreAllMocks();
});

it.each([57, 5700, 5757] as const)(
  'returns only app logs and rechecks canonical inclusion on %i',
  async (chain) => {
    const { record, query, chainId, receipt, rpc } = setup(
      chain,
      chain !== 5700
    );
    await recordFrameBatch({ ...record, id: query.id });
    receipt.frameReceipts[0].logs.push({ ...log, data: '0x20' });
    receipt.logs.unshift({ ...log, data: '0x20' });
    await expect(getFrameBatchStatus(query)).resolves.toEqual({
      version: '2.0.0',
      id: query.id,
      chainId,
      atomic: true,
      status: 200,
      receipts: [
        {
          transactionHash: record.hash,
          blockHash,
          blockNumber: '0x3',
          gasUsed: '0x1234',
          status: '0x1',
          logs: [log],
        },
      ],
    });
    rpc.receipt = null;
    await expect(getFrameBatchStatus(query)).resolves.toMatchObject({
      status: 100,
    });
    rpc.receipt = receipt;
    rpc.block.hash = id('reorg');
    await expect(getFrameBatchStatus(query)).rejects.toThrow();
  }
);

it('rejects duplicate IDs at review and at write, and isolates clients and accounts', async () => {
  const { record, query, data, fetch } = setup(57);
  const request = { ...record, id: query.id };
  const result = await Promise.allSettled([
    recordFrameBatch(request),
    recordFrameBatch(request),
  ]);
  expect(result.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  await expect(
    assertFrameBatchIdAvailable({ ...request, id: '0xabcd' })
  ).rejects.toMatchObject({ code: 5720 });
  for (const change of [
    { sender: token },
    { origin: 'https://other.invalid' },
    { id: '0x1234' },
  ])
    await expect(
      getFrameBatchStatus({ ...query, ...change })
    ).resolves.toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(JSON.stringify([...data])).not.toContain(query.id);
  expect(JSON.stringify([...data])).not.toContain(origin);
  const random = await recordFrameBatch(record);
  expect(random).toMatch(/^0x[0-9a-f]{128}$/);
  await expect(
    getFrameBatchStatus({ ...query, id: random })
  ).resolves.toMatchObject({ status: 200 });
});

it.each([57, 5700, 5757] as const)(
  'catches rolled back atomic application on %i',
  async (chain) => {
    const { query, record, receipt, frameReceipts } = setup(chain);
    await recordFrameBatch({ ...record, id: query.id });
    receipt.logs = [];
    frameReceipts[4].status = '0x0';
    frameReceipts[5] = { status: '0x2', logs: [] };
    await expect(getFrameBatchStatus(query)).rejects.toThrow();
    receipt.status = '0x0';
    await expect(getFrameBatchStatus(query)).resolves.toMatchObject({
      status: 500,
      receipts: [{ status: '0x0', logs: [] }],
    });
    frameReceipts[5].status = '0x1';
    await expect(getFrameBatchStatus(query)).rejects.toThrow();
  }
);

it.each([
  'genesis',
  'chain',
  'raw',
  'sender',
  'hash',
  'index',
  'frame',
  'logs',
  'rotation',
])('fails closed for invalid %s', async (field) => {
  const { rpc, receipt, record, query } = setup(57);
  await recordFrameBatch({ ...record, id: query.id });
  switch (field) {
    case 'genesis':
      rpc.genesis.hash = id('wrong');
      break;
    case 'chain':
      rpc.chainId = '0x1';
      break;
    case 'raw':
      rpc.raw = '0x06';
      break;
    case 'sender':
      receipt.from = token;
      break;
    case 'hash':
      receipt.transactionHash = ZeroHash;
      break;
    case 'index':
      receipt.transactionIndex = '0x1';
      break;
    case 'frame':
      receipt.frameReceipts.pop();
      break;
    case 'logs':
      receipt.logs = [];
      break;
    case 'rotation':
      receipt.frameReceipts[2].status = '0x0';
      break;
  }
  await expect(getFrameBatchStatus(query)).rejects.toThrow();
});

it.each([57, 5700, 5757] as const)(
  'reports a failed checked grant followed by skipped calls on %i',
  async (chain) => {
    const { record, query, receipt, frameReceipts } = setup(chain);
    await recordFrameBatch({ ...record, id: query.id });
    receipt.status = '0x0';
    receipt.logs = [];
    frameReceipts[3].status = '0x0';
    frameReceipts[4] = { status: '0x2', logs: [] };
    frameReceipts[5] = { status: '0x2', logs: [] };
    await expect(getFrameBatchStatus(query)).resolves.toMatchObject({
      status: 500,
      receipts: [{ status: '0x0', logs: [] }],
    });
  }
);

it('handles final checked cleanup failure without keeping earlier application logs', async () => {
  const { record, query, receipt, frameReceipts } = setup(5757);
  await recordFrameBatch({ ...record, id: query.id });
  receipt.status = '0x0';
  frameReceipts[5].status = '0x0';
  frameReceipts[5].logs = [];
  frameReceipts[3].logs = [log];
  await expect(getFrameBatchStatus(query)).rejects.toThrow();
  frameReceipts[3].logs = [];
  receipt.logs = [];
  await expect(getFrameBatchStatus(query)).resolves.toMatchObject({
    status: 500,
  });
});

it('checks writes under the outer journal lock and fails on invalid history or lost writes', async () => {
  const { record, query } = setup(57);
  const request = { ...record, id: query.id, lockHeld: true };
  record.journal.lock = jest.fn(async () => {
    throw Error('nested lock');
  });
  await expect(recordFrameBatch({ ...request, appCount: 9 })).rejects.toThrow(
    'metadata'
  );
  record.journal.write.mockImplementationOnce(async () => undefined);
  await expect(recordFrameBatch(request)).rejects.toThrow('save');
  record.journal.read.mockResolvedValueOnce('["invalid"]');
  await expect(assertFrameBatchIdAvailable(request)).rejects.toThrow('history');
  await expect(recordFrameBatch(request)).resolves.toBe(query.id);
  expect(record.journal.lock).not.toHaveBeenCalled();
});

it('restores prior batch IDs when saving an unsent batch fails after a write', async () => {
  const { record, query, data } = setup(57);
  await recordFrameBatch({ ...record, id: query.id });
  const previous = [...data.entries()];
  record.journal.write.mockImplementationOnce(async (key, value) => {
    data.set(key, value);
    throw Error('Interrupted storage write');
  });
  const attempt = { ...record, id: '0x55' };
  await expect(recordFrameBatch(attempt)).rejects.toThrow(/Interrupted/);
  expect([...data.entries()]).toEqual(previous);
  await expect(recordFrameBatch(attempt)).resolves.toBe('0x55');
});

it('never overwrites newer batch history on a stale cancellation', async () => {
  const { record, query, data } = setup(5757);
  const held = await reserveFrameBatch({
    ...record,
    id: '0x35',
    lockHeld: true,
  });
  await recordFrameBatch({ ...record, id: query.id });
  const current = [...data.entries()];
  await held.cancel();
  expect([...data.entries()]).toEqual(current);
  await expect(getFrameBatchStatus(query)).resolves.toMatchObject({
    status: 200,
  });
});

// Model a v1 journal from before the archive existed. The oldest ID was
// reserved before handoff and its RPC acknowledgement may never have arrived.
async function fullHistory() {
  const f = setup(57);
  const { record, query, data } = f;
  await reserveFrameBatch({ ...record, id: query.id, lockHeld: true });
  const [[slot, stored]] = [...data];
  const [row] = JSON.parse(stored);
  const rows = Array.from({ length: 256 }, (_, i) => ({
    ...row,
    key: id(String(i)),
  }));
  rows[255] = row;
  data.set(slot, JSON.stringify(rows));
  const expire = () => {
    for (const entry of rows) entry.created -= 86400001;
    data.set(slot, JSON.stringify(rows));
  };
  const attempt = { ...record, id: '0x1' };
  return { ...f, slot, expire, attempt };
}

it('retains duplicate protection across chains after evicting an unacknowledged ID', async () => {
  const { record, query, data, slot, expire, attempt, fetch } =
    await fullHistory();
  await expect(assertFrameBatchIdAvailable(attempt)).rejects.toThrow('full');
  expire();
  await recordFrameBatch(attempt);
  expect(JSON.parse(data.get(slot)!)).toHaveLength(256);
  await expect(getFrameBatchStatus(query)).resolves.toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();

  // Reload from just the persisted strings, with the signing journal absent.
  const copy = setup(57);
  for (const [k, v] of data) copy.data.set(k, v);
  const duplicate = { ...copy.record, id: query.id.toLowerCase() };
  for (const net of [network(57), network(5757)]) {
    const same = { ...duplicate, network: net };
    await expect(assertFrameBatchIdAvailable(same)).rejects.toMatchObject({
      code: 5720,
    });
    await expect(recordFrameBatch(same)).rejects.toMatchObject({ code: 5720 });
  }
  await expect(
    assertFrameBatchIdAvailable({ ...duplicate, sender: token })
  ).resolves.toBeUndefined();
  await expect(
    assertFrameBatchIdAvailable({
      ...duplicate,
      origin: 'https://other.invalid',
    })
  ).resolves.toBeUndefined();
  expect([...data.keys()]).toHaveLength(2);
  expect(JSON.stringify([...data])).not.toContain(query.id);
  expect(JSON.stringify([...data])).not.toContain(record.origin);
});

it('cancels an unsent ID after rollover without clearing the retired ID or duplicating its digest', async () => {
  const { query, data, slot, expire, attempt } = await fullHistory();
  expire();
  const previous = data.get(slot);
  const held = await reserveFrameBatch({ ...attempt, lockHeld: true });
  const archive = [...data.keys()].find((k) => k !== slot)!;
  const saved = data.get(archive);
  await held.cancel();
  expect(data.get(slot)).toBe(previous);
  await expect(assertFrameBatchIdAvailable(attempt)).resolves.toBeUndefined();
  await expect(recordFrameBatch(attempt)).resolves.toBe(attempt.id);
  expect(data.get(archive)).toBe(saved);
  await expect(assertFrameBatchIdAvailable(query)).rejects.toMatchObject({
    code: 5720,
  });
});

it.each(['quota', 'silent', 'history'])(
  'retains the outgoing record when the %s write fails during eviction',
  async (failure) => {
    const { record, query, data, slot, expire, attempt } = await fullHistory();
    expire();
    const previous = data.get(slot);
    const { write } = record.journal;
    if (failure === 'quota')
      write.mockRejectedValueOnce(Error('storage quota'));
    if (failure === 'silent') write.mockResolvedValueOnce(undefined);
    if (failure === 'history')
      write
        .mockImplementationOnce(async (k, v) => {
          data.set(k, v);
        })
        .mockRejectedValueOnce(Error('history write'));
    await expect(recordFrameBatch(attempt)).rejects.toThrow();
    expect(data.get(slot)).toBe(previous);
    await expect(assertFrameBatchIdAvailable(query)).rejects.toMatchObject({
      code: 5720,
    });
    await expect(recordFrameBatch(attempt)).resolves.toBe(attempt.id);
    await expect(assertFrameBatchIdAvailable(query)).rejects.toMatchObject({
      code: 5720,
    });
  }
);

it('blocks eviction before signing if the retiring bucket has no room', async () => {
  const { query, data, slot, expire, attempt } = await fullHistory();
  expire();
  const previous = data.get(slot)!;
  const retiring = JSON.parse(previous)[255].key as string;
  const held = await reserveFrameBatch({ ...attempt, lockHeld: true });
  const archive = [...data.keys()].find((k) => k !== slot)!;
  await held.cancel();
  const marker = (n: number) =>
    encodeBase64(
      getBytes(retiring.slice(0, 4) + n.toString(16).padStart(62, '0'))
    );
  const full = Array.from({ length: 2048 }, (_, n) => marker(n)).join('');
  data.set(archive, id(archive + full) + full);
  await expect(assertFrameBatchIdAvailable(attempt)).rejects.toThrow(
    'ID history is full'
  );
  await expect(recordFrameBatch(attempt)).rejects.toThrow('ID history is full');
  expect(data.get(slot)).toBe(previous);

  // One free place is sufficient. Re-archiving after cancellation must be a no-op.
  const almost = full.slice(44);
  data.set(archive, id(archive + almost) + almost);
  // For this app and account, 0x22 hashes to the retiring ID's bucket.
  await expect(
    assertFrameBatchIdAvailable({ ...attempt, id: '0x22' })
  ).rejects.toThrow('ID history is full');
  const retry = await reserveFrameBatch({ ...attempt, lockHeld: true });
  await retry.cancel();
  await expect(recordFrameBatch(attempt)).resolves.toBe(attempt.id);
  expect(data.get(archive)).toHaveLength(66 + full.length);
  expect(data.get(archive)).toContain(almost);
  await expect(assertFrameBatchIdAvailable(query)).rejects.toMatchObject({
    code: 5720,
  });
});

it('rejects corrupted or oversized ID buckets without mutating history', async () => {
  const { query, data, slot, expire, attempt } = await fullHistory();
  expire();
  await recordFrameBatch(attempt);
  const archive = [...data.keys()].find((k) => k !== slot)!;
  const saved = data.get(archive)!;
  const previous = data.get(slot);
  for (const value of [
    '',
    saved.slice(0, -1),
    saved.slice(0, 66) + 'A'.repeat(43) + '=',
    'z'.repeat(100000),
  ]) {
    data.set(archive, value);
    await expect(assertFrameBatchIdAvailable(query)).rejects.toThrow(
      'ID history'
    );
  }
  expect(data.get(slot)).toBe(previous);
});

it.each([
  { target: sender },
  { target: token },
  { value: BigInt(1) },
  { data: approve(42) + '00' },
  { data: approve(42).slice(0, -2) },
  { data: '0xffffffff' + approve(42).slice(10) },
  { data: approve(42).slice(0, 48) },
  { data: approve(42, sender) },
  { data: approve(42, spender) },
  { data: approve(42).slice(0, 50) + '0badcafe' + approve(42).slice(58) },
  { data: approve(42).slice(0, 58) + '01' + approve(42).slice(60) },
  { data: approve(0) },
  { flags: 0 },
])(
  'rejects a noncanonical checked call in a matching transaction %o',
  async (change) => {
    const { tx, rpc, query, record, receipt } = setup(57);
    Object.assign(tx.frames[3], change);
    const hash = frameTransactionId(tx);
    rpc.raw = encodeFrameTransaction(tx);
    receipt.transactionHash = hash;
    rpc.block.transactions = [hash];
    await recordFrameBatch({ ...record, hash, id: query.id });
    await expect(getFrameBatchStatus(query)).rejects.toThrow();
  }
);

// Exercise the shared journal used by both ordinary sends and batches.
// Fixture bytes model the signed envelope already accepted by the signer.
async function replacedBatch(chain: 57 | 5700 | 5757, legacy = false) {
  const { query, record, tx, rpc, receipt, data } = setup(
    chain,
    chain !== 5700
  );
  const save = async (candidate: typeof tx) => {
    const journal = frameSiteJournal(
      record.journal,
      new Uint8Array(32),
      rpc.genesis.hash,
      {
        chainId: candidate.chainId,
        sender: getAddress(sender),
        nonce: candidate.nonce,
        signingHash: frameSigningHash(candidate),
      },
      () => undefined
    );
    const signed = {
      id: frameTransactionId(candidate),
      raw: encodeFrameTransaction(candidate),
    };
    await journal((_, persist) => persist(signed));
    return signed;
  };
  await save(tx);
  await recordFrameBatch({
    ...record,
    nonce: legacy ? undefined : tx.nonce,
    id: query.id,
  });
  const replacement = {
    ...tx,
    frames: [
      ...tx.frames.slice(0, -3),
      { ...tx.frames[tx.frames.length - 2], flags: 0 },
    ],
    maxFee: tx.maxFee + BigInt(1),
  };
  const { id: hash, raw } = await save(replacement);
  const other = {
    ...receipt,
    transactionHash: hash,
    frameReceipts: receipt.frameReceipts.slice(0, -2),
    logs: [],
  };
  const finalized = { number: '0x7', hash: id('anchor') };
  const state = {
    raw,
    count: toQuantity(tx.nonce + BigInt(1)),
    first: finalized,
    second: finalized,
    canonical: finalized,
    block: { ...rpc.block, transactions: [hash] },
    found: other as typeof other | null,
    original: null as typeof receipt | null,
  };
  let finals = 0,
    originalRequests = 0;
  const reads: string[] = [];
  const fetch = async (_: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    function result(method: string, params: string[]) {
      reads.push(method);
      switch (method) {
        case 'eth_chainId':
          return rpc.chainId;
        case 'eth_getBlockByNumber':
          if (params[0] === '0x0') return rpc.genesis;
          if (params[0] === 'finalized')
            return finals++ % 2 ? state.second : state.first;
          if (params[0] === '0x3') return state.block;
          return state.canonical;
        case 'eth_getRawTransactionByHash':
          if (params[0] === record.hash) return rpc.raw;
          return params[0] === state.found?.transactionHash ? state.raw : null;
        case 'eth_getTransactionReceipt':
          if (params[0] === record.hash)
            return originalRequests++ ? state.original : null;
          return params[0] === state.found?.transactionHash
            ? state.found
            : null;
        case 'eth_getTransactionCount':
          if (
            JSON.stringify(params[1]) !==
            JSON.stringify({
              blockHash: finalized.hash,
              requireCanonical: true,
            })
          )
            throw Error('unpinned nonce');
          return state.count;
        default:
          throw Error(method);
      }
    }
    const reply = (wire: any) => ({
      jsonrpc: '2.0',
      id: wire.id,
      result: result(wire.method, wire.params),
    });
    return new Response(
      JSON.stringify(Array.isArray(body) ? body.map(reply) : reply(body)),
      { headers: { 'Content-Type': 'application/json' } }
    );
  };
  return {
    read: () => getFrameBatchStatus({ ...query, fetch }),
    query: { ...query, fetch },
    reads,
    state,
    tx,
    replacement,
    save,
    data,
    hash,
    other,
    receipt,
    record,
  };
}

it.each([57, 5700, 5757] as const)(
  'keeps finalized replacements after receipt loss and restart on %i',
  async (chain) => {
    const { read, state, save, replacement, data, reads, query, hash } =
      await replacedBatch(chain);
    await save({ ...replacement, maxFee: replacement.maxFee + BigInt(1) });
    const included = state.found;
    state.found = null;
    await expect(read()).resolves.toMatchObject({ status: 100 });
    state.found = included;
    const anchor = state.first;
    state.first = state.second = { ...anchor, number: '0x2' };
    await expect(read()).resolves.toMatchObject({ status: 100 });
    state.first = state.second = anchor;
    const result = {
      status: 400,
      id: '0xaBcd',
      chainId: toQuantity(chain),
      atomic: true,
      version: '2.0.0',
    };
    await expect(read()).resolves.toEqual(result);
    state.found = null;
    await expect(read()).resolves.toEqual(result);
    const copy = setup(chain);
    for (const [key, value] of data)
      if (value.startsWith('[')) copy.data.set(key, value);
    await expect(
      getFrameBatchStatus({ ...query, journal: copy.record.journal })
    ).resolves.toEqual(result);
    expect(copy.record.journal.write).not.toHaveBeenCalled();
    const [row] = JSON.parse([...copy.data.values()][0]);
    expect(row.replacement).toEqual({ hash, blockHash, blockNumber: '0x3' });
    expect(
      reads.every(
        (method) => method.startsWith('eth_get') || method === 'eth_chainId'
      )
    ).toBe(true);
  }
);

it('a reverted replacement also consumes the nonce', async () => {
  const { read, other, state } = await replacedBatch(57);
  other.status = '0x0';
  other.frameReceipts[other.frameReceipts.length - 1].status = '0x0';
  await expect(read()).resolves.toMatchObject({ status: 400 });
  state.found = null;
  await expect(read()).resolves.toMatchObject({ status: 400 });
});

it('checks the retained block and gives a verified original receipt precedence', async () => {
  const { read, state, receipt, hash } = await replacedBatch(5757);
  await expect(read()).resolves.toMatchObject({ status: 400 });
  state.found = null;
  state.block.hash = id('different block');
  await expect(read()).rejects.toThrow('verify');
  state.block.hash = blockHash;
  state.block.transactions = [];
  await expect(read()).rejects.toThrow('verify');
  state.block.transactions = [hash, receipt.transactionHash];
  await expect(read()).rejects.toThrow('verify');
  state.block.transactions = [hash];
  state.original = receipt;
  await expect(read()).rejects.toThrow('verify');
  state.original = null;
  await expect(read()).resolves.toMatchObject({ status: 400 });
  state.block.transactions = [receipt.transactionHash];
  state.original = receipt;
  await expect(read()).resolves.toMatchObject({ status: 200 });
  state.original = null;
  await expect(read()).resolves.toMatchObject({ status: 100 });
});

it('does not report a durable replacement when persistence loses the write', async () => {
  const { read, record, state } = await replacedBatch(57);
  record.journal.write.mockImplementationOnce(async () => undefined);
  await expect(read()).rejects.toThrow('save');
  state.found = null;
  await expect(read()).resolves.toMatchObject({ status: 100 });
});

it('does not restore a wallet cleared while the finality check was in flight', async () => {
  const { query, data } = await replacedBatch(5700);
  const fetch = async (url: string, init: RequestInit) => {
    data.clear();
    return query.fetch(url, init);
  };
  await expect(
    getFrameBatchStatus({ ...query, fetch })
  ).resolves.toBeUndefined();
  expect(data.size).toBe(0);
});

it.each([true, false])(
  'an earlier poll observes concurrent finality with a previously known bid (%s)',
  async (known) => {
    const { query, read, state, data } = await replacedBatch(57);
    if (!known) {
      // The first poll took its snapshot before the competing bid was signed.
      const [row] = JSON.parse(
        [...data.values()].find((s) => s.startsWith('['))!
      );
      delete row.alternatives;
      query.journal.read.mockResolvedValueOnce(JSON.stringify([row]));
    }
    let delayed = true;
    const fetch = async (url: string, init: RequestInit) => {
      if (delayed) {
        delayed = false;
        await expect(read()).resolves.toMatchObject({ status: 400 });
        state.found = null;
      }
      return query.fetch(url, init);
    };
    await expect(
      getFrameBatchStatus({ ...query, fetch })
    ).resolves.toMatchObject({ status: 400 });
  }
);

it.each([57, 5700, 5757] as const)(
  'a delayed original receipt cannot erase a newer finalized replacement on %i',
  async (chain) => {
    const { query, read, data, state } = await replacedBatch(chain);
    if (chain === 5700) {
      // This poll even predates the first signature for a competing bid.
      const [row] = JSON.parse(
        [...data.values()].find((s) => s.startsWith('['))!
      );
      delete row.alternatives;
      query.journal.read.mockResolvedValueOnce(JSON.stringify([row]));
    }
    const original = setup(chain, chain !== 5700);
    original.receipt.blockHash = original.rpc.block.hash = id('before-reorg');
    let delayed = true;
    const fetch = async (url: string, init: RequestInit) => {
      const response = await original.fetch(url, init);
      const wire = JSON.parse(init.body as string);
      const requests = Array.isArray(wire) ? wire : [wire];
      // Hold the pre-reorg block response while another poll confirms a
      // same-nonce replacement and the provider loses its receipt.
      if (
        delayed &&
        requests.some(
          (r) => r.method === 'eth_getBlockByNumber' && r.params[0] === '0x3'
        )
      ) {
        delayed = false;
        await expect(read()).resolves.toMatchObject({ status: 400 });
        state.found = null;
        await expect(read()).resolves.toMatchObject({ status: 400 });
      }
      return response;
    };
    await expect(getFrameBatchStatus({ ...query, fetch })).rejects.toThrow(
      'verify'
    );
    expect(delayed).toBe(false);
    const copy = setup(chain);
    for (const [key, value] of data)
      if (value.startsWith('[')) copy.data.set(key, value);
    const restarted = { ...query, journal: copy.record.journal };
    await expect(getFrameBatchStatus(restarted)).resolves.toMatchObject({
      status: 400,
    });
    await expect(
      getFrameBatchStatus({ ...restarted, fetch: original.fetch })
    ).resolves.toMatchObject({ status: 200 });
  }
);

it('preserves competing bids and other batches added during a poll', async () => {
  const { query, record, replacement, save, data, hash } = await replacedBatch(
    57
  );
  let bid: string | undefined;
  const fetch = async (url: string, init: RequestInit) => {
    if (!bid) {
      const later = await save({
        ...replacement,
        maxFee: replacement.maxFee + BigInt(1),
      });
      bid = later.id;
      await recordFrameBatch({ ...record, id: '0xfeed' });
    }
    return query.fetch(url, init);
  };
  await expect(getFrameBatchStatus({ ...query, fetch })).resolves.toMatchObject(
    { status: 400 }
  );
  const [later, original] = JSON.parse(
    [...data.values()].find((s) => s.startsWith('['))!
  );
  expect(later.replacement).toBeUndefined();
  expect(original.alternatives).toEqual([hash, bid]);
  expect(original.replacement.hash).toBe(hash);
});

it('rejects retained evidence outside the signed alternatives', async () => {
  const { read, data } = await replacedBatch(57);
  await expect(read()).resolves.toMatchObject({ status: 400 });
  for (const [key, value] of data) {
    if (!value.startsWith('[')) continue;
    const rows = JSON.parse(value);
    rows[0].replacement.hash = id('unrecorded');
    data.set(key, JSON.stringify(rows));
  }
  await expect(read()).rejects.toThrow('history');
});

it.each([
  'missing',
  'older',
  'reorg',
  'regression',
  'different-final',
  'index',
  'wrong-receipt',
  'wrong-raw',
  'nonce',
  'bad-count',
  'unavailable',
  'original',
  'wrong-chain',
  'sender',
  'wrong-block',
  'both-in-block',
  'missing-frames',
  'wrong-summary',
  'wrong-nonce',
])(
  'keeps missing batches pending with uncertain replacement evidence (%s)',
  async (change) => {
    const { read, state, tx, hash, other, receipt, data } = await replacedBatch(
      57
    );
    switch (change) {
      case 'missing':
        state.found = null;
        break;
      case 'older':
        state.first = { ...state.first, number: '0x2' };
        break;
      case 'reorg':
        state.canonical = { ...state.first, hash: id('fork') };
        break;
      case 'regression':
        state.second = { ...state.first, number: '0x6' };
        break;
      case 'different-final':
        state.second = { ...state.first, hash: id('fork') };
        break;
      case 'index':
        other.transactionIndex = '0x1';
        break;
      case 'wrong-receipt':
        other.transactionHash = receipt.transactionHash;
        break;
      case 'wrong-raw':
        state.raw = encodeFrameTransaction(tx);
        break;
      case 'nonce':
        state.count = toQuantity(tx.nonce);
        break;
      case 'bad-count':
        state.count = '0x00';
        break;
      case 'unavailable':
        state.first = null as any;
        break;
      case 'original':
        state.original = receipt;
        break;
      case 'sender':
        other.from = spender;
        break;
      case 'missing-frames':
        other.frameReceipts.pop();
        break;
      case 'both-in-block':
        state.block.transactions.push(receipt.transactionHash);
        break;
      case 'wrong-summary':
        other.status = '0x0';
        break;
      case 'wrong-block':
        state.block.transactions = [receipt.transactionHash];
        break;
      case 'wrong-chain':
      case 'wrong-nonce': {
        const forged =
          change === 'wrong-chain'
            ? { ...tx, chainId: BigInt(5757) }
            : { ...tx, nonce: tx.nonce - BigInt(1) };
        // Model inconsistent local metadata and a peer that agrees with it.
        const bad = frameTransactionId(forged);
        for (const [slot, value] of data)
          if (value.startsWith('[')) data.set(slot, value.replace(hash, bad));
        state.raw = encodeFrameTransaction(forged);
        other.transactionHash = bad;
        state.block.transactions = [bad];
        break;
      }
    }
    await expect(read()).resolves.toMatchObject({ status: 100 });
  }
);

it('keeps earlier metadata pending without probing for unknown replacements', async () => {
  const { read, reads } = await replacedBatch(5757, true);
  await expect(read()).resolves.toMatchObject({ status: 100 });
  expect(reads).toEqual([
    'eth_chainId',
    'eth_getBlockByNumber',
    'eth_getTransactionReceipt',
  ]);
});

it('bounds the number of contenders while preserving the first signed replacement', async () => {
  const { read, reads, replacement, save } = await replacedBatch(57);
  for (let i = 1; i < 12; ++i)
    await save({ ...replacement, maxFee: replacement.maxFee + BigInt(i) });
  await expect(read()).resolves.toMatchObject({ status: 400 });
  expect(
    reads.filter((method) => method === 'eth_getTransactionReceipt')
  ).toHaveLength(10);
});
