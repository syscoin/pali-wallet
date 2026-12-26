import { sentryP2MRAddress } from '@sidhujag/sysweb3-sentry/p2mr';
import { Transaction } from 'bitcoinjs-lib';
import { Buffer } from 'buffer';

import { createOwnedUtxoBlockbookRead } from './utxoBlockbookReads';
import {
  createCompactDiscovery,
  completePaymentHistoryForSweep,
  type VerifiedCompactOutput,
} from './utxoCompactDiscovery';

const genesis =
  '0000066e1a6b9cfeac8295dce0cc8d9170690a74bc4878cf8a0b412554f5c222';
const hash = 'ab'.repeat(32);
const guard = () => undefined;
function transaction(index: number, parent?: Transaction) {
  const tx = new Transaction();
  tx.version = 2;
  tx.addInput(parent?.getHash() ?? Buffer.alloc(32, index), parent ? 1 : 0);
  tx.addOutput(Buffer.of(0x51), BigInt(100));
  const script = '5220' + index.toString(16).padStart(2, '0').repeat(32);
  tx.addOutput(Buffer.from(script, 'hex'), BigInt(50));
  tx.addOutput(
    Buffer.from('6a185053523101000000' + '34'.repeat(16), 'hex'),
    BigInt(0)
  );
  return {
    tx,
    output: {
      txid: tx.getId(),
      vout: 1,
      genesisHash: genesis,
      value: '50',
      publicKey: '42'.repeat(48),
      address: sentryP2MRAddress(script.slice(4), 'tsys'),
      script,
    },
  };
}
function fixture(name: string) {
  const history = new Map<string, string[]>(),
    details = new Map<string, unknown>();
  const funds = new Map<string, unknown[]>();
  let active = true,
    chainHash = hash;
  const read = jest.fn(async (path: string) => {
    if (path.startsWith('/api/v2/block-index/'))
      return { blockHash: chainHash };
    if (path.startsWith('/api/v2/tx/'))
      return details.get(path.slice('/api/v2/tx/'.length));
    if (path.startsWith('/api/v2/utxo/'))
      return funds.get(path.slice('/api/v2/utxo/'.length)) ?? [];
    const ids = history.get(path.split('?')[0]) ?? [];
    const page = Number(
      new URLSearchParams(path.split('?')[1]).get('page') ?? 1
    );
    return {
      page,
      totalPages: Math.max(1, Math.ceil(ids.length / 100)),
      txids: ids.slice((page - 1) * 100, page * 100),
      txs: ids.length,
      unconfirmedTxs: 0,
    };
  });
  const probe = (paths = ['descriptor'], tip = { height: 15, hash }) =>
    createCompactDiscovery(
      genesis,
      'tsys',
      () => paths,
      read,
      guard,
      async () => (active ? tip : undefined),
      name
    );
  const detail = (tx: Transaction, confirmations = 4) =>
    details.set(tx.getId(), {
      txid: tx.getId(),
      hex: tx.toHex(),
      blockHeight: 12,
      blockHash: hash,
      confirmations,
    });
  const unspent = (o: VerifiedCompactOutput) => {
    const rows = [
      {
        txid: o.txid,
        vout: o.vout,
        value: o.value,
        height: 12,
        confirmations: 4,
      },
    ];
    funds.set(o.address, rows);
    funds.set(o.address + '?confirmed=true', rows);
  };
  return {
    probe,
    history,
    detail,
    unspent,
    funds,
    read,
    setHash(value: string) {
      chainHash = value;
    },
    deactivate() {
      active = false;
    },
  };
}

