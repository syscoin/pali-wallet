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
  (body.includes(':') ? 'g2' : 'g1') + digest(id + '/' + body) + body;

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

type Marks = Map<string, string>;
type Ledger = { guardian: Marks; successors: Marks };

function parseMarks(body: string, width: number, label: number) {
  const marks: Marks = new Map();
  for (let i = 0; i < body.length; i += width) {
    const key = body.slice(i, i + label);
    if (marks.has(key)) return;
    marks.set(key, body.slice(i + label, i + width));
  }
  return marks;
}

function decode(id: string, value: unknown): Ledger | undefined {
  if (typeof value !== 'string') return;
  const body = value.slice(66);
  if (encode(id, body) !== value) return;
  const [legacy = '', owners, ...extra] = body.split(':');
  if (
    extra.length ||
    !/^(?:[0-7][0-9a-f]{7}[01][0-9a-f]{32})*$/.test(legacy) ||
    (owners !== undefined && !/^(?:[0-9a-f]{144}[01])+$/.test(owners))
  )
    return;
  // Hex widths mirror the native storage format. Guardian records contain
  // account + role (8 + 1) and a position (32). A single-owner record is
  // initial key (64), rotation (16), successor key (64) and spent flag (1).
  const guardian = parseMarks(legacy, 41, 9);
  const successors = parseMarks(owners ?? '', 145, 64);
  if (guardian && successors) return { guardian, successors };
}

const flatten = (marks: Marks) =>
  Array.from(marks, ([label, value]) => label + value).join('');

// The same strict transaction protects the creation marker, Guardian positions
// and single-owner successors. A missing row must never initialize a wallet.
function frameOrigin(
  store: Store,
  vault: Vault,
  phrase: string,
  current: Current
) {
  const id = row(vault, digest(phrase));
  return async (write: boolean, change: (ledger: Ledger) => boolean) => {
    current();
    if (!store || !id) return false;
    let eligible = false;
    try {
      const committed = await store.update(id, (old) => {
        current();
        const ledger = decode(id, old);
        eligible = !!ledger && change(ledger);
        if (!write || !eligible || !ledger) return;
        const { guardian, successors } = ledger;
        return encode(
          id,
          flatten(guardian) + (successors.size ? ':' + flatten(successors) : '')
        );
      });
      current();
      return write ? committed === true && eligible : eligible;
    } catch {
      current();
      return false;
    }
  };
}

export function guardianHdSlots(
  store: Store,
  vault: Vault,
  phrase: string,
  current: Current
) {
  const access = frameOrigin(store, vault, phrase, current);
  return (account: number) => {
    if (!Number.isInteger(account) || account < 0 || account > 0x7fffffff)
      throw Error('Invalid Guardian account.');
    // This namespace mirrors HD derivation. Proxy, QR, network endpoint and
    // the selected UI alias must never fork the counter for one derived key.
    const hd = account.toString(16).padStart(8, '0');
    async function advance(key: GuardianKey, reserve: boolean) {
      const position = guardianPosition(key);
      const label = hd + (key.role === 'owner' ? '0' : '1');
      return access(reserve, ({ guardian }) => {
        if ((guardian.get(label) ?? '') >= position) return false;
        if (reserve) guardian.set(label, position);
        return true;
      });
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

function keyId(publicKey: string) {
  if (!/^0x[0-9a-f]{96}$/i.test(publicKey)) throw Error('Invalid Frame key.');
  return digest(publicKey.toLowerCase());
}

// Only a locally signed rotation can nominate a successor. Keep one entry per
// initial key. The position comes from the signed action, never from a new
// counter. A late reply cannot reissue a used slot or replace a newer key.
export function frameOwnerSlots(
  store: Store,
  vault: Vault,
  phrase: string,
  current: Current
) {
  const access = frameOrigin(store, vault, phrase, current);
  return (initialPublicKey: string, rotation: bigint, publicKey: string) => {
    const stream = keyId(initialPublicKey);
    const position = (n: bigint) =>
      guardianPosition({
        role: 'owner',
        generation: BigInt(0),
        rotation: n,
      }).slice(16);
    const expected = position(rotation) + keyId(publicKey);
    const match = (write: boolean) =>
      access(write, ({ successors }) => {
        if (successors.get(stream) !== expected + '0') return false;
        if (write) successors.set(stream, expected + '1');
        return true;
      });
    return {
      async next() {
        return (await match(false)) ? (0 as const) : null;
      },
      async reserve() {
        if (!(await match(true)))
          throw Error('Frame slot changed. Review again.');
      },
      async recordSuccessor(nextPublicKey: string) {
        const next = position(rotation + BigInt(1));
        const key = keyId(nextPublicKey);
        return access(true, ({ successors }) => {
          if ((successors.get(stream)?.slice(0, 16) ?? '') >= next)
            return false;
          for (const mark of successors.values())
            if (mark.slice(16, 80) === key) return false;
          successors.set(stream, next + key + '0');
          return true;
        });
      },
    };
  };
}
