import { sentryOwnerSlots } from '../../../../source/wallet/sentryOwnerSlots.ts';

type OwnerSlotModule = {
  readOwnerSlot(key: string): Promise<string | null>;
  compareOwnerSlot(
    key: string,
    previous: string | null,
    next: string
  ): Promise<boolean>;
};

export function nativeSentryOwnerSlots() {
  return sentryOwnerSlots({
    async update(key, decide) {
      // The browser imports the shared custody tests without React Native's globals.
      const { requireNativeModule } = require('expo-modules-core') as {
        requireNativeModule(name: 'PaliSentryCrypto'): OwnerSlotModule;
      };
      const native = requireNativeModule('PaliSentryCrypto');
      for (let attempt = 0; attempt < 8; attempt++) {
        const old = await native.readOwnerSlot(key);
        const next = decide(old ?? undefined);
        if (next === undefined) return false;
        if (await native.compareOwnerSlot(key, old, next)) return true;
      }
      throw new Error('Concurrent Sentry owner storage update');
    },
  });
}