it('recovers change through a fully spent parent and rechecks the exact live output before a compact spend', async () => {
  const f = fixture('lineage'),
    parent = transaction(4),
    child = transaction(5, parent.tx),
    foreign = transaction(6);
  for (const { tx } of [parent, child, foreign]) f.detail(tx);
  f.history.set('/api/v2/xpub/descriptor', [
    parent.tx.getId(),
    foreign.tx.getId(),
  ]);
  f.history.set('/api/v2/address/' + parent.output.address, [
    child.tx.getId(),
    parent.tx.getId(),
  ]);
  f.history.set('/api/v2/address/' + child.output.address, [child.tx.getId()]);
  const outputs = new Map(
    [parent, child].map(({ tx, output }) => [tx.toHex(), output])
  );
  const derive = jest.fn(async (hex: string, vout: number) =>
    vout === 1 ? outputs.get(hex) : undefined
  );
  f.unspent(child.output);
  const read = f.probe();
  expect(await read.discoverCompactOutputs(derive)).toEqual([
    {
      txid: child.output.txid,
      vout: 1,
      confirmations: 4,
      hex: child.tx.toHex(),
    },
  ]);
  expect(derive).toHaveBeenCalledTimes(3);
  expect(read.paymentSuccessors()).toEqual([child.output]);
  expect(read.successorBalance()).toEqual({
    confirmedUnits: '50',
    pendingDeltaUnits: '0',
  });
  expect(await read.observeCompactOutput(child.output)).toBe('confirmed');
  const signing = f.probe();
  signing.authorizeReviewedPaymentSuccessors(read.paymentSuccessors());
  expect(await signing.freshReviewedPoints([child.output.txid + ':1'])).toEqual(
    [child.output.txid + ':1']
  );
  expect(() =>
    signing.authorizeReviewedPaymentSuccessors([
      { ...child.output, address: parent.output.address },
    ])
  ).toThrow();
  f.funds.set(child.output.address, []);
  expect(await signing.freshReviewedPoints([child.output.txid + ':1'])).toEqual(
    []
  );
  expect(await signing.observeCompactOutput(child.output)).toBe('unknown');
  f.setHash('ef'.repeat(32));
  expect(await signing.observeCompactOutput(child.output)).toBe('orphaned');
  f.deactivate();
  expect(await signing.observeCompactOutput(child.output)).toBe('unknown');
});

it('retries an uncached marker without hiding verified addresses or completing a sweep', async () => {
  const f = fixture('uncached alert'),
    missed = transaction(8),
    known = transaction(9);
  for (const { tx, output } of [missed, known]) {
    f.detail(tx);
    f.unspent(output);
  }
  f.history.set('/api/v2/xpub/descriptor', [
    missed.tx.getId(),
    known.tx.getId(),
  ]);
  const read = f.probe();
  const lookup = async (hex: string) =>
    hex === known.tx.toHex() ? known.output : null;

  await read.discoverCompactOutputs(lookup);
  expect(read.paymentSuccessorAddresses({ allowPartial: true })).toEqual([
    known.output.address,
  ]);
  expect(() => read.paymentSuccessorAddresses()).toThrow();
  expect(() => read.successorBalance()).toThrow();
  await expect(
    completePaymentHistoryForSweep(read).discoverCompactOutputs(lookup)
  ).rejects.toMatchObject({ code: 'PAYMENT_HISTORY_PENDING' });

  const refreshed = f.probe();
  await refreshed.discoverCompactOutputs(async (hex) =>
    hex === missed.tx.toHex() ? missed.output : undefined
  );
  expect(refreshed.paymentSuccessorAddresses().sort()).toEqual(
    [missed.output.address, known.output.address].sort()
  );
});

it('scans past a page of uncached markers without saving them as negatives', async () => {
  const f = durableFixture('deferred pages');
  const rows = Array.from({ length: 101 }, (_, i) => transaction(i + 1));
  for (const { tx } of rows) f.detail(tx);
  const history = rows.map(({ output }) => output.txid);
  f.history.set('/api/v2/xpub/descriptor', history);
  const last = rows[100]!;
  const lookup = jest.fn(async (hex: string) =>
    hex === last.tx.toHex() ? last.output : null
  );
  for (let poll = 0; poll < 4; ++poll) {
    // New payments at the head must not restart the same slice.
    if (poll) {
      const incoming = transaction(180 + poll);
      f.detail(incoming.tx);
      history.unshift(incoming.output.txid);
    }
    lookup.mockClear();
    const read = f.open();
    await read.discoverCompactOutputs(lookup);
    expect(lookup).toHaveBeenCalledTimes(poll === 3 ? 8 : 32);
    expect(read.paymentSuccessorAddresses({ allowPartial: true })).toEqual(
      poll === 3 ? [last.output.address] : []
    );
    expect(read.compactDiscoveryPending()).toBe(true);
  }

  forgetMemory();
  const first = rows[0]!;
  const fresh = f.open();
  await fresh.discoverCompactOutputs(async (hex) =>
    hex === first.tx.toHex() ? first.output : undefined
  );
  expect(fresh.paymentSuccessorAddresses({ allowPartial: true })).toContain(
    first.output.address
  );
});

it('continues a large restore on the next read and never publishes an incomplete zero balance', async () => {
  const f = fixture('budget');
  const rows = Array.from({ length: 33 }, (_, i) => transaction(i + 1));
  for (const { tx } of rows) f.detail(tx);
  f.history.set(
    '/api/v2/xpub/descriptor',
    rows.map((r) => r.tx.getId())
  );
  const output = rows[32]!;
  f.unspent(output.output);
  const derive = jest.fn(async (hex: string) =>
    hex === output.tx.toHex() ? output.output : undefined
  );
  const first = f.probe();
  expect(await first.discoverCompactOutputs(derive)).toEqual([]);
  expect(() => first.successorBalance()).toThrow('Refresh to continue');
  const next = f.probe();
  expect(await next.discoverCompactOutputs(derive)).toHaveLength(1);
  expect(derive).toHaveBeenCalledTimes(33);
  expect(next.successorBalance().confirmedUnits).toBe('50');
  f.funds.set(output.output.address, []);
  expect(await next.discoverCompactOutputs(derive)).toEqual([]);
  expect(next.successorBalance()).toEqual({
    confirmedUnits: '50',
    pendingDeltaUnits: '-50',
  });
});

