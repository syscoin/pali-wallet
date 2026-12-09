import { sha256 as hash } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

// A frame seed derives a key by rotation, not by RPC endpoint. Share the
// counter across all views of that seed. This local journal is never part of
// a wallet backup. It assumes the local journal itself is not rolled back.
type RecordV1 = {
  v: 1;
  wallet: string;
  cursor: { rotation: number; next: number } | null;
};
type Storage = {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  lock<T>(task: () => Promise<T>): Promise<T>;
};
const backupFormat = /^[0-9a-f]{216}$/;
const walletId = (backup: string) =>
  backupFormat.test(backup) ? bytesToHex(hash(hexToBytes(backup))) : null;
const validRotation = (value: number) =>
  Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;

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

  return {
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
