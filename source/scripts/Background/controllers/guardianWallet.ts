import type { KeyringManager } from '@sidhujag/sysweb3-keyring';

export type GuardianWallet = {
  capture(): {
    assertCurrent(): void;
    keyring: Pick<KeyringManager, 'isUnlocked' | 'isSeedValid'>;
  };
  getSeed(password: string): Promise<string>;
  localVaultId?(current: () => void): Promise<string | undefined>;
  retire?(): void;
};

// The controller dispatcher traverses instance members, including TypeScript
// private ones. Keep these capabilities outside the renderer's callable graph.
export const guardianWallets = new WeakMap<object, GuardianWallet>();