it('rechecks completed windows at a new tip before MAX without replaying verified history', async () => {
  const f = fixture('advance-during-restore');
  const paths = ['first', 'second'];
  const older = Array.from({ length: 33 }, (_, i) => transaction(i + 1));
  for (const { tx } of older) f.detail(tx);
  f.history.set(
    '/api/v2/xpub/second',
    older.map(({ output }) => output.txid)
  );
  const incoming = transaction(85);
  const derive = jest.fn(async (hex: string) =>
    hex === incoming.tx.toHex() ? incoming.output : undefined
  );
  const first = f.probe(paths);
  await first.discoverCompactOutputs(derive);
  expect(first.compactDiscoveryPending()).toBe(true);
  expect(derive).toHaveBeenCalledTimes(32);

  f.detail(incoming.tx);
  f.history.set('/api/v2/xpub/first', [incoming.output.txid]);
  f.unspent(incoming.output);
  const second = f.probe(paths, { height: 16, hash: 'cd'.repeat(32) });
  expect(
    await completePaymentHistoryForSweep(second).discoverCompactOutputs(derive)
  ).toHaveLength(1);
  expect(second.successorBalance().confirmedUnits).toBe('50');
  expect(derive).toHaveBeenCalledTimes(34);
});

it('keeps reaching new windows across tip advances but only completes at one tip', async () => {
  const f = fixture('advancing-many-pages');
  const paths = Array.from({ length: 130 }, (_, i) => 'page-' + i);
  let tip = { height: 15, hash };

  const row = transaction(85);
  f.detail(row.tx);
  f.history.set('/api/v2/xpub/page-129', [row.output.txid]);
  f.unspent(row.output);
  const derive = async () => row.output;
  for (let i = 0; i < 3; ++i) {
    f.setHash(tip.hash);
    tip = { height: 16 + i, hash: String(10 + i).repeat(32) };
    const read = f.probe(paths, tip);
    const outputs = await read.discoverCompactOutputs(derive);
    expect(outputs).toHaveLength(i === 2 ? 1 : 0);
    expect(read.compactDiscoveryPending()).toBe(true);
  }
  const sweep = f.probe(paths, tip);
  expect(
    await completePaymentHistoryForSweep(sweep).discoverCompactOutputs(derive)
  ).toHaveLength(1);
  expect(sweep.successorBalance().confirmedUnits).toBe('50');
});

it('eventually scans every authorized descriptor when there are more than 64 history paths', async () => {
  const f = fixture('many-pages');
  const descriptors = Array.from({ length: 70 }, (_, i) => 'page-' + i);
  const open = () =>
    createCompactDiscovery(
      genesis,
      'tsys',
      () => descriptors,
      f.read,
      guard,
      async () => ({ height: 15, hash }),
      'many-pages'
    );
  const row = transaction(85);
  f.detail(row.tx);
  f.history.set('/api/v2/xpub/page-69', [row.output.txid]);
  f.unspent(row.output);
  const derive = async () => row.output;
  const first = open();
  expect(await first.discoverCompactOutputs(derive)).toEqual([]);
  expect(first.compactDiscoveryPending()).toBe(true);
  const second = open();
  expect(await second.discoverCompactOutputs(derive)).toHaveLength(1);
  expect(second.compactDiscoveryPending()).toBe(false);
  expect(second.successorBalance().confirmedUnits).toBe('50');
});

it('keeps probing an omitted output and retires it only after verifying its exact confirmed spender', async () => {
  const f = fixture('omission'),
    parent = transaction(5),
    spender = transaction(6, parent.tx);
  f.detail(parent.tx);
  f.detail(spender.tx);
  f.history.set('/api/v2/xpub/descriptor', [parent.output.txid]);
  f.history.set('/api/v2/address/' + parent.output.address, [
    spender.output.txid,
    parent.output.txid,
  ]);
  const derive = async (hex: string) =>
    hex === parent.tx.toHex() ? parent.output : undefined;
  const first = f.probe();
  expect(await first.discoverCompactOutputs(derive)).toEqual([]);
  f.unspent(parent.output);
  expect(await f.probe().discoverCompactOutputs(derive)).toHaveLength(1);
  f.funds.clear();
  const spendingInfo = '/api/v2/tx/' + parent.output.txid + '?spending=true';
  const originalRead = f.read.getMockImplementation()!;
  f.read.mockImplementation(async (path) =>
    path === spendingInfo
      ? {
          txid: parent.output.txid,
          hex: parent.tx.toHex(),
          vout: [{}, { spentTxId: spender.output.txid }],
        }
      : originalRead(path)
  );
  expect(await f.probe().discoverCompactOutputs(derive)).toEqual([]);
  f.read.mockClear();
  expect(await f.probe().discoverCompactOutputs(derive)).toEqual([]);
  expect(f.read).not.toHaveBeenCalledWith(
    '/api/v2/utxo/' + parent.output.address
  );
});

