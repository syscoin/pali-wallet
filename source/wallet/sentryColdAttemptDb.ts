import { assertSynchronousEvmFeeGuard } from '../shared/evmFeeGuard.ts';
import {
  SENTRY_COLD_ATTEMPT_RECORD_LIMIT,
  type SentryColdAttemptStore,
} from './sentryColdAttemptJournal.ts';

const dbName = 'pali-private-sentry-cold-attempts-v1';
const records = 'attempts';
const point = /^[0-9a-f]{64}:[0-9a-f]{64}:(?:0|[1-9][0-9]{0,9})$/;
const maxRows = 1000;
function validateKey(key: string) {
  if (!point.test(key) || Number(key.slice(130)) > 0xffffffff)
    throw new Error('Invalid Sentry cold withdrawal storage key');
}
function validateBytes(value: string) {
  if (
    typeof value !== 'string' ||
    value.length > SENTRY_COLD_ATTEMPT_RECORD_LIMIT
  )
    throw new Error('Invalid Sentry cold withdrawal journal byte length');
}

/** Extension-background-owned; not Chrome sync storage or a wallet export.
 * Atomic across extensions contexts without relying on JS mutex or a best-effort durability hint. */
export function extensionSentryColdAttemptStore(
  factory: IDBFactory = globalThis.indexedDB
): SentryColdAttemptStore {
  if (!factory)
    throw new Error('Durable cold withdrawal storage is unavailable');
  function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = factory.open(dbName, 1);
      let blocked = false;
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Cold withdrawal storage is blocked'));
      };
      request.onupgradeneeded = () => request.result.createObjectStore(records);
      request.onerror = () =>
        reject(
          request.error ?? new Error('Cold withdrawal storage open failed')
        );
      request.onsuccess = () => {
        if (blocked) return request.result.close();
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
  }

  return {
    async read(key) {
      validateKey(key);
      const db = await open();
      try {
        return await new Promise<unknown>((resolve, reject) => {
          const tx = db.transaction(records);
          const result = tx.objectStore(records).get(key);
          tx.oncomplete = () => resolve(result.result);
          tx.onabort = () =>
            reject(tx.error ?? new Error('Cold withdrawal read aborted'));
        });
      } finally {
        db.close();
      }
    },
    async compareAndSet(key, before, next, assertCurrent) {
      validateKey(key);
      if (before !== undefined) validateBytes(before);
      validateBytes(next);
      assertSynchronousEvmFeeGuard(assertCurrent);
      const db = await open();
      try {
        return await new Promise<boolean>((resolve, reject) => {
          const tx = db.transaction(records, 'readwrite', {
            durability: 'strict',
          });
          let changed = false;
          let failure: unknown;
          tx.oncomplete = () => resolve(changed);
          tx.onabort = () =>
            reject(
              failure ?? tx.error ?? new Error('Cold withdrawal write aborted')
            );
          const checked = (callback: () => void) => {
            try {
              assertSynchronousEvmFeeGuard(assertCurrent);
              callback();
            } catch (error) {
              failure = error;
              tx.abort();
            }
          };
          checked(() => {
            if (tx.durability !== 'strict')
              throw new Error(
                'Strict cold withdrawal durability is unavailable'
              );
            const table = tx.objectStore(records);
            const request = table.get(key);
            request.onsuccess = () =>
              checked(() => {
                if (request.result !== before) return;
                const write = () => {
                  const result = table.put(next, key);
                  result.onsuccess = () =>
                    checked(() => {
                      changed = true;
                    });
                };
                if (before !== undefined) return write();
                const count = table.count();
                count.onsuccess = () =>
                  checked(() => {
                    // Never evict pending or confirmed authorizations to make room.
                    if (count.result >= maxRows)
                      throw new Error('Cold withdrawal journal is full');
                    write();
                  });
              });
          });
        });
      } finally {
        db.close();
      }
    },
  };
}
