import { webcrypto } from 'crypto';
import { Interface, ZeroHash, concat, id, toQuantity } from 'ethers';

import { encodeFrameTransaction, frameTransactionId } from './eip8141Frame.mjs';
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
import { localPaymentLock } from './privateReceiptJournal';

const sender = '0x' + 'ab'.repeat(20);
const token = '0x' + '12'.repeat(20);
const spender = '0x' + '34'.repeat(20);
const checked = new Interface([
  'function executeChecked(address,bytes)',
  'function approve(address,uint256)',
]);
const approve = (value: number) =>
  checked.encodeFunctionData('executeChecked', [
    token,
    checked.encodeFunctionData('approve', [spender, value]),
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

it('retains recent IDs when full, then evicts only the oldest record after a day', async () => {
  const { record, query, data } = setup(57);
  await recordFrameBatch({ ...record, id: query.id });
  const [[key, stored]] = [...data];
  const [row] = JSON.parse(stored);
  const rows = Array.from({ length: 256 }, (_, i) => ({
    ...row,
    key: id(String(i)),
  }));
  rows[255] = row;
  data.set(key, JSON.stringify(rows));
  await expect(
    assertFrameBatchIdAvailable({ ...record, id: '0x1' })
  ).rejects.toThrow('full');
  row.created -= 86400001;
  data.set(key, JSON.stringify(rows));
  await recordFrameBatch({ ...record, id: '0x1' });
  expect(JSON.parse(data.get(key)!)).toHaveLength(256);
  await expect(getFrameBatchStatus(query)).resolves.toBeUndefined();
});

it.each([
  { target: sender },
  { target: token },
  { value: BigInt(1) },
  { data: approve(42) + '00' },
  { data: approve(42).slice(0, -2) },
  { data: '0xffffffff' + approve(42).slice(10) },
  { data: approve(42).slice(0, 10) + 'ff' + approve(42).slice(12) },
  { data: approve(42).slice(0, 74) + 'ff' + approve(42).slice(76) },
  { data: approve(42).slice(0, 138) + 'ff' + approve(42).slice(140) },
  { data: approve(42).slice(0, 202) + '0badcafe' + approve(42).slice(210) },
  { data: approve(42).slice(0, -2) + '01' },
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