it('keeps probing change when a shared spender loses confirmation during the scan', async () => {
  const f = fixture('shared-spender'),
    first = transaction(5),
    second = transaction(6);
  const spend = transaction(7, first.tx).tx;
  spend.addInput(second.tx.getHash(), 1);
  f.detail(spend);
  const markers = [first, second];
  f.history.set(
    '/api/v2/xpub/descriptor',
    markers.map((m) => m.output.txid)
  );
  for (const { tx, output } of markers) {
    f.detail(tx);
    f.history.set('/api/v2/address/' + output.address, [
      spend.getId(),
      output.txid,
    ]);
  }
  const read = f.read.getMockImplementation()!;
  f.read.mockImplementation(async (path) => {
    const marker = markers.find(
      (m) => path === '/api/v2/tx/' + m.output.txid + '?spending=true'
    );
    if (!marker) return read(path);
    // The block index still has the old hash when the transaction feed updates.
    if (marker === second) f.detail(spend, 0);
    return {
      txid: marker.output.txid,
      hex: marker.tx.toHex(),
      vout: [{}, { spentTxId: spend.getId() }],
    };
  });
  const derive = async (hex: string) =>
    markers.find((m) => m.tx.toHex() === hex)?.output;
  await f.probe().discoverCompactOutputs(derive);
  f.unspent(second.output);
  f.funds.set(second.output.address, []);
  const next = f.probe();
  await next.discoverCompactOutputs(derive);
  expect(next.successorBalance()).toEqual({
    confirmedUnits: '50',
    pendingDeltaUnits: '-50',
  });
});

it('preserves independent funding on a missing history page and never swallows a custody cancellation', async () => {
  const f = fixture('missing-page');
  const read = f.probe();
  f.read.mockRejectedValueOnce(Error('service unavailable'));
  expect(await read.discoverCompactOutputs(async () => undefined)).toEqual([]);
  expect(read.compactDiscoveryPending()).toBe(true);
  expect(() => read.successorBalance()).toThrow(
    expect.objectContaining({ code: 'PAYMENT_HISTORY_PENDING' })
  );
  f.read.mockRejectedValueOnce(Error('service unavailable'));
  await expect(
    completePaymentHistoryForSweep(f.probe()).discoverCompactOutputs(
      async () => undefined
    )
  ).rejects.toMatchObject({ code: 'PAYMENT_HISTORY_PENDING' });
  const row = transaction(7);
  f.detail(row.tx);
  f.history.set('/api/v2/xpub/descriptor', [row.output.txid]);
  await expect(
    f.probe().discoverCompactOutputs(async () => {
      throw Error('Wallet locked');
    })
  ).rejects.toThrow('Wallet locked');
  f.unspent(row.output);
  expect(
    await f.probe().discoverCompactOutputs(async () => row.output)
  ).toHaveLength(1);
});

