import {
  CORE_OWNER_PREFIX,
  CORE_OWNER_MASTER_OFFSET,
} from './sentryOwnerBackup.ts';

/** SHAKE-128s serializes SK.seed, SK.prf, PK.seed and PK.root in that order. */
export function sentryShakePrivateLabelParts(secretKey: string): string[] {
  // Even an invalid backup in a different row must not reveal its seed in a preview.
  if (
    secretKey.slice(0, CORE_OWNER_PREFIX.length).toLowerCase() ===
    CORE_OWNER_PREFIX
  ) {
    const offset = CORE_OWNER_PREFIX.length + CORE_OWNER_MASTER_OFFSET * 2;
    return [
      secretKey.slice(offset, offset + 32),
      secretKey.slice(offset + 32, offset + 64),
    ]
      .filter((part) => /^[0-9a-f]{32}$/i.test(part))
      .map((part) => part.toLowerCase());
  }
  if (!/^(?:0x)?[0-9a-f]{128}$/i.test(secretKey)) return [];
  const key = secretKey.slice(-128).toLowerCase();
  return [key.slice(0, 32), key.slice(32, 64)];
}

export function sentryPrivateLabelParts(secretKey: string): string[] {
  const shakeParts = sentryShakePrivateLabelParts(secretKey);
  if (shakeParts.length) return shakeParts;
  const key = secretKey.replace(/^0x/i, '').toLowerCase();
  return key.length >= 50 ? [key] : [];
}
