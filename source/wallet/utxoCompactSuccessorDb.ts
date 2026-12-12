import type { UtxoCompactStore } from './utxoCompactSuccessor.ts';

const dbName = 'pali-utxo-compact-successors-v1';
const storeName = 'single-use';

/** Extension-local only. One strict read/write transaction does the CAS. */
export function extensionUtxoCompactSuccessorStore(
  factory: IDBFactory
): UtxoCompactStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(dbName, 1);
      let blocked = false;
      request.onupgradeneeded = () =>
        request.result.createObjectStore(storeName);
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Compact SYS storage is blocked'));
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () =>
        blocked ? request.result.close() : resolve(request.result);
    });

  return {
    async update(key, decide) {
      const db = await open();
      try {
        return await new Promise<boolean>((resolve, reject) => {
          const tx = db.transaction(storeName, 'readwrite', {
            durability: 'strict',
          });
          if (tx.durability !== 'strict') {
            tx.abort();
            reject(new Error('Durable compact SYS storage is unavailable'));
            return;
          }
          let updated = false;
          let cause: unknown;
          tx.oncomplete = () => resolve(updated);
          tx.onabort = () =>
            reject(cause ?? tx.error ?? new Error('Compact SYS update failed'));
          const rows = tx.objectStore(storeName);
          const read = rows.get(key);
          read.onsuccess = () => {
            try {
              const next = decide(read.result);
              if (next === undefined) return;
              rows.put(next, key);
              updated = true;
            } catch (error) {
              cause = error;
              tx.abort();
            }
          };
        });
      } finally {
        db.close();
      }
    },
  };
}