it('recovers later refunds to a spent change address, including vout zero and dust, without double counting', async () => {
  const f = fixture('refund'),
    original = transaction(21),
    spender = transaction(22, original.tx);
  f.detail(original.tx);
  f.detail(spender.tx);
  f.history.set('/api/v2/xpub/descriptor', [original.output.txid]);
  const addressPath = '/api/v2/address/' + original.output.address;
  f.history.set(addressPath, [spender.output.txid, original.output.txid]);
  const rawRead = f.read.getMockImplementation()!;
  f.read.mockImplementation(async (path) =>
    path === '/api/v2/tx/' + original.output.txid + '?spending=true'
      ? {
          txid: original.output.txid,
          hex: original.tx.toHex(),
          vout: [{}, { spentTxId: spender.output.txid }],
        }
      : rawRead(path)
  );
  const derive = async (hex: string) =>
    hex === original.tx.toHex() ? original.output : undefined;
  expect(await f.probe().discoverCompactOutputs(derive)).toEqual([]);
  const refund = new Transaction();
  refund.addInput(Buffer.alloc(32, 80), 3);
  refund.addOutput(Buffer.from(original.output.script, 'hex'), BigInt(1000));
  refund.addOutput(Buffer.of(0x51), BigInt(200));
  refund.addOutput(Buffer.from(original.output.script, 'hex'), BigInt(1));
  f.detail(refund);
  const txid = refund.getId(),
    address = original.output.address;
  const rows = [
    { txid, vout: 0, value: '1000', confirmations: 4 },
    { txid, vout: 2, value: '1', confirmations: 4 },
  ];
  f.history.set(addressPath, [txid, spender.output.txid, original.output.txid]);
  // Discover the refund history before the backend starts returning its UTXOs.
  expect(await f.probe().discoverCompactOutputs(derive)).toEqual([]);
  f.funds.set(address, rows);
  f.funds.set(address + '?confirmed=true', rows);
  const reopened = f.probe();
  const expected = { hex: original.tx.toHex(), vout: 1 };
  expect(await reopened.discoverCompactOutputs(derive)).toEqual(
    [0, 2].map((vout) => ({
      txid,
      vout,
      hex: refund.toHex(),
      confirmations: 4,
      origin: expected,
    }))
  );
  expect(reopened.successorBalance()).toEqual({
    confirmedUnits: '1001',
    pendingDeltaUnits: '0',
  });
  const authorized = f.probe();
  expect(await authorized.getPaymentSuccessorOrigin(txid, 0)).toBeUndefined();
  authorized.authorizeReviewedPaymentSuccessors(reopened.paymentSuccessors());
  expect(await authorized.getPaymentSuccessorOrigin(txid, 0)).toEqual(expected);
  expect(await authorized.getPaymentSuccessorOrigin(txid, 1)).toBeUndefined();
  expect(
    await authorized.freshReviewedPoints([txid + ':0', txid + ':2'])
  ).toEqual([txid + ':0', txid + ':2']);
  expect(
    await authorized.observeCompactOutput(reopened.paymentSuccessors()[0]!)
  ).not.toBe('confirmed');
  f.funds.set(address, [rows[1]!]);
  await reopened.discoverCompactOutputs(derive);
  expect(reopened.successorBalance()).toEqual({
    confirmedUnits: '1001',
    pendingDeltaUnits: '-1000',
  });
  const restored = createCompactDiscovery(
    genesis,
    'tsys',
    () => ['descriptor'],
    f.read,
    guard,
    async () => ({ height: 15, hash }),
    'fresh-refund-install'
  );
  f.read.mockClear();
  const originReads = () =>
    f.read.mock.calls.filter(
      ([path]) => path === '/api/v2/tx/' + original.output.txid
    );
  const refundReads = () =>
    f.read.mock.calls.filter(([path]) => path === '/api/v2/tx/' + txid);
  await restored.discoverCompactOutputs(derive);
  expect(restored.paymentSuccessors()).toEqual(reopened.paymentSuccessors());
  expect(restored.paymentSuccessorAddresses()).toEqual([address]);
  expect(originReads()).toHaveLength(1);
  expect(refundReads()).toHaveLength(1);
  expect(await restored.getPaymentSuccessorOrigin(txid, 2)).toEqual(expected);
  expect(originReads()).toHaveLength(2);
  await restored.discoverCompactOutputs(derive);
  expect(originReads()).toHaveLength(3);
  expect(refundReads()).toHaveLength(2);
});

it('checks the origin once whether a refund appears before or after its unspent marker', async () => {
  const f = fixture('refund-order');
  const { tx, output } = transaction(24);
  const refund = new Transaction();
  refund.addInput(Buffer.alloc(32, 25), 0);
  refund.addOutput(Buffer.from(output.script, 'hex'), BigInt(101));
  f.history.set('/api/v2/xpub/descriptor', [output.txid]);
  f.detail(tx);
  f.detail(refund);
  const read = f.probe();
  const derive = async () => output;
  const payment = {
    txid: refund.getId(),
    vout: 0,
    confirmations: 4,
    value: '101',
  };
  const marker = { txid: output.txid, vout: 1, confirmations: 4, value: '50' };
  for (const rows of [
    [marker, payment],
    [payment, marker],
    [marker, payment],
  ]) {
    f.read.mockClear();
    f.funds.set(output.address, rows);
    f.funds.set(output.address + '?confirmed=true', rows);
    const found = await read.discoverCompactOutputs(derive);
    expect(found.find((o) => o.txid === payment.txid)?.origin).toEqual({
      hex: tx.toHex(),
      vout: 1,
    });
    expect(read.successorBalance().confirmedUnits).toBe('151');
    expect(
      f.read.mock.calls.filter(([path]) => path === '/api/v2/tx/' + output.txid)
    ).toHaveLength(1);
  }
});

