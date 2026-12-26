import type { RootState } from 'state/store';

import { nevmWalletNetwork } from './nevmFrameNetwork';

export function canUseNevmWallet({
  vault,
  vaultGlobal,
}: Pick<RootState, 'vault' | 'vaultGlobal'>) {
  if (
    vault?.isBitcoinBased ||
    vaultGlobal?.activeSlip44 !== 60 ||
    !nevmWalletNetwork(vault?.activeNetwork) ||
    vault.activeAccount?.type !== 'HDAccount'
  )
    return false;
  const { id } = vault.activeAccount;
  const account = vault.accounts?.HDAccount?.[id];
  return (
    Number.isSafeInteger(id) &&
    id >= 0 &&
    id < 0x80000000 &&
    account?.id === id &&
    !!account.address &&
    !!account.xpub &&
    !account.isImported &&
    !account.isLedgerWallet &&
    !account.isTrezorWallet &&
    !account.isSmartAccount &&
    !account.paymentProfile
  );
}

export function canOpenNevmWallet(state: RootState) {
  return (
    typeof window !== 'undefined' &&
    window === window.top &&
    window.location.pathname === '/app.html' &&
    !window.location.search &&
    canUseNevmWallet(state)
  );
}
