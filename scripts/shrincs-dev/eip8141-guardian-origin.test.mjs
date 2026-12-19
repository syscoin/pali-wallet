import assert from 'node:assert/strict';
import test from 'node:test';

import { frameOwnerSlots, guardianHdSlots, rememberGuardianCreation, takeGuardianCreation } from '../../source/wallet/guardianOrigin.ts';

const phrase = 'synthetic wallet';
const vault = 'ab'.repeat(16);
const owner = { role: 'owner', generation: 0n, rotation: 0n };
const current = () => {};
const next = (slots, key = owner) => slots.guardianNext(undefined, key);
const spend = (slots, key = owner) => slots.consumeGuardian(undefined, key, 0);

async function fixture() {
  const host = {}, rows = new Map();
  const store = {
    async update(id, decide) {
      const after = decide(rows.get(id));
      if (after === undefined) return false;
      rows.set(id, after);
      return true;
    },
  };
  rememberGuardianCreation(host, phrase);
  const install = takeGuardianCreation(host, phrase, true);
  await install(store, vault, current);
  return { host, rows, store, install,
    open: (account = 0) => guardianHdSlots(store, vault, phrase, current)(account) };
}

test('creation is single-use, bound to the local generator and exact new vault', async () => {
  const { host, rows, store, install, open } = await fixture();
  assert.equal(await next(open()), 0);
  assert.equal(takeGuardianCreation(host, phrase, true), undefined);
  for (const [candidate, generated] of [[phrase, false], ['other', true]]) {
    rememberGuardianCreation(host, phrase);
    assert.equal(takeGuardianCreation({}, phrase, true), undefined);
    assert.equal(takeGuardianCreation(host, candidate, generated), undefined);
    assert.equal(takeGuardianCreation(host, phrase, true), undefined);
  }
  for (const [binding, supplied] of [[undefined, phrase], [vault, 'other'], ['cd'.repeat(32), phrase]]) {
    const restored = guardianHdSlots(store, binding, supplied, current)(0);
    await restored.observeGuardian(undefined, owner);
    assert.equal(await next(restored, { ...owner, rotation: 17n }), null);
    await assert.rejects(spend(restored), /slot changed/);
  }
  rows.clear();
  await install(store, vault, current);
  assert.equal(await next(open()), null);
  assert.equal(rows.size, 0);
});

