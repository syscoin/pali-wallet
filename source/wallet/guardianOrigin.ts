import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import { guardianPosition, type GuardianKey } from './privateFrameSlots.ts';
import type { UtxoCompactStore } from './utxoCompactSuccessor.ts';

type Store = UtxoCompactStore | undefined;
type Current = () => void;
type Vault = string | undefined;
const digest = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));
const pending = new WeakMap<object, string>();

// Only the local generator records a candidate. Losing the background worker
// between generation and confirmation forfeits compact signing.
export function rememberGuardianCreation(host: object, phrase: string) {
  pending.set(host, digest(phrase));
}

function row(vault: Vault, fingerprint: string) {
  if (!vault || !/^(?:[0-9a-f]{32}){1,2}$/.test(vault)) return;
  return 'pali-frame-v1.' + digest(vault + '/' + fingerprint);
}

// The marker and every consumed position live in one CAS row. Dropping the
// row disables the whole grant. A checksum also catches truncated records.
const encode = (id: string, body: string) =>
  'g1' + digest(id + '/' + body) + body;

export function takeGuardianCreation(
  host: object,
  phrase: string,
  fresh: boolean
) {
  const fingerprint = pending.get(host);
  pending.delete(host);
  if (fresh !== true || !fingerprint || digest(phrase) !== fingerprint) return;
  let spent = false;
  return async (store: Store, vault: Vault, current: Current) => {
    if (spent) return;
    spent = true;
    const id = row(vault, fingerprint);
    if (!store || !id) return;
    current();
    await store
      .update(id, (old) => {
        current();
        return old === undefined ? encode(id, '') : undefined;
      })
      .catch(() => false);
    current();
  };
}
export type GuardianOrigin = ReturnType<typeof takeGuardianCreation>;

export function guardianHdSlots(
  store: Store,
  vault: Vault,
  phrase: string,
  current: Current
) {
  const id = row(vault, digest(phrase));
  return (account: number) => {
    if (!Number.isInteger(account) || account < 0 || account > 0x7fffffff)
      throw Error('Invalid Guardian account.');
    // This namespace mirrors HD derivation. Proxy, QR, network endpoint and
    // the selected UI alias must never fork the counter for one derived key.
    const hd = account.toString(16).padStart(8, '0');
    async function advance(key: GuardianKey, reserve: boolean) {
      const position = guardianPosition(key);
      const label = hd + (key.role === 'owner' ? '0' : '1');
      current();
      if (!store || !id) return false;
      let eligible = false;
      try {
        const committed = await store.update(id, (old) => {
          current();
          if (
            typeof old !== 'string' ||
            !/^g1[0-9a-f]{64}(?:[0-7][0-9a-f]{7}[01][0-9a-f]{32})*$/.test(old)
          )
            return;
          const body = old.slice(66);
          if (encode(id, body) !== old) return;
          const marks = new Map<string, string>();
          for (let i = 0; i < body.length; i += 41) {
            const prefix = body.slice(i, i + 9);
            if (marks.has(prefix)) return;
            marks.set(prefix, body.slice(i + 9, i + 41));
          }
          if ((marks.get(label) ?? '') >= position) return;
          eligible = true;
          if (!reserve) return;
          marks.set(label, position);
          return encode(
            id,
            Array.from(marks, ([prefix, mark]) => prefix + mark).join('')
          );
        });
        current();
        return reserve ? committed : eligible;
      } catch {
        current();
        return false;
      }
    }
    return {
      async guardianNext(_backup: unknown, key: GuardianKey) {
        return (await advance(key, false)) ? 0 : null;
      },
      async consumeGuardian(_backup: unknown, key: GuardianKey, index: number) {
        if (index !== 0 || !(await advance(key, true)))
          throw Error('Guardian slot changed. Review again.');
      },
      async observeGuardian(_backup: unknown, key: GuardianKey) {
        await advance(key, true);
      },
    };
  };
}