// Fill the in-memory cache past its limit to exercise the real cold-load path.
function forgetMemory() {
  for (let i = 0; i < 9; i++)
    createCompactDiscovery(
      genesis,
      'tsys',
      () => [],
      async () => undefined,
      guard,
      async () => undefined,
      'checkpoint-eviction-' + i
    );
}
function durableFixture(scope: string) {
  const f = fixture(scope);
  const rows = new Map<string, string>();
  const store = {
    load: jest.fn(async (key: string) => rows.get(key)),
    save: jest.fn(async (key: string, value: string) => {
      rows.set(key, value);
    }),
  };
  let tip = hash;
  const open = (paths: string[] = ['descriptor'], key = scope) =>
    createCompactDiscovery(
      genesis,
      'tsys',
      () => paths,
      f.read,
      guard,
      async () => ({ height: 15, hash: tip }),
      key,
      store
    );
  return {
    ...f,
    store,
    rows,
    open,
    tip: (v: string) => {
      tip = v;
      f.setHash(v);
    },
  };
}

it('reads each verified parent once per discovery, warm refresh and cold replay', async () => {
  const f = durableFixture('verified-parent'),
    { tx, output } = transaction(9);
  f.history.set('/api/v2/xpub/descriptor', [output.txid]);
  f.detail(tx);
  f.unspent(output);
  const derive = jest.fn(async () => output);
  const path = '/api/v2/utxo/' + output.address;
  for (const phase of ['initial', 'warm', 'cold']) {
    if (phase === 'cold') forgetMemory();
    f.read.mockClear();
    const read = f.open();
    expect(await read.discoverCompactOutputs(derive)).toHaveLength(1);
    expect(read.successorBalance().confirmedUnits).toBe('50');
    expect(
      f.read.mock.calls.filter(([url]) => url === '/api/v2/tx/' + output.txid)
    ).toHaveLength(1);
    expect(f.read).toHaveBeenCalledWith(path);
    expect(f.read).toHaveBeenCalledWith(path + '?confirmed=true');
  }
  expect(derive).toHaveBeenCalledTimes(2);
});

