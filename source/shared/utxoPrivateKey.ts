/** Route BIP84 imports to their fixed script. The SDK validates the actual key. */
export function hasBip84UtxoPrivateKeyPrefix(value: string): boolean {
  return value.startsWith('zprv') || value.startsWith('vprv');
}

/** Classify Core payment-key text before SDK checksum and key validation. */
export const hasPaymentBackupPrefix = (value: string) =>
  value.startsWith('syspqkey2:5350514b020208') ||
  value.startsWith('sysshrincsdev1:');

export const isP2MRPaymentBackup = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^(?:syspqkey2:5350514b020208[0-9a-f]{232}|sysshrincsdev1:[0-9a-fA-F]{104})$/.test(
    value
  );
