import { SqliteWalletStorage } from './sqlite.ts';
import { WalletStorageError } from './types.ts';
import { observeStorageOpen } from './openStages.ts';
import type { StorageOpenObserver } from './openStages.ts';
import type {
  OpenWalletStorage,
  SqlConnection,
  StorageDigest,
} from './types.ts';

export const WALLET_DATABASE_NAME = 'wallet.sqlite';
export const WALLET_KEY_NAME = 'database-key-v1';
export const WALLET_KEY_SERVICE = 'org.syscoin.pali.native-wallet.v1';

export type StorageLease = Readonly<{
  token: string;
  directory: string;
  databaseExists: boolean;
}>;
export interface StoragePolicy {
  acquire(): Promise<StorageLease>;
  inspect(token: string): Promise<{ databaseExists: boolean }>;
  createDatabase(token: string): Promise<void>;
  protect(token: string): Promise<void>;
  release(token: string): Promise<void>;
}
export interface NativeStoragePorts {
  policy: StoragePolicy;
  clearRemovedWalletHistory?(): Promise<void>;
  keyStore: {
    get(): Promise<string | null>;
    set(value: string): Promise<void>;
  };
  /** Must qualify SQLCipher and file policy before returning; no plain fallback. */
  openDatabase(
    directory: string,
    keyHex: string,
    token: string
  ): Promise<SqlConnection>;
  randomBytes(length: number): Uint8Array;
  digest: StorageDigest;
  /** Wall time is retained only in the existing metadata format. */
  now?: () => number;
  /** Trusted elapsed clock, independent of user-adjustable wall time. */
  monotonicMilliseconds?: () => number;
  /** Optional value-free qualification checkpoints; never a storage policy. */
  observeOpen?: StorageOpenObserver;
}
type KeyRecord = {
  version: 1;
  status: 'provisioning' | 'ready';
  installationId: string;
  key: string;
};
const corrupt = () => new WalletStorageError('STORAGE_CORRUPT');
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

function decodeKey(raw: string): KeyRecord {
  if (raw.length > 256) throw corrupt();
  let value: KeyRecord;
  try {
    value = JSON.parse(raw) as KeyRecord;
  } catch {
    throw corrupt();
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !==
      'installationId,key,status,version' ||
    value.version !== 1 ||
    !['provisioning', 'ready'].includes(value.status) ||
    typeof value.installationId !== 'string' ||
    !/^[0-9a-f]{32}$/.test(value.installationId) ||
    typeof value.key !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.key)
  )
    throw corrupt();
  return value;
}