it.each([
  { paced: false, expected: [0, 0] },
  { paced: true, expected: [14000, 21000] },
])(
  'overlaps live UTXO views only on an unpaced origin (paced=$paced)',
  async ({ paced, expected }) => {
    jest.useFakeTimers();
    try {
      const url = paced
        ? 'https://paced-discovery.invalid'
        : 'https://fast-discovery.invalid';
      const xpub = [
        'p2mrw1',
        genesis,
        '0',
        '0',
        '3'.repeat(64),
        '4'.repeat(64),
      ].join(':');
      const f = fixture(url);
      const { tx, output } = transaction(112);
      f.history.set('/api/v2/xpub/' + encodeURIComponent(xpub), [output.txid]);
      f.detail(tx);
      f.unspent(output);
      const tip = {
        blockbook: { inSync: true, bestHeight: 15 },
        backend: {
          chain: 'test',
          blocks: 15,
          bestBlockHash: hash,
          p2mr: {
            genesisHash: genesis,
            nextBlockHeight: 16,
            preparationActive: true,
            shrincsPaymentActive: true,
            paymentSignatureSuite: 'shrincs-sha256-v1',
          },
        },
      };
      const calls: number[] = [];
      let throttle = paced;
      const start = Date.now();
      const fetch = jest.fn(async (source: string) => {
        const path = source.slice(url.length);
        // Learn the limit during the scan, after the reader was created.
        if (throttle && path.startsWith('/api/v2/address/')) {
          throttle = false;
          return new Response(null, {
            status: 429,
            headers: { 'Retry-After': '7' },
          });
        }
        if (path.startsWith('/api/v2/utxo/')) {
          calls.push(Date.now() - start);
          if (path === '/api/v2/utxo/' + output.address)
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        const response = Response.json(
          path === '/api/v2/' ? tip : await f.read(path)
        );
        Object.defineProperty(response, 'url', { value: source });
        return response;
      });
      const reader = createOwnedUtxoBlockbookRead(
        { kind: 'wallet', url, xpub, address: '', paymentNetwork: 'testnet' },
        new AbortController().signal,
        guard,
        fetch
      );
      const pending = reader.discoverCompactOutputs(async () => output);
      await jest.advanceTimersByTimeAsync(21_000);
      expect(calls).toEqual(expected);
      expect(await pending).toHaveLength(1);
      expect(reader.successorBalance().confirmedUnits).toBe('50');
    } finally {
      jest.useRealTimers();
    }
  }
);

it('rotates cold alert paths and revalidates queued change while the tip advances', async () => {
  const f = durableFixture('cold-alert');
  const paths = Array.from({ length: 130 }, (_, i) => 'd' + i);
  const rows = Array.from({ length: 66 }, (_, i) => transaction(i + 1));
  const known = new Map(
    rows.slice(1).map(({ tx, output }) => [tx.toHex(), output])
  );
  for (const { tx } of rows) f.detail(tx);
  f.history.set(
    '/api/v2/xpub/d129',
    rows.map(({ output }) => output.txid)
  );
  const observed = new Set<string>();
  for (let wake = 1; wake <= 10; wake++) {
    forgetMemory();
    if (wake === 8) {
      expect(observed.size).toBe(65);
      known.set(rows[0]!.tx.toHex(), rows[0]!.output);
    }
    const read = createCompactDiscovery(
      genesis,
      'tsys',
      () => paths,
      f.read,
      guard,
      async () => ({ height: 15 + wake, hash: String(wake).padStart(64, '0') }),
      'alerts',
      { ...f.store, notificationGeneration: 'a' }
    );
    await read.discoverCompactOutputs(async (hex) => known.get(hex) ?? null);
    for (const address of read.paymentSuccessorAddresses({
      allowPartial: true,
    }))
      observed.add(address);
    f.setHash(String(wake).padStart(64, '0'));
  }
  expect(observed.size).toBe(66);
});

it('loads the wallet checkpoint even when a transient read ran first after restart', async () => {
  const key = 'ephemeral-before-wallet';
  const f = durableFixture(key);
  const txs = Array.from({ length: 65 }, (_, i) => transaction(i + 1));
  for (const { tx } of txs) f.detail(tx);
  f.history.set(
    '/api/v2/xpub/descriptor',
    txs.map((o) => o.output.txid)
  );
  const derive = async () => undefined;
  await f.open().discoverCompactOutputs(derive);
  forgetMemory();
  const transient = createCompactDiscovery(
    genesis,
    'tsys',
    () => ['descriptor'],
    f.read,
    guard,
    async () => ({ height: 15, hash }),
    key
  );
  await transient.discoverCompactOutputs(derive);
  f.store.load.mockClear();
  await f.open().discoverCompactOutputs(derive);
  expect(f.store.load).toHaveBeenCalledTimes(1);
});

it('resumes a 90-transaction restore through cold worker restarts and reconstructs owned markers from actual bytes', async () => {
  const f = durableFixture('durable');
  const txs = Array.from({ length: 90 }, (_, i) => transaction(i + 1));
  for (const { tx } of txs) f.detail(tx);
  const early = txs[1]!,
    last = txs[89]!;
  const cache = new Map([early, last].map((o) => [o.tx.toHex(), o.output]));
  const derive = jest.fn(async (hex: string) => cache.get(hex));
  f.history.set(
    '/api/v2/xpub/descriptor',
    txs.map((o) => o.output.txid)
  );
  f.unspent(last.output);
  const first = f.open();
  expect(await first.discoverCompactOutputs(derive)).toEqual([]);
  expect(first.compactDiscoveryPending()).toBe(true);
  expect(f.store.save).toHaveBeenCalledTimes(1);
  const [key, payload] = [...f.rows.entries()][0]!;
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  for (const value of [
    early.output.publicKey,
    early.output.address,
    early.output.script,
    early.tx.toHex(),
    'descriptor',
  ])
    expect(payload).not.toContain(value);
  forgetMemory();
  f.read.mockClear();
  derive.mockClear();
  const second = f.open();
  await second.discoverCompactOutputs(derive);
  expect(second.compactDiscoveryPending()).toBe(true);
  expect(derive).toHaveBeenCalledWith(early.tx.toHex(), 1);
  expect(f.read).not.toHaveBeenCalledWith('/api/v2/tx/' + txs[0]!.output.txid);
  forgetMemory();
  const third = f.open();
  expect(
    await completePaymentHistoryForSweep(third).discoverCompactOutputs(derive)
  ).toHaveLength(1);
  expect(third.successorBalance().confirmedUnits).toBe('50');
  expect(third.paymentSuccessors()).toEqual([last.output]);
  forgetMemory();
  f.read.mockClear();
  const reopened = f.open();
  // Even a complete checkpoint cannot publish a stale head or stale UTXO balance.
  const next = transaction(100);
  f.detail(next.tx);
  cache.set(next.tx.toHex(), next.output);
  f.unspent(next.output);
  f.history.set('/api/v2/xpub/descriptor', [
    next.output.txid,
    ...txs.map((o) => o.output.txid),
  ]);
  await reopened.discoverCompactOutputs(derive);
  expect(reopened.successorBalance().confirmedUnits).toBe('100');
  expect(f.read).toHaveBeenCalledWith('/api/v2/utxo/' + last.output.address);
});

it('does not accept a corrupt, cross-account, foreign-key or displaced checkpoint as ownership', async () => {
  const f = durableFixture('invalidates');
  const row = transaction(95);
  f.detail(row.tx);
  f.unspent(row.output);
  f.history.set('/api/v2/xpub/descriptor', [row.output.txid]);
  await f.open().discoverCompactOutputs(async () => row.output);
  const [key, valid] = [...f.rows.entries()][0]!;
  for (const mode of ['corrupt', 'other-account', 'other-key', 'reorg']) {
    forgetMemory();
    f.read.mockClear();
    f.store.load.mockImplementationOnce(async () =>
      mode === 'corrupt' ? valid.slice(0, -1) : valid
    );
    if (mode === 'reorg') f.tip('aa'.repeat(32));
    const owned = mode !== 'other-key';
    const derive = jest.fn(async () => (owned ? row.output : undefined));
    const reader = f.open(
      ['descriptor'],
      mode === 'other-account' ? 'unrelated' : 'invalidates'
    );
    await reader.discoverCompactOutputs(derive);
    expect(reader.paymentSuccessors()).toHaveLength(owned ? 1 : 0);
    expect(derive).toHaveBeenCalledWith(row.tx.toHex(), 1);
    expect(f.read).toHaveBeenCalledWith(
      '/api/v2/xpub/descriptor?details=txids&page=1&pageSize=100'
    );
    expect(f.store.load).toHaveBeenLastCalledWith(
      mode === 'other-account' ? expect.not.stringMatching(key) : key
    );
  }
});

it('completes a cold MAX with more than one replay slice of owned marker origins and 64 history paths', async () => {
  const f = durableFixture('positive-replay');
  const txs = Array.from({ length: 140 }, (_, i) => transaction(i + 1));
  const byHex = new Map(txs.map((o) => [o.tx.toHex(), o.output]));
  const derive = async (hex: string) => byHex.get(hex);
  for (const { tx } of txs) f.detail(tx);
  f.history.set(
    '/api/v2/xpub/descriptor',
    txs.map((o) => o.output.txid)
  );
  f.unspent(txs[139]!.output);
  for (let i = 0; i < 12; i++) {
    const r = f.open();
    await r.discoverCompactOutputs(derive);
    if (!r.compactDiscoveryPending()) break;
  }
  forgetMemory();
  const after = f.open();
  expect(
    await completePaymentHistoryForSweep(after).discoverCompactOutputs(derive)
  ).toHaveLength(1);
  expect(after.paymentSuccessorAddresses()).toHaveLength(140);
  expect(after.successorBalance().confirmedUnits).toBe('50');
});

it('drops saved positions and orphaned marker hints when the saved block is displaced', async () => {
  const f = durableFixture('orphan-checkpoint');
  const old = transaction(10),
    onFork = transaction(20);
  for (const { tx } of [old, onFork]) f.detail(tx);
  f.history.set('/api/v2/xpub/descriptor', [old.output.txid]);
  f.unspent(old.output);
  const byHex = new Map([old, onFork].map((o) => [o.tx.toHex(), o.output]));
  const derive = jest.fn(async (hex: string) => byHex.get(hex));
  await f.open().discoverCompactOutputs(derive);
  forgetMemory();
  f.read.mockClear();
  derive.mockClear();
  f.history.set('/api/v2/xpub/descriptor', [onFork.output.txid]);
  f.tip('bc'.repeat(32));
  f.unspent(onFork.output);
  const after = f.open();
  await after.discoverCompactOutputs(derive);
  expect(after.paymentSuccessors()).toEqual([onFork.output]);
  expect(after.paymentSuccessorAddresses()).toEqual([onFork.output.address]);
  expect(derive).not.toHaveBeenCalledWith(old.tx.toHex(), 1);
  expect(f.read).not.toHaveBeenCalledWith('/api/v2/utxo/' + old.output.address);
});

it('keeps coherent in-memory progress when persistence is unavailable', async () => {
  const f = durableFixture('unavailable-store');
  f.store.load.mockRejectedValue(Error('storage offline'));
  f.store.save.mockRejectedValue(Error('storage offline'));
  const txs = Array.from({ length: 33 }, (_, i) => transaction(i + 1));
  for (const { tx } of txs) f.detail(tx);
  f.history.set(
    '/api/v2/xpub/descriptor',
    txs.map((o) => o.output.txid)
  );
  const last = txs[32]!;
  f.unspent(last.output);
  const derive = async (hex: string) =>
    hex === last.tx.toHex() ? last.output : undefined;
  const first = f.open();
  await first.discoverCompactOutputs(derive);
  expect(first.compactDiscoveryPending()).toBe(true);
  const next = f.open();
  await next.discoverCompactOutputs(derive);
  expect(next.paymentSuccessors()).toEqual([last.output]);
});
