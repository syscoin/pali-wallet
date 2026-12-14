import { webcrypto } from 'node:crypto';

import type { RunSentryCrypto } from './sentryCryptoJobs';
import {
  generateSentryShrincsOwnerMaster,
  sentryOwnerSlots,
} from './sentryOwnerSlots';
import type { UtxoCompactStore } from './utxoCompactSuccessor';

const initial = '11'.repeat(48),
  next = '22'.repeat(48),
  last = '33'.repeat(48);
const ok = () => undefined;
function durableStore(): UtxoCompactStore {
  const rows = new Map<string, string>();
  return {
    async update(key, decide) {
      const result = decide(rows.get(key));
      if (result === undefined) return false;
      rows.set(key, result);
      return true;
    },
  };
}

it('reopens a generated master, signs once per actual owner, and never re-enrolls spent keys', async () => {
  const disk = durableStore();
  let slots = sentryOwnerSlots(disk);
  await slots.enroll(initial, ok);
  slots = sentryOwnerSlots(disk);
  const reserve = () => slots.reserve(initial, initial, ok);
  expect(await Promise.all([reserve(), reserve()])).toEqual([true, false]);
  expect(await slots.enroll(initial, ok)).toBe(false);
  expect(await slots.reserve(initial, next, ok)).toBe(false);
  await slots.recordSuccessor(initial, next, ok);
  slots = sentryOwnerSlots(disk);
  expect(await slots.reserve(last, next, ok)).toBe(false);
  expect(await slots.reserve(initial, next, ok)).toBe(true);
  expect(await slots.recordSuccessor(initial, next, ok)).toBe(false);
  expect(await slots.reserve(initial, next, ok)).toBe(false);
  await slots.recordSuccessor(initial, last, ok);
  expect(await slots.reserve(initial, last, ok)).toBe(true);
});

it('keeps unknown, imported, exported, and retired child slots stateless', async () => {
  const slots = sentryOwnerSlots(durableStore());
  expect(await slots.recordSuccessor(initial, next, ok)).toBe(false);
  await slots.enroll(initial, ok);
  await slots.retireSigner(next, ok);
  expect(await slots.recordSuccessor(initial, next, ok)).toBe(false);
  expect(await slots.enroll(next, ok)).toBe(false);
  await slots.recordSuccessor(initial, last, ok);
  await slots.retireSigner(initial, ok);
  expect(await slots.reserve(initial, initial, ok)).toBe(false);
  expect(await slots.reserve(initial, last, ok)).toBe(false);
  expect(await slots.enroll(initial, ok)).toBe(false);
  expect(await slots.recordSuccessor(initial, next, ok)).toBe(false);
});

it.each(['master', 'leaf'])(
  'requires durable retirement of the %s row',
  async (row) => {
    const disk = durableStore();
    const slots = sentryOwnerSlots({
      update: (key, decide) =>
        key.includes('.' + row + '.')
          ? Promise.resolve(false)
          : disk.update(key, decide),
    });
    await expect(slots.retireSigner(initial, ok)).rejects.toThrow(
      'Could not retire compact Sentry owner slots'
    );
  }
);

it('only the wallet that chose the rotation nonce can use the fresh slot', async () => {
  const a = durableStore(),
    b = durableStore();
  const creator = sentryOwnerSlots(a),
    copy = sentryOwnerSlots(b);
  await creator.retireSigner(initial, ok);
  await copy.retireSigner(initial, ok);
  expect(await creator.reserve(initial, initial, ok)).toBe(false);
  expect(await creator.recordSuccessor(initial, next, ok)).toBe(true);
  expect(await copy.reserve(initial, next, ok)).toBe(false);
  expect(await sentryOwnerSlots(a).reserve(initial, next, ok)).toBe(true);
  expect(await creator.reserve(initial, next, ok)).toBe(false);
  await creator.recordSuccessor(initial, last, ok);
  await creator.retireSigner(initial, ok);
  const after = '44'.repeat(48);
  expect(await creator.recordSuccessor(initial, after, ok)).toBe(true);
  expect(await creator.reserve(initial, last, ok)).toBe(false);
  expect(await creator.reserve(initial, after, ok)).toBe(true);
});

it('burns a committed reservation even if the session locks before delivery', async () => {
  const disk = durableStore();
  let locked = false;
  const slots = sentryOwnerSlots({
    async update(key, decide) {
      const result = await disk.update(key, decide);
      if (result) locked = true;
      return result;
    },
  });
  await slots.enroll(initial, ok);
  locked = false;
  await expect(
    slots.reserve(initial, initial, () => {
      if (locked) throw Error('locked');
    })
  ).rejects.toThrow('locked');
  expect(await sentryOwnerSlots(disk).reserve(initial, initial, ok)).toBe(
    false
  );
});

it('generates independent masters and binds the SDK derivation to the genesis bytes', async () => {
  if (!globalThis.crypto)
    Object.defineProperty(globalThis, 'crypto', {
      value: webcrypto,
      configurable: true,
    });
  const genesis = '12'.repeat(31) + '34';
  const run = jest.fn(async () => ({
    scheme: 'shrincs-sha256',
    role: 'owner',
    publicKey: initial,
    secretKey: 'child',
  }));
  const make = () =>
    generateSentryShrincsOwnerMaster(
      genesis,
      run as unknown as RunSentryCrypto,
      ok
    );
  const [a, b] = await Promise.all([make(), make()]);
  expect(a.secretKey).not.toBe(b.secretKey);
  expect(a.secretKey.slice(64)).toBe('34' + '12'.repeat(31));
  expect(a.initialOwnerOpened).toBeUndefined();
  expect(run).toHaveBeenCalledWith(
    { type: 'deriveOwner', scheme: 'shrincs-sha256', secretKey: a.secretKey },
    ok
  );
  expect(a.ownerMaster).toBe(true);
});