/** Crash-resumable provisioning. No failure path deletes a key or database. */
export async function openWalletStorage(
  ports: NativeStoragePorts,
  expectedInstallationId?: string
): Promise<OpenWalletStorage> {
  let lease: StorageLease;
  try {
    observeStorageOpen(ports.observeOpen, 'policy-acquire');
    lease = await ports.policy.acquire();
  } catch {
    throw new WalletStorageError('STORAGE_UNAVAILABLE');
  }
  let connection: SqlConnection | undefined;
  let storage: SqliteWalletStorage | undefined;
  try {
    observeStorageOpen(ports.observeOpen, 'key-read');
    let raw = await ports.keyStore.get();
    let record: KeyRecord;
    if (expectedInstallationId !== undefined) {
      if (raw === null || !lease.databaseExists) throw new WalletStorageError('STORAGE_CHANGED');
      record = decodeKey(raw);
      if (record.status !== 'ready' || record.installationId !== expectedInstallationId)
        throw new WalletStorageError('STORAGE_CHANGED');
    } else if (raw === null) {
      if (lease.databaseExists)
        throw new WalletStorageError('STORAGE_KEY_MISSING');
      observeStorageOpen(ports.observeOpen, 'key-generate');
      const key = ports.randomBytes(32);
      let installation: Uint8Array | undefined;
      try {
        installation = ports.randomBytes(16);
        if (
          !(key instanceof Uint8Array) ||
          key.length !== 32 ||
          !(installation instanceof Uint8Array) ||
          installation.length !== 16
        )
          throw corrupt();
        record = {
          version: 1,
          status: 'provisioning',
          installationId: hex(installation),
          key: hex(key),
        };
      } finally {
        if (key instanceof Uint8Array) key.fill(0);
        if (installation instanceof Uint8Array) installation.fill(0);
      }
      raw = JSON.stringify(record);
      observeStorageOpen(ports.observeOpen, 'key-write-provisioning');
      await ports.keyStore.set(raw);
      observeStorageOpen(ports.observeOpen, 'key-readback-provisioning');
      if ((await ports.keyStore.get()) !== raw) throw corrupt();
    } else record = decodeKey(raw);
    observeStorageOpen(ports.observeOpen, 'policy-inspect');
    const current = await ports.policy.inspect(lease.token);
    if (record.status === 'ready' && !current.databaseExists)
      throw new WalletStorageError('STORAGE_ORPHAN_KEY');
    if (!current.databaseExists) {
      observeStorageOpen(ports.observeOpen, 'policy-create-database');
      await ports.policy.createDatabase(lease.token);
    }
    observeStorageOpen(ports.observeOpen, 'database-open');
    connection = await ports.openDatabase(
      lease.directory,
      record.key,
      lease.token
    );
    observeStorageOpen(ports.observeOpen, 'schema-open');
    storage = await SqliteWalletStorage.open(
      connection,
      ports.digest,
      record.installationId,
      record.status === 'provisioning',
      ports.now,
      ports.monotonicMilliseconds,
      ports.clearRemovedWalletHistory
    );
    if (record.status === 'provisioning') {
      // An uncommitted bootstrap has never been exposed to an SDK authority.
      // Finding wallet records here is ambiguous and must not be auto-repaired.
      observeStorageOpen(ports.observeOpen, 'provisioning-state');
      if ((await storage.readState()).presence !== 'empty') throw corrupt();
      const ready = JSON.stringify({ ...record, status: 'ready' });
      observeStorageOpen(ports.observeOpen, 'key-write-ready');
      await ports.keyStore.set(ready);
      observeStorageOpen(ports.observeOpen, 'key-readback-ready');
      if ((await ports.keyStore.get()) !== ready) throw corrupt();
    }
    observeStorageOpen(ports.observeOpen, 'policy-protect-final');
    await ports.policy.protect(lease.token);
    observeStorageOpen(ports.observeOpen, 'ready');
    const owned = storage;
    let closing: Promise<void> | null = null;
    return Object.freeze({
      credential: owned.credential,
      keyringStorage: owned.keyringStorage,
      signedRecords: owned.signedRecords,
      utxoSignedRecords: owned.utxoSignedRecords,
      paymentHistoryCheckpoint: (wallet: string) => owned.paymentHistoryCheckpoint(wallet),
      sentryNodes: owned.sentryNodes,
      sentryKeys: owned.sentryKeys,
      authGuard: owned.authGuard,
      recovery: owned.recovery,
      removal: owned.removal,
      readState: () => owned.readState(),
      getWalletFingerprint: () => owned.getWalletFingerprint(),
      confirmBackup: (fingerprint: string) => owned.confirmBackup(fingerprint),
      close: () => {
        if (!closing)
          closing = (async () => {
            await owned.close();
            await ports.policy.protect(lease.token);
            await ports.policy.release(lease.token);
          })();
        return closing;
      },
    });
  } catch (error) {
    // A failed close keeps the process lease quarantined until process restart.
    let closed =
      !connection &&
      !(
        error instanceof WalletStorageError &&
        error.code === 'STORAGE_REOPEN_REQUIRED'
      );
    try {
      if (storage) {
        await storage.close();
        closed = true;
      } else if (connection) {
        await connection.closeAsync();
        closed = true;
      }
    } catch {
      closed = false;
    }
    if (closed) await ports.policy.release(lease.token).catch(() => undefined);
    throw error instanceof WalletStorageError
      ? error
      : new WalletStorageError('STORAGE_UNAVAILABLE');
  }
}

