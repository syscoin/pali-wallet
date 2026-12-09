import assert from 'node:assert/strict';
import test from 'node:test';
import { privateFrameSlots } from '../../source/wallet/privateFrameSlots.ts';

const backup = 'fa'.repeat(108);
function journalFixture() {
  let raw = null;
  let queued = Promise.resolve();
  const store = {
    read: async () => raw,
    write: async (data) => {
      raw = data;
    },
    lock(fn) {
      const call = queued.then(fn);
      queued = call.catch(() => {});
      return call;
    },
  };
  return { store, open: () => privateFrameSlots(store) };
}

test('fresh local enrollment consumes three exact indexes across signer reopen', async () => {
  const { open } = journalFixture();
  await open().save(backup, true);
  assert.equal(await open().isEnrolled(backup), true);
  for (const index of [0, 1, 2]) {
    assert.equal(await open().next(backup, 0), index);
    await open().consume(backup, 0, index);
    await assert.rejects(open().consume(backup, 0, index), /index changed/);
  }
  assert.equal(await open().next(backup, 0), null);
});

test('only one writer wins a concurrent reservation; failed commit returns no authority', async () => {
  const { open, store } = journalFixture();
  await open().save(backup, true);
  const outcomes = await Promise.allSettled([
    open().consume(backup, 0, 0),
    open().consume(backup, 0, 0),
  ]);
  assert.equal(
    outcomes.filter((outcome) => outcome.status === 'fulfilled').length,
    1
  );
  await assert.rejects(
    privateFrameSlots({
      ...store,
      write: async () => {
        throw Error('write did not commit');
      },
    }).consume(backup, 0, 1),
    /did not commit/
  );
  assert.equal(await open().next(backup, 0), 1);
});

test('quoting later keys does not retire the current one; reserving a newer key keeps older ones retired', async () => {
  const { open } = journalFixture();
  await open().save(backup, true);
  await open().consume(backup, 0, 0);
  assert.equal(await open().next(backup, 20), 0);
  assert.equal(await open().next(backup, 0), 1);
  await open().consume(backup, 2, 0);
  assert.equal(await open().next(backup, 2), 1);
  assert.equal(await open().next(backup, 0), null);
  assert.equal(await open().next(backup, 1), null);
  await assert.rejects(open().consume(backup, 0, 1), /index changed/);
  await open().consume(backup, 4, 0);
  assert.equal(await open().next(backup, 2), null);
});

test('portable import, a copied backup, and invalid state never initialize compact indexes', async () => {
  const { open, store } = journalFixture();
  assert.equal(await open().next(backup, 0), null);
  await open().save(backup, false);
  await open().save(backup, true); // Save never upgrades an existing portable import.
  assert.equal(await open().isEnrolled(backup), false);
  assert.equal(await open().next(backup, 2), null);
  assert.equal(await open().next('bb'.repeat(108), 2), null);
  await store.write(
    JSON.stringify({
      v: 1,
      wallet: '7d'.repeat(32),
      cursor: { rotation: 50, next: 4 },
    })
  );
  await assert.rejects(open().next(backup, 50), /state is invalid/);
});

test('a confirmed successor retires old slots before signing and a rollback never opens them', async () => {
  const { open } = journalFixture();
  await open().save(backup, true);
  await open().consume(backup, 0, 0);
  await open().observe(backup, 1);
  assert.equal(await open().next(backup, 1), 0);
  assert.equal(await open().next(backup, 0), null);
  await open().observe(backup, 0);
  assert.equal(await open().next(backup, 0), null);
  await open().observe(backup, 3);
  assert.equal(await open().next(backup, 1), null);
  assert.equal(await open().next(backup, 3), 0);
  await open().consume(backup, 3, 0);
  await open().observe(backup, 3);
  assert.equal(await open().next(backup, 3), 1);
});

test('a new process cannot restore compact eligibility using the encrypted backup alone', async () => {
  const live = journalFixture();
  await live.open().save(backup, true);
  await live.open().consume(backup, 0, 0);
  const restarted = journalFixture();
  assert.equal(await restarted.open().isEnrolled(backup), false);
  assert.equal(await restarted.open().next(backup, 0), null);
  assert.equal(await restarted.open().next(backup, 1), null);
});

test('reopen preserves available indexes, and explicit restore invalidates even a matching local grant', async () => {
  const { open, store } = journalFixture();
  await open().save(backup, true);
  await open().consume(backup, 0, 0);
  const journalBytes = await store.read();
  assert.ok(!journalBytes.includes(backup));
  const reopened = privateFrameSlots(store);
  assert.equal(await reopened.next(backup, 0), 1);
  await reopened.save(backup, false);
  assert.equal(await open().isEnrolled(backup), false);
  assert.equal(await open().next(backup, 1), null);
  await open().save(backup, true);
  assert.equal(await open().next(backup, 1), null);
});
