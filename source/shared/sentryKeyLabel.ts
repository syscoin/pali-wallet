import {
  CORE_SHRINCS_MASTER_OFFSET,
  CORE_SHRINCS_OWNER_PREFIX,
} from './sentryOwnerBackup.ts';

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
  if (/^(?:0x)?[a-f0-9]{128}$/.test(normalized))
    return normalized.slice(-128, -64).match(/.{32}/g)!;
  const key = secretKey.replace(/^0x/i, '').toLowerCase();
  return key.length >= 50 ? [key] : [];
}
