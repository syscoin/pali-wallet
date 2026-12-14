import { sha256 as hash } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

// A frame seed derives a key by rotation, not by RPC endpoint. Share the
// counter across all views of that seed. This local journal is never part of
// a wallet backup. It assumes the local journal itself is not rolled back.
export type GuardianKey = {
  generation: bigint;
  role: 'owner' | 'approver';
  rotation: bigint;
};
type GuardianCursor = { next: number; position: string };
type RecordV1 = {
  cursor: { next: number; rotation: number } | null;
  guardian?: Record<GuardianKey['role'], GuardianCursor>;
  v: 1;
  wallet: string;
};
type Storage = {
  lock<T>(task: () => Promise<T>): Promise<T>;
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
};
const backupFormat = /^[0-9a-f]{216}$/;
const walletId = (backup: string) =>
  backupFormat.test(backup) ? bytesToHex(hash(hexToBytes(backup))) : null;
const validRotation = (value: number) =>
  Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;

// One increasing 128-bit position per derivation role. Neither an RPC
// endpoint, an account alias nor a QR request can start another counter.
export function guardianPosition({ role, generation, rotation }: GuardianKey) {
  if (
    (role !== 'owner' && role !== 'approver') ||
    ![generation, rotation].every(
      (n) =>
        typeof n === 'bigint' && n >= BigInt(0) && n < BigInt(1) << BigInt(64)
    )
  )
    throw Error('Invalid Guardian position.');
  return ((generation << BigInt(64)) | rotation).toString(16).padStart(32, '0');
}

export function frameSlotSize(index: number | null) {
  if (index === null) return 5777;
  if (index !== 0 && index !== 1 && index !== 2)
    throw Error('Invalid compact frame index.');
  return 548 + 16 * index;
}

export function privateFrameSlots(storage: Storage) {
  async function read(): Promise<RecordV1 | null> {
    const raw = await storage.read();
    if (raw === null) return null;
    const r = JSON.parse(raw);
    const c = r?.cursor;
    if (
      r?.v !== 1 ||
      typeof r.wallet !== 'string' ||
      !/^[a-f0-9]{64}$/.test(r.wallet) ||
      (c !== null &&
        (!c ||
          !validRotation(c.rotation) ||
          !Number.isInteger(c.next) ||
          c.next < 0 ||
          c.next > 3))
    )
      throw Error('Local compact signing state is invalid.');
    return r;
  }

  function next(r: RecordV1 | null, backup: string, rotation: number) {
    if (!validRotation(rotation)) throw Error('Invalid frame rotation.');
    const c = r && r.wallet === walletId(backup) ? r.cursor : null;
    if (!c || rotation < c.rotation) return null;
    if (rotation > c.rotation) return 0;
    return c.next === 3 ? null : c.next;
  }

  function guardianNext(r: RecordV1 | null, backup: string, key: GuardianKey) {
    const position = guardianPosition(key);
    if (!r?.cursor || !r.guardian || r.wallet !== walletId(backup)) return null;
    const cursor = r.guardian[key.role];
    if (
      !cursor ||
      typeof cursor.position !== 'string' ||
      !/^[0-9a-f]{32}$/.test(cursor.position) ||
      !Number.isInteger(cursor.next) ||
      cursor.next < 0 ||
      cursor.next > 3
    )
      throw Error('Invalid local Guardian state.');
    if (position < cursor.position) return null;
    if (position > cursor.position) return 0;
    return cursor.next === 3 ? null : cursor.next;
  }

  async function updateGuardian(
    backup: string,
    key: GuardianKey,
    index?: number
  ) {
    const selected = { ...key };
    const position = guardianPosition(selected);
    await storage.lock(async () => {
      const r = await read();
      const expected = guardianNext(r, backup, selected);
      if (index === undefined) {
        // Only an installed commitment checked on the paired client can
        // retire earlier keys. Quoting a future opening does not advance it.
        if (
          expected !== 0 ||
          !r?.guardian ||
          position <= r.guardian[selected.role].position
        )
          return;
      } else if (!r?.guardian || index === null || expected !== index) {
        throw Error('Guardian slot changed. Review the payment again.');
      }
      r.guardian[selected.role] = {
        position,
        next: index === undefined ? 0 : index + 1,
      };
      await storage.write(JSON.stringify(r));
    });
  }

  return {
    async guardianNext(backup: string, key: GuardianKey) {
      return guardianNext(await read(), backup, key);
    },
    observeGuardian(backup: string, key: GuardianKey) {
      return updateGuardian(backup, key);
    },
    consumeGuardian(backup: string, key: GuardianKey, index: number) {
      if (index === undefined) throw Error('Missing Guardian slot.');
      return updateGuardian(backup, key, index);
    },
    async isEnrolled(backup: string) {
      const r = await read();
      return r !== null && r.wallet === walletId(backup) && r.cursor !== null;
    },
    async save(backup: string, locallyGenerated: boolean) {
      const wallet = walletId(backup);
      if (!wallet) throw Error('Invalid encrypted wallet.');
      await storage.lock(async () => {
        const prior = await read();
        if (prior?.wallet === wallet) {
          if (!locallyGenerated && prior.cursor !== null) {
            prior.cursor = null;
            delete prior.guardian;
            await storage.write(JSON.stringify(prior));
          }
          return;
        }
        // A different imported wallet cannot match the existing grant.
        if (prior && !locallyGenerated) return;
        const r: RecordV1 = {
          v: 1,
          wallet,
          cursor: locallyGenerated ? { rotation: 0, next: 0 } : null,
        };
        if (locallyGenerated) {
          const initial = { position: '0'.repeat(32), next: 0 };
          r.guardian = { owner: initial, approver: initial };
        }
        await storage.write(JSON.stringify(r));
      });
    },
    async next(backup: string, rotation: number) {
      return next(await read(), backup, rotation);
    },
    async observe(backup: string, rotation: number) {
      if (!validRotation(rotation)) throw Error('Invalid frame rotation.');
      await storage.lock(async () => {
        const r = await read();
        if (
          r?.wallet !== walletId(backup) ||
          !r.cursor ||
          rotation <= r.cursor.rotation
        )
          return;
        // Caller checked the actual installed owner, not a predicted successor.
        // A reorg after this point never revives the previous owner's slots.
        r.cursor = { rotation, next: 0 };
        await storage.write(JSON.stringify(r));
      });
    },
    async consume(backup: string, rotation: number, index: number) {
      frameSlotSize(index);
      await storage.lock(async () => {
        const r = await read();
        if (
          !r ||
          (index !== 0 && index !== 1 && index !== 2) ||
          next(r, backup, rotation) !== index
        )
          throw Error('Compact frame index changed. Review the payment again.');
        // Commit before returning a signing capability. No rollback for a
        // rejected, abandoned, replaced, or orphaned transaction.
        r.cursor = { rotation, next: index + 1 };
        await storage.write(JSON.stringify(r));
      });
    },
  };
}
export type PrivateFrameSlots = ReturnType<typeof privateFrameSlots>;
