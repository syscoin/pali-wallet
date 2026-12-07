import {
  CORE_OWNER_PREFIX,
  CORE_SHRINCS_MASTER_OFFSET,
  CORE_SHRINCS_OWNER_PREFIX,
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
  const normalized = secretKey.toLowerCase();
  if (normalized.startsWith(CORE_SHRINCS_OWNER_PREFIX)) {
    const start =
      CORE_SHRINCS_OWNER_PREFIX.length + 2 * CORE_SHRINCS_MASTER_OFFSET;
    return [
      normalized.slice(start, start + 32),
      normalized.slice(start + 32, start + 64),
    ].filter((part) => /^[a-f0-9]{32}$/.test(part));
  }
  if (/^(?:0x)?[a-f0-9]{96}$/.test(normalized))
    return normalized.slice(-96).match(/.{32}/g)!;
  const shakeParts = sentryShakePrivateLabelParts(secretKey);
  if (shakeParts.length) return shakeParts;
  const key = secretKey.replace(/^0x/i, '').toLowerCase();
  return key.length >= 50 ? [key] : [];
}
