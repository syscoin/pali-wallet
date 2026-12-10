import { sentryP2MRAddress } from '@sidhujag/sysweb3-sentry/p2mr';
import { Transaction } from 'bitcoinjs-lib';
import { Buffer } from 'buffer';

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
    return {
      page: 1,
      totalPages: 1,
      txids: ids,
      txs: ids.length,
      unconfirmedTxs: 0,
    };
  });
  const probe = () =>
    createCompactDiscovery(
      genesis,
      'tsys',
      () => ['descriptor'],
      read,
      guard,
      async () => (active ? { height: 15, hash } : undefined),
      name
    );
  const detail = (tx: Transaction) =>
    details.set(tx.getId(), {
      txid: tx.getId(),
      hex: tx.toHex(),
      blockHeight: 12,
      blockHash: hash,
      confirmations: 4,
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
  await restored.discoverCompactOutputs(derive);
  expect(restored.paymentSuccessors()).toEqual(reopened.paymentSuccessors());
  expect(restored.paymentSuccessorAddresses()).toEqual([address]);
});