test('one slot across aliases and concurrent reviews, independent HD accounts and roles', async () => {
  const { open, rows } = await fixture();
  const approver = { ...owner, role: 'approver' };
  const a = open(), b = open(1);
  assert.equal(await next(a, { ...owner, generation: 42n }), 0);
  const calls = await Promise.allSettled(Array.from({ length: 32 }, (_, i) =>
    open().consumeGuardian('alias-' + i, owner, 0)));
  assert.equal(calls.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(await next(open()), null);
  assert.equal(await next(a, approver), 0);
  assert.equal(await next(b), 0);
  await Promise.all([spend(a, approver), spend(b)]);
  assert.equal(await next(open(1)), null);
  assert.equal(await next(open(), approver), null);
  assert.equal(rows.size, 1);
  assert.throws(() => open(2 ** 31));
  await assert.rejects(next(a, { ...owner, role: 'guardian' }), /position/);
  await assert.rejects(next(a, { ...owner, rotation: 1n << 64n }), /position/);
  await assert.rejects(a.consumeGuardian(undefined, { ...owner, rotation: 1n }, 1), /slot changed/);
});

test('an old generation or reverted rotation cannot restart a consumed key', async () => {
  const { open } = await fixture();
  const later = { ...owner, rotation: (1n << 64n) - 1n };
  await spend(open(), later);
  assert.equal(await next(open()), null);
  const successor = { ...owner, generation: 1n };
  assert.equal(await next(open(), successor), 0);
  await spend(open(), successor);
  assert.equal(await next(open(), later), null);
  assert.equal(await next(open(), successor), null);
  assert.equal(await next(open(), { ...successor, rotation: 1n }), 0);
});

test('lost replies or lock after commit do not refund the slot', async () => {
  for (const loseReply of [false, true]) {
    const { store, open } = await fixture();
    let active = true;
    const fault = { async update(id, decide) {
      const result = await store.update(id, decide);
      if (loseReply) throw Error('lost response');
      active = false;
      return result;
    }};
    const slots = guardianHdSlots(fault, vault, phrase, () => { if (!active) throw Error('locked'); })(0);
    await assert.rejects(spend(slots), loseReply ? /slot changed/ : /locked/);
    assert.equal(await next(open()), null);
  }
});

test('missing, unavailable or truncated state never allows a later compact position', async () => {
  const { store, rows, open } = await fixture();
  await spend(open());
  const [[id, value]] = rows;
  assert.match(id, /^pali-frame-v1\.[0-9a-f]{64}$/);
  assert.match(value, /^g1[0-9a-f]{64}[0-7][0-9a-f]{7}[01][0-9a-f]{32}$/);
  const later = { ...owner, rotation: 1n };
  for (const row of [undefined, 'g1', value.slice(0, -41), value.slice(0, -1) + 'f']) {
    rows.set(id, row);
    assert.equal(await next(open(), later), null);
    await assert.rejects(spend(open(), later), /slot changed/);
  }
  rows.set(id, value);
  for (const backend of [undefined, { async update(key, decide) { await store.update(key, decide); throw Error('unavailable'); } }]) {
    const slots = guardianHdSlots(backend, vault, phrase, current)(0);
    assert.equal(await next(slots, later), null);
  }
});

const publicKey = byte => '0x' + byte.repeat(48);
const [initial, first, second, another] = ['11', 'ab', '22', '33'].map(publicKey);
const owners = (store, binding = vault) => frameOwnerSlots(store, binding, phrase, current);

test('the signed successor, Guardian marks and wallet origin share one durable row', async () => {
  const { store, rows, open } = await fixture();
  const local = owners(store);
  await spend(open());
  const account = local(initial, 0n, initial);
  assert.equal(await account.next(), null);
  assert.equal(await account.recordSuccessor(first), true);
  assert.equal(await next(open()), null);
  assert.equal(await local(initial, 1n, second).next(), null);
  assert.equal(await local(initial, 2n, first).next(), null);
  assert.equal(await owners(store, 'cd'.repeat(16))(initial, 1n, first).next(), null);
  assert.equal(await owners(store, 'cd'.repeat(16))(initial, 0n, initial).recordSuccessor(first), false);
  assert.equal(await local(another, 0n, another).recordSuccessor(first), false);
  await spend(open(1));
  const reopen = () => owners(store)(initial, 1n, publicKey('AB'));
  assert.equal(await reopen().next(), 0);
  assert.equal(await account.recordSuccessor(first), false);
  const raced = await Promise.allSettled(Array.from({length: 32}, () => reopen().reserve()));
  assert.equal(raced.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(await reopen().next(), null);
  assert.equal(await account.recordSuccessor(first), false);
  assert.equal(await local(another, 0n, another).recordSuccessor(first), false);
  await assert.rejects(reopen().reserve(), /slot changed/);
  assert.equal(await reopen().recordSuccessor(second), true);
  assert.equal(await account.recordSuccessor(first), false);
  assert.equal(await reopen().next(), null);
  assert.equal(await local(initial, 2n, second).next(), 0);
  assert.equal(await next(open(1)), null);
  assert.equal(rows.size, 1);
  const [[id, record]] = rows;
  assert.match(record, /^g2[0-9a-f]{146}:[0-9a-f]{144}0$/);
  for (const broken of [record.slice(0, -1), record.slice(0, -1)+'1', record.split(':')[0], undefined]) {
    rows.set(id, broken);
    assert.equal(await local(initial, 2n, second).next(), null);
    assert.equal(await next(open(2)), null);
    assert.equal(await account.recordSuccessor(first), false);
    await assert.rejects(local(initial, 2n, second).reserve(), /slot changed/);
  }
});

test('compact reservations survive a lost reply and a rejected second CAS decision', async () => {
  const { store, rows } = await fixture();
  const local = owners(store);
  await local(initial, 0n, initial).recordSuccessor(first);
  const lost = { async update(id, decide) {
    await store.update(id, decide);
    throw Error('lost response');
  }};
  await assert.rejects(owners(lost)(initial, 1n, first).reserve(), /slot changed/);
  assert.equal(await local(initial, 1n, first).next(), null);
  await local(initial, 1n, first).recordSuccessor(second);
  const raced = { async update(id, decide) {
    assert.equal(typeof decide(rows.get(id)), 'string');
    await local(initial, 2n, second).reserve();
    return store.update(id, decide);
  }};
  await assert.rejects(owners(raced)(initial, 2n, second).reserve(), /slot changed/);
  assert.equal(await local(initial, 2n, second).next(), null);
  assert.equal(await owners(undefined)(initial, 2n, second).next(), null);
});
