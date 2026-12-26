import assert from 'node:assert/strict';
import { test } from 'node:test';

import { utxoCompactSuccessorJournal } from '../../source/wallet/utxoCompactSuccessor.ts';

const output = {genesisHash:'ab'.repeat(32), publicKey:'cd'.repeat(48), txid:'ef'.repeat(32), vout:1, script:'5220'+'12'.repeat(32)};
const current = () => undefined;

function testStore() {
  const rows = new Map();
  let tail = Promise.resolve();
  return { update(key, decide) {
    const task = tail.then(() => {
      const value = decide(rows.get(key));
      if (value === undefined) return false;
      rows.set(key, value);
      return true;
    });
    tail = task.catch(() => undefined);
    return task;
  } };
}

test('only a locally created exact output with current confirmation spends a slot', async () => {
  const store = testStore();
  const j = utxoCompactSuccessorJournal(store);
  assert.equal(await j.reserve(output, 'confirmed', current), undefined);
  assert.equal(await j.recordLocallyCreated(output, current), true);
  assert.equal(await j.reserve({ ...output, vout: 2 }, 'confirmed', current), undefined);
  assert.equal(await j.reserve(output, 'unknown', current), undefined);
  const results = await Promise.all(Array.from({length:32}, () =>
    utxoCompactSuccessorJournal(store).reserve(output, 'confirmed', current)));
  assert.equal(results.filter(i => i === 0).length, 1);
  assert.equal(await j.recordLocallyCreated({...output, txid: '14'.repeat(32)}, current), false);
});

test('a committed reservation is not refunded when the wallet locks during the write', async () => {
  const store = testStore();
  await utxoCompactSuccessorJournal(store).recordLocallyCreated(output, current);
  let unlocked = true;
  const j = utxoCompactSuccessorJournal({ async update(key, decide) {
    const committed = await store.update(key, decide);
    unlocked = false;
    return committed;
  } });
  await assert.rejects(j.reserve(output, 'confirmed', () => {
    if (!unlocked) throw Error('wallet locked');
  }), /wallet locked/);
  assert.equal(await utxoCompactSuccessorJournal(store).reserve(output, 'confirmed', current), undefined);
});

test('an orphaned output cannot re-arm its key', async () => {
  const j = utxoCompactSuccessorJournal(testStore());
  await j.recordLocallyCreated(output, current);
  assert.equal(await j.reserve(output, 'orphaned', current), undefined);
  assert.equal(await j.reserve(output, 'confirmed', current), undefined);
  assert.equal(await j.recordLocallyCreated(output, current), false);
});
