import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

/** Core's dumppqkey format. Offsets below are in bytes, before the checksum. */
export const CORE_OWNER_PATH_BYTES = 32 + 32 + 4 + 32;
export const CORE_SHRINCS_OWNER_PREFIX = 'syspqkey2:';
export const CORE_SHRINCS_MASTER_OFFSET = 7 + 48;
export const CORE_SHRINCS_MASTER_END = CORE_SHRINCS_MASTER_OFFSET + 64;

const shrincsCheckedBytes = CORE_SHRINCS_MASTER_END + 4;
export const CORE_OWNER_BACKUP_MAX =
  CORE_SHRINCS_OWNER_PREFIX.length +
  2 * (shrincsCheckedBytes + CORE_OWNER_PATH_BYTES);

export function isCoreShrincsOwnerBackup(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith(CORE_SHRINCS_OWNER_PREFIX) &&
    /^5350514b020202/i.test(value.slice(CORE_SHRINCS_OWNER_PREFIX.length)) &&
    [shrincsCheckedBytes, shrincsCheckedBytes + CORE_OWNER_PATH_BYTES].includes(
      (value.length - CORE_SHRINCS_OWNER_PREFIX.length) / 2
    ) &&
    /^[0-9a-f]+$/i.test(value.slice(CORE_SHRINCS_OWNER_PREFIX.length))
  );
}

export const isCoreShrincsVotingBackup = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^syspqkey2:5350514b020201[0-9a-f]{232}$/.test(value);

// The optional 32-byte field is the original registration owner root.
export const isCoreShrincsCollateralBackup = (
  value: unknown
): value is string =>
  typeof value === 'string' &&
  /^syspqkey2:5350514b020204[0-9a-f]{232}(?:[0-9a-f]{64})?$/.test(value);

export function ownerBackupChecksum(payload: string) {
  const bytes = Uint8Array.from(payload.match(/../g)!, (pair) =>
    parseInt(pair, 16)
  );
  try {
    return bytesToHex(sha256(sha256(bytes)).subarray(0, 4));
  } finally {
    bytes.fill(0);
  }
}
