// Only offline wallet tests can opt into the historical private payment fixture.
export const usesRegtestPaymentFixture = () =>
  process.env.NODE_ENV === 'test' &&
  process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1';

// All native Syscoin witness-v2 addresses start with the Bech32m version symbol z.
// Gate the whole prefix, including malformed stored addresses, before disclosure.
export function p2mrAddressChain(
  address: unknown,
  selectedChain?: number
): number | undefined {
  if (typeof address !== 'string') return undefined;
  // Bitcoin and Syscoin regtest share bcrt. Unscoped publication events in
  // the isolated regtest build are candidates for a host registration check.
  if (/^bcrt1z/i.test(address))
    return usesRegtestPaymentFixture() &&
      (selectedChain === undefined || selectedChain === 31337)
      ? 31337
      : undefined;
  if (/^sys1z/i.test(address)) return 57;
  if (/^tsys1z/i.test(address)) return 5700;
  return undefined;
}

// Account RPCs return a string, an account list or a public account projection.
export function publishedP2MRAddress(value: unknown): string | undefined {
  if (typeof value === 'string')
    return p2mrAddressChain(value) ? value : undefined;
  if (Array.isArray(value)) {
    const address = value.find(
      (entry) => typeof entry === 'string' && p2mrAddressChain(entry)
    );
    if (address) return address;
    const permission = value.find(
      (entry) => entry?.parentCapability === 'eth_accounts'
    );
    const caveat =
      Array.isArray(permission?.caveats) &&
      permission.caveats.find(
        (entry: { type?: string }) => entry?.type === 'restrictReturnedAccounts'
      );
    return Array.isArray(caveat?.value)
      ? caveat.value.find(
          (entry: unknown) =>
            typeof entry === 'string' && p2mrAddressChain(entry)
        )
      : undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const account = value as {
    accounts?: unknown;
    address?: unknown;
    xpub?: unknown;
  };
  for (const entry of [account.address, account.xpub]) {
    if (typeof entry === 'string' && p2mrAddressChain(entry)) return entry;
  }
  return Array.isArray(account.accounts)
    ? publishedP2MRAddress(account.accounts)
    : undefined;
}

const accountResponseMethods = new Set([
  'sys_requestAccounts',
  'sys_getAccount',
  'sys_getPublicKey',
  'sys_getChangeAddress',
  'sys_getCurrentAddressPubkey',
  'wallet_getAddress',
  'wallet_getAccount',
  'wallet_getChangeAddress',
  'wallet_getPublicKey',
  'wallet_getSysProviderState',
  'wallet_getPermissions',
  'wallet_requestPermissions',
]);

export function publishedP2MRAccountResponse(
  method: string,
  result: unknown
): string | undefined {
  return accountResponseMethods.has(method)
    ? publishedP2MRAddress(result)
    : undefined;
}
