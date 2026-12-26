import { computeAddress } from 'ethers/transaction';

import { isLegacyEvmWalletAccountType } from '../shared/syscoinNetworkPolicy.ts';

type WalletKey = {
  address?: string;
  xprv?: string;
  xpub?: string;
  isImported?: boolean;
  isLedgerWallet?: boolean;
  isTrezorWallet?: boolean;
  isSmartAccount?: boolean;
  paymentProfile?: unknown;
};

/** Require the existing key record, not a network mode or a UI flag. */
export function isLegacyEvmWalletKey<T extends WalletKey>(
  type: unknown,
  key: T | undefined
): key is T & Required<Pick<WalletKey, 'address' | 'xprv' | 'xpub'>> {
  if (
    !isLegacyEvmWalletAccountType(type) ||
    !key ||
    (type === 'Imported') !== !!key.isImported ||
    key.isSmartAccount ||
    key.isLedgerWallet ||
    key.isTrezorWallet ||
    key.paymentProfile ||
    typeof key.xprv !== 'string' ||
    !key.xprv ||
    typeof key.address !== 'string' ||
    typeof key.xpub !== 'string' ||
    !/^(?:0x)?(?:(?:02|03)[0-9a-f]{64}|04[0-9a-f]{128})$/i.test(key.xpub)
  )
    return false;
  try {
    return (
      computeAddress(`0x${key.xpub.replace(/^0x/i, '')}`).toLowerCase() ===
      key.address.toLowerCase()
    );
  } catch {
    return false;
  }
}

export function isEvmDappSigningKey(type: unknown, key: WalletKey | undefined) {
  if (type !== 'Ledger' && type !== 'Trezor')
    return isLegacyEvmWalletKey(type, key);
  return (
    !!key &&
    !key.isSmartAccount &&
    !key.paymentProfile &&
    !!key.isLedgerWallet === (type === 'Ledger') &&
    !!key.isTrezorWallet === (type === 'Trezor') &&
    /^0x[0-9a-f]{40}$/i.test(key.address ?? '')
  );
}
