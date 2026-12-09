import { privateFrameSlots } from './privateFrameSlots.ts';

const dbName = 'pali-private-frame-slots-v1';
const store = 'local-slots';
const key = 'private-frame-profile';

// Not Chrome sync storage and not included in the wallet backup export.
export function extensionPrivateFrameSlots() {
  function database(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return privateFrameSlots({
    async read() {
      const db = await database();
      try {
        return await new Promise<string | null>((resolve, reject) => {
          const request = db.transaction(store).objectStore(store).get(key);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => resolve(request.result ?? null);
        });
      } finally {
        db.close();
      }
    },
    async write(value) {
      const db = await database();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(store, 'readwrite', {
            durability: 'strict',
          });
          if (tx.durability !== 'strict') {
            tx.abort();
            reject(Error('Durable compact signing storage is unavailable.'));
            return;
          }
          tx.oncomplete = () => resolve();
          tx.onabort = () =>
            reject(tx.error ?? Error('Compact state write failed.'));
          tx.objectStore(store).put(value, key);
        });
      } finally {
        db.close();
      }
    },
    lock: async (task) => await navigator.locks.request(dbName, task),
  });
}
