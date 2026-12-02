/** Route BIP84 imports to their fixed script. The SDK validates the actual key. */
export function hasBip84UtxoPrivateKeyPrefix(value: string): boolean {
  return value.startsWith('zprv') || value.startsWith('vprv');
}

/** Classify Core payment-key text before SDK checksum and key validation. */
export const isP2MRPaymentBackup = (value: unknown): value is string =>
  typeof value === 'string' && /^syspqkey1:[0-9a-fA-F]{214}$/.test(value);
