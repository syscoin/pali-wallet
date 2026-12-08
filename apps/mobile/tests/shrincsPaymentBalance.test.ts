import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';
import {
  REGTEST_SHRINCS_GENESIS,
  readDiscoveredPaymentBalance,
} from '../../../source/shared/p2mrPaymentAddress.ts';

function windowAt(start: number, reuseFirstRoot?: string) {
  const count = Math.min(20, 0x80000000 - start);
  const roots = (branch: string) => Array.from({ length: count }, (_, i) => {
    if (branch === 'receive' && i === 0 && reuseFirstRoot) return reuseFirstRoot;
    return createHash('sha256').update(`${branch}/${start + i}`).digest('hex');
  }).join('');
  const descriptor = ['p2mrw1', REGTEST_SHRINCS_GENESIS, start, start, roots('receive'), roots('change')].join(':');
  return parsePaymentWindow(descriptor, REGTEST_SHRINCS_GENESIS, 'bcrt');
}

const first = windowAt(0);
const second = windowAt(20);
const third = windowAt(40);
const account = { xpub: first.descriptor };
const neverIssued = { receive: 0, change: 0 };
const check = () => {};
const noDerivation = async () => assert.fail('The wallet already has this watch window');
const emptyPage = (address: string) => ({
  address, balance: '0', unconfirmedBalance: '0', unconfirmedTxs: 0,
});

test('a fresh account reads its initial 40 roots once, with no tokens or txids in the response', async () => {
  const reads: string[] = [];
  const result = await readDiscoveredPaymentBalance(account, neverIssued, noDerivation, async descriptor => {
    reads.push(descriptor);
    return emptyPage(descriptor);
  }, check);
  assert.deepEqual(reads, [first.descriptor]);
  assert.deepEqual(result.descriptors, reads);
  assert.deepEqual(result.balance, { confirmedUnits: '0', pendingDeltaUnits: '0', unconfirmedTransactions: 0 });
});

test('activity at the edge extends lookahead once and counts a pending transfer between pages once', async () => {
  const reads: string[] = [], derived: number[] = [];
  const pendingId = 'ab'.repeat(32);
  const result = await readDiscoveredPaymentBalance(account, neverIssued, async range => {
    assert.deepEqual(range, { receiveStart: 20, changeStart: 20, count: 20 });
    derived.push(range.receiveStart);
    return second;
  }, async descriptor => {
    reads.push(descriptor);
    const pending = { unconfirmedTxs: 1, txids: [pendingId, 'cd'.repeat(32)] };
    if (descriptor === first.descriptor) return {
      address: descriptor, balance: '10000', unconfirmedBalance: '-7500', ...pending,
      tokens: [{ name: first.receive[19]!.address, path: 'p2mr/0/19', transfers: 1 }],
    };
    assert.equal(descriptor, second.descriptor);
    return { address: descriptor, balance: '0', unconfirmedBalance: '7400', ...pending };
  }, check);
  assert.deepEqual(reads, [first.descriptor, second.descriptor]);
  assert.deepEqual(derived, [20]);
  assert.deepEqual(result.descriptors, reads);
  assert.deepEqual(result.balance, { confirmedUnits: '10000', pendingDeltaUnits: '-100', unconfirmedTransactions: 1 });
});

test('previously saved watch pages are still checked when earlier confirmed usage disappears', async () => {
  const reads: string[] = [];
  const saved = { ...account, paymentWatchPages: [second.descriptor, third.descriptor] };
  const result = await readDiscoveredPaymentBalance(saved, neverIssued, noDerivation, async descriptor => {
    reads.push(descriptor);
    if (descriptor === third.descriptor) return {
      ...emptyPage(descriptor), unconfirmedBalance: '850', unconfirmedTxs: 1, txids: ['ef'.repeat(32)],
    };
    return emptyPage(descriptor);
  }, check);
  assert.deepEqual(reads, [first.descriptor, second.descriptor, third.descriptor]);
  assert.deepEqual(result.balance, { confirmedUnits: '0', pendingDeltaUnits: '850', unconfirmedTransactions: 1 });
});

test('activity at index 59 of a saved sparse window discovers 60–79 without deriving 20–39', async () => {
  const fourth = windowAt(60);
  const saved = { ...account, paymentWatchPages: [third.descriptor] };
  const reads: string[] = [], derived: number[] = [];
  const result = await readDiscoveredPaymentBalance(saved, neverIssued, async range => {
    derived.push(range.receiveStart);
    assert.deepEqual(range, { receiveStart: 60, changeStart: 60, count: 20 });
    return fourth;
  }, async descriptor => {
    reads.push(descriptor);
    if (descriptor === third.descriptor) return {
      ...emptyPage(descriptor), balance: '300',
      tokens: [{ name: third.receive[19]!.address, path: 'p2mr/0/59', transfers: 1 }],
    };
    if (descriptor === fourth.descriptor) return {
      ...emptyPage(descriptor), unconfirmedBalance: '200', unconfirmedTxs: 1, txids: ['aa'.repeat(32)],
    };
    return emptyPage(descriptor);
  }, check);
  assert.deepEqual(derived, [60]);
  assert.deepEqual(reads, [first.descriptor, third.descriptor, fourth.descriptor]);
  assert.deepEqual(result.descriptors, reads);
  assert.deepEqual(result.balance, { confirmedUnits: '300', pendingDeltaUnits: '200', unconfirmedTransactions: 1 });
});

