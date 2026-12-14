import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

/** An installation-local wallet store. Neither the key nor the value grants signing authority. */
export type CompactHistoryCheckpointStore = Readonly<{
  load(scope: string): Promise<string | undefined>;
  notificationGeneration?: string;
  save(scope: string, serialized: string): Promise<void>;
  walletInstance?: string;
}>;

export const checkpointHash = (text: string) =>
  bytesToHex(sha256(utf8ToBytes(text)));
const maxBytes = 1024 * 1024;
const hash = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const uint = (v: unknown): v is number =>
  Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) < 0xffffffff;
type Cursor = [pathHash: string, headHash: string, next: number];
type Origin = [txid: string, vout: number];
type Checkpoint = {
  cursors: Cursor[];
  deferred?: string[];
  negatives: string[];
  origins: Origin[];
  scope: string;
  tip: { hash: string; height: number };
  version: 1;
  visited: string[];
};

export function serializeHistoryCheckpoint(data: Checkpoint): string {
  // If all positive origins do not fit, omit positions: full page traversal
  // must still encounter every omitted marker. Known negatives remain reusable.
  const keepPositions = data.origins.length <= 4096;
  const body = JSON.stringify({
    ...data,
    ...(data.deferred && { deferred: data.deferred.slice(-256) }),
    origins: data.origins.slice(-4096),
    negatives: data.negatives.slice(data.deferred ? -256 : -6144),
    cursors: keepPositions ? data.cursors.slice(-1024) : [],
    visited: keepPositions ? data.visited.slice(-1024) : [],
  });
  // With fixed-width hashes and bounded row counts the payload fits in one MiB.
  if (body.length + 65 > maxBytes)
    throw Error('SYS change checkpoint too large');
  return checkpointHash(body) + '.' + body;
}

export function parseHistoryCheckpoint(
  raw: unknown,
  scope: string
): Checkpoint | undefined {
  if (
    typeof raw !== 'string' ||
    raw.length < 66 ||
    raw.length > maxBytes ||
    raw[64] !== '.'
  )
    return;
  const body = raw.slice(65);
  if (raw.slice(0, 64) !== checkpointHash(body)) return;
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return;
  }
  if (
    !parsed ||
    parsed.version !== 1 ||
    parsed.scope !== scope ||
    !hash(parsed.tip?.hash) ||
    !uint(parsed.tip.height) ||
    (parsed.deferred !== undefined &&
      (!Array.isArray(parsed.deferred) ||
        parsed.deferred.length > 256 ||
        !parsed.deferred.every(hash))) ||
    !Array.isArray(parsed.negatives) ||
    parsed.negatives.length > 6144 ||
    !parsed.negatives.every(hash) ||
    !Array.isArray(parsed.visited) ||
    parsed.visited.length > 1024 ||
    !parsed.visited.every(hash) ||
    !Array.isArray(parsed.origins) ||
    parsed.origins.length > 4096 ||
    !parsed.origins.every(
      (row: unknown) =>
        Array.isArray(row) && row.length === 2 && hash(row[0]) && uint(row[1])
    ) ||
    !Array.isArray(parsed.cursors) ||
    parsed.cursors.length > 1024 ||
    !parsed.cursors.every(
      (row: unknown) =>
        Array.isArray(row) &&
        row.length === 3 &&
        hash(row[0]) &&
        hash(row[1]) &&
        uint(row[2])
    )
  )
    return;
  return parsed;
}