type OrphanStoragePorts = Readonly<{
  policy: Pick<StoragePolicy, 'acquire' | 'inspect' | 'release'>;
  keyStore: Pick<NativeStoragePorts['keyStore'], 'get'>;
  clearRemovedWalletHistory?(): Promise<void>;
}>;

/** Only a validated ready key without any database is eligible for explicit reset. */
export async function canResetOrphanedWalletStorage(ports: OrphanStoragePorts): Promise<boolean> {
  let lease: StorageLease | undefined;
  let eligible = false;
  try {
    lease = await ports.policy.acquire();
    const raw = await ports.keyStore.get();
    if (raw !== null && decodeKey(raw).status === 'ready' && lease.databaseExists === false)
      eligible = (await ports.policy.inspect(lease.token)).databaseExists === false;
  } catch {
    eligible = false;
  } finally {
    if (lease) {
      try { await ports.policy.release(lease.token); }
      catch { eligible = false; }
    }
  }
  return eligible;
}

/** Explicit device-local recovery only; ordinary opening never deletes or replaces an orphan key. */
export async function resetOrphanedWalletStorage(
  ports: OrphanStoragePorts & Readonly<{ keyStore: OrphanStoragePorts['keyStore'] & { remove(): Promise<void> } }>,
  options: Readonly<{
    signal: AbortSignal;
    assertCurrent(): void;
    authorize(signal: AbortSignal, assertCurrent: () => void): Promise<void>;
  }>
): Promise<void> {
  const changed = () => new WalletStorageError('STORAGE_CHANGED');
  const signal = options?.signal, assertCurrent = options?.assertCurrent, authorize = options?.authorize;
  if (!signal || typeof assertCurrent !== 'function' ||
      typeof authorize !== 'function' || typeof ports.keyStore.remove !== 'function') throw changed();
  const check = () => {
    if (signal.aborted) throw changed();
    const result: unknown = assertCurrent();
    if (result !== undefined) {
      void Promise.resolve(result).catch(() => undefined);
      throw changed();
    }
    if (signal.aborted) throw changed();
  };
  let lease: StorageLease | undefined;
  let deletionStarted = false;
  try {
    check();
    lease = await ports.policy.acquire(); check();
    const raw = await ports.keyStore.get(); check();
    if (raw === null || decodeKey(raw).status !== 'ready' || lease.databaseExists !== false) throw changed();
    if ((await ports.policy.inspect(lease.token)).databaseExists !== false) throw changed();
    check();
    // The host authorizer drains its cancelled native request before settling.
    // Keep the storage lease until that work finishes, even after cancellation.
    const authorized: unknown = await authorize(signal, check);
    if (authorized !== undefined) throw changed();
    check();
    if (await ports.keyStore.get() !== raw) throw changed();
    check();
    if ((await ports.policy.inspect(lease.token)).databaseExists !== false) throw changed();
    check();
    if (await ports.keyStore.get() !== raw) throw changed();
    check();
    deletionStarted = true;
    if (ports.clearRemovedWalletHistory) {
      await ports.clearRemovedWalletHistory();
      check();
      if ((await ports.policy.inspect(lease.token)).databaseExists !== false || await ports.keyStore.get() !== raw) throw changed();
      check();
    }
    await ports.keyStore.remove();
    if (await ports.keyStore.get() !== null) throw changed();
    check();
  } catch (error) {
    // A dispatched delete cannot be rolled back or called successful on a lost acknowledgement.
    if (deletionStarted) throw new WalletStorageError('STORAGE_REOPEN_REQUIRED');
    throw error;
  } finally {
    if (lease) {
      try { await ports.policy.release(lease.token); }
      catch { throw new WalletStorageError('STORAGE_REOPEN_REQUIRED'); }
    }
  }
}