test('a sparse window rejects claimed usage outside its roots before extending lookahead', async () => {
  const saved = { ...account, paymentWatchPages: [third.descriptor] };
  const outside = windowAt(60).receive[0]!.address;
  for (const path of ['p2mr/0/60', 'p2mr/0/59']) {
    const reads: string[] = [], derived: number[] = [];
    await assert.rejects(readDiscoveredPaymentBalance(saved, neverIssued, async range => {
      derived.push(range.receiveStart);
      return windowAt(range.receiveStart);
    }, async descriptor => {
      reads.push(descriptor);
      return descriptor === third.descriptor
        ? { ...emptyPage(descriptor), tokens: [{ name: outside, path, transfers: 1 }] }
        : emptyPage(descriptor);
    }, check));
    assert.deepEqual(reads, [first.descriptor, third.descriptor]);
    assert.deepEqual(derived, []);
  }
});

test('a reserved change address beyond the first window is watched even before confirmation', async () => {
  const reads: string[] = [];
  await readDiscoveredPaymentBalance(account, { receive: 0, change: 28 }, async range => {
    assert.deepEqual(range, { receiveStart: 20, changeStart: 20, count: 20 });
    return second;
  }, async descriptor => {
    reads.push(descriptor);
    return emptyPage(descriptor);
  }, check);
  assert.deepEqual(reads, [first.descriptor, second.descriptor]);
});

test('overlapping roots or a response for another window cannot contribute to a balance', async () => {
  const overlapping = windowAt(20, first.receive[0]!.root);
  await assert.rejects(readDiscoveredPaymentBalance(
    { ...account, paymentWatchPages: [overlapping.descriptor] }, { receive: 20, change: 0 },
    noDerivation, async descriptor => emptyPage(descriptor), check,
  ), /Overlapping HD payment windows/);
  await assert.rejects(readDiscoveredPaymentBalance(
    account, neverIssued, noDerivation, async () => emptyPage(second.descriptor), check,
  ), /Invalid HD payment balance response/);
});

test('a wallet switch during a read discards that balance', async () => {
  let active = true;
  await assert.rejects(readDiscoveredPaymentBalance(account, neverIssued, noDerivation, async descriptor => {
    active = false;
    return emptyPage(descriptor);
  }, () => { if (!active) throw new Error('Wallet changed'); }), /Wallet changed/);
});

test('an indexer claiming activity on every page exhausts the budget without returning a partial balance', async () => {
  let current = first, derived = 0, reads = 0;
  await assert.rejects(readDiscoveredPaymentBalance(account, neverIssued, async range => {
    derived++;
    assert.ok(derived <= 128, 'derivation exceeded the lookahead budget');
    assert.equal(range.receiveStart, derived * 20);
    current = windowAt(range.receiveStart);
    return current;
  }, async descriptor => {
    reads++;
    assert.equal(descriptor, current.descriptor);
    const child = current.receive[0]!;
    return { ...emptyPage(descriptor), balance: '100',
      tokens: [{ name: child.address, path: `p2mr/0/${child.index}`, transfers: 1 }],
    };
  }, check), /P2MR discovery range exceeded/);
  assert.equal(derived, 128);
  assert.equal(reads, 129);
});

test('a sparse lookahead stops at the final eight children of each branch', async () => {
  const limit = 2 ** 31;
  const last = windowAt(limit - 8);
  const previous = windowAt(limit - 28);
  const saved = { ...account, paymentWatchPages: [previous.descriptor] };
  const reads: string[] = [], derived: number[] = [];
  const result = await readDiscoveredPaymentBalance(saved, neverIssued, async range => {
    assert.deepEqual(range, { receiveStart: limit - 8, changeStart: limit - 8, count: 8 });
    derived.push(range.receiveStart);
    return last;
  }, async descriptor => {
    reads.push(descriptor);
    if (descriptor === first.descriptor) return emptyPage(descriptor);
    const child = (descriptor === last.descriptor ? last : previous).change.at(-1)!;
    return {
      ...emptyPage(descriptor), balance: '50',
      tokens: [{ name: child.address, path: `p2mr/1/${child.index}`, transfers: 1 }],
    };
  }, check);
  assert.deepEqual(derived, [limit - 8]);
  assert.deepEqual(reads, [first.descriptor, previous.descriptor, last.descriptor]);
  assert.deepEqual(result.descriptors, reads);
  assert.equal(result.balance.confirmedUnits, '100');
});
