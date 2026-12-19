import React from 'react';
import { NativeWalletScreen } from './NativeWallet.web';

// Shared settings also load in the watch-only web preview.
export function NativeGuardianHd({ onBack }: { onBack(): void }) {
  return <NativeWalletScreen onExit={onBack} />;
}
