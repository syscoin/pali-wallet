import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { NEVM_HISTORY_PREFIX } from '../../../source/shared/nevmHistoryKey.ts';

test('native Frame cleanup drains a first late write, checks deletion and preserves unrelated stores', async () => {
  const fake = 'data:text/javascript,' + encodeURIComponent(`
    export const data = new Map();
    export default {
      getItem: async key => data.get(key) ?? null,
      setItem: async (key, value) => { data.set(key, value); },
      getAllKeys: async () => [...data.keys()],
      multiRemove: async keys => { if (!data.has('hold')) for (const key of keys) data.delete(key); }
    };
  `);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '@react-native-async-storage/async-storage') return { shortCircuit: true, url: fake };
      return next(specifier, context);
    },
  });
  const { nativeNevmHistoryStore: store, clearNativeNevmHistory: clear } =
    await import('../src/custody/nevmHistoryStore.ts').finally(() => hook.deregister());
  const { data }: { data: Map<string, string> } = await import(fake);
  const slot = NEVM_HISTORY_PREFIX + '0x' + '1'.repeat(64);
  const other = NEVM_HISTORY_PREFIX + '0x' + '2'.repeat(64);
  data.set('watch', 'retained');
  data.set('pali.nevm.v10.other', 'retained');
  const gate = Promise.withResolvers<void>();
  const write = store.lock(slot, async () => {
    await gate.promise;
    await store.write(slot, 'ciphertext');
  });
  const cleanup = clear();
  await new Promise<void>(resolve => setImmediate(resolve));
  gate.resolve();
  await Promise.all([write, cleanup]);
  assert.equal(await store.read(slot), null);
  data.set(slot, 'ciphertext');
  data.set(other, 'more');
  data.set('hold', 'ignore deletion');
  await assert.rejects(clear());
  data.delete('hold');
  await clear();
  assert.deepEqual([...data.keys()], ['watch', 'pali.nevm.v10.other']);
});
